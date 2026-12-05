import { randomUUID } from 'node:crypto';
import { TIMINGS, type Incident, type Runbook } from '../../../../shared/src/contracts.ts';
import type { createEvents } from '../../core/api/events.ts';
import type { createGuard } from '../../core/guard/index.ts';
import type { createStateStore } from '../../core/incidents/state.ts';
import { recordLadderResult } from '../ladder/index.ts';
import { createMatcher } from '../matcher/index.ts';
import { sameSignature } from '../matcher/signature.ts';
import { observe } from './observe.ts';
import { stagingPlatform } from './platform.ts';

export type DrillStartResult = { started: true } | { started: false; reason: string };

export interface DrillDependencies {
  opsDirectory: string;
  state: Pick<ReturnType<typeof createStateStore>, 'snapshot' | 'saveRunbook' | 'getIncident' | 'recordStep' | 'transition'>;
  events: Pick<ReturnType<typeof createEvents>, 'publish' | 'subscribe'>;
  guard: Pick<ReturnType<typeof createGuard>, 'propose'>;
  transport?: typeof fetch;
  runtimeDirectory?: string;
  count?: 1 | 2;
  reportStart?: (result: DrillStartResult) => void;
}

const staging = TIMINGS.staging;
const detectionTimeoutMs = staging.journey_interval_ms * (staging.failures_to_open + 5);
// Allow the guard's bounded platform write and, on failure, its undo to finish.
const resultTimeoutMs = staging.verify_timeout_ms + 15_000;
const queues = new WeakMap<DrillDependencies['state'], Promise<boolean[]>>();

function terminal(incident: Incident) {
  return incident.status === 'resolved' || incident.status === 'escalated';
}

function nextHealthyCheckout(events: DrillDependencies['events'], signal: AbortSignal) {
  return observe(events, event => event?.type === 'journey.sample' && event.payload.env === 'staging'
    && event.payload.journey === 'checkout' && event.payload.ok === true ? true : undefined,
  signal, staging.journey_interval_ms * 3);
}

function publishBlocked(runbook: Runbook, deps: DrillDependencies, reason: string) {
  deps.events.publish({ type: 'drill.finished', t: new Date().toISOString(), payload: {
    drill_id: randomUUID(), runbook_id: runbook.id, env: 'staging', passed: false, reason,
  } });
  deps.reportStart?.({ started: false, reason });
  return { passed: false, ready: false };
}

async function runOne(runbook: Runbook, deps: DrillDependencies, signal: AbortSignal) {
  const { state, events, opsDirectory, guard } = deps;
  const platform = stagingPlatform(deps.transport ?? fetch, deps.runtimeDirectory);
  const earlier = state.snapshot().incidents.filter(incident => incident.env === 'staging');
  const previousIds = new Set(earlier.map(incident => incident.id));
  const openDrill = () => state.snapshot().incidents.find(incident => incident.env === 'staging' && !previousIds.has(incident.id));
  function blocked(reason: string) {
    if (!signal.aborted) return publishBlocked(runbook, deps, reason);
  }

  if (earlier.some(incident => !terminal(incident))) return blocked('Staging already has an incident.');
  // Replay between checks so the platform can finish its restart and record the change
  // before detection timestamps the first error from the recreated condition.
  if (!await nextHealthyCheckout(events, signal)) return blocked('Staging did not report a healthy checkout before the drill.');
  if (openDrill()) return blocked('Staging already has an incident.');
  if (signal.aborted) return;

  const payload = { drill_id: randomUUID(), runbook_id: runbook.id, env: 'staging' };
  const publish = (type: 'drill.started' | 'drill.finished', detail = {}) =>
    events.publish({ type, t: new Date().toISOString(), payload: { ...payload, ...detail } });
  let passed = false;
  let ready = false;
  let reason = 'Staging could not replay the runbook.';
  publish('drill.started');
  deps.reportStart?.({ started: true });

  try {
    await platform.recreate(runbook.recreate, signal);
    reason = 'Staging did not report the fault from the runbook.';
    const incident = await observe(events, event => {
      if (event && !event.type.startsWith('incident.')) return;
      const detected = openDrill();
      if (detected && detected.status !== 'open') return detected;
    }, signal, detectionTimeoutMs);

    if (incident?.status === 'investigating') {
      const matcher = createMatcher(opsDirectory, {
        match: signature => sameSignature(runbook.signature, signature) ? runbook : undefined,
      }, {
        slowPath: () => {
          reason = 'Staging evidence did not confirm the runbook.';
          state.transition(incident.id, 'escalated', {}, reason);
        },
        async propose(matched, repair, book) {
          state.recordStep(matched.id, { detail: 'Staging evidence confirmed the runbook.' }, { path: 'fast', runbook_id: book.id });
          // A staging experiment runs through the guard without requesting live owner approval.
          await guard.propose(matched, repair.action, repair.action_params, 'auto');
        },
      });
      reason = 'The guarded staging repair did not verify.';
      await matcher.route(incident);
      const result = await observe(events, event => {
        if (event && event.payload.incident_id !== incident.id) return;
        const current = state.getIncident(incident.id);
        if (current && (terminal(current) || (current.status === 'investigating' && current.attempts > 0))) return current;
      }, signal, resultTimeoutMs);
      passed = result?.status === 'resolved';
    }
  } catch {
    // The current phase supplies the failure reason without exposing recipe values.
  } finally {
    if (!signal.aborted) {
      try {
        const incident = openDrill();
        if (incident && !terminal(incident)) state.transition(incident.id, 'escalated', {}, reason);
      } finally {
        try {
          await platform.reset(signal);
          // A healthy sample between drills clears the real watcher's staging failure streak.
          ready = !!await nextHealthyCheckout(events, signal);
          if (!ready) reason = 'Staging did not recover after its reset.';
        } catch {
          reason = 'Staging could not be reset.';
        }
      }
    }
  }

  if (signal.aborted) {
    publish('drill.finished', { passed: false, reason: 'The demo was reset.' });
    return;
  }
  passed = passed && ready;
  publish('drill.finished', { passed, ...(passed ? {} : { reason }) });
  recordLadderResult(state, events, runbook.id, 'drill', passed);
  return { passed, ready };
}

/** Runs two automatic drills by default. Use count: 1 to schedule a manual drill. */
export function startDrillsForRunbook(runbook: Runbook, deps: DrillDependencies): Promise<boolean[]> {
  const { events, state } = deps;
  const previous = queues.get(state);
  if (previous && deps.reportStart) {
    const outcome = publishBlocked(runbook, deps, 'Staging is already running a drill.');
    return Promise.resolve([outcome.passed]);
  }
  const cancellation = new AbortController();
  const unsubscribe = events.subscribe(event => {
    if (event.type === 'state.reset') cancellation.abort();
  });
  const scheduled = (previous ?? Promise.resolve([])).catch(() => []).then(async () => {
    const outcomes: boolean[] = [];
    for (let number = 0; number < (deps.count ?? 2) && !cancellation.signal.aborted; number++) {
      const current = state.snapshot().runbooks.find(entry => entry.id === runbook.id);
      if (!current) break;
      const outcome = await runOne(current, deps, cancellation.signal);
      if (!outcome) break;
      outcomes.push(outcome.passed);
      if (!outcome.ready) break;
    }
    return outcomes;
  }).finally(() => {
    unsubscribe();
    if (queues.get(state) === scheduled) queues.delete(state);
  });
  queues.set(state, scheduled);
  return scheduled;
}
