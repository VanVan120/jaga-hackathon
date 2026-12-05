import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  EVIDENCE_DIR, SECRET_MASK, platformPath, type Incident, type InvestigatorAnswer, type LiveEvent,
  type PlatformChange, type PlatformConfig, type Signature,
} from '../../../../shared/src/contracts.ts';
import { createEvents } from '../../core/api/events.ts';
import { configDiff } from '../../core/evidence/files.ts';
import { attachEvidenceCollector } from '../../core/evidence/index.ts';
import { evidenceRedactor } from '../../core/evidence/redaction.ts';
import { createStateStore } from '../../core/incidents/state.ts';
import { createRunbookStore } from '../runbooks/index.ts';
import { createMatcher } from './index.ts';

const release: Signature = { change_correlation: 'release', resource_flags: [], dependency_down: [] };
const config: Signature = { ...release, change_correlation: 'config' };
const disk: Signature = { ...release, change_correlation: 'none', resource_flags: ['disk_full'] };
const provider: Signature = { ...release, change_correlation: 'none', dependency_down: ['payment_provider'] };

const answer: InvestigatorAnswer = {
  summary: 'The shop started returning checkout errors after a change.',
  causes: [{ cause: 'A recent change was followed by checkout errors.', likelihood: 'high', evidence: ['changes.json'] }],
  recommended_action: 'restore_config', action_params: { version: 2 }, confidence: 0.9,
  why_reversible: 'The prior version will still be available.', need_more_evidence: [],
  runbook_title: 'Checkout fails after a shop change', runbook_when: 'Checkout begins to fail after a shop change.',
  owner_message: { en: 'I fixed the shop.', ms: 'Saya sudah baiki kedai.', zh: '我已经修好了商店。' },
};

let opsDirectory: string;

beforeEach(() => { opsDirectory = mkdtempSync(join(tmpdir(), 'jaga-c3-')); });
afterEach(() => { rmSync(opsDirectory, { recursive: true, force: true }); });

function system() {
  const events: LiveEvent[] = [];
  const { publish, subscribe } = createEvents();
  subscribe((event) => { events.push(event); });
  const state = createStateStore(opsDirectory, publish);
  const runbooks = createRunbookStore(opsDirectory, state, publish);
  const investigate = vi.fn(() => answer);
  const slowPath = vi.fn((_incident: Incident) => { investigate(); });
  const propose = vi.fn();
  const matcher = createMatcher(opsDirectory, runbooks, { slowPath, propose });
  return { events, subscribe, state, runbooks, investigate, slowPath, propose, matcher };
}

function start(state: ReturnType<typeof createStateStore>, signature = release, detail: PlatformChange['detail'] = {
  release: 8, previous_release: 3,
}, evidenceSignature = signature) {
  state.openIncident('prod');
  const { id, opened_at } = state.snapshot().incidents.at(-1)!;
  const openedAt = Date.parse(opened_at);
  const timestamp = (offset: number) => new Date(openedAt + offset).toISOString();
  const evidence = join(opsDirectory, 'incidents', id, EVIDENCE_DIR);
  mkdirSync(evidence, { recursive: true });
  const changes: PlatformChange[] = evidenceSignature.change_correlation === 'none' ? [] : [
    { type: evidenceSignature.change_correlation, actor: 'developer', t: timestamp(-20_000), detail },
    // A different change after the first failure is not what triggered this incident.
    { type: evidenceSignature.change_correlation, actor: 'developer', t: timestamp(-1_000),
      detail: { release: 90, previous_release: 89, key: 'LOG_LEVEL', value: 'debug', previous_version: 89 } },
  ];
  const journeys = {
    menu: [], cart: [], checkout: [-10_000, -6_000, -4_000, -2_000].map((offset, index) => ({
      t: timestamp(offset), ok: index === 0, duration_ms: 1, journey: 'checkout', env: 'prod',
    })),
  };
  const evidenceFiles = {
    'changes.json': changes, 'journeys.json': journeys,
    'resources.json': { disk_used_pct: evidenceSignature.resource_flags.includes('disk_full') ? 99 : 10 },
    'dependencies.json': {
      payment_provider: { status: evidenceSignature.dependency_down.includes('payment_provider') ? 'down' : 'up' },
      database: { status: 'up' },
    },
  };
  for (const [name, data] of Object.entries(evidenceFiles)) writeFileSync(join(evidence, name), JSON.stringify(data));
  writeFileSync(join(evidence, 'errors.txt'), `first_seen=${timestamp(-7_000)} count=3 /api/checkout "checkout failed"`);
  state.transition(id, 'investigating', { signature });
  const incident = state.getIncident(id)!;
  if (evidenceSignature.change_correlation === 'config' && typeof detail.version === 'number'
    && typeof detail.key === 'string' && typeof detail.value === 'string') {
    writeConfigDiff(incident, { version: detail.version, values: { [detail.key]: detail.value } });
  }
  return incident;
}

function writeConfigDiff(incident: Incident, snapshot: PlatformConfig) {
  const directory = join(opsDirectory, 'incidents', incident.id, EVIDENCE_DIR);
  const changes = JSON.parse(readFileSync(join(directory, 'changes.json'), 'utf8')) as PlatformChange[];
  writeFileSync(join(directory, 'config_diff.txt'), configDiff(snapshot, changes, evidenceRedactor(snapshot, changes)));
}

function verifiedSlowIncident(state: ReturnType<typeof createStateStore>, incident: Incident) {
  state.transition(incident.id, 'acting', { path: 'slow', attempts: 1 });
  state.transition(incident.id, 'verifying');
  state.transition(incident.id, 'resolved');
  return state.getIncident(incident.id)!;
}

it('creates one runbook within 1 second of slow-path resolution without another Codex run', async () => {
  const { state, runbooks, matcher, investigate, events } = system();
  const incident = start(state);
  await matcher.route(incident);
  const started = performance.now();
  const runbook = runbooks.recordResolved(verifiedSlowIncident(state, incident), answer, {
    action: 'rollback_release', action_params: { to_release: 3 },
  });
  expect(performance.now() - started).toBeLessThan(1_000);
  expect(investigate).toHaveBeenCalledTimes(1);
  expect(runbook).toMatchObject({ action: 'rollback_release', level: 'ask', recreate: { release: 8 } });
  expect(createStateStore(opsDirectory, () => {}).snapshot().runbooks).toEqual([runbook]);
  expect(events.filter(({ type }) => type === 'runbook.created')).toEqual([
    expect.objectContaining({ payload: expect.objectContaining({ runbook_id: runbook!.id }) }),
  ]);
  expect(readFileSync(join(opsDirectory, 'runbooks_index.md'), 'utf8')).toContain(runbook!.title);
});

it('routes the next incident with the same signature to the guard without starting Codex', async () => {
  const { state, runbooks, matcher, propose, slowPath, investigate } = system();
  const first = verifiedSlowIncident(state, start(state));
  const runbook = runbooks.recordResolved(first, answer, {
    action: 'rollback_release', action_params: { to_release: 3 },
  })!;
  const next = start(state, release, { release: 12, previous_release: 9 });
  expect(runbooks.match(release)?.id).toBe(runbook.id);
  expect(runbooks.match(config)).toBeUndefined();
  expect(runbooks.match({ ...release, resource_flags: ['disk_full'] })).toBeUndefined();
  expect(runbooks.match({ ...release, dependency_down: ['payment_provider'] })).toBeUndefined();
  await matcher.route(next);
  expect(propose).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    id: next.id, path: 'fast', runbook_id: runbook.id,
  }), { action: 'rollback_release', action_params: { to_release: 9 } }, runbook);
  expect(slowPath).not.toHaveBeenCalled();
  expect(investigate).not.toHaveBeenCalled();
});

it('runs confirmation checks before the guard and returns to the slow path if one fails', async () => {
  const { state, runbooks, matcher, propose, slowPath, investigate } = system();
  const first = verifiedSlowIncident(state, start(state, disk));
  const runbook = runbooks.recordResolved(first, answer, { action: 'free_disk_space', action_params: {} });
  expect(runbook?.confirm).toContain('disk_full');
  const next = start(state, disk, {}, { ...disk, resource_flags: [] });
  expect(runbooks.match(next.signature!)).toEqual(runbook);
  await matcher.route(next);
  expect(propose).not.toHaveBeenCalled();
  expect(slowPath).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: next.id, path: 'slow', runbook_id: null }));
  expect(investigate).toHaveBeenCalledTimes(1);
});

it('falls back to investigation if the matching change has unreadable action parameters', async () => {
  const { state, runbooks, matcher, propose, slowPath } = system();
  runbooks.recordResolved(verifiedSlowIncident(state, start(state)), answer, {
    action: 'rollback_release', action_params: { to_release: 3 },
  });
  const next = start(state);
  const path = join(opsDirectory, 'incidents', next.id, EVIDENCE_DIR, 'changes.json');
  const changes = JSON.parse(readFileSync(path, 'utf8')) as Array<{ detail: unknown }>;
  changes[0].detail = null;
  writeFileSync(path, JSON.stringify(changes));

  await matcher.route(next);
  expect(propose).not.toHaveBeenCalled();
  expect(slowPath).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: next.id, path: 'slow' }));
});

it('installs a readable skill with a name and description in the ops folder', () => {
  const { state, runbooks } = system();
  const incident = verifiedSlowIncident(state, start(state));
  const runbook = runbooks.recordResolved(incident, answer, {
    action: 'rollback_release', action_params: { to_release: 3 },
  })!;
  const name = readdirSync(join(opsDirectory, '.agents', 'skills'))[0];
  expect(name).toMatch(/^runbook-[a-z0-9-]+$/);
  const skill = readFileSync(join(opsDirectory, '.agents', 'skills', name, 'SKILL.md'), 'utf8');
  expect(skill).toMatch(/^---\r?\nname: .+\r?\ndescription: .+\r?\n---/);
  expect(skill).toContain(runbook.title);
  expect(skill).toContain(runbook.when);
  expect(skill).toContain('## Confirm');
  expect(skill).toContain('## Verify');
  expect(skill).toContain('## Undo');
});

it('updates the existing runbook and its artifacts after a second resolved incident with the same signature', () => {
  const { state, runbooks, events } = system();
  const action = { action: 'restore_config', action_params: { version: 5 } } as const;
  const first = verifiedSlowIncident(state, start(state, config, { key: 'PAYMENT_URL', value: 'http://localhost:1', version: 6, previous_version: 5 }));
  const initial = runbooks.recordResolved(first, answer, action)!;
  const next = verifiedSlowIncident(state, start(state, config, { key: 'PAYMENT_URL', value: 'http://localhost:2', version: 7, previous_version: 5 }));
  const updated = runbooks.recordResolved(next, { ...answer, runbook_title: 'New checkout notes' }, action);
  expect(updated).toMatchObject({ id: initial.id, title: 'New checkout notes', recreate: { config: { PAYMENT_URL: 'http://localhost:2' } } });
  expect(state.snapshot().runbooks).toEqual([updated]);
  expect(runbooks.match(config)).toEqual(updated);
  const skills = join(opsDirectory, '.agents', 'skills');
  expect(readdirSync(skills)).toHaveLength(1);
  expect(readFileSync(join(skills, readdirSync(skills)[0], 'SKILL.md'), 'utf8')).toContain('New checkout notes');
  expect(readFileSync(join(opsDirectory, 'runbooks_index.md'), 'utf8')).toContain('New checkout notes');
  expect(events.filter(({ type }) => type === 'runbook.created')).toHaveLength(1);
});

it('refreshes the public config recipe after a verified fast-path repeat using collected evidence', async () => {
  const { events, state, subscribe, runbooks, matcher, propose, investigate } = system();
  const secret = 'c3-test-payment-credential';
  let responses: Record<string, unknown>;
  const transport: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    expect(init?.method).toBe('GET');
    if (!Object.hasOwn(responses, path)) throw new Error(`Unexpected evidence request ${path}`);
    return Response.json(responses[path]);
  };

  async function collect(version: number, value: string, previous_version: number) {
    const now = Date.now();
    const at = (offset: number) => new Date(now + offset).toISOString();
    const changes: PlatformChange[] = [
      { t: at(-30_000), type: 'config', actor: 'developer', detail: { key: 'PAYMENT_SECRET', value: secret } },
      { t: at(-20_000), type: 'config', actor: 'developer', detail: {
        key: 'LOG_LEVEL', value, previous_value: 'info', version, previous_version,
      } },
    ];
    responses = {
      [platformPath('changes', 'prod')]: changes,
      [platformPath('config', 'prod')]: { version, values: { LOG_LEVEL: value, PAYMENT_SECRET: secret } },
      [platformPath('logs', 'prod')]: [],
      [platformPath('resources', 'prod')]: { disk_used_pct: 10 },
      [platformPath('dependencies', 'prod')]: { payment_provider: { status: 'up' }, database: { status: 'up' } },
    };

    state.recordSamples([-10_000, -6_000, -4_000, -2_000].map((offset, index) => ({
      t: at(offset), env: 'prod', journey: 'checkout', ok: index === 0, duration_ms: 1,
    })));
    state.openIncident('prod');
    const { id } = state.snapshot().incidents.at(-1)!;
    await vi.waitFor(() => expect(state.getIncident(id)?.signature).toEqual(config));
    const evidence = readFileSync(join(opsDirectory, 'incidents', id, EVIDENCE_DIR, 'changes.json'), 'utf8');
    expect(evidence).not.toContain(secret);
    expect(JSON.parse(evidence)[0].detail.value).toBe(SECRET_MASK);
    return state.getIncident(id)!;
  }

  const stop = attachEvidenceCollector({ state, subscribe }, opsDirectory, transport);
  try {
    const first = await collect(6, 'debug', 5);
    await matcher.route(first);
    const runbook = runbooks.recordResolved(verifiedSlowIncident(state, first), answer, {
      action: 'restore_config', action_params: { version: 5 },
    })!;
    expect(runbook.recreate).toEqual({ config: { LOG_LEVEL: 'debug' } });
    expect(JSON.stringify(runbook)).not.toContain(secret);

    const repeat = await collect(10, 'warn', 9);
    await matcher.route(repeat);
    expect(propose).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      id: repeat.id, path: 'fast', runbook_id: runbook.id,
    }), { action: 'restore_config', action_params: { version: 9 } }, runbook);
    const [routed, repair] = propose.mock.calls[0];
    state.transition(routed.id, 'acting', { path: routed.path, runbook_id: routed.runbook_id, attempts: 1 });
    state.transition(routed.id, 'verifying');
    state.transition(routed.id, 'resolved');

    const refreshed = runbooks.recordResolved(state.getIncident(repeat.id)!, undefined, repair);
    expect(refreshed).toEqual({ ...runbook, recreate: { config: { LOG_LEVEL: 'warn' } } });
    expect(createStateStore(opsDirectory, () => {}).snapshot().runbooks).toEqual([refreshed]);
    expect(readdirSync(join(opsDirectory, '.agents', 'skills'))).toHaveLength(1);
    expect(events.filter(({ type }) => type === 'runbook.created')).toHaveLength(1);
    expect(investigate).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

it.each<PlatformConfig>([
  { version: 8, values: { EXTRA_SETTING: 'debug' } },
  { version: 9, values: { LOG_LEVEL: 'debug' } },
])('takes the fast path with a visible config key when the diff cannot prove it (%j)', async (snapshot) => {
  const { state, runbooks, matcher, propose, slowPath } = system();
  const details = { key: 'LOG_LEVEL', value: 'debug', previous_value: 'info', version: 8, previous_version: 7 };
  const repair = { action: 'restore_config', action_params: { version: 7 } } as const;
  const first = start(state, config, details);
  const runbook = runbooks.recordResolved(verifiedSlowIncident(state, first), answer, repair)!;
  expect(runbook.recreate).toEqual({ config: { LOG_LEVEL: 'debug' } });

  const repeat = start(state, config, details);
  writeConfigDiff(repeat, snapshot);
  await matcher.route(repeat);
  expect(propose).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: repeat.id, path: 'fast' }), repair, runbook);
  expect(slowPath).not.toHaveBeenCalled();
});

it('builds the recipe from visible change details without a config diff', () => {
  const { state, runbooks } = system();
  const incident = verifiedSlowIncident(state, start(state, config, {
    key: 'LOG_LEVEL', value: 'debug', version: 8, previous_version: 7,
  }));
  rmSync(join(opsDirectory, 'incidents', incident.id, EVIDENCE_DIR, 'config_diff.txt'));
  const runbook = runbooks.recordResolved(incident, answer, { action: 'restore_config', action_params: { version: 7 } });
  expect(runbook?.recreate).toEqual({ config: { LOG_LEVEL: 'debug' } });
});

it.each<PlatformConfig>([
  { version: 8, values: { LOG_LEVEL: 'debug', EXTRA_SETTING: 'debug' } },
  { version: 9, values: { LOG_LEVEL: 'debug' } },
])('avoids a masked config identity when the diff cannot prove it (%j)', async (snapshot) => {
  const { state, runbooks, matcher, propose, slowPath } = system();
  const details = { key: 'LOG_LEVEL', value: 'debug', previous_value: 'info', version: 8, previous_version: 7 };
  const first = start(state, config, details);
  const runbook = runbooks.recordResolved(verifiedSlowIncident(state, first), answer, {
    action: 'restore_config', action_params: { version: 7 },
  });
  expect(runbook?.recreate).toEqual({ config: { LOG_LEVEL: 'debug' } });

  const repeat = start(state, config, { ...details, key: SECRET_MASK });
  writeConfigDiff(repeat, snapshot);
  await matcher.route(repeat);
  expect(propose).not.toHaveBeenCalled();
  expect(slowPath).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: repeat.id, path: 'slow' }));
  const updated = runbooks.recordResolved(verifiedSlowIncident(state, repeat), answer, {
    action: 'restore_config', action_params: { version: 7 },
  });
  expect(updated?.recreate).toEqual({});
});

it('uses the config diff when it proves which public setting a masked change describes', async () => {
  const { state, runbooks, matcher, propose, slowPath } = system();
  const details = { key: SECRET_MASK, value: 'debug', previous_value: 'info', version: 8, previous_version: 7 };
  const snapshot = { version: 8, values: { LOG_LEVEL: 'debug', PAYMENT_SECRET: SECRET_MASK } };
  const repair = { action: 'restore_config', action_params: { version: 7 } } as const;
  const first = start(state, config, details);
  writeConfigDiff(first, snapshot);
  const runbook = runbooks.recordResolved(verifiedSlowIncident(state, first), answer, repair)!;
  expect(runbook.recreate).toEqual({ config: { LOG_LEVEL: 'debug' } });

  const repeat = start(state, config, details);
  writeConfigDiff(repeat, snapshot);
  await matcher.route(repeat);
  expect(propose).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: repeat.id, path: 'fast' }), repair, runbook);
  expect(slowPath).not.toHaveBeenCalled();
});

it('records disk and payment-mock recipes from the observed signature', () => {
  const { state, runbooks } = system();
  const first = verifiedSlowIncident(state, start(state, disk));
  expect(runbooks.recordResolved(first, answer, { action: 'free_disk_space', action_params: {} })?.recreate)
    .toEqual({ disk_full: true });
  const next = verifiedSlowIncident(state, start(state, provider));
  expect(runbooks.recordResolved(next, answer, { action: 'set_flag', action_params: { flag: 'pay_at_pickup', value: true } })?.recreate)
    .toEqual({ payment_provider: { name: 'payment_provider', up: false } });
});

it('never puts masked or secret configuration values into a staging recipe', () => {
  const { state, runbooks } = system();
  const incident = verifiedSlowIncident(state, start(state, config, {
    key: 'PAYMENT_SECRET', value: 'private-mock-credential', version: 6, previous_version: 5,
  }));
  const runbook = runbooks.recordResolved(incident, { ...answer, runbook_when: 'PAYMENT_SECRET=private-mock-credential' }, {
    action: 'restore_config', action_params: { version: 5 },
  });
  expect(runbook?.recreate).toEqual({});
  expect(JSON.stringify(runbook)).not.toContain('private-mock-credential');
  expect(readFileSync(join(opsDirectory, 'runbooks_index.md'), 'utf8')).not.toContain('private-mock-credential');
});

it('excludes redacted values from recipes even when the public setting name is visible', () => {
  const { state, runbooks } = system();
  const incident = verifiedSlowIncident(state, start(state, config, {
    key: 'LOG_LEVEL', value: `setting-${SECRET_MASK}`, version: 8, previous_version: 7,
  }));
  expect(runbooks.recordResolved(incident, answer, { action: 'restore_config', action_params: { version: 7 } })?.recreate)
    .toEqual({});
});
