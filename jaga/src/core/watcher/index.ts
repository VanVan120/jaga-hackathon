import { ENVIRONMENTS, TIMINGS } from '../../../../shared/src/contracts.ts';
import type { Environment, JourneyName } from '../../../../shared/src/contracts.ts';
import type { createStateStore } from '../incidents/state.ts';
import { checkJourneys } from './journeys.ts';

export function createWatcher(state: ReturnType<typeof createStateStore>, transport: typeof fetch) {
  const timers = new Map<Environment, ReturnType<typeof setInterval>>();
  const pending = new Map<Environment, AbortController>();
  const streaks = new Map<Environment, Map<JourneyName, number>>();
  let paused = false;

  async function check(env: Environment) {
    if (paused || pending.has(env)) return;
    const run = new AbortController();
    const deadline = new AbortController();
    pending.set(env, run);
    // Abort slow shop requests before the next scheduled check.
    const timeout = setTimeout(() => deadline.abort(), TIMINGS[env].journey_interval_ms - 100);
    try {
      const samples = await checkJourneys(env, transport, AbortSignal.any([run.signal, deadline.signal]));
      if (run.signal.aborted) return;

      state.recordSamples(samples);
      // A sample subscriber can synchronously start a reset.
      if (run.signal.aborted) return;
      const failures = streaks.get(env) ?? new Map<JourneyName, number>();
      streaks.set(env, failures);
      let crossedThreshold = false;
      for (const { journey, ok } of samples) {
        const count = ok ? 0 : (failures.get(journey) ?? 0) + 1;
        failures.set(journey, count);
        if (count === TIMINGS[env].failures_to_open) crossedThreshold = true;
      }
      if (crossedThreshold) state.openIncident(env);
    } finally {
      clearTimeout(timeout);
      pending.delete(env);
    }
  }

  function reset() {
    streaks.clear();
    for (const run of pending.values()) run.abort();
  }

  function pause() {
    paused = true;
    for (const run of pending.values()) run.abort();
    return () => { paused = false; };
  }

  function stop() {
    for (const timer of timers.values()) clearInterval(timer);
    timers.clear();
    reset();
  }

  function start() {
    if (timers.size) return stop;
    for (const env of ENVIRONMENTS) {
      timers.set(env, setInterval(() => {
        void check(env).catch((error) => console.error(`Unable to record ${env} journey checks`, error));
      }, TIMINGS[env].journey_interval_ms));
    }
    return stop;
  }

  return { start, reset, pause };
}
