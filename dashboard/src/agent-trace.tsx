import React from 'react';
import {
  ACTION_NAMES, BREAK_PATHS, FEATURE_FLAGS, INCIDENT_STATUSES, INVESTIGATOR_TIMEOUT_MS, JAGA_PATHS,
  JOURNEY_NAMES, SECRET_KEY_PARTS, TIMINGS, TRUST_LEVELS,
  type Incident, type JourneyName, type LiveEvent, type TrustLevel,
} from '../../shared/src/contracts.ts';
import { DEMO_FAILURES, PROVIDER_BACK } from './demo.ts';
import { subscribeToLiveEvents } from './live-events.ts';
import { nonnegativeNumber, record, textField, timestamp } from './record-fields.ts';

type Fields = Record<string, unknown>;
interface TraceEntry {
  type: LiveEvent['type'] | 'guard.proposal';
  t: string;
  payload: Fields;
}
interface Trigger {
  journey: JourneyName;
  count: number;
}
export interface AgentIncident {
  id: string;
  opened_at: string;
  status: Incident['status'];
  path?: NonNullable<Incident['path']>;
  runbook_id?: string;
  runbookTitle?: string;
  level?: TrustLevel;
  human_needed?: boolean;
  time_to_repair_s?: number;
  trigger?: Trigger;
  change?: 'release' | 'config';
  entries: TraceEntry[];
}

const incidentEvents = new Set<LiveEvent['type']>([
  'incident.step', 'investigator.progress', 'approval.requested', 'approval.decided',
  'action.started', 'action.finished', 'verify.passed', 'verify.failed', 'incident.resolved',
  'incident.escalated', 'runbook.created',
]);
const breakNames = [
  ...Object.values(BREAK_PATHS).map(path => path.split('/').at(-1)!.replaceAll('-', '[-_]')),
  ...DEMO_FAILURES.map(failure => failure.label), PROVIDER_BACK.label,
];
const identifier = /^[a-z0-9_\-]+$/i;
const sensitiveText = new RegExp(
  `(?:\\b(?:${breakNames.join('|')})\\b|\\b[\\w.-]*(?:${SECRET_KEY_PARTS.join('|')})[\\w.-]*\\s*["']?\\s*[:=]|\\b(?:bearer|basic)\\s+[\\w./+=-]+|\\b(?:sk|ghp|github_pat)[_-][\\w-]{8,}|https?://[^/\\s]*@)`, 'i',
);

export function safeTraceText(value: unknown): string | undefined {
  const text = textField(value);
  return text && !sensitiveText.test(text) ? text : undefined;
}

function records(value: unknown): Fields[] {
  return Array.isArray(value) ? value.flatMap(item => record(item) ?? []) : [];
}

function byTime(left: { t: string }, right: { t: string }) {
  return Date.parse(left.t) - Date.parse(right.t);
}

function eventKey({ type, t, payload }: TraceEntry) {
  const fields = Object.entries(payload).filter(([key]) => key !== 'incident_id' && key !== 't')
    .sort(([left], [right]) => left.localeCompare(right));
  return JSON.stringify([type, t, fields]);
}

function approvalEntry(payload: Fields): TraceEntry['type'] | undefined {
  switch (payload.type) {
    case 'proposal': return 'guard.proposal';
    case 'approval': return 'approval.decided';
    case 'action': return 'action.finished';
    case 'verification': return payload.ok === true ? 'verify.passed' : payload.ok === false ? 'verify.failed' : undefined;
  }
}

function auditEntries(audit: Fields[], live: TraceEntry[]): TraceEntry[] {
  return audit.flatMap(payload => {
    const type = approvalEntry(payload);
    if (!type || !timestamp(payload.t)) return [];
    const t = payload.t;
    const seen = live.some(entry => entry.type === type && (payload.approval_id
      ? entry.payload.approval_id === payload.approval_id
      : entry.payload.action === payload.action && Math.abs(Date.parse(entry.t) - Date.parse(t)) < 500));
    return seen ? [] : [{ type, t, payload }];
  });
}

function triggerFromChecks(journeys: Fields | undefined, live: LiveEvent[], openedAt: string): Trigger | undefined {
  const triggered = JOURNEY_NAMES.flatMap(journey => {
    const snapshot = records(journeys?.[journey]);
    const updates = live.flatMap(({ type, t, payload }) =>
      type === 'journey.sample' && payload.journey === journey ? [{ ...payload, t }] : []);
    const checks = new Map<string, { t: string; ok: boolean }>();
    for (const sample of [...snapshot, ...updates]) {
      const payload = record(sample.payload) ?? sample;
      if (payload.sample !== true && payload.env !== 'staging' && timestamp(sample.t)
        && Date.parse(sample.t) <= Date.parse(openedAt) && typeof payload.ok === 'boolean') {
        checks.set(sample.t, { t: sample.t, ok: payload.ok });
      }
    }
    const ordered = [...checks.values()].sort(byTime);
    const failed = ordered.slice(ordered.findLastIndex(check => check.ok) + 1);
    return failed.length >= TIMINGS.prod.failures_to_open
      ? [{ journey, count: failed.length, started: failed[0].t }] : [];
  }).sort((left, right) => left.started.localeCompare(right.started));
  return triggered[0];
}

export function readAgentTrace(state: unknown, events: LiveEvent[]): AgentIncident[] {
  const snapshot = record(state);
  const byId = new Map<string, Fields>();
  const usable = events.filter(({ t, payload }) => payload.sample !== true && payload.env !== 'staging' && timestamp(t));
  const byIncident = new Map<string, TraceEntry[]>();
  for (const event of usable) {
    const incident = record(event.payload.incident);
    const id = textField(event.payload.incident_id) ?? textField(incident?.id);
    if (!id || !identifier.test(id) || incident?.env === 'staging') continue;
    if (event.type === 'incident.opened') {
      byId.set(id, { ...incident, id, opened_at: incident?.opened_at ?? event.t, status: 'open' });
    }
    if (incidentEvents.has(event.type)) {
      const existing = byIncident.get(id);
      if (existing) existing.push(event);
      else byIncident.set(id, [event]);
    }
  }
  for (const item of records(snapshot?.incidents)) {
    if (typeof item.id === 'string' && identifier.test(item.id) && item.env === 'prod' && item.sample !== true) {
      byId.set(item.id, item);
    }
  }
  const runbooks = records(snapshot?.runbooks);
  const audit = records(snapshot?.audit);
  return [...byId].flatMap(([id, raw]) => {
    if (!timestamp(raw.opened_at)) return [];
    const opened_at = raw.opened_at;
    const live = byIncident.get(id) ?? [];
    const persisted = records(raw.steps).flatMap<TraceEntry>(payload => timestamp(payload.t)
      ? [{ t: payload.t, type: 'incident.step', payload }] : []);
    const deduped = new Map<string, TraceEntry>();
    const history = auditEntries(audit.filter(item => item.incident_id === id), live);
    for (const entry of [...persisted, ...live, ...history]) deduped.set(eventKey(entry), entry);
    const entries = [...deduped.values()].sort((left, right) => byTime(left, right)
      || Number(right.type === 'guard.proposal') - Number(left.type === 'guard.proposal'));
    const terminal = entries.findLast(entry => entry.type === 'incident.resolved' || entry.type === 'incident.escalated');
    const created = live.find(entry => entry.type === 'runbook.created');
    const runbook_id = textField(raw.runbook_id) ?? textField(created?.payload.runbook_id);
    const runbook = runbook_id ? runbooks.find(item => item.id === runbook_id && item.sample !== true) : undefined;
    const decision = entries.findLast(({ type }) => type === 'approval.requested' || type === 'guard.proposal');
    const level = TRUST_LEVELS.find(value => value === decision?.payload.level);
    const reportedPath = raw.path === 'fast' || raw.path === 'slow' ? raw.path : undefined;
    const hasInvestigator = entries.some(({ type, payload }) => type === 'investigator.progress'
      || (type === 'incident.step' && payload.detail === 'Reviewing the shop evidence.'));
    const change = record(raw.signature)?.change_correlation;
    const latestStatus = entries.findLast(({ type, payload }) => type === 'incident.step' && typeof payload.status === 'string');
    const time_to_repair_s = nonnegativeNumber(terminal?.payload.time_to_repair_s) ?? nonnegativeNumber(raw.time_to_repair_s);
    const human_needed = entries.some(({ type }) => type === 'approval.decided')
      || (typeof raw.human_needed === 'boolean' ? raw.human_needed : undefined);
    const status = terminal?.type === 'incident.resolved' ? 'resolved' : terminal?.type === 'incident.escalated' ? 'escalated'
      : INCIDENT_STATUSES.find(value => value === (latestStatus?.payload.status ?? raw.status)) ?? 'open';
    const incident: AgentIncident = {
      id, opened_at, status, runbook_id,
      path: reportedPath ?? (hasInvestigator ? 'slow' : undefined),
      runbookTitle: safeTraceText(runbook?.title ?? created?.payload.title),
      level: decision?.payload.ok === false ? undefined : level,
      human_needed, time_to_repair_s, entries,
      trigger: triggerFromChecks(record(snapshot?.journeys), usable, opened_at),
      change: change === 'release' || change === 'config' ? change : undefined,
    };
    return [incident];
  }).sort((left, right) => Date.parse(right.opened_at) - Date.parse(left.opened_at));
}

export function subscribeToAgentTrace(onChange: (incidents: AgentIncident[]) => void) {
  let state: unknown;
  let events: LiveEvent[] = [];
  let sequence = 0;
  let generation = 0;
  let refreshPending = false;
  let request: AbortController | undefined;
  let closed = false;
  const update = () => onChange(readAgentTrace(state, events));
  async function refresh() {
    if (closed) return;
    if (request) {
      refreshPending = true;
      return;
    }
    const pending = new AbortController();
    request = pending;
    const reset = generation;
    try {
      const response = await fetch(JAGA_PATHS.state, { signal: AbortSignal.any([pending.signal, AbortSignal.timeout(5_000)]) });
      if (!response.ok) return;
      const snapshot: unknown = await response.json();
      if (!closed && reset === generation) {
        state = snapshot;
        update();
      }
    } catch {
      // Stream events continue to show progress if the snapshot request is interrupted.
    } finally {
      request = undefined;
      if (refreshPending) {
        refreshPending = false;
        void refresh();
      }
    }
  }

  let connection: string | undefined;
  const stop = subscribeToLiveEvents(feed => {
    if (feed.connection !== connection) {
      connection = feed.connection;
      if (connection === 'live') void refresh();
    }
    const latest = feed.events[0];
    if (!latest || latest.sequence <= sequence) return;
    sequence = latest.sequence;
    const { event } = latest;
    if (event.payload.sample === true || event.payload.env === 'staging') return;
    if (event.type === 'state.reset') {
      generation++;
      request?.abort();
      state = undefined;
      events = [];
      update();
    } else if (event.type === 'journey.sample') {
      events.push(event);
      const recent = events.filter(item => item.type === 'journey.sample');
      if (recent.length > 600) events = events.filter(item => item !== recent[0]);
    } else if (event.type === 'incident.opened' || incidentEvents.has(event.type)) {
      events.push(event);
      update();
      if (event.type !== 'investigator.progress') void refresh();
    }
  });
  update();
  void refresh();
  return () => {
    closed = true;
    request?.abort();
    stop();
  };
}

export const trustLabel: Record<TrustLevel, string> = { shadow: 'Shadow', ask: 'Ask first', auto: 'Automatic' };
export const triggerLabel = (trigger: Trigger) => `${trigger.count} failed ${trigger.journey} checks`;
export const investigatorSettings = `Read-only sandbox · No network · stdin closed · ${INVESTIGATOR_TIMEOUT_MS / 1000} s limit`;

export function readAction(fields: Fields) {
  const action = ACTION_NAMES.find(value => value === fields.action);
  if (!action) return;
  const params = record(fields.action_params);
  const version = nonnegativeNumber(params?.version);
  const to_release = nonnegativeNumber(params?.to_release);
  const flag = FEATURE_FLAGS.find(value => value === params?.flag);
  const value = typeof params?.value === 'boolean' ? params.value : undefined;
  if (action === 'restore_config' && version !== undefined) return { action, params: { version }, note: `version ${version}` };
  if (action === 'rollback_release' && to_release !== undefined) return { action, params: { to_release }, note: `release ${to_release}` };
  if (action === 'set_flag' && flag && value !== undefined) return { action, params: { flag, value }, note: `pay at pickup ${value ? 'on' : 'off'}` };
  return { action, params: {} };
}

interface Row { t: string; label: string; text: string }

function rowsFor(incident: AgentIncident): Row[] {
  const { entries, opened_at, trigger, path, level } = incident;
  const triggered = trigger ? `${triggerLabel(trigger)} in a row` : 'Incident detected';
  const rows: Row[] = [{ t: opened_at, label: 'TRIGGERED', text: triggered }];
  const hasVerify = entries.some(({ type }) => type === 'verify.passed');
  let evidenceShown = false;
  let routeShown = false;
  for (const { type, t, payload } of entries) {
    const add = (label: string, text: string) => rows.push({ t, label, text });
    const action = readAction(payload);
    const repair = action ? [action.action, action.note].filter(Boolean).join(' → ') : 'Repair';
    const reason = safeTraceText(payload.reason);
    if (type === 'incident.step') {
      if (payload.status === 'investigating' && !evidenceShown) {
        evidenceShown = true;
        add('EVIDENCE', 'Shop evidence collected');
        if (incident.change) add('WHAT CHANGED', incident.change === 'config'
          ? 'A recent settings change correlated with the failure.' : 'A recent release correlated with the failure.');
      } else if (payload.detail === 'Reviewing the shop evidence.') {
        routeShown = true;
        add('ROUTE', 'Slow path · no known fix confirmed');
        const producedOutput = entries.some(entry => entry.type === 'investigator.progress' || entry.payload.likelihood);
        if (producedOutput) add('CODEX CALLED', investigatorSettings);
      } else if (action) {
        if (path === 'fast' && !routeShown) {
          routeShown = true;
          const title = incident.runbookTitle ? ` “${incident.runbookTitle}”` : '';
          const trust = level ? ` (${trustLabel[level]})` : '';
          add('ROUTE', `known fix${title}${trust} → no Codex run`);
        }
        add(path === 'slow' ? 'CODEX ANSWER' : 'PROPOSED', repair);
      } else if (payload.evidence) add('EVIDENCE', safeTraceText(payload.evidence) ?? '—');
      else if (payload.cause) add('CAUSE', safeTraceText(payload.cause) ?? '—');
    } else if (type === 'investigator.progress') add('CODEX', safeTraceText(payload.detail) ?? '—');
    else if (type === 'guard.proposal') {
      add('GUARD', payload.ok === true ? `Allowed · ${repair}` : reason ? `Refused · ${reason}` : 'Refused');
      if (payload.ok === true && payload.approval_id && !entries.some(entry =>
        entry.type === 'approval.requested' && entry.payload.approval_id === payload.approval_id)) {
        add('ASK OWNER', 'Ask first · approval requested');
      }
    }
    else if (type === 'approval.requested') {
      if (!entries.some(entry => entry.type === 'guard.proposal' && entry.payload.approval_id === payload.approval_id)) {
        add('GUARD', 'Allowed');
      }
      add('ASK OWNER', 'Ask first · approval requested');
    } else if (type === 'approval.decided' && (payload.decision === 'approve' || payload.decision === 'deny')) {
      add('OWNER', payload.decision === 'approve' ? 'Approved' : 'Declined');
    } else if (type === 'action.started') add('ACTION', `${repair} started`);
    else if (type === 'action.finished') add('ACTION', `${repair} ${payload.ok === true ? 'finished OK' : payload.ok === false ? 'failed' : 'finished'}`);
    else if (type === 'verify.passed') add('VERIFIED', 'Customer checks stayed healthy');
    else if (type === 'verify.failed') add('VERIFY FAILED', 'Customer checks failed to stay healthy');
    else if (type === 'incident.resolved') {
      const seconds = incident.time_to_repair_s;
      add('RESOLVED', seconds === undefined ? 'Repair verified' : `Fixed in ${seconds} s`);
    } else if (type === 'incident.escalated') add('ESCALATED', reason ?? 'Owner or developer help needed');
    else if (type === 'runbook.created') add('LEARNED', safeTraceText(payload.title) ?? 'Runbook written');
  }
  if (incident.status === 'resolved' && !entries.some(entry => entry.type === 'incident.resolved')) {
    const resolved = entries.findLast(({ type, payload }) => type === 'incident.step' && payload.status === 'resolved');
    if (resolved) rows.push({ t: resolved.t, label: 'RESOLVED', text: incident.time_to_repair_s === undefined
      ? (hasVerify ? 'Repair verified' : 'Resolved') : `Fixed in ${incident.time_to_repair_s} s` });
  }
  return rows;
}

const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const rowColor: Record<string, string> = {
  TRIGGERED: 'var(--failing)', 'CODEX CALLED': 'var(--agent-purple)', CODEX: 'var(--agent-purple)',
  'CODEX ANSWER': 'var(--agent-purple)', GUARD: 'var(--agent-blue)', OWNER: 'var(--agent-blue)',
  'ASK OWNER': 'var(--agent-blue)', VERIFIED: 'var(--healthy)', RESOLVED: 'var(--healthy)', LEARNED: 'var(--healthy)',
};
export function AgentTrace({ incidents, incident, selectedId, onSelect, selected = true }: {
  incidents: AgentIncident[];
  incident?: AgentIncident;
  selectedId?: string;
  onSelect?: (id: string) => void;
  selected?: boolean;
}) {
  const current = incident ?? incidents[0];
  return (
    <section className="pane agent-trace" id="panel-timeline" role={selected ? 'tabpanel' : undefined}
      aria-labelledby={selected ? 'tab-timeline' : 'agent-trace-title'} tabIndex={selected ? 0 : undefined}>
      <h2 className="pane-title" id="agent-trace-title">Live agent trace</h2>
      {incidents.length > 1 && (
        <label className="agent-trace-picker">
          Incident <select value={selectedId ?? ''} onChange={event => onSelect?.(event.currentTarget.value)}>
            <option value="">Latest incident</option>
            {incidents.map(({ id, opened_at }) => (
              <option key={id} value={id}>{new Date(opened_at).toLocaleString()}</option>
            ))}
          </select>
        </label>
      )}
      {current ? (
        <ol className="timeline agent-trace-lines" aria-live="polite" aria-relevant="additions">
          {rowsFor(current).map(({ t, label, text }, index) => (
            <li key={`${current.id}:${t}:${index}`} className="timeline-line">
              <time dateTime={t}>{clock.format(new Date(t))} <small>+{((Date.parse(t) - Date.parse(current.opened_at)) / 1000).toFixed(1)}s</small></time>
              <span><b style={{ color: rowColor[label] }}>{label}</b> {text}</span>
            </li>
          ))}
        </ol>
      ) : <p className="empty">Waiting for the first incident. Press a break button.</p>}
    </section>
  );
}

export const agentPanelStyles = `
  .agent-panels {
    --agent-purple: #6937b4;
    --agent-blue: #15518a;
    display: grid;
    grid-template-columns: minmax(11rem, .85fr) minmax(20rem, 2.45fr) minmax(14rem, 1.15fr) minmax(11rem, .9fr);
    gap: .875rem;
    align-items: start;
  }
  [data-theme='dark'] .agent-panels { --agent-purple: #d6b7ff; --agent-blue: #a8d9ff; }
  .agent-headline { margin-bottom: .875rem; }
  .agent-headline ol { list-style: none; padding: 0; margin: 0; display: flex; gap: .5rem 2rem; flex-wrap: wrap; }
  .agent-headline strong { font-size: clamp(1.75rem, 3vw, 2.875rem); font-variant-numeric: tabular-nums; }
  .agent-trace .timeline-line { grid-template-columns: 5.25rem minmax(0, 1fr); font-size: 1rem; }
  .agent-trace .timeline-line time { font-size: .875rem; white-space: nowrap; }
  .agent-trace .timeline-line time small { display: block; font-size: .8rem; }
  .agent-trace .timeline-line b { display: block; font-size: .8rem; letter-spacing: .025em; }
  .agent-trace-picker { display: flex; align-items: center; gap: .5rem; margin-bottom: .75rem; }
  .agent-trace-picker select { min-width: 0; max-width: 100%; font: inherit; color: var(--text); background: var(--background); }
  .agent-call dt { font-weight: 700; margin-top: .65rem; }
  .agent-call ul { margin: .25rem 0; padding-inline-start: 1.15rem; }
  .agent-call p { margin-top: .75rem; }
  @media (max-width: 76rem) {
    .agent-panels { grid-template-columns: minmax(16rem, 1.6fr) minmax(13rem, 1fr); }
    .agent-panels .dashboard-view { grid-column: 1; grid-row: 1 / span 2; }
    .agent-panels .agent-call { grid-column: 2; grid-row: 1; }
    .agent-panels .owner-pane { grid-column: 2; grid-row: 2; }
  }
  @media (max-width: 42rem) {
    .agent-panels { grid-template-columns: minmax(0, 1fr); }
    .agent-panels .dashboard-view { grid-row: 1; }
    .agent-panels .agent-call { grid-column: 1; grid-row: 2; }
    .agent-panels .owner-pane { grid-column: 1; grid-row: 3; }
  }
`;
