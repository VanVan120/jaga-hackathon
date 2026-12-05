import type { EventType, LiveEvent } from '../../../../shared/src/contracts.ts';
import { sampleEventStream } from '../../sample-events.ts';

const realEventTypes: ReadonlySet<EventType> = new Set([
  'journey.sample', 'incident.opened', 'incident.step', 'incident.resolved', 'incident.escalated', 'state.reset',
  'runbook.created', 'drill.started', 'drill.finished', 'ladder.changed', 'investigator.progress', 'owner.message', 'approval.requested', 'approval.decided', 'action.started', 'action.finished', 'verify.passed', 'verify.failed',
]);

export function createEvents() {
  const listeners = new Set<(event: LiveEvent) => void>();
  const pending: LiveEvent[] = [];
  let publishing = false;

  function subscribe(listener: (event: LiveEvent) => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  }

  function publish(event: LiveEvent) {
    pending.push(event);
    if (publishing) return;
    publishing = true;
    try {
      // Finish delivering each event before delivering any events its listeners publish.
      for (const next of pending) {
        for (const listener of listeners) {
          try {
            listener(next);
          } catch (error) {
            console.error('Unable to deliver a Jaga event', error);
          }
        }
      }
    } finally {
      pending.length = 0;
      publishing = false;
    }
  }

  function stream(): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const samples = sampleEventStream().getReader();
    let unsubscribe: () => void;
    let closed = false;

    return new ReadableStream({
      async start(controller) {
        unsubscribe = subscribe((event) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)));
        while (!closed) {
          const chunk = await samples.read();
          if (closed || chunk.done) break;
          if ((controller.desiredSize ?? 0) <= 0) continue;
          const frames = decoder.decode(chunk.value).trim().split('\n\n');
          const remaining = frames.filter((frame) => {
            const sample = JSON.parse(frame.slice('data: '.length)) as LiveEvent;
            return !realEventTypes.has(sample.type);
          });
          if (remaining.length) controller.enqueue(encoder.encode(`${remaining.join('\n\n')}\n\n`));
        }
      },
      async cancel() {
        closed = true;
        unsubscribe();
        await samples.cancel();
      },
    });
  }

  return { subscribe, publish, stream };
}
