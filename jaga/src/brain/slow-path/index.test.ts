import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import {
  JAGA_PATHS, PORTS, SHOP_PATHS, TIMINGS, platformPath,
  type LiveEvent, type PlatformChange,
} from '../../../../shared/src/contracts.ts';
import { ACTION_COPY, OWNER_COPY, SAFETY_COPY } from '../../../../shared/src/copy.ts';
import { createJagaRuntime } from '../../core/api/runtime.ts';
import { attachEvidenceCollector } from '../../core/evidence/index.ts';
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
  return { ...recorded, causes, recommended_action: problem.action, action_params: problem.params };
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

function setup(problem: Problem, responses: unknown[] = [{ answer: answer(problem) }]) {
  const ops = mkdtempSync(join(tmpdir(), 'jaga-c2-'));
  writeFileSync(join(ops, 'test-responses.json'), JSON.stringify(responses));
  cleanups.push(() => rmSync(ops, { recursive: true, force: true }));
  let release = problem.action === 'rollback_release' ? 5 : 4;
  let version = problem.action === 'restore_config' ? 7 : 3;
  let disk = problem.action === 'free_disk_space' ? 99 : 20;
  const providerDown = problem.action === 'set_flag';
  let pickup = false;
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
          if (port === String(PORTS.shop.prod) && (release === 5 || version === 7 || disk >= 95 || (providerDown && !pickup))) {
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
      case platformPath('logs', 'prod'): return Response.json([]);
      case platformPath('changes', 'prod'): return Response.json(changes);
      case platformPath('config', 'prod'): return Response.json({ version, values: { pay_at_pickup: pickup } });
      case platformPath('resources', 'prod'): return Response.json({ disk_used_pct: disk });
      case platformPath('dependencies', 'prod'): return Response.json({
        payment_provider: { status: providerDown ? 'down' : 'up' }, database: { status: 'up' },
      });
      case platformPath('releases', 'prod'): return Response.json([4, 5].map(n => ({ n, created_at: t, current: n === release })));
      case platformPath('release_diff', 'prod'): return new Response('Checkout now requires a promo code.');
      default: throw new Error('Unexpected platform read ' + path);
    }
  };
  const recordResolved = vi.fn();
  const runtime = createJagaRuntime(ops, transport, { command, recordResolved });
  const events: LiveEvent[] = [];
  cleanups.push(runtime.subscribe(event => events.push(event)), attachEvidenceCollector(runtime, ops, transport), runtime.startWatching());
  const find = (type: LiveEvent['type']) => events.find(event => event.type === type);
  const incident = () => runtime.state.snapshot().incidents[0];
  const decide = (decision: 'approve' | 'deny') => runtime.respond('POST',
    JAGA_PATHS.approval.replace(':id', String(find('approval.requested')?.payload.approval_id)), async () => ({ decision }));
  return { ops, runtime, events, writes, find, incident, decide, recordResolved };
}

it.each(problems)('uses the recorded $action answer and verifies recovered journeys only after B4 approval', async problem => {
  vi.useFakeTimers();
  const f = setup(problem);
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
