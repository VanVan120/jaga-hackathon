import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ACTION_NAMES, TIMINGS, TRUST_LEVELS, platformPath, type LiveEvent, type PlatformStatus } from '../../../../shared/src/contracts.ts';
import { createEvents } from '../api/events.ts';
import { createAuditLog } from '../audit/index.ts';
import { createStateStore } from '../incidents/state.ts';
import { createGuard } from './index.ts';
import { ACTION_REGISTRY, REGISTRY_VERSION, layerForAction } from './registry.ts';

it('keeps one versioned entry per documented action with its code name, kind, status and article', () => {
  const document = readFileSync(new URL('../../../../docs/action-registry.md', import.meta.url), 'utf8');
  const sections = [
    ['L1 Automatic: always', 'always_l1'],
    ['Repairs: start at L2, can earn L1', 'repair'],
    ['L2 Ask permission: always', 'always_l2'],
    ['L3 Restricted: never', 'restricted'],
  ] as const;
  const expected = sections.flatMap(([heading, kind]) => {
    const section = document.split(`## ${heading}\n`)[1].split('\n## ')[0];
    return section.split('\n').filter((row) => row.startsWith('| `') || row.startsWith('| No match |')).map((row) => {
      const columns = row.split('|').slice(1, -1).map((column) => column.trim());
      const id = columns[0] === 'No match' ? 'unclassified' : columns[0].split('`')[1];
      const nameInCode = columns.at(-1)!.split('`')[1] ?? null;
      return { id, nameInCode, kind, built: nameInCode !== null, article: columns.at(-2) };
    });
  });

  expect(REGISTRY_VERSION).toMatch(/\S/);
  expect(expected).toHaveLength(41);
  expect(ACTION_REGISTRY).toEqual(expected);
  expect(ACTION_REGISTRY.filter(({ kind }) => kind === 'repair').map(({ nameInCode }) => nameInCode).sort())
    .toEqual(ACTION_NAMES.filter((name) => name !== 'escalate_to_human').sort());
});

it.each(['repair.rollback', 'rollback_release'])('classifies existing repair %s by its current trust level', (name) => {
  expect(layerForAction(name)).toBe('L2');
  expect(layerForAction(name, 'shadow')).toBe('L2');
  expect(layerForAction(name, 'ask')).toBe('L2');
  expect(layerForAction(name, 'auto')).toBe('L1');
});

it.each(TRUST_LEVELS)('keeps fixed, restricted and unknown layers independent of trust at %s', (level) => {
  expect(layerForAction('observe.journeys', level)).toBe('L1');
  expect(layerForAction('checkJourneys', level)).toBe('L1');
  expect(layerForAction('change.deploy_patch', level)).toBe('L2');
  expect(layerForAction('forbidden.third_action', level)).toBe('L3');
  expect(layerForAction('unclassified', level)).toBe('L3');
  expect(layerForAction('__proto__', level)).toBe('L3');
  expect(layerForAction(' Repair.rollback ', level)).toBe('L3');
});

it('requires owner approval on a new registered repair and refuses a third live repair', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jaga-registry-'));
  vi.useFakeTimers();
  try {
    const events = createEvents();
    const audit = createAuditLog(directory);
    const state = createStateStore(directory, events.publish);
    const writes: string[] = [];
    const transport: typeof fetch = async (input, options) => {
      const path = new URL(String(input)).pathname;
      if (options?.method === 'GET' && path === platformPath('status', 'prod')) {
        return Response.json({ release: 1, pid: 12, uptime_s: 30, restarts: writes.length, healthy: false } satisfies PlatformStatus);
      }
      if (options?.method === 'POST' && path === platformPath('restart', 'prod')) {
        writes.push(path);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected platform request ${path}`);
    };
    const guard = createGuard(state, events, audit, transport, () => undefined);
    state.openIncident('prod');
    const { id } = state.snapshot().incidents[0];
    state.transition(id, 'investigating');
    const incident = () => state.getIncident(id)!;
    const action = ACTION_REGISTRY.find((entry) => entry.id === 'repair.restart')!.nameInCode!;

    for (const expectedWrites of [0, 1]) {
      const approval = await guard.propose(incident(), action, {});
      expect(approval).toEqual(expect.any(String));
      expect(incident().status).toBe('awaiting_approval');
      expect(writes).toHaveLength(expectedWrites);
      expect(guard.decide(approval!, 'approve')).toBe(true);
      await vi.advanceTimersByTimeAsync(TIMINGS.prod.verify_timeout_ms);
      expect(writes).toHaveLength(expectedWrites + 1);
    }

    expect(incident()).toMatchObject({ status: 'escalated', attempts: 2 });
    expect(await guard.propose(incident(), action, {}, 'auto')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(2);
    expect(audit.tail().at(-1)).toMatchObject({ type: 'proposal', ok: false });
  } finally {
    vi.useRealTimers();
    rmSync(directory, { recursive: true, force: true });
  }
});

const auditDirectories: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const directory of auditDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function auditFixture(transport: typeof fetch, pendingReset: () => Promise<Response> | undefined = () => undefined) {
  const directory = mkdtempSync(join(tmpdir(), 'jaga-registry-audit-'));
  auditDirectories.push(directory);
  const events = createEvents();
  const timeline: LiveEvent[] = [];
  events.subscribe((event) => timeline.push(event));
  const audit = createAuditLog(directory);
  const state = createStateStore(directory, events.publish);
  const guard = createGuard(state, events, audit, transport, pendingReset);
  state.openIncident('prod');
  const { id } = state.snapshot().incidents[0];
  state.transition(id, 'investigating');
  return { audit, events, guard, incident: () => state.getIncident(id)!, timeline };
}

it.each([
  ['unexpected customer reference synthetic-value', 'unclassified'],
  ['forbidden.unknown_entry', 'unclassified'],
  ['forbidden.customer_data', 'forbidden.customer_data'],
])('records and escalates refused action %s without contacting the platform', async (candidate, auditAction) => {
  const transport = vi.fn(async () => { throw new Error('Unexpected platform request'); });
  const { audit, guard, incident, timeline } = auditFixture(transport);
  expect(await guard.proposeWithResult(incident(), candidate, { user_input: 'synthetic-value' }, 'auto')).toBeUndefined();
  expect(transport).not.toHaveBeenCalled();
  expect(incident()).toMatchObject({ status: 'escalated', attempts: 0, human_needed: true });
  expect(timeline.filter(({ type }) => type === 'incident.escalated')).toHaveLength(1);
  expect(timeline.some(({ type }) => type === 'approval.requested' || type === 'action.started')).toBe(false);
  expect(audit.tail()).toEqual([expect.objectContaining({
    incident_id: incident().id, type: 'proposal', action: auditAction, ok: false,
    layer: 'L3', registry_version: REGISTRY_VERSION,
  })]);
  expect(JSON.stringify(audit.tail())).not.toContain('synthetic-value');
});

function rollbackFixture() {
  let release = 8;
  const writes: number[] = [];
  const transport: typeof fetch = async (input, options) => {
    const path = new URL(String(input)).pathname;
    if (options?.method === 'GET' && path === platformPath('releases', 'prod')) {
      return Response.json([5, 8].map((n) => ({ n, current: n === release, created_at: '2026-12-05T05:00:00Z',
        summary: 'Shop release', files_changed: [] })));
    }
    if (options?.method === 'GET' && path === platformPath('status', 'prod')) {
      return Response.json({ release, pid: 12, uptime_s: 30, restarts: writes.length, healthy: true } satisfies PlatformStatus);
    }
    if (options?.method === 'POST' && path === platformPath('rollback', 'prod')) {
      release = JSON.parse(String(options.body)).to_release;
      writes.push(release);
      return new Response(null, { status: 204 });
    }
    throw new Error('Unexpected platform request ' + path);
  };
  return { ...auditFixture(transport), writes };
}

it('records layers for shadow, precheck, approval, failed verification and undo at effective trust', async () => {
  vi.useFakeTimers();
  const { audit, guard, incident, timeline, writes } = rollbackFixture();
  const action = 'rollback_release';
  const params = { to_release: 5 };
  expect(await guard.proposeWithResult(incident(), action, params, 'shadow')).toBe('shadow');
  expect(await guard.proposeWithResult(incident(), action, { to_release: 99 }, 'auto')).toBeUndefined();
  const approval = await guard.proposeWithResult(incident(), action, params, 'ask');
  expect(approval).toEqual({ approvalId: expect.any(String) });
  expect(writes).toEqual([]);
  expect(timeline.find(({ type }) => type === 'approval.requested')?.payload).not.toHaveProperty('layer');
  expect(typeof approval === 'object' && guard.decide(approval.approvalId, 'approve')).toBe(true);
  await vi.advanceTimersByTimeAsync(TIMINGS.prod.verify_timeout_ms);
  expect(writes).toEqual([5, 8]);
  expect(await guard.proposeWithResult(incident(), action, params, 'auto')).toBe('auto');
  await vi.advanceTimersByTimeAsync(TIMINGS.prod.verify_timeout_ms);
  expect(writes).toEqual([5, 8, 5, 8]);
  expect(timeline.filter(({ type }) => type === 'approval.requested')).toHaveLength(1);
  expect(audit.tail().map(({ type, layer, registry_version }) => [type, layer, registry_version])).toEqual([
    ['proposal', 'L2', REGISTRY_VERSION],
    ['proposal', 'L1', REGISTRY_VERSION],
    ['proposal', 'L2', REGISTRY_VERSION],
    ['approval', 'L2', REGISTRY_VERSION],
    ['action', 'L2', REGISTRY_VERSION],
    ['verification', 'L2', REGISTRY_VERSION],
    ['undo', 'L2', REGISTRY_VERSION],
    ['proposal', 'L1', REGISTRY_VERSION],
    ['action', 'L1', REGISTRY_VERSION],
    ['verification', 'L1', REGISTRY_VERSION],
    ['undo', 'L1', REGISTRY_VERSION],
  ]);
  expect(audit.tail()[1]).toMatchObject({ ok: false, reason: 'Action precheck failed' });
});

it('records a denied repair as L2 without writing the shop', async () => {
  const { audit, guard, incident, writes } = rollbackFixture();
  const approval = await guard.propose(incident(), 'rollback_release', { to_release: 5 });
  expect(approval).toEqual(expect.any(String));
  expect(guard.decide(approval!, 'deny')).toBe(true);
  expect(writes).toEqual([]);
  expect(audit.tail().at(-1)).toMatchObject({ type: 'approval', decision: 'deny', layer: 'L2', registry_version: REGISTRY_VERSION });
  expect(incident().status).toBe('escalated');
});

it('preserves catalog-only escalation, recorded as L2 even when requested at auto', async () => {
  const transport = vi.fn(async () => { throw new Error('Unexpected platform request'); });
  const { audit, guard, incident } = auditFixture(transport);
  expect(await guard.proposeWithResult(incident(), 'escalate_to_human', {}, 'auto')).toBeUndefined();
  expect(transport).not.toHaveBeenCalled();
  expect(incident()).toMatchObject({ status: 'escalated', attempts: 0 });
  expect(audit.tail()).toEqual(['proposal', 'action'].map((type) => expect.objectContaining({
    type, action: 'escalate_to_human', level: 'ask', layer: 'L2', registry_version: REGISTRY_VERSION,
  })));
});

it('audits a forbidden proposal without interrupting an active valid repair', async () => {
  vi.useFakeTimers();
  const { audit, events, guard, incident, timeline, writes } = rollbackFixture();
  let blocked: Promise<unknown> | undefined;
  events.subscribe(({ type }) => {
    if (type === 'action.started') blocked = guard.proposeWithResult(incident(), 'forbidden.shell', {}, 'auto');
  });
  const approval = await guard.propose(incident(), 'rollback_release', { to_release: 5 });
  expect(approval).toEqual(expect.any(String));
  expect(guard.decide(approval!, 'approve')).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(blocked).toBeInstanceOf(Promise);
  expect(await blocked).toBeUndefined();
  expect(writes).toEqual([5]);
  expect(incident()).toMatchObject({ status: 'verifying', attempts: 1 });

  for (let elapsed = 0; elapsed <= 16_000; elapsed += 2_000) {
    if (elapsed) await vi.advanceTimersByTimeAsync(2_000);
    for (const journey of ['menu', 'cart', 'checkout']) {
      events.publish({ type: 'journey.sample', t: new Date().toISOString(),
        payload: { env: 'prod', journey, ok: true, duration_ms: 0 } });
    }
  }
  await vi.advanceTimersByTimeAsync(0);
  expect(incident()).toMatchObject({ status: 'resolved', attempts: 1 });
  expect(writes).toEqual([5]);
  expect(timeline.filter(({ type }) => type === 'incident.escalated')).toEqual([]);
  expect(audit.tail().filter(({ action }) => action === 'forbidden.shell')).toEqual([expect.objectContaining({
    type: 'proposal', ok: false, layer: 'L3', registry_version: REGISTRY_VERSION,
  })]);
});

it('audits a forbidden proposal without cancelling an unrelated owner approval', async () => {
  const { audit, guard, incident, timeline, writes } = rollbackFixture();
  const approval = await guard.propose(incident(), 'rollback_release', { to_release: 5 });
  expect(approval).toEqual(expect.any(String));
  expect(await guard.proposeWithResult(incident(), 'forbidden.shell', {}, 'auto')).toBeUndefined();
  expect(incident()).toMatchObject({ status: 'awaiting_approval', attempts: 0 });
  expect(timeline.filter(({ type }) => type === 'incident.escalated')).toEqual([]);
  expect(audit.tail().at(-1)).toMatchObject({
    type: 'proposal', action: 'forbidden.shell', ok: false, layer: 'L3', registry_version: REGISTRY_VERSION,
  });
  expect(guard.decide(approval!, 'deny')).toBe(true);
  expect(writes).toEqual([]);
});

it('audits a forbidden proposal while the valid action precheck is pending', async () => {
  const held = Promise.withResolvers<Response>();
  const transport = vi.fn(async (_url: unknown, _options?: RequestInit) => held.promise);
  const { audit, guard, incident } = auditFixture(transport);
  const approval = guard.propose(incident(), 'restart_service', {});
  expect(transport).toHaveBeenCalledTimes(1);

  expect(await guard.proposeWithResult(incident(), 'forbidden.shell', {}, 'auto')).toBeUndefined();
  expect(incident()).toMatchObject({ status: 'investigating', attempts: 0 });
  expect(transport).toHaveBeenCalledTimes(1);
  expect(audit.tail().at(-1)).toMatchObject({
    type: 'proposal', action: 'forbidden.shell', ok: false, layer: 'L3', registry_version: REGISTRY_VERSION,
  });

  held.resolve(Response.json({ release: 1, pid: 12, uptime_s: 30, restarts: 0, healthy: false } satisfies PlatformStatus));
  expect(await approval).toEqual(expect.any(String));
  expect(incident().status).toBe('awaiting_approval');
});

it('audits a forbidden proposal without changing incident state during reset', async () => {
  const transport = vi.fn(async () => { throw new Error('Unexpected platform request'); });
  const reset = Promise.resolve(new Response(null, { status: 503 }));
  const { audit, guard, incident } = auditFixture(transport, () => reset);
  expect(await guard.proposeWithResult(incident(), 'forbidden.shell', {}, 'auto')).toBeUndefined();
  expect(transport).not.toHaveBeenCalled();
  expect(incident()).toMatchObject({ status: 'investigating', attempts: 0 });
  expect(audit.tail().at(-1)).toMatchObject({
    type: 'proposal', action: 'forbidden.shell', ok: false, layer: 'L3', registry_version: REGISTRY_VERSION,
  });
});
