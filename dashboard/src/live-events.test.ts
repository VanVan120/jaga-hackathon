import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { JAGA_PATHS, type LiveEvent } from '../../shared/src/contracts.ts';
import { subscribeToLiveEvents, type LiveFeed } from './live-events.ts';

class TestEventSource extends EventTarget {
  static current: TestEventSource;
  closed = false;

  constructor(readonly url: string) {
    super();
    TestEventSource.current = this;
  }

  close() {
    this.closed = true;
  }

  send(data: string) {
    this.dispatchEvent(new MessageEvent('message', { data }));
  }
}

const journey: LiveEvent = {
  type: 'journey.sample',
  t: '2026-12-05T02:00:00.000Z',
  payload: { journey: 'checkout', ok: true },
};
const incident: LiveEvent = {
  type: 'incident.opened',
  t: '2026-12-05T02:00:02.000Z',
  payload: { id: 'sample-incident' },
};

beforeEach(() => vi.stubGlobal('EventSource', TestEventSource));
afterEach(() => vi.unstubAllGlobals());

describe('live event feed', () => {
  it('opens the contract stream and exposes received events newest first', () => {
    const onChange = vi.fn<(feed: LiveFeed) => void>();
    const unsubscribe = subscribeToLiveEvents(onChange);
    const source = TestEventSource.current;

    expect(source.url).toBe(JAGA_PATHS.stream);
    source.dispatchEvent(new Event('open'));
    source.send(JSON.stringify(journey));
    expect(onChange.mock.lastCall?.[0].events.map(({ event }) => event)).toEqual([journey]);
    source.send(JSON.stringify(incident));
    expect(onChange.mock.lastCall?.[0].events.map(({ event }) => event)).toEqual([incident, journey]);
    unsubscribe();
  });

  it('reports a lost connection and updates when the stream reconnects', () => {
    const onChange = vi.fn<(feed: LiveFeed) => void>();
    const unsubscribe = subscribeToLiveEvents(onChange);
    const source = TestEventSource.current;

    expect(onChange.mock.lastCall?.[0].connection).toBe('connecting');
    source.dispatchEvent(new Event('open'));
    expect(onChange.mock.lastCall?.[0].connection).toBe('live');
    source.dispatchEvent(new Event('error'));
    expect(onChange.mock.lastCall?.[0].connection).toBe('reconnecting');
    source.dispatchEvent(new Event('open'));
    expect(onChange.mock.lastCall?.[0].connection).toBe('live');
    unsubscribe();
  });

  it('keeps the last 50 valid events and ignores malformed frames', () => {
    const onChange = vi.fn<(feed: LiveFeed) => void>();
    const unsubscribe = subscribeToLiveEvents(onChange);
    const source = TestEventSource.current;

    source.send('{malformed');
    source.send(JSON.stringify({ ...journey, payload: null }));
    source.send(JSON.stringify({ ...journey, type: 'unknown.event' }));
    expect(onChange.mock.lastCall?.[0].events).toEqual([]);

    for (let index = 0; index < 51; index++) {
      source.send(JSON.stringify({ ...journey, payload: { ...journey.payload, index } }));
    }

    const events = onChange.mock.lastCall?.[0].events;
    expect(events).toHaveLength(50);
    expect(events?.[0].event.payload.index).toBe(50);
    expect(events?.at(-1)?.event.payload.index).toBe(1);
    unsubscribe();
  });

  it('closes the connection and stops updates on unsubscribe', () => {
    const onChange = vi.fn<(feed: LiveFeed) => void>();
    const unsubscribe = subscribeToLiveEvents(onChange);
    const source = TestEventSource.current;

    unsubscribe();
    onChange.mockClear();
    source.send(JSON.stringify(journey));
    source.dispatchEvent(new Event('error'));

    expect(source.closed).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });
});
