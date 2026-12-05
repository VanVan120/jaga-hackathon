import { JOURNEY_NAMES, TIMINGS, type Environment, type JourneyName, type LiveEvent } from '../../../../shared/src/contracts.ts';

type Subscribe = (listener: (event: LiveEvent) => void) => () => void;

export function verifyJourneys(env: Environment, subscribe: Subscribe): Promise<number | undefined> {
  const started = Date.now();
  const timing = TIMINGS[env];
  return new Promise((resolve) => {
    let firstPassing: number | undefined;
    let lastPassingStart: number | undefined;
    let groupStarted: number | undefined;
    const group = new Map<JourneyName, boolean>();

    function finish(verifiedAt?: number) {
      clearTimeout(timeout);
      unsubscribe();
      resolve(verifiedAt);
    }

    const timeout = setTimeout(finish, timing.verify_timeout_ms);
    const unsubscribe = subscribe(({ type, t, payload }) => {
      if (type !== 'journey.sample' || payload.env !== env) return;
      const name = payload.journey as JourneyName;
      const checkedAt = Date.parse(t);
      if (!JOURNEY_NAMES.includes(name) || typeof payload.duration_ms !== 'number'
        || !Number.isFinite(checkedAt) || !Number.isFinite(payload.duration_ms)
        || payload.duration_ms < 0
        || checkedAt - started >= timing.verify_timeout_ms) return;
      const beganAt = checkedAt - payload.duration_ms;
      if (beganAt < started) return;
      if (beganAt !== groupStarted) {
        if (group.size) firstPassing = undefined;
        groupStarted = beganAt;
        group.clear();
      }
      if (payload.ok !== true) firstPassing = undefined;
      group.set(name, payload.ok === true);
      if (name !== 'checkout') return;

      const passed = JOURNEY_NAMES.every((journey) => group.get(journey) === true);
      group.clear();
      if (!passed) {
        firstPassing = undefined;
        lastPassingStart = undefined;
        return;
      }
      // Compare check starts so variable request duration does not appear as
      // a missed tick. Allow half an interval of scheduling drift.
      if (lastPassingStart !== undefined && beganAt - lastPassingStart > timing.journey_interval_ms * 1.5) {
        firstPassing = undefined;
      }
      lastPassingStart = beganAt;
      firstPassing ??= checkedAt;
      if (checkedAt - firstPassing >= timing.verify_hold_ms) finish(firstPassing);
    });
  });
}
