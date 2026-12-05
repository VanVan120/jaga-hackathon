import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { platformPath, type Incident, type LiveEvent } from '../../../../shared/src/contracts.ts';
import { createEvents } from '../api/events.ts';
import { createAuditLog } from '../audit/index.ts';
import { createStateStore } from '../incidents/state.ts';
import { createGuard } from './index.ts';

const epoch = Date.parse('2026-12-05T03:00:00Z');
let directory: string;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch);
  directory = mkdtempSync(join(tmpdir(), 'jaga-catalog-'));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

function fixture(signature: Incident['signature'] = null) {
  const platform = {
    release: 8, version: 8, pickup: false, healthy: true, disk: 20, payment: true, restarts: 0,
    changes: [
      { type: 'config', detail: { version: 8, previous_version: 6, key: 'LOG_LEVEL' } },
    ] as { type: string; detail: Record<string, unknown> }[],
  };
  const writes: { path: string; body: object; actor: string | null }[] = [];
  const reads: string[] = [];
  const path = (endpoint: Parameters<typeof platformPath>[0]) => platformPath(endpoint, 'prod');
  const transport: typeof fetch = async (input, options) => {
    const location = new URL(String(input)).pathname;
    if (options?.method === 'POST') {
      const body = JSON.parse(String(options.body ?? '{}'));
      writes.push({ path: location, body, actor: new Headers(options.headers).get('actor') });
      switch (location) {
        case path('rollback'): platform.release = body.to_release; break;
        case path('config_restore'): platform.version = body.version; break;
        case path('flags'): {
          const previous_version = platform.version;
          platform.pickup = body.value;
          platform.version++;
          platform.changes.push({ type: 'flag', detail: { previous_version, version: platform.version, key: body.flag } });
          break;
        }
        case path('restart'): platform.healthy = true; platform.restarts++; break;
        case path('free_disk'): platform.disk = 20; break;
        default: throw new Error(`Unexpected write ${location}`);
      }
      return Response.json({});
    }
    reads.push(location);
    switch (location) {
      case path('releases'): return Response.json([5, 8].map((n) => ({ n, current: n === platform.release })));
      case path('config'): return Response.json({ version: platform.version, values: { pay_at_pickup: platform.pickup } });
      case path('changes'): return Response.json(platform.changes);
      case path('status'): return Response.json({ release: platform.release, healthy: platform.healthy, restarts: platform.restarts, pid: 123 });
      case path('resources'): return Response.json({ disk_used_pct: platform.disk });
      case path('dependencies'): return Response.json({
        payment_provider: { status: platform.payment ? 'up' : 'down' }, database: { status: 'up' },
      });
      default: throw new Error(`Unexpected read ${location}`);
    }
  };

  const events = createEvents();
  const timeline: LiveEvent[] = [];
  events.subscribe((event) => timeline.push(event));
  const audit = createAuditLog(directory);
  const state = createStateStore(directory, events.publish);
  const guard = createGuard(state, events, audit, transport, () => undefined);
  state.openIncident('prod');
  const { id } = state.snapshot().incidents[0];
  state.transition(id, 'investigating', { path: 'slow', signature });
  const incident = () => state.getIncident(id)!;

  function sample(journey: string, ok: boolean) {
    events.publish({
      type: 'journey.sample', t: new Date().toISOString(), payload: { env: 'prod', journey, ok, duration_ms: 0 },
    });
  }

  function checks(menu: boolean, checkout = menu) {
    sample('menu', menu);
    sample('cart', menu);
    sample('checkout', checkout);
  }

  async function round(menu: boolean, checkout = menu, interval = 2_000) {
    await vi.advanceTimersByTimeAsync(interval);
    checks(menu, checkout);
    await vi.advanceTimersByTimeAsync(0);
  }

  async function approve(approval: string | undefined) {
    expect(approval).toEqual(expect.any(String));
    expect(guard.decide(approval!, 'approve')).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
  }

  return { platform, guard, writes, reads, timeline, audit, incident, state, sample, round, propose: guard.propose, approve };
}

it('bounds two independent failures to two distinct repairs, undoes both, and refuses a third in the guard', async () => {
  const f = fixture();
  const attempts = [
    { action: 'rollback_release', params: { to_release: 5 }, field: 'release', value: 5 },
    { action: 'restore_config', params: { version: 6 }, field: 'version', value: 6 },
  ] as const;
  for (const [index, { action, params, field, value }] of attempts.entries()) {
    const approval = await f.propose(f.incident(), action, params);
    await f.approve(approval);
    expect(f.incident()).toMatchObject({ status: 'verifying', path: 'slow', attempts: index + 1 });
    expect(f.platform[field]).toBe(value);

    // The menu and checkout have independent failures. Each repair clears only one.
    for (let tick = 0; tick < 22; tick++) {
      const menu = f.platform.release === 5;
      await f.round(menu, menu && f.platform.version === 6);
    }
    await vi.advanceTimersByTimeAsync(999);
    expect(f.incident().status).toBe('verifying');
    expect(f.platform[field]).toBe(value);
    await vi.advanceTimersByTimeAsync(1);
    expect(f.platform).toMatchObject({ release: 8, version: 8 });
    expect(f.incident().status).toBe(index === 0 ? 'investigating' : 'escalated');
  }

  const linesBefore = f.audit.tail();
  expect(await f.propose(f.incident(), 'restart_service', {})).toBeUndefined();
  expect(f.audit.tail().slice(linesBefore.length)).toEqual([expect.objectContaining({ type: 'proposal', ok: false })]);
  expect(f.incident()).toMatchObject({ attempts: 2, status: 'escalated', human_needed: true });
  expect(f.writes.map(({ path, body }) => [path, body])).toEqual([
    ['/platform/prod/rollback', { to_release: 5 }], ['/platform/prod/rollback', { to_release: 8 }],
    ['/platform/prod/config/restore', { version: 6 }], ['/platform/prod/config/restore', { version: 8 }],
  ]);
  expect(f.timeline.filter(({ type }) => type === 'verify.failed')).toHaveLength(2);
  expect(f.timeline.filter(({ type }) => type === 'incident.escalated')).toHaveLength(1);
});

it('refuses an investigating incident with two attempts before it can request approval or write', async () => {
  const f = fixture();
  const { id } = f.incident();
  f.state.transition(id, 'acting', { attempts: 2 });
  f.state.transition(id, 'investigating');
  expect(await f.propose(f.incident(), 'restore_config', { version: 6 })).toBeUndefined();
  expect(f.audit.tail()).toEqual([expect.objectContaining({
    type: 'proposal', ok: false, reason: 'The repair attempt limit was reached.',
  })]);
  expect(f.timeline.filter(({ type }) => type === 'approval.requested')).toEqual([]);
  expect(f.reads).toEqual([]);
  expect(f.writes).toEqual([]);
});

it('restarts the 15-second hold on a failed sample even when the rest of that journey check is missing', async () => {
  const f = fixture();
  await f.approve(await f.propose(f.incident(), 'restore_config', { version: 6 }));
  for (let time = 2_000; time <= 10_000; time += 2_000) await f.round(true);

  await vi.advanceTimersByTimeAsync(2_000);
  f.sample('menu', false);
  for (let time = 14_000; time <= 28_000; time += 2_000) await f.round(true);
  expect(f.incident().status).toBe('verifying');
  expect(f.timeline.filter(({ type }) => type.startsWith('verify.'))).toEqual([]);
  await f.round(true);
  expect(f.incident()).toMatchObject({ status: 'resolved', time_to_repair_s: 14 });
});

it('starts a fresh 15-second hold after missing scheduled checks and allows normal scheduler drift', async () => {
  const f = fixture();
  await f.approve(await f.propose(f.incident(), 'restore_config', { version: 6 }));
  await f.round(true);
  await vi.advanceTimersByTimeAsync(14_000);
  await f.round(true);
  expect(f.incident().status).toBe('verifying');
  expect(f.timeline.filter(({ type }) => type === 'verify.passed')).toEqual([]);

  for (const interval of [2_150, 1_850, 2_200, 1_800, 2_100, 1_900, 2_000]) await f.round(true, true, interval);
  expect(f.incident().status).toBe('verifying');
  await f.round(true);
  expect(f.incident()).toMatchObject({ status: 'resolved', time_to_repair_s: 18 });
});

it('does not borrow passing menu and cart samples from an earlier journey check', async () => {
  const f = fixture();
  await f.approve(await f.propose(f.incident(), 'restore_config', { version: 6 }));
  for (let time = 2_000; time <= 16_000; time += 2_000) await f.round(true);

  await vi.advanceTimersByTimeAsync(2_000);
  f.sample('checkout', true);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.incident().status).toBe('verifying');
  expect(f.timeline.filter(({ type }) => type === 'verify.passed')).toEqual([]);
});

it('gives up at exactly 45 seconds when a failed check leaves too little time for another hold', async () => {
  const f = fixture();
  await f.approve(await f.propose(f.incident(), 'restore_config', { version: 6 }));
  for (let time = 2_000; time <= 26_000; time += 2_000) await f.round(true, false);
  for (let time = 28_000; time <= 40_000; time += 2_000) await f.round(true);
  await f.round(false);
  await f.round(true);
  await vi.advanceTimersByTimeAsync(999);
  expect(f.incident().status).toBe('verifying');
  expect(f.timeline.filter(({ type }) => type === 'verify.failed')).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.timeline.filter(({ type }) => type === 'verify.failed').map(({ t }) => Date.parse(t) - epoch)).toEqual([45_000]);
  expect(f.platform.version).toBe(8);
});

it('records exactly one refusal for an unknown action and leaves the shop alone', async () => {
  const f = fixture();
  expect(await f.propose(f.incident(), '__proto__', {})).toBeUndefined();
  expect(f.audit.tail()).toEqual([expect.objectContaining({
    incident_id: f.incident().id, type: 'proposal', ok: false, reason: 'Action is outside the catalog',
  })]);
  expect(f.timeline.some(({ type }) => type === 'approval.requested' || type === 'action.started')).toBe(false);
  expect(f.writes).toEqual([]);
});

it('waits at ask, acts without approval at auto, and only records the proposal at shadow', async () => {
  const f = fixture();
  expect(await f.propose(f.incident(), 'restore_config', { version: 6 }, 'shadow')).toBeUndefined();
  expect(f.audit.tail()).toEqual([expect.objectContaining({ type: 'proposal', action: 'restore_config', ok: true, level: 'shadow' })]);
  expect(f.incident()).toMatchObject({ status: 'investigating', attempts: 0 });
  expect(f.writes).toEqual([]);

  const approval = await f.propose(f.incident(), 'restore_config', { version: 6 });
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.incident()).toMatchObject({ status: 'awaiting_approval', attempts: 0 });
  expect(f.writes).toEqual([]);
  await f.approve(approval);
  expect(f.platform.version).toBe(6);
  expect(f.incident().attempts).toBe(1);
  await vi.advanceTimersByTimeAsync(45_000);

  await f.propose(f.incident(), 'rollback_release', { to_release: 5 }, 'auto');
  await vi.advanceTimersByTimeAsync(0);
  expect(f.platform.release).toBe(5);
  expect(f.incident()).toMatchObject({ status: 'verifying', attempts: 2 });
  expect(f.timeline.filter(({ type }) => type === 'approval.requested')).toHaveLength(1);
  expect(f.timeline.filter(({ type }) => type === 'approval.decided')).toHaveLength(1);
});

it('requires every journey to pass for 15 seconds before resolving a rollback', async () => {
  const f = fixture();
  await f.approve(await f.propose(f.incident(), 'rollback_release', { to_release: 5 }));
  for (let time = 2_000; time <= 16_000; time += 2_000) await f.round(true, false);
  for (let time = 18_000; time <= 32_000; time += 2_000) await f.round(true);
  expect(f.incident().status).toBe('verifying');
  expect(f.timeline.filter(({ type }) => type === 'verify.passed')).toEqual([]);
  await f.round(true);
  expect(f.incident()).toMatchObject({ status: 'resolved', time_to_repair_s: 18 });
  expect(f.timeline.filter(({ type }) => type === 'verify.passed')).toHaveLength(1);
});

it('restores the old flag after failed verification and returns to investigation for the next cause', async () => {
  const f = fixture();
  f.platform.payment = false;
  await f.approve(await f.propose(f.incident(), 'set_flag', { flag: 'pay_at_pickup', value: true }));
  expect(f.platform.pickup).toBe(true);
  await vi.advanceTimersByTimeAsync(45_000);
  expect(f.platform.pickup).toBe(false);
  expect(f.incident()).toMatchObject({ status: 'investigating', attempts: 1 });
  expect(await f.propose(f.incident(), 'restore_config', { version: 6 })).toEqual(expect.any(String));
});

it('appends exactly one line per proposal, approval, action, verification and undo', async () => {
  const f = fixture();
  f.platform.payment = false;
  const file = join(directory, 'audit.jsonl');
  const approval = await f.propose(f.incident(), 'set_flag', { flag: 'pay_at_pickup', value: true });
  expect(approval).toEqual(expect.any(String));
  const proposal = readFileSync(file, 'utf8');
  await f.approve(approval);
  expect(f.guard.decide(approval!, 'approve')).toBe(true);
  const action = readFileSync(file, 'utf8');
  await vi.advanceTimersByTimeAsync(45_000);
  const contents = readFileSync(file, 'utf8');
  expect(action.startsWith(proposal)).toBe(true);
  expect(contents.startsWith(action)).toBe(true);
  expect(contents.trim().split('\n').map((line) => JSON.parse(line).type)).toEqual([
    'proposal', 'approval', 'action', 'verification', 'undo',
  ]);
  expect(f.audit.tail().every(({ incident_id }) => incident_id === f.incident().id)).toBe(true);
});

it.each([
  { action: 'rollback_release', params: { to_release: 99 } },
  { action: 'rollback_release', params: { to_release: 8 } },
  { action: 'restart_service', params: {} },
  { action: 'free_disk_space', params: {} },
  { action: 'free_disk_space', params: { path: 'data/' } },
  { action: 'set_flag', params: { flag: 'PAYMENT_SECRET', value: true } },
  { action: 'set_flag', params: { flag: 'pay_at_pickup', value: 'true' } },
  { action: 'set_flag', params: { flag: 'pay_at_pickup', value: true } },
  { action: 'escalate_to_human', params: { command: 'anything' } },
])('refuses an unsafe $action proposal without touching the platform ($params)', async ({ action, params }) => {
  const f = fixture();
  expect(await f.propose(f.incident(), action, params)).toBeUndefined();
  expect(f.audit.tail()).toEqual([expect.objectContaining({ type: 'proposal', action, ok: false })]);
  expect(f.incident().attempts).toBe(0);
  expect(f.writes).toEqual([]);
});

it('rechecks rollback targets after approval and preserves a newer release', async () => {
  const f = fixture();
  const approval = await f.propose(f.incident(), 'rollback_release', { to_release: 5 });
  f.platform.release = 9;
  await f.approve(approval);
  expect(f.platform.release).toBe(9);
  expect(f.writes).toEqual([]);
  expect(f.incident()).toMatchObject({ status: 'escalated', attempts: 0 });
});

it.each([
  { key: 'DB_PATH', status: 'verifying', version: 6, attempts: 1 },
  { key: 'LOG_LEVEL', status: 'escalated', version: 8, attempts: 0 },
])('allows a settings repair for database evidence only when the recorded change explains it ($key)', async ({
  key, status, version, attempts,
}) => {
  const f = fixture({ change_correlation: 'config', resource_flags: [], dependency_down: ['database'] });
  f.platform.changes[0].detail.key = key;
  await f.approve(await f.propose(f.incident(), 'restore_config', { version: 6 }));
  expect(f.platform.version).toBe(version);
  expect(f.incident()).toMatchObject({ status, attempts });
});

it.each(['catalog', 'M1'] as const)('refuses a direct secret rotation through the %s proposal path', async (path) => {
  const f = fixture();
  f.platform.changes[0].detail.key = 'PAYMENT_SECRET';
  const approval = path === 'M1'
    ? await f.guard.proposePreviousConfig(f.incident(), () => 6).catch(() => undefined)
    : await f.propose(f.incident(), 'restore_config', { version: 6 });
  expect(approval).toBeUndefined();
  expect(f.timeline.filter(({ type }) => type === 'approval.requested')).toEqual([]);
  expect(f.audit.tail()).toEqual([expect.objectContaining({ type: 'proposal', action: 'restore_config', ok: false })]);
  expect(f.writes).toEqual([]);
});

it('refuses to cross an intervening secret rotation but restores a known non-secret descendant', async () => {
  const f = fixture();
  f.platform.changes.push({ type: 'config', detail: { version: 6, previous_version: 1, key: 'PAYMENT_SECRET' } });
  expect(await f.propose(f.incident(), 'restore_config', { version: 1 })).toBeUndefined();
  expect(f.timeline.filter(({ type }) => type === 'approval.requested')).toEqual([]);
  await f.approve(await f.propose(f.incident(), 'restore_config', { version: 6 }));
  expect(f.platform.version).toBe(6);
  expect(f.writes.map(({ body }) => body)).toEqual([{ version: 6 }]);
});

it.each([
  { description: 'unnamed restore record', detail: { version: 8, previous_version: 6 } },
  { description: 'missing predecessor', detail: { version: 8, key: 'LOG_LEVEL' } },
  { description: 'unknown setting name', detail: { version: 8, previous_version: 6, key: 'UNRECOGNIZED' } },
  { description: 'contradictory predecessor', detail: { version: 8, previous_version: 5, key: 'LOG_LEVEL' } },
])('fails closed when config history has a $description', async ({ detail, description }) => {
  const f = fixture();
  const change = { type: 'config', detail };
  if (description === 'contradictory predecessor') f.platform.changes.push(change);
  else f.platform.changes.splice(0, 1, change);
  expect(await f.propose(f.incident(), 'restore_config', { version: 6 })).toBeUndefined();
  expect(f.timeline.filter(({ type }) => type === 'approval.requested')).toEqual([]);
  expect(f.audit.tail()).toEqual([expect.objectContaining({ type: 'proposal', action: 'restore_config', ok: false })]);
  expect(f.writes).toEqual([]);
});

it('uses a shared ancestor of two recorded non-secret config versions', async () => {
  const f = fixture();
  f.platform.changes.push({ type: 'flag', detail: { version: 7, previous_version: 6, key: 'pay_at_pickup' } });
  await f.approve(await f.propose(f.incident(), 'restore_config', { version: 7 }));
  expect(f.platform.version).toBe(7);
  expect(f.writes.map(({ body }) => body)).toEqual([{ version: 7 }]);
});

it.each(['version', 'history'] as const)('rechecks config %s after approval before writing', async (changed) => {
  const f = fixture();
  const approval = await f.propose(f.incident(), 'restore_config', { version: 6 });
  if (changed === 'version') {
    f.platform.version = 9;
    f.platform.changes.push({ type: 'config', detail: { version: 9, previous_version: 8, key: 'PAYMENT_SECRET' } });
  } else {
    f.platform.changes.length = 0;
  }
  await f.approve(approval);
  expect(f.writes).toEqual([]);
  expect(f.incident()).toMatchObject({ status: 'escalated', attempts: 0 });
});

it.each(['version', 'history'] as const)('preserves changed config %s before compensating after verification fails', async (changed) => {
  const f = fixture();
  await f.approve(await f.propose(f.incident(), 'restore_config', { version: 6 }));
  expect(f.platform.version).toBe(6);
  if (changed === 'version') {
    f.platform.version = 9;
    f.platform.changes.push({ type: 'config', detail: { version: 9, previous_version: 6, key: 'PAYMENT_SECRET' } });
  } else {
    f.platform.changes.length = 0;
  }
  await vi.advanceTimersByTimeAsync(45_000);
  expect(f.writes.map(({ body }) => body)).toEqual([{ version: 6 }]);
  expect(f.incident()).toMatchObject({ status: 'escalated', attempts: 1 });
  expect(f.audit.tail().filter(({ type }) => type === 'undo')).toEqual([expect.objectContaining({ ok: false })]);
});

it('refuses owner undo when config history no longer connects both versions', async () => {
  const f = fixture();
  await f.approve(await f.propose(f.incident(), 'restore_config', { version: 6 }));
  for (let time = 2_000; time <= 18_000; time += 2_000) await f.round(true);
  expect(f.incident().status).toBe('resolved');
  f.platform.changes.length = 0;
  expect(await f.guard.undo(f.incident().id)).toBe(false);
  expect(f.platform.version).toBe(6);
  expect(f.writes.map(({ body }) => body)).toEqual([{ version: 6 }]);
});

it('uses the platform restart and safe disk cleanup with no compensating write on verification failure', async () => {
  const f = fixture();
  f.platform.healthy = false;
  await f.approve(await f.propose(f.incident(), 'restart_service', {}));
  await vi.advanceTimersByTimeAsync(45_000);
  expect(f.platform.restarts).toBe(1);
  expect(f.incident().status).toBe('investigating');

  f.platform.disk = 96;
  await f.approve(await f.propose(f.incident(), 'free_disk_space', {}));
  await vi.advanceTimersByTimeAsync(45_000);
  expect(f.platform.disk).toBe(20);
  expect(f.incident()).toMatchObject({ status: 'escalated', attempts: 2 });
  expect(f.writes).toEqual([
    { path: '/platform/prod/restart', body: {}, actor: 'jaga' },
    { path: '/platform/prod/free-disk', body: {}, actor: 'jaga' },
  ]);
});

it('uses the guarded flag write to undo a verified action once', async () => {
  const f = fixture();
  f.platform.payment = false;
  await f.approve(await f.propose(f.incident(), 'set_flag', { flag: 'pay_at_pickup', value: true }));
  for (let time = 2_000; time <= 18_000; time += 2_000) await f.round(true);
  expect(f.incident().status).toBe('resolved');
  expect(f.platform.pickup).toBe(true);
  expect(await f.guard.undo(f.incident().id)).toBe(true);
  expect(await f.guard.undo(f.incident().id)).toBe(false);
  expect(f.platform.pickup).toBe(false);
  expect(f.writes).toEqual([
    { path: '/platform/prod/flags', body: { flag: 'pay_at_pickup', value: true }, actor: 'jaga' },
    { path: '/platform/prod/flags', body: { flag: 'pay_at_pickup', value: false }, actor: 'jaga' },
  ]);
  expect(f.audit.tail().filter(({ type }) => type === 'undo')).toEqual([expect.objectContaining({ ok: true })]);
});

it('accepts escalation without a shop write or a repair attempt', async () => {
  const f = fixture();
  await f.propose(f.incident(), 'escalate_to_human', {});
  expect(f.incident()).toMatchObject({ status: 'escalated', human_needed: true, attempts: 0 });
  expect(f.timeline.filter(({ type }) => type === 'incident.escalated')).toHaveLength(1);
  expect(f.audit.tail()).toEqual([
    expect.objectContaining({ type: 'proposal', action: 'escalate_to_human', ok: true }),
    expect.objectContaining({ type: 'action', action: 'escalate_to_human', ok: true }),
  ]);
  expect(f.writes).toEqual([]);
});
