import { EVENT_TYPES, JAGA_PATHS, type EventType, type LiveEvent } from '../../shared/src/contracts.ts';

type Connection = 'connecting' | 'live' | 'reconnecting';

export interface LiveFeed {
  connection: Connection;
  events: { sequence: number; event: LiveEvent }[];
}

export const initialFeed: LiveFeed = { connection: 'connecting', events: [] };
const recentEventLimit = 50;
const eventTypes = new Set<string>(EVENT_TYPES);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decodeEvent(data: string): LiveEvent | undefined {
  try {
    const event: unknown = JSON.parse(data);
    if (isRecord(event) && typeof event.type === 'string' && eventTypes.has(event.type)
        && typeof event.t === 'string' && isRecord(event.payload)) {
      return { type: event.type as EventType, t: event.t, payload: event.payload };
    }
  } catch {
    // A malformed message should not interrupt the connection.
  }
}

export function subscribeToLiveEvents(onChange: (feed: LiveFeed) => void): () => void {
  let feed = initialFeed;
  let sequence = 0;
  const source = new EventSource(JAGA_PATHS.stream);

  function update(nextFeed: LiveFeed) {
    feed = nextFeed;
    onChange(feed);
  }

  const open = () => update({ ...feed, connection: 'live' });
  const error = () => update({ ...feed, connection: 'reconnecting' });
  const message = ({ data }: MessageEvent<string>) => {
    const event = decodeEvent(data);
    if (event) {
      sequence += 1;
      update({ ...feed, events: [{ sequence, event }, ...feed.events].slice(0, recentEventLimit) });
    }
  };

  source.addEventListener('open', open);
  source.addEventListener('error', error);
  source.addEventListener('message', message);
  onChange(feed);

  return () => {
    source.removeEventListener('open', open);
    source.removeEventListener('error', error);
    source.removeEventListener('message', message);
    source.close();
  };
}
