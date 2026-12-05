import type { LiveEvent } from '../../../../shared/src/contracts.ts';
import type { createEvents } from '../../core/api/events.ts';

export function observe<T>(
  events: Pick<ReturnType<typeof createEvents>, 'subscribe'>, read: (event?: LiveEvent) => T | undefined,
  signal: AbortSignal, timeoutMs: number,
): Promise<T | undefined> {
  if (signal.aborted) return Promise.resolve(undefined);
  const immediate = read();
  if (immediate !== undefined) return Promise.resolve(immediate);

  return new Promise((resolve, reject) => {
    function stop() {
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener('abort', abort);
    }
    function abort() {
      stop();
      resolve(undefined);
    }
    const timer = setTimeout(abort, timeoutMs);
    const unsubscribe = events.subscribe(event => {
      try {
        const found = read(event);
        if (found === undefined) return;
        stop();
        resolve(found);
      } catch (error) {
        stop();
        reject(error);
      }
    });
    signal.addEventListener('abort', abort, { once: true });
  });
}
