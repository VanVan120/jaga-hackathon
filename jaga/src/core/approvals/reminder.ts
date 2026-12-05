export function approvalReminders(stillWaiting: (incidentId: string) => boolean | undefined, remind: (id: string) => void) {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();

  function cancel(id: string) {
    clearTimeout(timers.get(id));
    timers.delete(id);
  }

  function schedule(id: string) {
    cancel(id);
    function due() {
      timers.delete(id);
      const waiting = stillWaiting(id);
      if (waiting === undefined) {
        // State is temporarily absent during reset. A committed reset clears this timer.
        const retry = setTimeout(due, 250);
        retry.unref();
        timers.set(id, retry);
      } else if (waiting) remind(id);
    }
    const timer = setTimeout(due, 30_000);
    timer.unref();
    timers.set(id, timer);
  }

  return { schedule, cancel, clear: () => { for (const id of timers.keys()) cancel(id); } };
}
