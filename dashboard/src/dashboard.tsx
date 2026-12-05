import React, { useRef, useState } from 'react';
import { JOURNEY_NAMES } from '../../shared/src/contracts.ts';
import { AgentPanels } from './agent-call-card.tsx';
import { fixedAloneShare, incidentIsActive, incidentStatusLabels, type DashboardModel, type DashboardSession, type TimelineIncident } from './dashboard-state.ts';
import { DashboardTabPanels, DashboardTabs, type DashboardTab } from './dashboard-tabs.tsx';
import { DemoControls } from './demo-controls.tsx';
import { OwnerPhone } from './owner-phone.tsx';
import type { Theme } from './theme.ts';

const journeyLabels = { menu: 'Menu', cart: 'Cart', checkout: 'Checkout' };
function percentage(count: number, total: number): string {
  return total ? `${Math.round(count / total * 100)}%` : '—';
}

function currentIncident(model: DashboardModel): TimelineIncident | undefined {
  const newestFirst = [...model.incidents, ...model.sampleIncidents]
    .sort((left, right) => Date.parse(right.opened_at) - Date.parse(left.opened_at));
  return newestFirst.find(incidentIsActive) ?? newestFirst[0];
}

function shopStatus(model: DashboardModel, incident: TimelineIncident | undefined): [string, string] {
  if (model.connection !== 'live') return ['waiting', model.connection === 'reconnecting' ? 'Reconnecting' : 'Connecting'];
  const latestChecks = JOURNEY_NAMES.map((name) => model.journeys[name].at(-1));
  if ((incident && incidentIsActive(incident)) || latestChecks.some((check) => check?.ok === false)) {
    return ['failing', 'Shop needs attention'];
  }
  if (latestChecks.every((check) => check?.ok)) return ['healthy', 'Healthy'];
  return ['waiting', 'Waiting for shop checks'];
}

function closeThemeMenu(menu: HTMLDetailsElement) {
  menu.open = false;
  menu.querySelector('summary')?.focus();
}

function Header({ model, incident, theme, onThemeChange, commands }: ViewProps & { incident?: TimelineIncident }) {
  const [state, label] = shopStatus(model, incident);
  const nextTheme = theme === 'light' ? 'dark' : 'light';

  return (
    <header className="header">
      <div className="header-content">
        <div className="brand">
          <img width="64" height="64" src={`/brand/baiki-mark-${theme}.png`} alt="" />
          <h1>Baiki</h1>
        </div>
        <dl className="summary">
          <div><dt>Shop status</dt><dd className="shop-status" data-status={state}>{label}</dd></div>
          <div><dt>Fixed alone</dt><dd>{fixedAloneShare(model)}</dd></div>
          <div><dt>Learned fixes</dt><dd>{model.details.runbooks.length}</dd></div>
        </dl>
        <div className="header-actions">
          <DemoControls key={model.resetVersion} model={model} commands={commands} />
          <details className="theme-menu" onKeyDown={({ key, currentTarget }) => {
            if (key === 'Escape' && currentTarget.open) closeThemeMenu(currentTarget);
          }}>
            <summary aria-label="Theme options">⋯</summary>
            <div className="theme-options">
              <button type="button" onClick={({ currentTarget }) => {
                onThemeChange(nextTheme);
                const menu = currentTarget.closest('details');
                if (menu) closeThemeMenu(menu);
              }}>{`Switch to ${nextTheme} mode`}</button>
            </div>
          </details>
        </div>
      </div>
    </header>
  );
}

const minutesShown = 5;
const millisecondsPerMinute = 60_000;

function minuteCharts(model: DashboardModel) {
  const checks = JOURNEY_NAMES.flatMap((journey) => model.journeys[journey].map((check) => ({ ...check, journey })));
  if (!checks.length) return { passes: [], failures: [] };

  const minuteOf = (time: string) => Math.floor(Date.parse(time) / millisecondsPerMinute);
  const latest = Math.max(...checks.map(({ t }) => minuteOf(t)));
  const first = latest - minutesShown + 1;
  const passes = Array<number>(minutesShown).fill(0);
  const failures = Array<number>(minutesShown).fill(0);
  for (const { t, ok, journey } of checks) {
    const minute = minuteOf(t) - first;
    if (minute < 0) continue;
    if (!ok) failures[minute] += 1;
    if (ok && journey === 'checkout') passes[minute] += 1;
  }
  return { passes, failures };
}

function MiniChart({ label, values }: { label: string; values: number[] }) {
  const maximum = Math.max(1, ...values);
  return (
    <figure className="mini-chart">
      <figcaption>{label}</figcaption>
      {values.length > 0 ? (
        <>
          <div className="plot" role="img" aria-label={`${label}, last five minutes: ${values.join(', ')}`}>
            {values.map((value, index) => (
              <span className="bar-track" key={index}>
                <span className="bar" style={{ height: `${value / maximum * 100}%` }} />
              </span>
            ))}
          </div>
          <p>{`Latest minute: ${values.at(-1)}`}</p>
        </>
      ) : <p>Waiting for checks</p>}
    </figure>
  );
}

function ShopPane({ model }: { model: DashboardModel }) {
  const charts = minuteCharts(model);
  return (
    <section className="pane" aria-labelledby="shop-title">
      <h2 className="pane-title" id="shop-title">The shop</h2>
      <h3>Customer checks</h3>
      <dl className="journeys">
        {JOURNEY_NAMES.map((name) => {
          const checks = model.journeys[name].slice(-30);
          return (
            <div key={name}>
              <dt>{journeyLabels[name]}</dt>
              <dd title={checks.length ? 'Last 30 checks' : 'No checks received'}>{percentage(checks.filter(({ ok }) => ok).length, checks.length)}</dd>
            </div>
          );
        })}
      </dl>
      <MiniChart label="Checkout passes / min" values={charts.passes} />
      <MiniChart label="Failed checks / min" values={charts.failures} />
    </section>
  );
}

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

function animateTimelineLine(row: HTMLLIElement) {
  if (row.dataset.live !== 'true' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  const listeners = new AbortController();
  function finish() {
    row.classList.remove('timeline-line-entering');
    listeners.abort();
  }

  row.addEventListener('animationend', finish, { signal: listeners.signal });
  row.addEventListener('animationcancel', finish, { signal: listeners.signal });
  row.classList.add('timeline-line-entering');
}

function IncidentPane({ incident, selected }: { incident?: TimelineIncident; selected: boolean }) {
  const displayedLines = useRef(new Set<string>());
  const occurrences = new Map<string, number>();

  return (
    <section className="pane incident-pane" id="panel-timeline" role={selected ? 'tabpanel' : undefined}
      aria-labelledby={selected ? 'tab-timeline' : 'incident-title'} tabIndex={selected ? 0 : undefined}>
      <h2 className="pane-title" id="incident-title">Incident timeline</h2>
      {incident ? (
        <>
          <div className="incident-heading">
            <h3>{`Incident ${incident.id}`}</h3>
            <p>{incidentStatusLabels[incident.status]}</p>
          </div>
          <ol className="timeline" aria-live="polite" aria-relevant="additions">
            {incident.lines.map(({ t, text, status, live }) => {
              const identity = JSON.stringify([incident.id, t, text, status]);
              const occurrence = (occurrences.get(identity) ?? 0) + 1;
              occurrences.set(identity, occurrence);
              const key = `${identity}-${occurrence}`;
              return (
                <li className="timeline-line" key={key} data-live={live || undefined} ref={(row) => {
                  if (!row || displayedLines.current.has(key)) return;
                  displayedLines.current.add(key);
                  animateTimelineLine(row);
                }}>
                  <time dateTime={t}>{timeFormatter.format(new Date(t))}</time>
                  <span>{text}</span>
                </li>
              );
            })}
          </ol>
        </>
      ) : <p className="empty">Waiting for the first incident. Press a break button.</p>}
    </section>
  );
}

interface ViewProps {
  model: DashboardModel;
  theme: Theme;
  onThemeChange: (theme: Theme) => void;
  commands?: DashboardSession;
}

export function DashboardView({ model, theme, onThemeChange, commands }: ViewProps) {
  const incident = currentIncident(model);
  return (
    <>
      <Header model={model} incident={incident} theme={theme} onThemeChange={onThemeChange} commands={commands} />
      <DashboardBody key={model.resetVersion} model={model} commands={commands} incident={incident} />
    </>
  );
}

function DashboardBody({ model, commands, incident }: Pick<ViewProps, 'model' | 'commands'> & { incident?: TimelineIncident }) {
  const [active, select] = useState<DashboardTab>('timeline');
  return (
    <main>
      {model.sample && <p className="sample-notice">Showing sample events</p>}
      <DashboardTabs active={active} select={select} />
      <AgentPanels
        selected={active === 'timeline'}
        shop={<ShopPane model={model} />}
        phone={<OwnerPhone model={model} commands={commands} />}
        initialTimeline={<IncidentPane incident={incident} selected={active === 'timeline'} />}
        renderTimeline={(timeline) => (
          <div className="dashboard-view">
            <DashboardTabPanels model={model} commands={commands} active={active} />
            {timeline}
          </div>
        )}
      />
    </main>
  );
}
