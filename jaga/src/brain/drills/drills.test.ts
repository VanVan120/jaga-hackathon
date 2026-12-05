import { once } from 'node:events';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { HOST, JAGA_PATHS, PLATFORM_PATHS, PORTS, TIMINGS, platformPath, type LiveEvent } from '../../../../shared/src/contracts.ts';
import { startPlatform } from '../../../../world/src/platform/index.ts';
import { createEvents } from '../../core/api/events.ts';
import { createResponder } from '../../core/api/responder.ts';
import { createJagaServer } from '../../core/api/server.ts';
import { createAuditLog } from '../../core/audit/index.ts';
import { attachEvidenceCollector } from '../../core/evidence/index.ts';
import { createGuard } from '../../core/guard/index.ts';
import { createStateStore } from '../../core/incidents/state.ts';
import { attachOwner } from '../../core/owner/index.ts';
import { createWatcher } from '../../core/watcher/index.ts';
import { levelOf } from '../ladder/index.ts';
import { createMatcher } from '../matcher/index.ts';
import { createRunbookStore } from '../runbooks/index.ts';
import { createIncidentPaths } from '../slow-path/index.ts';
import { watchInvestigations } from '../slow-path/route.ts';
import recorded from '../workers/investigator/recorded-answer.json';
import { startDrillsForRunbook, type DrillDependencies } from './index.ts';

const cleanup: (() => void | Promise<unknown>)[] = [];

async function listen(server: Server) {
  const listening = once(server, 'listening');
  server.listen(0, HOST);
  await listening;
  cleanup.push(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a temporary TCP port.');
  return `http://${HOST}:${address.port}`;
}

async function until<T>(label: string, find: () => T | undefined | false, timeout = 12_000): Promise<T> {
  const expires = performance.now() + timeout;
  for (;;) {
    const found = find();
    if (found !== undefined && found !== false) return found;
    if (performance.now() >= expires) throw new Error(`Timed out waiting for ${label}.`);
    await delay(25);
  }
}

const jsonPost = (body: unknown, actor = 'developer'): RequestInit => ({
  method: 'POST', headers: { 'content-type': 'application/json', actor }, body: JSON.stringify(body),
});

async function runDemo() {
  const temporary = await realpath(await mkdtemp(join(tmpdir(), 'c5-drills-')));
  cleanup.push(() => rm(temporary, { recursive: true, force: true }));
  const runtimeDirectory = join(temporary, 'runtime');
  const opsDirectory = join(temporary, 'ops');
  const platform = await startPlatform({
    runtime: runtimeDirectory, shopPorts: { prod: 0, staging: 0 }, paymentPorts: { prod: 0, staging: 0 },
  });
  cleanup.push(() => platform.close());

  const writes: { path: string; actor: string | undefined; at: number }[] = [];
  const base = await listen(createServer((request, response) => {
    if (request.method === 'POST') {
      writes.push({ path: new URL(request.url ?? '/', 'http://localhost').pathname,
        actor: request.headers.actor?.toString(), at: Date.now() });
    }
    platform.handle(request, response);
  }));
  const transport: typeof fetch = (input, init) => {
    const url = new URL(String(input));
    const target = url.port === String(PORTS.world) ? base : url.port === String(PORTS.shop.prod)
      ? platform.shopUrl('prod') : platform.shopUrl('staging');
    return fetch(new URL(url.pathname + url.search, target), init);
  };

  const events = createEvents();
  const audit = createAuditLog(opsDirectory);
  const state = createStateStore(opsDirectory, events.publish, audit.tail);
  const guard = createGuard(state, events, audit, transport, () => undefined);
  const owner = attachOwner(opsDirectory, state, events, guard, transport);
  const runbooks = createRunbookStore(opsDirectory, state, events.publish);
  const deps: DrillDependencies = { opsDirectory, runtimeDirectory, state, guard, events, transport };
  const watcher = createWatcher(state, transport);
  const history: LiveEvent[] = [];
  let automatic: Promise<boolean[]> | undefined;
  cleanup.push(events.subscribe(event => {
    history.push(event);
    if (event.type !== 'runbook.created') return;
    const book = state.snapshot().runbooks.find(entry => entry.id === event.payload.runbook_id);
    if (book) automatic = startDrillsForRunbook(book, deps);
  }));

  const response = {
    ...recorded, recommended_action: 'restore_config', action_params: { version: 1 },
    runbook_title: 'Put back the working payment settings',
    runbook_when: 'Checkout errors follow a change to the payment settings.',
  };
  await writeFile(join(opsDirectory, 'test-responses.json'), JSON.stringify([{ answer: response }]));
  const command = { file: process.execPath, args: [fileURLToPath(new URL('../workers/investigator/fake-codex.mjs', import.meta.url))] };
  const paths = createIncidentPaths(opsDirectory, state, events, guard, () => undefined, {
    command, recordResolved: runbooks.recordResolved,
  });
  const matcher = createMatcher(opsDirectory, runbooks, {
    slowPath: paths.slowPath,
    async propose(incident, repair, runbook) {
      state.recordStep(incident.id, { detail: 'Apply the verified runbook.' }, { path: 'fast', runbook_id: runbook.id });
      await guard.propose(incident, repair.action, repair.action_params, levelOf(runbook));
    },
  });
  cleanup.push(attachEvidenceCollector({ state, subscribe: events.subscribe }, opsDirectory, transport));
  cleanup.push(watchInvestigations(state, events, { ...paths, slowPath: matcher.route }));
  cleanup.push(watcher.start());

  let manual: Promise<boolean[]> | undefined;
  const api = await listen(createJagaServer({ respond: createResponder({
    state, stream: events.stream, reset: async () => Response.json({ ok: false }, { status: 409 }),
    decideApproval: guard.decide, undo: owner.undo, updateSettings: owner.updateSettings,
    startDrill: (runbook, reportStart) => {
      manual = startDrillsForRunbook(runbook, { ...deps, count: 1, reportStart });
      return manual;
    },
  }) }));

  const breakCheckout = () => fetch(base + platformPath('config', 'prod'), jsonPost({
    key: 'PAYMENT_URL', value: platform.paymentUrl('prod') + '/legacy',
  }));
  async function waitForLiveCheck() {
    const from = history.length;
    // Leave the full polling interval for World to restart and log the change before the next check.
    await until('a healthy live checkout sample', () => history.slice(from).find(event => event.type === 'journey.sample'
      && event.payload.env === 'prod' && event.payload.journey === 'checkout' && event.payload.ok === true), 6_000);
  }
  await waitForLiveCheck();
  expect((await breakCheckout()).status).toBe(200);
  const approval = await until('the first live approval', () => history.find(event => event.type === 'approval.requested'));
  const approvalUrl = JAGA_PATHS.approval.replace(':id', String(approval.payload.approval_id));
  expect((await fetch(api + approvalUrl, jsonPost({ decision: 'approve' }))).status).toBe(200);
  await until('the approved incident to verify and create a runbook', () => !!automatic, 23_000);
  const automaticResults = await automatic;
  const afterAutomatic = state.snapshot();
  const autoEnd = history.length;
  if (afterAutomatic.runbooks[0]?.level !== 'auto') {
    const outcomes = history.filter(event => event.type === 'drill.finished').map(event => event.payload);
    throw new Error(`The first incident did not promote its runbook. Drill outcomes: ${JSON.stringify(outcomes)}`);
  }

  await waitForLiveCheck();
  const brokeAgainAt = Date.now();
  expect((await breakCheckout()).status).toBe(200);
  const repeat = await until('the repeat live incident to verify', () => state.snapshot().incidents.filter(incident => incident.env === 'prod'
    && incident.status === 'resolved')[1], 27_000).catch(error => {
    const repeat = state.snapshot().incidents.filter(incident => incident.env === 'prod')[1];
    throw new Error(`${error.message} Repeat incident: ${JSON.stringify(repeat && { status: repeat.status, path: repeat.path,
      signature: repeat.signature, attempts: repeat.attempts, steps: repeat.steps.map(step => step.status) })}`);
  });
  const repeatVerify = history.find(event => event.type === 'verify.passed' && event.payload.incident_id === repeat.id);
  if (!repeatVerify || repeat.time_to_repair_s === null) throw new Error('The repeat incident did not verify.');
  const repeatRecoveredAt = Date.parse(repeat.opened_at) + repeat.time_to_repair_s * 1_000;
  const autoTimeline = history.slice(0, autoEnd);

  const path = api + JAGA_PATHS.drills;
  const invalidManual = await fetch(path, jsonPost({}));
  const missingManual = await fetch(path, jsonPost({ runbook_id: 'does-not-exist' }));
  const manualResponse = await fetch(path, jsonPost({ runbook_id: afterAutomatic.runbooks[0].id }));
  const manualEventsAtResponse = history.slice(autoEnd)
    .filter(event => event.type === 'drill.started' || event.type === 'drill.finished');
  const manualResults = await manual;
  const manualTimeline = history.slice(autoEnd);

  console.log('C5 elapsed milliseconds', {
    drills: autoTimeline.filter(event => event.type === 'drill.finished').map(finished =>
      Date.parse(finished.t) - Date.parse(String(autoTimeline.find(started => started.type === 'drill.started'
        && started.payload.drill_id === finished.payload.drill_id)?.t))),
    repeatRepairFromIncident: repeat.time_to_repair_s * 1_000,
    repeatRepairFromBreak: repeatRecoveredAt - brokeAgainAt,
  });

  return { autoTimeline, automaticResults, afterAutomatic, writes,
    repeat, repeatRecoveredAt, brokeAgainAt, history, manualTimeline,
    manualResults, manualResponse, manualEventsAtResponse, invalidManual, missingManual };
}

let demo: Awaited<ReturnType<typeof runDemo>>;
beforeAll(async () => { demo = await runDemo(); }, 100_000);
afterAll(async () => {
  for (const close of cleanup.reverse()) await close();
}, 15_000);

it('starts exactly two consecutive automatic drills after the first verified runbook is created', () => {
  const series = demo.autoTimeline.filter(event => ['runbook.created', 'drill.started', 'drill.finished'].includes(event.type));
  expect(series.map(event => event.type)).toEqual(['runbook.created', 'drill.started', 'drill.finished', 'drill.started', 'drill.finished']);
  expect(new Set(series.map(event => event.payload.runbook_id))).toEqual(new Set([demo.afterAutomatic.runbooks[0].id]));
  expect(series[1].payload.drill_id).toBe(series[2].payload.drill_id);
  expect(series[3].payload.drill_id).toBe(series[4].payload.drill_id);
  expect(series[1].payload.drill_id).not.toBe(series[3].payload.drill_id);
  expect(demo.automaticResults).toEqual([true, true]);
});

it('replays the recorded condition before staging detection and verifies the real guarded repair for five seconds', () => {
  expect(demo.afterAutomatic.runbooks[0].recreate).toMatchObject({ config: { PAYMENT_URL: expect.stringContaining('/legacy') } });
  const incidents = demo.afterAutomatic.incidents.filter(incident => incident.env === 'staging');
  expect(incidents).toHaveLength(2);
  for (const incident of incidents) {
    const steps = demo.autoTimeline.filter(event => event.payload.incident_id === incident.id);
    expect(incident).toMatchObject({ status: 'resolved', path: 'fast', runbook_id: demo.afterAutomatic.runbooks[0].id,
      attempts: 1, human_needed: false });
    expect(demo.writes.some(write => write.path === platformPath('config', 'staging') && write.at <= Date.parse(incident.opened_at))).toBe(true);
    expect(steps.find(event => event.type === 'action.started')?.payload.action).toBe('restore_config');
    const didVerify = steps.find(event => event.type === 'verify.passed');
    expect(didVerify).toBeDefined();
    const firstPass = Date.parse(incident.opened_at) + Number(incident.time_to_repair_s) * 1_000;
    expect(Date.parse(didVerify!.t) - firstPass).toBeGreaterThanOrEqual(TIMINGS.staging.verify_hold_ms);
  }
});

it('finishes each automatic staging drill in under 15 seconds', () => {
  const intervals = demo.autoTimeline.filter(event => event.type === 'drill.finished').map(finished => {
    const started = demo.autoTimeline.find(event => event.type === 'drill.started' && event.payload.drill_id === finished.payload.drill_id);
    return Date.parse(finished.t) - Date.parse(started!.t);
  });
  expect(intervals).toHaveLength(2);
  for (const elapsed of intervals) expect(elapsed).toBeLessThan(15_000);
});

it('keeps every real live menu, cart and checkout sample healthy during both drills', () => {
  const started = demo.autoTimeline.findIndex(event => event.type === 'drill.started');
  const finished = demo.autoTimeline.findLastIndex(event => event.type === 'drill.finished');
  const live = demo.autoTimeline.slice(started, finished + 1).filter(event => event.type === 'journey.sample' && event.payload.env === 'prod');
  expect(new Set(live.map(event => event.payload.journey))).toEqual(new Set(['menu', 'cart', 'checkout']));
  expect(live.length).toBeGreaterThanOrEqual(12);
  expect(live.every(event => event.payload.ok === true)).toBe(true);
  const drillWrites = demo.writes.filter(write => write.actor === 'drill');
  expect(drillWrites.length).toBeGreaterThanOrEqual(6);
  expect(drillWrites.every(write => write.path.startsWith('/platform/staging/'))).toBe(true);
});

it('resets only staging after every drill and before the next drill begins', () => {
  const resets = demo.writes.filter(write => write.path === platformPath('drill_reset', 'staging'));
  expect(resets).toHaveLength(3);
  expect(demo.writes.some(write => write.path === PLATFORM_PATHS.reset)).toBe(false);
  const starts = demo.history.filter(event => event.type === 'drill.started');
  const finishes = demo.history.filter(event => event.type === 'drill.finished');
  resets.forEach(({ at }, index) => {
    expect(at).toBeGreaterThan(Date.parse(starts[index].t));
    expect(at).toBeLessThanOrEqual(Date.parse(finishes[index].t));
    if (starts[index + 1]) expect(at).toBeLessThan(Date.parse(starts[index + 1].t));
  });
});

it('starts one drill through POST /api/drills and rejects malformed and unknown runbooks', () => {
  expect(demo.invalidManual.status).toBe(400);
  expect(demo.missingManual.status).toBe(404);
  expect(demo.manualResponse.status).toBe(202);
  expect(demo.manualEventsAtResponse.map(event => event.type)).toEqual(['drill.started']);
  expect(demo.manualResults).toEqual([true]);
  const manualEvents = demo.manualTimeline.filter(event => event.type === 'drill.started' || event.type === 'drill.finished');
  expect(manualEvents.map(event => event.type)).toEqual(['drill.started', 'drill.finished']);
  expect(manualEvents[0].payload.runbook_id).toBe(demo.afterAutomatic.runbooks[0].id);
});

it('proves the demo sequence from approval through promotion to unassisted repeat repair under 10 seconds', () => {
  expect(demo.history.filter(event => event.type === 'approval.requested')).toHaveLength(1);
  expect(demo.history.find(event => event.type === 'approval.decided')?.payload.decision).toBe('approve');
  expect(demo.afterAutomatic.runbooks[0]).toMatchObject({ level: 'auto', drills_passed: 2, real_successes: 1, successes_in_a_row: 3 });
  const promotion = demo.autoTimeline.findIndex(event => event.type === 'ladder.changed' && event.payload.to === 'auto');
  expect(promotion).toBeGreaterThan(demo.autoTimeline.findLastIndex(event => event.type === 'drill.finished'));
  expect(demo.repeat).toMatchObject({ path: 'fast', status: 'resolved', human_needed: false });
  expect(demo.repeat.time_to_repair_s).toBeLessThan(10);
  expect(demo.repeatRecoveredAt - demo.brokeAgainAt).toBeLessThan(10_000);
  expect(demo.history.some(event => event.type === 'investigator.progress' && event.payload.incident_id === demo.repeat.id)).toBe(false);
});
