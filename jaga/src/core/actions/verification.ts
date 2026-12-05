import { JOURNEY_NAMES, TIMINGS, type Environment, type JourneyName, type LiveEvent } from '../../../../shared/src/contracts.ts';

type Subscribe = (listener: (event: LiveEvent) => void) => () => void;

export function verifyJourneys(env: Environment, subscribe: Subscribe): Promise<number | undefined> {
  const started = Date.now();
  const timing = TIMINGS[env];
  return new Promise((resolve) => {
    let firstPassing: number | undefined;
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
      if (name === 'menu') group.clear();
      if (!JOURNEY_NAMES.includes(name) || typeof payload.duration_ms !== 'number'
        || checkedAt - payload.duration_ms < started) return;
      group.set(name, payload.ok === true);
      if (name !== 'checkout') return;

      if (!JOURNEY_NAMES.every((journey) => group.get(journey) === true)) {
        firstPassing = undefined;
        return;
      }
      firstPassing ??= checkedAt;
      if (checkedAt - firstPassing >= timing.verify_hold_ms) finish(firstPassing);
    });
  });
}
