import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import {
  JAGA_PATHS, PORTS, SHOP_PATHS, TIMINGS, platformPath,
  type LiveEvent, type PlatformChange, type Runbook,
} from '../../../../shared/src/contracts.ts';
import { ACTION_COPY, OWNER_COPY, SAFETY_COPY } from '../../../../shared/src/copy.ts';
import { createJagaRuntime } from '../../core/api/runtime.ts';
import { attachEvidenceCollector } from '../../core/evidence/index.ts';
import { recordLadderResult } from '../ladder/index.ts';
import recorded from '../workers/investigator/recorded-answer.json';

const command = { file: process.execPath, args: [fileURLToPath(new URL('../workers/investigator/fake-codex.mjs', import.meta.url))] };
const problems = [
  { action: 'rollback_release', params: { to_release: 4 }, endpoint: 'rollback' },
  { action: 'restore_config', params: { version: 3 }, endpoint: 'config_restore' },
  { action: 'free_disk_space', params: {}, endpoint: 'free_disk' },
  { action: 'set_flag', params: { flag: 'pay_at_pickup', value: true }, endpoint: 'flags' },
] as const;
type Problem = typeof problems[number];
const causes = [
  { cause: 'First possible cause', likelihood: 'high', evidence: ['First observation', 'Another observation'] },
  { cause: 'Second possible cause', likelihood: 'low', evidence: ['Independent observation'] },
];
function answer(problem: Problem) {
  return {
    ...recorded, causes, recommended_action: problem.action, action_params: problem.params,
    runbook_title: 'Restore checkout', runbook_when: 'Customers cannot place an order.',
  };
}

const sleep = delay;
const realNow = Date.now;
const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).reverse().forEach(cleanup => cleanup());
  vi.useRealTimers();
});

async function until(check: () => boolean, timeout = 2_000) {
  const start = realNow();
  while (!check() && realNow() - start < timeout) await sleep(10);
  expect(check()).toBe(true);
}

type StartDrills = (runbook: Runbook) => void | Promise<void>;

function setup(problem: Problem, responses: unknown[] = [{ answer: answer(problem) }], startDrillsForRunbook?: StartDrills) {
  const ops = mkdtempSync(join(tmpdir(), 'jaga-c2-'));
  writeFileSync(join(ops, 'test-responses.json'), JSON.stringify(responses));
  cleanups.push(() => rmSync(ops, { recursive: true, force: true }));
  let release = problem.action === 'rollback_release' ? 5 : 4;
  let version = problem.action === 'restore_config' ? 7 : 3;
  let disk = problem.action === 'free_disk_space' ? 99 : 20;
  const providerDown = problem.action === 'set_flag';
  let pickup = false;
  let blocked = false;
  let onReadReleases: (() => void) | undefined;
  function repeatRelease() {
    release = 5;
    changes.push({ t: new Date().toISOString(), type: 'release', actor: 'developer', detail: { release, previous_release: 4 } });
  }
  const t = new Date(Date.now() - 1_000).toISOString();
  const changes: PlatformChange[] = [];
  if (release === 5) changes.push({ t, type: 'release', actor: 'developer', detail: { release, previous_release: 4 } });
  if (version === 7) changes.push({ t, type: 'config', actor: 'developer', detail: { version, previous_version: 3, key: 'DB_PATH' } });
  const writes: { path: string; params: unknown }[] = [];
  const transport: typeof fetch = async (input, options) => {
    const { pathname: path, port } = new URL(String(input));
    if (port !== String(PORTS.world)) {
      switch (path) {
        case SHOP_PATHS.menu: return Response.json([{ id: 'rice', name: 'Rice', price: 4 }]);
        case SHOP_PATHS.cart: return Response.json({ cart_id: 'cart' });
        case SHOP_PATHS.checkout: {
          if (port === String(PORTS.shop.prod) && (blocked || release === 5 || version === 7 || disk >= 95 || (providerDown && !pickup))) {
            return new Response(null, { status: 503 });
          }
          return Response.json({ order_id: 'order', payment: pickup ? 'pay_at_pickup' : 'card' });
        }
      }
    }
    if (options?.method === 'POST') {
      const params = JSON.parse(String(options.body));
      writes.push({ path, params });
      if (path === platformPath('rollback', 'prod')) release = params.to_release;
      if (path === platformPath('config_restore', 'prod')) version = params.version;
      if (path === platformPath('free_disk', 'prod')) disk = 20;
      if (path === platformPath('flags', 'prod') && params.flag === 'pay_at_pickup') pickup = params.value;
      return Response.json({});
    }
    switch (path) {
      case platformPath('status', 'prod'): return Response.json({ release });
      case platformPath('logs', 'prod'): return Response.json([]);
      case platformPath('changes', 'prod'): return Response.json(changes);
      case platformPath('config', 'prod'): return Response.json({ version, values: { pay_at_pickup: pickup } });
      case platformPath('resources', 'prod'): return Response.json({ disk_used_pct: disk });
      case platformPath('dependencies', 'prod'): return Response.json({
        payment_provider: { status: providerDown ? 'down' : 'up' }, database: { status: 'up' },
      });
      case platformPath('releases', 'prod'):
        onReadReleases?.();
        return Response.json([4, 5].map(n => ({ n, created_at: t, current: n === release })));
      case platformPath('release_diff', 'prod'): return new Response('Checkout now requires a promo code.');
      default: throw new Error('Unexpected platform read ' + path);
    }
  };
  const recordResolved = vi.fn();
  const runtime = createJagaRuntime(ops, transport, { command, recordResolved, startDrillsForRunbook });
  const events: LiveEvent[] = [];
  cleanups.push(runtime.subscribe(event => events.push(event)), attachEvidenceCollector(runtime, ops, transport), runtime.startWatching());
  const find = (type: LiveEvent['type']) => events.find(event => event.type === type);
  const incident = () => runtime.state.snapshot().incidents[0];
  const decide = (decision: 'approve' | 'deny') => runtime.respond('POST',
    JAGA_PATHS.approval.replace(':id', String(find('approval.requested')?.payload.approval_id)), async () => ({ decision }));
  return { ops, runtime, events, writes, find, incident, decide, recordResolved, repeatRelease,
    blockCheckout: () => { blocked = true; }, whenReadingReleases: (fn: () => void) => { onReadReleases = fn; } };
}

it.each(problems)('uses the recorded $action answer and verifies recovered journeys only after B4 approval', async problem => {
  vi.useFakeTimers();
  // This fixture simulates production repairs and does not replay faults in staging.
  const f = setup(problem, undefined, () => {});
  await vi.advanceTimersByTimeAsync(6_000);
  await until(() => !!f.find('approval.requested'));
  expect(f.find('approval.requested')?.payload).toMatchObject({ action: problem.action, action_params: problem.params, level: 'ask' });
  expect(f.writes).toEqual([]);
  expect(f.incident()).toMatchObject({ attempts: 0, path: 'slow', status: 'awaiting_approval' });
  const ask = f.events.find(event => event.type === 'owner.message' && event.payload.key === 'ask');
  expect(ask?.payload.text).toContain(ACTION_COPY[problem.action].en);
  expect(ask?.payload.text).toContain(SAFETY_COPY[problem.action].en);
  expect(f.recordResolved).not.toHaveBeenCalled();
  expect((await f.decide('approve')).status).toBe(200);
  await vi.advanceTimersByTimeAsync(TIMINGS.prod.verify_hold_ms + 4_000);
  expect(f.writes).toEqual([{ path: platformPath(problem.endpoint, 'prod'), params: problem.params }]);
  expect(f.find('verify.passed')).toBeDefined();
  expect(f.incident()).toMatchObject({ status: 'resolved', human_needed: true, attempts: 1 });
  expect(f.recordResolved).toHaveBeenCalledTimes(1);
  expect(f.recordResolved).toHaveBeenCalledWith(f.incident(), answer(problem), { action: problem.action, action_params: problem.params });
});

it('asks the investigation to draft a fix title and symptom sentence without evidence filenames', async () => {
  vi.useFakeTimers();
  const f = setup(problems[0]);
  await vi.advanceTimersByTimeAsync(6_000);
  await until(() => !!f.find('approval.requested'));
  const args = JSON.parse(readFileSync(join(f.ops, 'test-invocations.jsonl'), 'utf8').trim()) as string[];
  const prompt = args.at(-1);
  expect(prompt).toContain('runbook_title as a short verb phrase');
  expect(prompt).toContain('Restore the last working payment settings');
  expect(prompt).toContain('runbook_when as one sentence');
  expect(prompt).toContain('Checkout fails right after a payment setting was changed.');
  expect(prompt).toContain('Keep evidence filenames out of both fields.');
});

it.each([
  {
    problem: problems[0],
    draft: { runbook_title: 'No recorded runbook', runbook_when: 'See /ops/incidents/demo/evidence/RELEASE_DIFF.PATCH.' },
    title: 'Restore the last working shop version',
    when: 'The shop stops working after an update.',
  },
  {
    problem: problems[1],
    draft: { runbook_title: '\t \n', runbook_when: 'See evidence\\CONFIG_DIFF.TXT.' },
    title: 'Restore the last working shop settings',
    when: 'The shop stops working after a settings change.',
  },
  {
    problem: problems[2],
    draft: { runbook_title: 'Check RESOURCES.JSON', runbook_when: '  \t' },
    title: 'Clear temporary files to free up space',
    when: 'The shop cannot save orders because storage is full.',
  },
  {
    problem: problems[3],
    draft: { runbook_title: ' no runbook ', runbook_when: 'See dependencies.json.' },
    title: 'Switch on pay at pickup',
    when: 'Checkout fails when the payment company does not respond.',
  },
  {
    problem: problems[0],
    draft: { runbook_title: 'Restore checkout without a promo code', runbook_when: 'No matching runbook' },
    title: 'Restore checkout without a promo code',
    when: 'The shop stops working after an update.',
  },
  {
    problem: problems[1],
    draft: { runbook_title: 'Check changes.json', runbook_when: 'Checkout fails right after a payment setting was changed.' },
    title: 'Restore the last working shop settings',
    when: 'Checkout fails right after a payment setting was changed.',
  },
])('saves useful runbook copy for $problem.action from "$draft.runbook_title"', async ({ problem, draft, title, when }) => {
  vi.useFakeTimers();
  const investigation = { ...answer(problem), ...draft };
  const f = setup(problem, [{ answer: investigation }]);
  await vi.advanceTimersByTimeAsync(6_000);
  await until(() => !!f.find('approval.requested'));
  expect((await f.decide('approve')).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(TIMINGS.prod.verify_hold_ms + 4_000);

  const books = f.runtime.state.snapshot().runbooks;
  expect(books).toEqual([expect.objectContaining({ action: problem.action, title, when })]);
  const skill = readFileSync(join(f.ops, '.agents', 'skills', books[0].id, 'SKILL.md'), 'utf8');
  expect(skill).toContain(`# ${title}\n`);
  expect(skill).toContain(when);
  expect(f.recordResolved).toHaveBeenCalledExactlyOnceWith(
    f.incident(),
    { ...investigation, runbook_title: title, runbook_when: when },
    { action: problem.action, action_params: problem.params },
  );
});

it.each([problems[0], problems[1], { ...problems[3], params: { flag: 'pay_at_pickup', value: false } }])(
  'escalates conflicting $action advice for an unavailable payment company before proposing any repair', async bad => {
    vi.useFakeTimers();
    const f = setup(problems[3], [{ answer: { ...answer(problems[3]), recommended_action: bad.action, action_params: bad.params } }]);
    await vi.advanceTimersByTimeAsync(6_000);
    await until(() => !!f.find('incident.escalated'));
    expect(f.find('approval.requested')).toBeUndefined();
    expect(f.events.some(e => e.type === 'incident.step' && e.payload.action === bad.action)).toBe(false);
    expect(f.writes).toEqual([]);
  },
);

it('forwards live progress before the answer, then persists each cause, its evidence and the proposal as timeline steps', async () => {
  vi.useFakeTimers();
  const f = setup(problems[0], [{ answer: answer(problems[0]), wait: true }]);
  await vi.advanceTimersByTimeAsync(6_000);
  try {
    await until(() => !!f.find('investigator.progress'));
    expect(f.find('investigator.progress')?.payload).toMatchObject({ incident_id: f.incident().id, attempt: 1, detail: 'Checking the shop data.' });
    expect(f.find('approval.requested')).toBeUndefined();
  } finally {
    writeFileSync(join(f.ops, 'test-release-1'), '');
  }
  await until(() => !!f.find('approval.requested'));
  const steps = f.events.filter(e => e.type === 'incident.step').map(e => e.payload);
  for (const c of causes) {
    expect(steps).toContainEqual(expect.objectContaining({ cause: c.cause, likelihood: c.likelihood, detail: expect.stringContaining(c.cause) }));
    for (const evidence of c.evidence) {
      expect(steps).toContainEqual(expect.objectContaining({ cause: c.cause, evidence, detail: expect.stringContaining(evidence) }));
    }
  }
  expect(steps).toContainEqual(expect.objectContaining({ action: problems[0].action, action_params: problems[0].params, detail: expect.any(String) }));
  const details = steps.flatMap(s => typeof s.detail === 'string' ? [s.detail] : []);
  expect(f.incident().steps.map(s => s.detail).filter(Boolean)).toEqual(details);
  expect(await f.decide('deny')).toMatchObject({ status: 200 });
  expect(f.writes).toEqual([]);
  expect(f.incident().status).toBe('escalated');
  expect(f.recordResolved).not.toHaveBeenCalled();
});

it('reaches a proposal under 45 seconds in at least four of five fresh watcher runs', async () => {
  const runs = [problems[0], ...problems].map(problem => ({ start: Date.now(), f: setup(problem), problem }));
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline && runs.some(({ f }) => !f.find('approval.requested') && !f.find('incident.escalated'))) {
    await sleep(20);
  }
  const timely = runs.filter(({ f, start, problem }) => {
    const proposal = f.find('approval.requested');
    return proposal?.payload.action === problem.action && Date.parse(proposal.t) - start < 45_000;
  });
  expect(timely.length).toBeGreaterThanOrEqual(4);
}, 50_000);

it('escalates a failed C1 investigation with B4 owner copy and no shop writes', async () => {
  vi.useFakeTimers();
  const f = setup(problems[1], [{ raw: 'invalid' }, { raw: 'invalid again' }]);
  await vi.advanceTimersByTimeAsync(6_000);
  await until(() => f.events.some(e => e.type === 'owner.message' && e.payload.key === 'escalate'));
  expect(f.incident()).toMatchObject({ status: 'escalated', attempts: 0, human_needed: true });
  expect(f.find('incident.escalated')?.payload.reason).toMatch(/invalid/i);
  expect(f.events.find(e => e.payload.key === 'escalate')?.payload.message).toEqual(OWNER_COPY.escalate);
  expect(f.find('approval.requested')).toBeUndefined();
  expect(f.writes).toEqual([]);
  expect(f.recordResolved).not.toHaveBeenCalled();
});

it('never supplies an M1 settings proposal while Codex is reading the saved settings evidence', async () => {
  vi.useFakeTimers();
  const f = setup(problems[1], [{ answer: answer(problems[1]), wait: true }]);
  await vi.advanceTimersByTimeAsync(6_000);
  try {
    await until(() => !!f.find('investigator.progress') || !!f.find('approval.requested'));
    expect(f.find('approval.requested')).toBeUndefined();
    const args = JSON.parse(readFileSync(join(f.ops, 'test-invocations.jsonl'), 'utf8').trim());
    expect(args.at(-1)).toContain('previous_version');
    expect(args.at(-1)).toContain(f.incident().id);
    expect(f.writes).toEqual([]);
  } finally {
    writeFileSync(join(f.ops, 'test-release-1'), '');
  }
  await until(() => !!f.find('approval.requested'));
});

it('escalates a valid recommendation if the current platform precheck refuses its parameters', async () => {
  vi.useFakeTimers();
  const stale = { ...answer(problems[0]), action_params: { to_release: 100 } };
  const f = setup(problems[0], [{ answer: stale }]);
  await vi.advanceTimersByTimeAsync(6_000);
  await until(() => !!f.find('incident.escalated'));
  expect(f.find('approval.requested')).toBeUndefined();
  expect(f.writes).toEqual([]);
  expect(f.runtime.state.snapshot().audit).toContainEqual(expect.objectContaining({ type: 'proposal', ok: false }));
});

it('shows whole seconds with a minimum of one in all fixed and auto_fixed translations while preserving repair time', async () => {
  const { formatOwnerMessage } = await import('../../core/owner/messages.ts');
  const f = setup(problems[0]);
  f.runtime.state.openIncident('staging');
  const incident = f.runtime.state.snapshot().incidents.find(i => i.env === 'staging')!;
  f.runtime.state.transition(incident.id, 'acting');
  f.runtime.state.transition(incident.id, 'verifying');
  f.runtime.state.transition(incident.id, 'resolved', { time_to_repair_s: 4.024 });
  const exact = f.runtime.state.getIncident(incident.id)!.time_to_repair_s!;
  for (const key of ['fixed', 'auto_fixed'] as const) {
    for (const [seconds, displayed] of [[exact, '4'], [0.1, '1'], [2.9, '3']] as const) {
      const copy = formatOwnerMessage(key, { seconds, orders: 7 });
      for (const lang of ['en', 'ms', 'zh'] as const) {
        expect(copy[lang]).toBe(OWNER_COPY[key][lang].replace('{seconds}', displayed).replace('{orders}', '7'));
      }
    }
  }
  expect(exact).toBe(4.024);
});

it('requires a guard verification for the proposed action before recording a resolved repair', async () => {
  vi.useFakeTimers();
  const f = setup(problems[2]);
  await vi.advanceTimersByTimeAsync(6_000);
  await until(() => !!f.find('approval.requested'));
  const { id } = f.incident();
  f.runtime.state.transition(id, 'acting');
  f.runtime.state.transition(id, 'verifying');
  f.runtime.state.transition(id, 'resolved', { time_to_repair_s: 2 });
  await vi.advanceTimersByTimeAsync(0);
  expect(f.find('verify.passed')).toBeUndefined();
  expect(f.recordResolved).not.toHaveBeenCalled();
});

async function resolveFirstRelease(startDrillsForRunbook?: StartDrills) {
  vi.useFakeTimers();
  const first = problems[0];
  const f = setup(first, [{ answer: answer(first) }, { answer: answer(first) }], startDrillsForRunbook);
  await vi.advanceTimersByTimeAsync(6_000);
  await until(() => !!f.find('approval.requested'));
  expect((await f.decide('approve')).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(TIMINGS.prod.verify_hold_ms + 4_000);
  expect(f.incident().status).toBe('resolved');
  return f;
}

it('creates one linked runbook within one second of the verified slow fix and counts exactly one real success', async () => {
  const f = await resolveFirstRelease();
  const books = f.runtime.state.snapshot().runbooks;
  expect(books).toHaveLength(1);
  expect(books[0]).toMatchObject({ level: 'ask', successes_in_a_row: 1, real_successes: 1, drills_passed: 0 });
  expect(f.incident().runbook_id).toBe(books[0].id);
  expect(Date.parse(f.find('runbook.created')!.t) - Date.parse(f.find('verify.passed')!.t)).toBeLessThan(1_000);
  expect(readFileSync(join(f.ops, 'test-invocations.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
});

it('promotes after two C4 drill results and verifies the next matching repair alone in under ten seconds', async () => {
  const startDrills = vi.fn<StartDrills>();
  const f = await resolveFirstRelease(startDrills);
  const [book] = f.runtime.state.snapshot().runbooks;
  expect(startDrills).toHaveBeenCalledExactlyOnceWith(book);
  expect(book).toMatchObject({ id: f.incident().runbook_id, successes_in_a_row: 1, real_successes: 1 });
  for (let drill = 0; drill < 2; drill++) recordLadderResult(f.runtime.state, f.runtime.events, book.id, 'drill', true);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.events.filter(e => e.payload.key === 'promoted')).toHaveLength(1);
  f.repeatRelease();
  await vi.advanceTimersByTimeAsync(6_000 + TIMINGS.prod.verify_hold_ms + 4_000);
  const { incidents, runbooks } = f.runtime.state.snapshot();
  expect(incidents[1]).toMatchObject({ path: 'fast', runbook_id: book.id, attempts: 1, status: 'resolved', human_needed: false });
  expect(incidents[1].time_to_repair_s).toBeGreaterThanOrEqual(0);
  expect(incidents[1].time_to_repair_s).toBeLessThan(10);
  expect(runbooks).toHaveLength(1);
  expect(startDrills).toHaveBeenCalledTimes(1);
  expect(runbooks[0]).toMatchObject({ level: 'auto', successes_in_a_row: 4, real_successes: 2, drills_passed: 2 });
  expect(f.events.filter(e => e.type === 'runbook.created')).toHaveLength(1);
  expect(f.events.filter(e => e.type === 'approval.requested')).toHaveLength(1);
  expect(f.events.filter(e => e.payload.key === 'auto_fixed')).toHaveLength(1);
  expect(f.writes).toEqual(Array.from({ length: 2 }, () => ({ path: platformPath('rollback', 'prod'), params: { to_release: 4 } })));
  expect(readFileSync(join(f.ops, 'test-invocations.jsonl'), 'utf8').trim().split('\n')).toHaveLength(1);
});

function seedRelease(f: ReturnType<typeof setup>, edits: Partial<Runbook> = {}) {
  const book: Runbook = {
    id: 'runbook-checkout', title: 'Restore checkout', when: 'A deployment broke checkout',
    signature: { change_correlation: 'release', dependency_down: [], resource_flags: [] }, confirm: ['release'],
    action: 'rollback_release', action_params_rule: { to_release: 'previous_release' }, recreate: { release: 5 },
    owner_message: recorded.owner_message, level: 'auto', cap: 'auto', successes_in_a_row: 3,
    real_successes: 1, drills_passed: 2, ...edits,
  };
  f.runtime.state.saveRunbook(book);
  return book;
}

it('uses the effective ask ceiling on a known repair and waits for approval without investigation', async () => {
  vi.useFakeTimers();
  const f = setup(problems[0]);
  const book = seedRelease(f, { cap: 'ask' });
  await vi.advanceTimersByTimeAsync(6_000);
  expect(f.incident()).toMatchObject({ runbook_id: book.id, path: 'fast', status: 'awaiting_approval' });
  expect(f.find('approval.requested')?.payload.level).toBe('ask');
  expect(f.writes).toEqual([]);
  expect(f.find('investigator.progress')).toBeUndefined();
});

it('records a shadow proposal and alerts the owner without approval or shop writes', async () => {
  vi.useFakeTimers();
  const f = setup(problems[0]);
  const book = seedRelease(f, { level: 'shadow' });
  await vi.advanceTimersByTimeAsync(6_000);
  expect(f.incident()).toMatchObject({ runbook_id: book.id, path: 'fast', status: 'escalated', attempts: 0 });
  expect(f.events).toContainEqual(expect.objectContaining({ type: 'incident.step', payload: expect.objectContaining({ action: book.action, level: 'shadow' }) }));
  expect(f.events.some(e => e.payload.key === 'escalate')).toBe(true);
  expect(f.find('approval.requested')).toBeUndefined();
  expect(f.writes).toEqual([]);
});

it('invokes the slow path if the known runbook fails a confirmation check', async () => {
  vi.useFakeTimers();
  const f = setup(problems[0]);
  seedRelease(f, { confirm: ['release', 'disk_full'] });
  await vi.advanceTimersByTimeAsync(6_000);
  await until(() => !!f.find('approval.requested'));
  expect(f.incident()).toMatchObject({ runbook_id: null, path: 'slow', status: 'awaiting_approval' });
  expect(f.find('investigator.progress')).toBeDefined();
  expect(f.writes).toEqual([]);
});

it('records a failed known verification once and investigates the next cause', async () => {
  vi.useFakeTimers();
  const f = setup(problems[0]);
  const book = seedRelease(f);
  f.blockCheckout();
  await vi.advanceTimersByTimeAsync(6_000 + TIMINGS.prod.verify_timeout_ms);
  expect(f.find('verify.failed')).toBeDefined();
  await until(() => !!f.find('investigator.progress'));
  expect(f.events.filter(e => e.type === 'ladder.changed').map(e => e.payload)).toEqual([
    expect.objectContaining({ runbook_id: book.id, from: 'auto', to: 'ask', reason: 'failure', real_successes: 0 }),
  ]);
  expect(f.writes).toEqual([4, 5].map(to_release => ({ path: platformPath('rollback', 'prod'), params: { to_release } })));
  await until(() => !!f.find('incident.escalated'));
});

it('links owner undo of the first learned repair to exactly one C4 demotion', async () => {
  const f = await resolveFirstRelease();
  const path = JAGA_PATHS.undo.replace(':incident_id', f.incident().id);
  expect((await f.runtime.respond('POST', path)).ok).toBe(true);
  expect((await f.runtime.respond('POST', path)).ok).toBe(false);
  const [book] = f.runtime.state.snapshot().runbooks;
  expect(book).toMatchObject({ level: 'shadow', real_successes: 0, successes_in_a_row: 0 });
  expect(f.events.filter(e => e.type === 'ladder.changed').map(e => e.payload)).toEqual([
    expect.objectContaining({ runbook_id: book.id, from: 'ask', to: 'shadow', reason: 'undo' }),
  ]);
});

it('blocks an approved repair when its linked runbook was demoted to shadow while waiting', async () => {
  vi.useFakeTimers();
  const f = setup(problems[0]);
  const book = seedRelease(f, { level: 'ask' });
  await vi.advanceTimersByTimeAsync(6_000);
  expect(f.incident().status).toBe('awaiting_approval');
  recordLadderResult(f.runtime.state, f.runtime.events, book.id, 'real', false);
  await f.decide('approve');
  await vi.advanceTimersByTimeAsync(0);
  expect(f.writes).toEqual([]);
  expect(f.incident()).toMatchObject({ status: 'escalated', attempts: 0 });
  expect(f.events.some(e => e.payload.key === 'escalate')).toBe(true);
  expect(f.runtime.state.snapshot().audit).toContainEqual(expect.objectContaining({ type: 'action', ok: false }));
});

it('blocks an automatic write when the final platform readiness read races with a demotion', async () => {
  vi.useFakeTimers();
  const f = setup(problems[0]);
  const book = seedRelease(f);
  let demoted = false;
  f.whenReadingReleases(() => {
    if (!demoted && f.runtime.state.snapshot().audit.some(e => e.type === 'proposal' && e.ok && e.level === 'auto')) {
      demoted = true;
      recordLadderResult(f.runtime.state, f.runtime.events, book.id, 'undo', false);
    }
  });
  await vi.advanceTimersByTimeAsync(6_000);
  expect(demoted).toBe(true);
  expect(f.writes).toEqual([]);
  expect(f.incident()).toMatchObject({ status: 'escalated', attempts: 0 });
  expect(f.events.some(e => e.payload.key === 'escalate')).toBe(true);
});

it('blocks an automatic write when an action.started subscriber demotes its runbook', async () => {
  vi.useFakeTimers();
  const f = setup(problems[0]);
  const book = seedRelease(f);
  cleanups.push(f.runtime.subscribe(({ type }) => {
    if (type === 'action.started') recordLadderResult(f.runtime.state, f.runtime.events, book.id, 'undo', false);
  }));
  await vi.advanceTimersByTimeAsync(6_000);
  expect(f.writes).toEqual([]);
  expect(f.incident().status).toBe('escalated');
  expect(f.find('action.finished')?.payload.ok).toBe(false);
});

it('keeps a verified repair resolved when drill startup rejects', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const startDrills = vi.fn<StartDrills>().mockRejectedValue(new Error('Staging unavailable'));
    const f = await resolveFirstRelease(startDrills);
    expect(startDrills).toHaveBeenCalledTimes(1);
    expect(f.incident().status).toBe('resolved');
    expect(report).toHaveBeenCalled();
    expect(f.find('drill.finished')).toBeUndefined();
  } finally {
    report.mockRestore();
  }
});
