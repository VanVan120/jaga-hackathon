import { TIMINGS } from '../../../../shared/src/contracts.ts';

export function paymentRecovery(
  healthy: () => Promise<boolean>, revert: (id: string) => Promise<boolean>, notify: (id: string) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: string | undefined;

  function cancel() {
    clearTimeout(timer);
    current = undefined;
  }

  function monitor(id: string) {
    cancel();
    current = id;
    let healthySince: number | undefined;
    let lastSample: number | undefined;

    async function check() {
      const up = await healthy().catch(() => false);
      if (current !== id) return;
      const now = Date.now();
      if (!up || (lastSample !== undefined && now - lastSample > 2_500)) healthySince = undefined;
      lastSample = now;
      if (up) {
        healthySince ??= now;
        if (now - healthySince >= TIMINGS.prod.verify_hold_ms && await revert(id).catch(() => false)) {
          if (current === id) {
            cancel();
            notify(id);
          }
          return;
        }
      }
      if (current !== id) return;
      timer = setTimeout(() => { void check(); }, 1_000);
      timer.unref();
    }
    void check();
  }

  return { monitor, cancel, cancelFor: (id: string) => { if (current === id) cancel(); } };
}
