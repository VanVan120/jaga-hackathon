import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import lightMark from '../../docs/brand/baiki-mark-light.png';
import darkMark from '../../docs/brand/baiki-mark-dark.png';
import { initialFeed, subscribeToLiveEvents } from './live-events.ts';
import './styles.css';

const connectionLabels = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
};

function Dashboard() {
  const [{ connection, events }, setFeed] = useState(initialFeed);
  useEffect(() => subscribeToLiveEvents(setFeed), []);

  return (
    <>
      <header className="header">
        <div className="header-content">
          <div className="brand">
            <picture>
              <source media="(prefers-color-scheme: dark)" srcSet={darkMark} />
              <img width="88" height="48" src={lightMark} alt="" />
            </picture>
            <div>
              <p className="brand-name">Baiki</p>
              <p className="tagline">Detect. Repair. Restore.</p>
            </div>
          </div>
          <p className="connection" data-connection={connection} role="status">
            {connectionLabels[connection]}
          </p>
        </div>
      </header>

      <main>
        <h1>Live events</h1>
        {events.length === 0 ? (
          <p className="empty">Waiting for events…</p>
        ) : (
          <ol className="event-list" aria-label="Recent events">
            {events.map(({ sequence, event }) => (
              <li className="event" key={sequence}>
                <div className="event-heading">
                  <h2>{event.type}</h2>
                  <time dateTime={event.t} title={event.t}>{formatTime(event.t)}</time>
                </div>
                <pre>{JSON.stringify(event.payload, null, 2)}</pre>
              </li>
            ))}
          </ol>
        )}
      </main>
    </>
  );
}

function formatTime(timestamp: string): string {
  const date = new Date(timestamp);
  return Number.isNaN(date.getTime()) ? timestamp : date.toLocaleTimeString();
}

createRoot(document.getElementById('root')!).render(<Dashboard />);
