import { Readable, Writable } from 'node:stream';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  HOST, JAGA_PATHS, PLATFORM_PATHS, PORTS, SHOP_PATHS, TIMINGS, platformPath,
  type Environment, type LiveEvent, type PlatformChange, type Runbook,
} from '../../../../shared/src/contracts.ts';
import { requestApproval } from '../../brain/slow-path/approval.ts';
import { createJagaServer } from '../api/server.ts';
import { createJagaRuntime } from '../api/runtime.ts';
import { attachEvidenceCollector } from '../evidence/index.ts';
import { REGISTRY_VERSION } from './registry.ts';

const epoch = Date.parse('2026-12-05T03:00:00Z');
let opsDirectory: string;
const cleanup: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch);
  opsDirectory = mkdtempSync(join(tmpdir(), 'jaga-b3-'));
});

afterEach(() => {
  cleanup.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
  rmSync(opsDirectory, { recursive: true, force: true });
});

function fixture(wrap?: (transport: typeof fetch) => typeof fetch) {
  const writes: { env: Environment; version: number }[] = [];
  const version = { prod: 8, staging: 8 };
  const checkoutDown = { prod: true, staging: true };
  const checkoutBlocked = { prod: false, staging: false };
  const history: PlatformChange[] = [
    { t: new Date(epoch - 2_000).toISOString(), type: 'config', actor: 'developer',
      detail: { version: 6, previous_version: 1, key: 'LOG_LEVEL' } },
    { t: new Date(epoch - 1_000).toISOString(), type: 'config', actor: 'developer',
      detail: { version: 8, previous_version: 6, key: 'PAYMENT_URL' } },
  ];
  const transport: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    expect(url.hostname).toBe(HOST);
    const env = url.port === String(PORTS.shop.staging) || url.pathname.startsWith('/platform/staging/') ? 'staging' : 'prod';
    if (url.port === String(PORTS.world)) {
      if (url.pathname === platformPath('config_restore', env)) {
        expect(options?.method).toBe('POST');
        const { version: restored } = JSON.parse(String(options?.body));
        writes.push({ env, version: restored });
        const previous = version[env];
        version[env] = restored;
        history.push({ t: new Date().toISOString(), type: 'config', actor: 'jaga',
          detail: { version: restored, previous_version: previous } });
        return Response.json({ version: restored });
      }
      expect(options?.method).toBe('GET');
      switch (url.pathname) {
        case platformPath('changes', env):
          return Response.json(history);
        case platformPath('config', env):
          return Response.json({ version: version[env], values: {} });
        case platformPath('logs', env):
          return Response.json([]);
        case platformPath('resources', env):
          return Response.json({ disk_used_pct: 0 });
        case platformPath('dependencies', env):
          return Response.json({ payment_provider: { status: 'up', p95_ms: 0 }, database: { status: 'up', p95_ms: 0 } });
      }
    }
    switch (url.pathname) {
      case SHOP_PATHS.menu:
        return Response.json([{ id: 'rice', name: 'Rice', price: 5 }]);
      case SHOP_PATHS.cart:
        return Response.json({ cart_id: 'test-cart' });
      case SHOP_PATHS.checkout:
        return checkoutBlocked[env] || (checkoutDown[env] && version[env] === 8)
          ? new Response(null, { status: 503 })
          : Response.json({ order_id: 'test-order', payment: 'card' });
      default:
        throw new Error(`Unexpected request ${url.pathname}`);
    }
  };
  const runtime = createJagaRuntime(opsDirectory, wrap?.(transport) ?? transport, { command: false });
  const events: LiveEvent[] = [];
  cleanup.push(runtime.subscribe((event) => events.push(event)), runtime.startWatching());
  return { runtime, events, writes, version, checkoutDown, checkoutBlocked, history, transport };
}

function approvalPath(id: string) {
  return JAGA_PATHS.approval.replace(':id', id);
}

function decide(runtime: ReturnType<typeof createJagaRuntime>, approvalId: string, decision = 'approve') {
  return runtime.respond('POST', approvalPath(approvalId), async () => ({ decision }));
}

function open(f: ReturnType<typeof fixture>, env: Environment) {
  f.runtime.state.openIncident(env);
  const incident = f.runtime.state.snapshot().incidents.find((entry) => entry.env === env)!;
  f.runtime.state.transition(incident.id, 'investigating');
  return f.runtime.state.getIncident(incident.id)!;
}

it.each([
  { env: 'staging', status: 'resolved', attempts: 1, writes: [{ env: 'staging', version: 6 }] },
  { env: 'prod', status: 'escalated', attempts: 0, writes: [] },
] as const)('handles an auto repair on $env with an ask runbook as $status', async ({ env, status, attempts, writes }) => {
  const f = fixture();
  f.checkoutDown.prod = env === 'prod';
  f.checkoutDown.staging = env === 'staging';
  const runbook: Runbook = {
    id: 'runbook-payment-settings', title: 'Restore payment settings', when: 'Checkout fails after a settings change.',
    signature: { change_correlation: 'config', resource_flags: [], dependency_down: [] }, confirm: ['config'],
    action: 'restore_config', action_params_rule: { version: 'previous_version' }, recreate: {},
    owner_message: { en: '', ms: '', zh: '' }, level: 'ask', cap: 'auto',
    successes_in_a_row: 1, real_successes: 1, drills_passed: 0,
  };
  const { state, guard } = f.runtime;
  state.saveRunbook(runbook);
  const { id } = open(f, env);
  state.recordStep(id, { detail: 'Confirmed the settings change.' }, { path: 'fast', runbook_id: runbook.id });

  await guard.propose(state.getIncident(id)!, runbook.action, { version: 6 }, 'auto');
  await vi.advanceTimersByTimeAsync(TIMINGS.staging.journey_interval_ms + TIMINGS.staging.verify_hold_ms);

  expect(f.writes).toEqual(writes);
  expect(state.getIncident(id)).toMatchObject({ status, attempts, runbook_id: runbook.id });
  expect(state.snapshot().runbooks[0].level).toBe('ask');
  expect(f.events.some(({ type }) => type === 'approval.requested')).toBe(false);
  expect(state.snapshot().audit).toContainEqual(expect.objectContaining({
    type: 'action', incident_id: id, action: runbook.action, ok: status === 'resolved',
    layer: 'L1', registry_version: REGISTRY_VERSION,
  }));
});

it('restarts the 15-second prod hold after one failed check and measures repair from the new hold', async () => {
  const f = fixture();
  f.checkoutDown.staging = false;
  const incident = open(f, 'prod');
  expect(f.runtime.guard).toBeDefined();
  const id = await f.runtime.guard.propose(incident, 'restore_config', { version: 6 });
  expect(id).toEqual(expect.any(String));
  expect((await decide(f.runtime, id!)).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(8_000);
  f.checkoutBlocked.prod = true;
  await vi.advanceTimersByTimeAsync(2_000);
  f.checkoutBlocked.prod = false;

  await vi.advanceTimersByTimeAsync(16_999);
  expect(f.runtime.state.getIncident(incident.id)?.status).toBe('verifying');
  expect(f.events.some(({ type }) => type === 'verify.failed')).toBe(false);
  await vi.advanceTimersByTimeAsync(1_001);
  expect(f.runtime.state.getIncident(incident.id)).toMatchObject({ status: 'resolved', time_to_repair_s: 12 });
  expect(f.events.filter(({ type }) => type === 'verify.passed')).toHaveLength(1);
});

it('undoes two failed attempts at 45 seconds each, then escalates and refuses a third', async () => {
  const f = fixture();
  f.checkoutDown.staging = false;
  const incident = open(f, 'prod');
  expect(f.runtime.guard).toBeDefined();

  for (const target of [6, 1]) {
    const id = await f.runtime.guard.propose(f.runtime.state.getIncident(incident.id)!, 'restore_config', { version: target });
    expect(id).toEqual(expect.any(String));
    expect((await decide(f.runtime, id!)).ok).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    f.checkoutBlocked.prod = true;
    await vi.advanceTimersByTimeAsync(44_999);
    expect(f.runtime.state.getIncident(incident.id)?.status).toBe('verifying');
    expect(f.writes.at(-1)).toEqual({ env: 'prod', version: target });
    await vi.advanceTimersByTimeAsync(1);
    expect(f.writes.at(-1)).toEqual({ env: 'prod', version: 8 });
  }

  expect(f.runtime.state.getIncident(incident.id)).toMatchObject({ attempts: 2, status: 'escalated', human_needed: true });
  expect(await f.runtime.guard.propose(incident, 'restore_config', { version: 6 })).toBeUndefined();
  expect(f.writes).toEqual([6, 8, 1, 8].map((version) => ({ env: 'prod', version })));
  expect(f.events.filter(({ type }) => type === 'verify.failed')).toHaveLength(2);
  expect(f.events.filter(({ type }) => type === 'incident.escalated')).toHaveLength(1);
});

it('keeps 5-second staging checks with a 20-second verification timeout', async () => {
  const f = fixture();
  f.checkoutDown.prod = false;
  const incident = open(f, 'staging');
  expect(f.runtime.guard).toBeDefined();
  const first = await f.runtime.guard.propose(incident, 'restore_config', { version: 6 });
  expect((await decide(f.runtime, first!)).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  f.checkoutBlocked.staging = true;
  await vi.advanceTimersByTimeAsync(19_999);
  expect(f.runtime.state.getIncident(incident.id)?.status).toBe('verifying');
  await vi.advanceTimersByTimeAsync(1);
  expect(f.writes).toEqual([{ env: 'staging', version: 6 }, { env: 'staging', version: 8 }]);
  f.checkoutBlocked.staging = false;
  const second = await f.runtime.guard.propose(f.runtime.state.getIncident(incident.id)!, 'restore_config', { version: 1 });
  expect((await decide(f.runtime, second!)).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(5_999);
  expect(f.runtime.state.getIncident(incident.id)?.status).toBe('verifying');
  await vi.advanceTimersByTimeAsync(1);
  expect(f.runtime.state.getIncident(incident.id)).toMatchObject({ status: 'resolved', time_to_repair_s: 21 });
});

it('collects evidence, proposes an explicit previous version and writes once after concurrent approvals', async () => {
  const f = fixture();
  f.checkoutDown.staging = false;
  cleanup.push(attachEvidenceCollector(f.runtime, opsDirectory, f.transport));
  await vi.advanceTimersByTimeAsync(6_000);

  await f.runtime.guard.propose(f.runtime.state.snapshot().incidents[0], 'restore_config', { version: 6 });
  const [incident] = f.runtime.state.snapshot().incidents;
  expect(incident).toMatchObject({ status: 'awaiting_approval', attempts: 0, signature: { change_correlation: 'config' } });
  expect(readFileSync(join(opsDirectory, 'incidents', incident.id, 'evidence', 'changes.json'), 'utf8')).toContain('"version": 8');
  const request = f.events.find(({ type }) => type === 'approval.requested');
  expect(request?.payload).toMatchObject({ incident_id: incident.id, action: 'restore_config', action_params: { version: 6 } });
  const id = request?.payload.approval_id as string;
  const server = createJagaServer(f.runtime);
  const post = (decision: string) => new Promise<number>((resolve, reject) => {
    const request = Readable.from([Buffer.from(JSON.stringify({ decision }))]);
    Object.assign(request, { method: 'POST', url: approvalPath(id) });
    let status = 0;
    const response = new Writable({ write(_chunk, _encoding, done) { done(); } });
    Object.assign(response, { writeHead(code: number) { status = code; } });
    response.once('finish', () => resolve(status));
    response.once('error', reject);
    server.emit('request', request, response);
  });

  const auditFile = join(opsDirectory, 'audit.jsonl');
  const before = readFileSync(auditFile, 'utf8');
  expect(await post('invalid')).toBe(400);
  expect(f.writes).toEqual([]);
  expect(await Promise.all([post('approve'), post('approve')])).toEqual([200, 200]);
  await vi.advanceTimersByTimeAsync(0);
  expect(f.writes).toEqual([{ env: 'prod', version: 6 }]);
  expect(f.events.filter(({ type }) => type === 'approval.decided')).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(18_000);
  expect(f.runtime.state.getIncident(incident.id)).toMatchObject({ status: 'resolved', attempts: 1, time_to_repair_s: 2 });
  const after = readFileSync(auditFile, 'utf8');
  expect(after.startsWith(before)).toBe(true);
  expect(after.trim().split('\n').map((line) => JSON.parse(line).type)).toEqual([
    'proposal', 'approval', 'action', 'verification',
  ]);
});

it('refuses an unknown action and unsafe config parameters and records the refusals', async () => {
  const f = fixture();
  const incident = open(f, 'prod');
  expect(f.runtime.guard).toBeDefined();
  expect(await f.runtime.guard.propose(incident, 'unsupported_action', {})).toBeUndefined();
  expect(await f.runtime.guard.propose(incident, 'restore_config', { version: 99 })).toBeUndefined();
  expect(await f.runtime.guard.propose(incident, 'restore_config', { version: 8 })).toBeUndefined();
  expect(f.writes).toEqual([]);
  const snapshot = await (await f.runtime.respond('GET', JAGA_PATHS.state)).json();
  expect(snapshot.audit).toEqual([
    expect.objectContaining({ type: 'proposal', ok: false }),
    expect.objectContaining({ type: 'proposal', ok: false }),
    expect.objectContaining({ type: 'proposal', ok: false }),
  ]);
});

it.each([
  { current: 8, config: true },
  { current: 8, config: false },
  { current: 1, config: true },
])('does not approve a restore without a recorded predecessor: $current, config $config', async ({
  current, config,
}) => {
  const f = fixture();
  f.checkoutDown.staging = false;
  f.checkoutBlocked.prod = true;
  f.version.prod = current;
  f.history.splice(0, f.history.length);
  if (config) f.history.push({ t: new Date(epoch - 1_000).toISOString(), type: 'config', actor: 'developer', detail: {} });
  cleanup.push(attachEvidenceCollector(f.runtime, opsDirectory, f.transport));

  await vi.advanceTimersByTimeAsync(6_000);

  const [investigating] = f.runtime.state.snapshot().incidents;
  if (config && current > 1) {
    await requestApproval(f.runtime.state, f.runtime.guard, investigating, {
      action: 'restore_config', action_params: { version: current - 1 },
    });
  } else {
    await f.runtime.guard.proposePreviousConfig(investigating, (version, history) => {
      const change = history.findLast(entry => entry.type === 'config' && entry.detail.version === version);
      const previous = change?.detail.previous_version;
      if (typeof previous === 'number' && previous > 0 && previous < version) return previous;
    });
  }
  const [incident] = f.runtime.state.snapshot().incidents;
  expect(f.events.filter(({ type }) => type === 'approval.requested')).toEqual([]);
  expect(incident.status).toBe('escalated');
  await vi.advanceTimersByTimeAsync(0);
  expect(f.events.some(e => e.type === 'owner.message' && e.payload.key === 'escalate')).toBe(true);
  expect(f.runtime.state.snapshot().audit).toEqual([expect.objectContaining({ type: 'proposal', ok: false })]);
  expect(f.writes).toEqual([]);
});

it.each(['disk', 'payment'] as const)('records an explicit restore proposal and refuses an approved write when %s evidence conflicts', async (conflict) => {
  const f = fixture();
  f.checkoutDown.staging = false;
  const transport: typeof fetch = (input, options) => {
    const path = new URL(String(input)).pathname;
    if (conflict === 'disk' && path === platformPath('resources', 'prod')) {
      return Promise.resolve(Response.json({ disk_used_pct: 97 }));
    }
    if (conflict === 'payment' && path === platformPath('dependencies', 'prod')) {
      return Promise.resolve(Response.json({ payment_provider: { status: 'down' }, database: { status: 'up' } }));
    }
    return f.transport(input, options);
  };
  cleanup.push(attachEvidenceCollector(f.runtime, opsDirectory, transport));
  await vi.advanceTimersByTimeAsync(6_000);

  await f.runtime.guard.propose(f.runtime.state.snapshot().incidents[0], 'restore_config', { version: 6 });
  const [incident] = f.runtime.state.snapshot().incidents;
  expect(incident.status).toBe('awaiting_approval');
  const proposal = f.events.find(({ type }) => type === 'approval.requested');
  expect(proposal?.payload).toMatchObject({ action_params: { version: 6 } });
  expect(f.writes).toEqual([]);
  expect((await decide(f.runtime, proposal?.payload.approval_id as string)).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(0);

  expect(f.runtime.state.getIncident(incident.id)).toMatchObject({ status: 'escalated', attempts: 0, human_needed: true });
  expect(f.writes).toEqual([]);
  expect(f.events.some(({ type }) => type === 'action.started')).toBe(false);
  expect(f.events.find(({ type }) => type === 'incident.escalated')?.payload).toMatchObject({ reason: expect.any(String) });
  expect(f.runtime.state.snapshot().audit).toContainEqual(expect.objectContaining({ type: 'action', ok: false }));
});

it.each([
  { platformStatus: 503, apiStatus: 502 },
  { platformStatus: 204, apiStatus: 200 },
])('handles a pending restore precheck during reset with platform status $platformStatus', async ({ platformStatus, apiStatus }) => {
  const historyRead = Promise.withResolvers<void>();
  const finishHistory = Promise.withResolvers<void>();
  const platformReset = Promise.withResolvers<Response>();
  const f = fixture((transport) => async (input, options) => {
    const path = new URL(String(input)).pathname;
    if (path === PLATFORM_PATHS.reset) return platformReset.promise;
    if (path === platformPath('changes', 'prod')) {
      historyRead.resolve();
      await finishHistory.promise;
    }
    return transport(input, options);
  });
  f.checkoutDown.staging = false;
  cleanup.push(attachEvidenceCollector(f.runtime, opsDirectory, f.transport));
  await vi.advanceTimersByTimeAsync(6_000);
  const proposal = f.runtime.guard.propose(f.runtime.state.snapshot().incidents[0], 'restore_config', { version: 6 });
  await historyRead.promise;

  const [incident] = f.runtime.state.snapshot().incidents;
  expect(incident.status).toBe('investigating');
  const reset = f.runtime.respond('POST', JAGA_PATHS.reset);
  expect(f.runtime.state.getIncident(incident.id)).toBeUndefined();
  finishHistory.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(f.events.filter(({ type }) => type === 'approval.requested')).toEqual([]);

  platformReset.resolve(new Response(null, { status: platformStatus }));
  expect((await reset).status).toBe(apiStatus);
  await proposal;
  await vi.advanceTimersByTimeAsync(0);

  const approvals = f.events.filter(({ type }) => type === 'approval.requested');
  if (apiStatus === 502) {
    expect(approvals).toEqual([expect.objectContaining({
      payload: expect.objectContaining({ incident_id: incident.id, action_params: { version: 6 } }),
    })]);
    expect(f.runtime.state.getIncident(incident.id)?.status).toBe('awaiting_approval');
  } else {
    expect(approvals).toEqual([]);
    expect(f.runtime.state.getIncident(incident.id)).toBeUndefined();
  }
  expect(f.writes).toEqual([]);
});

it('undoes an applied restore if writing its audit entry fails', async () => {
  const auditFile = join(opsDirectory, 'audit.jsonl');
  const f = fixture((transport) => async (input, options) => {
    const response = await transport(input, options);
    if (new URL(String(input)).pathname === platformPath('config_restore', 'prod')
      && JSON.parse(String(options?.body)).version === 6) {
      renameSync(auditFile, join(opsDirectory, 'audit-before-failure.jsonl'));
      mkdirSync(auditFile);
    }
    return response;
  });
  f.checkoutDown.staging = false;
  const incident = open(f, 'prod');
  const id = await f.runtime.guard.propose(incident, 'restore_config', { version: 6 });
  expect((await decide(f.runtime, id!)).ok).toBe(true);
  await vi.advanceTimersByTimeAsync(0);

  expect(f.writes).toEqual([{ env: 'prod', version: 6 }, { env: 'prod', version: 8 }]);
  expect(f.version.prod).toBe(8);
  expect(f.runtime.state.getIncident(incident.id)).toMatchObject({ status: 'escalated', attempts: 1 });
});

it('escalates when B2 gathered evidence but the proposed settings change cannot be checked', async () => {
  const f = fixture((transport) => (input, options) => {
    if (new URL(String(input)).pathname === platformPath('changes', 'prod')) {
      return Promise.resolve(new Response(null, { status: 503 }));
    }
    return transport(input, options);
  });
  f.checkoutDown.staging = false;
  cleanup.push(attachEvidenceCollector(f.runtime, opsDirectory, f.transport));
  await vi.advanceTimersByTimeAsync(6_000);

  await requestApproval(f.runtime.state, f.runtime.guard, f.runtime.state.snapshot().incidents[0], {
    action: 'restore_config', action_params: { version: 6 },
  });
  const [incident] = f.runtime.state.snapshot().incidents;
  expect(readFileSync(join(opsDirectory, 'incidents', incident.id, 'evidence', 'changes.json'), 'utf8'))
    .toContain('"previous_version": 6');
  expect(incident).toMatchObject({ status: 'escalated', attempts: 0, human_needed: true });
  expect(f.events.find(({ type }) => type === 'incident.escalated')?.payload).toMatchObject({
    incident_id: incident.id, reason: expect.stringMatching(/settings.*could not be checked/i),
  });
  expect(f.runtime.state.snapshot().audit).toContainEqual(expect.objectContaining({ type: 'proposal', ok: false }));
  expect(f.events.some(({ type }) => type === 'approval.requested')).toBe(false);
  expect(f.writes).toEqual([]);
});
