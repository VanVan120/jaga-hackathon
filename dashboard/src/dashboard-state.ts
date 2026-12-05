import {
  BREAK_PATHS, INCIDENT_STATUSES, JAGA_PATHS, JOURNEY_NAMES, type ApprovalDecision, type ApprovalRequest,
  type IncidentStatus, type JourneyName, type LiveEvent, type OwnerLanguage, type Settings,
} from '../../shared/src/contracts.ts';
import type { DashboardCommand, DemoFailurePath } from './demo.ts';
import { subscribeToLiveEvents, type LiveFeed } from './live-events.ts';
import { applyOwnerEvent, emptyOwner, markAnswered, ownerFromSnapshot, type OwnerState } from './owner-state.ts';

export interface JourneyCheck {
  t: string;
  ok: boolean;
}

interface TimelineLine {
  t: string;
  text: string;
  status?: IncidentStatus;
  statusOnly?: boolean;
}

export interface TimelineIncident {
  id: string;
  opened_at: string;
  status: IncidentStatus;
  statusAt: number;
  human_needed?: boolean;
  lines: TimelineLine[];
}

export interface DashboardModel {
  connection: LiveFeed['connection'];
  journeys: Record<JourneyName, JourneyCheck[]>;
  incidents: TimelineIncident[];
  runbookIds: string[];
  sample: boolean;
  owner: OwnerState;
  providerDown: boolean;
  pendingCommand?: DashboardCommand;
  commandError?: DashboardCommand;
  resetVersion: number;
}

const retainedChecks = 180;
const commandTimeoutMs: Record<DashboardCommand, number> = {
  language: 5_000,
  decision: 60_000,
  break: 10_000,
  reset: 5_000,
};
export const incidentStatusLabels: Record<IncidentStatus, string> = {
  open: 'Detected',
  investigating: 'Investigating',
  awaiting_approval: 'Waiting for approval',
  acting: 'Repairing',
  verifying: 'Checking the repair',
  resolved: 'Resolved',
  escalated: 'Help needed',
};

const stepLabels: Partial<Record<LiveEvent['type'], string>> = {
  'incident.step': 'Incident updated',
  'investigator.progress': 'Investigating',
  'approval.requested': 'Owner approval requested',
  'approval.decided': 'Owner answered',
  'action.started': 'Repair started',
  'action.finished': 'Repair attempted',
  'verify.passed': 'Shop checks passed',
  'verify.failed': 'Shop checks failed',
  'incident.resolved': 'Repair verified',
  'incident.escalated': 'Help needed',
};

const stepStatuses: Partial<Record<LiveEvent['type'], IncidentStatus>> = {
  'investigator.progress': 'investigating',
  'approval.requested': 'awaiting_approval',
  'action.started': 'acting',
  'action.finished': 'verifying',
  'incident.resolved': 'resolved',
  'incident.escalated': 'escalated',
};

export function emptyModel(): DashboardModel {
  return {
    connection: 'connecting',
    journeys: { menu: [], cart: [], checkout: [] },
    incidents: [],
    runbookIds: [],
    sample: false,
    owner: emptyOwner(),
    providerDown: false,
    resetVersion: 0,
  };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function timestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function isStatus(value: unknown): value is IncidentStatus {
  return INCIDENT_STATUSES.some((status) => status === value);
}

export function incidentIsActive(incident: TimelineIncident): boolean {
  return incident.status !== 'resolved' && incident.status !== 'escalated';
}

function textField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function checked(t: unknown, ok: unknown): JourneyCheck[] {
  return timestamp(t) && typeof ok === 'boolean' ? [{ t, ok }] : [];
}

function byTime(left: { t: string }, right: { t: string }): number {
  return Date.parse(left.t) - Date.parse(right.t);
}

function seededIncident(value: unknown): TimelineIncident[] {
  const incident = record(value);
  if (!incident || incident.env !== 'prod' || typeof incident.id !== 'string'
      || !timestamp(incident.opened_at) || !isStatus(incident.status)) return [];

  const lines: TimelineLine[] = [{ t: incident.opened_at, text: 'Incident detected' }];
  let statusAt = Date.parse(incident.opened_at);
  if (Array.isArray(incident.steps)) {
    for (const value of incident.steps) {
      const step = record(value);
      if (!step || !timestamp(step.t)) continue;
      const status = isStatus(step.status) ? step.status : undefined;
      const detail = textField(step.detail);
      const text = detail ?? (status && incidentStatusLabels[status]);
      statusAt = Math.max(statusAt, Date.parse(step.t));
      if (text) lines.push({ t: step.t, text, status, statusOnly: Boolean(status && !detail) });
    }
  }
  return [{
    id: incident.id,
    opened_at: incident.opened_at,
    status: incident.status,
    statusAt,
    human_needed: typeof incident.human_needed === 'boolean' ? incident.human_needed : undefined,
    lines: lines.sort(byTime),
  }];
}

function fromSnapshot(value: unknown): DashboardModel {
  const model = emptyModel();
  const snapshot = record(value);
  const journeys = record(snapshot?.journeys);
  for (const name of JOURNEY_NAMES) {
    const samples = journeys?.[name];
    if (!Array.isArray(samples)) continue;
    model.journeys[name] = samples.flatMap((value) => {
      const check = record(value);
      const payload = record(check?.payload) ?? check;
      return payload?.env === 'staging' ? [] : checked(check?.t, payload?.ok);
    }).slice(-retainedChecks);
  }
  if (Array.isArray(snapshot?.incidents)) model.incidents = snapshot.incidents.flatMap(seededIncident);
  if (Array.isArray(snapshot?.runbooks)) {
    const ids = snapshot.runbooks.map((runbook) => textField(record(runbook)?.id));
    model.runbookIds = [...new Set(ids.filter((id) => id !== undefined))];
  }
  model.owner = ownerFromSnapshot(snapshot?.owner_messages);
  return model;
}

function withIncident(model: DashboardModel, updated: TimelineIncident): DashboardModel {
  return {
    ...model,
    incidents: [...model.incidents.filter(({ id }) => id !== updated.id), updated],
  };
}

function mergeLine(lines: TimelineLine[], next: TimelineLine): TimelineLine[] {
  const sameStep = (line: TimelineLine) => line.t === next.t && line.status === next.status;
  if (lines.some((line) => sameStep(line) && line.text === next.text && line.statusOnly === next.statusOnly)) return lines;

  if (next.status) {
    if (next.statusOnly && lines.some(sameStep)) return lines;
    const placeholder = lines.findIndex((line) => sameStep(line) && line.statusOnly);
    if (placeholder !== -1) return lines.map((line, index) => index === placeholder ? next : line);
  }
  return [...lines, next].sort(byTime);
}

function resetDashboard(model: DashboardModel): DashboardModel {
  return {
    ...emptyModel(),
    connection: model.connection,
    owner: emptyOwner(model.owner.language),
    pendingCommand: model.pendingCommand,
    resetVersion: model.resetVersion + 1,
  };
}

function applyEvent(model: DashboardModel, event: LiveEvent): DashboardModel {
  const { payload, t, type } = event;
  if (type === 'state.reset') {
    return payload.sample === true ? model : resetDashboard(model);
  }
  if (payload.env === 'staging') return model;
  if (payload.sample === true) model = { ...model, sample: true };
  const owner = applyOwnerEvent(model.owner, event);
  if (owner !== model.owner) model = { ...model, owner };

  if (type === 'journey.sample') {
    const journey = JOURNEY_NAMES.find((name) => name === payload.journey);
    if (!journey || !timestamp(t) || typeof payload.ok !== 'boolean') return model;
    const previous = model.journeys[journey];
    if (previous.some((check) => check.t === t && check.ok === payload.ok)) return model;
    const checks = [...previous, { t, ok: payload.ok }].sort(byTime);
    return { ...model, journeys: { ...model.journeys, [journey]: checks.slice(-retainedChecks) } };
  }
  if (type === 'runbook.created') {
    const id = textField(payload.runbook_id) ?? textField(record(payload.runbook)?.id);
    return id && !model.runbookIds.includes(id) ? { ...model, runbookIds: [...model.runbookIds, id] } : model;
  }

  const incident = record(payload.incident);
  const id = textField(payload.incident_id) ?? textField(incident?.id) ?? textField(payload.id);
  if (!id || !timestamp(t) || incident?.env === 'staging') return model;
  const eventTime = Date.parse(t);
  const existing = model.incidents.find((item) => item.id === id);
  const reportedHumanNeeded = incident?.human_needed ?? payload.human_needed;
  const humanNeeded = typeof reportedHumanNeeded === 'boolean' ? reportedHumanNeeded : undefined;
  if (type === 'incident.opened') {
    if (existing && (payload.sample !== true || existing.opened_at === t)) return model;
    return withIncident(model, {
      id,
      opened_at: t,
      status: 'open',
      statusAt: eventTime,
      human_needed: humanNeeded,
      lines: [{ t, text: 'Incident detected' }],
    });
  }

  const eventStatus = stepStatuses[type];
  const payloadStatus = isStatus(payload.status) ? payload.status : undefined;
  const stepStatus = type === 'incident.step' ? payloadStatus : undefined;
  const fallback = stepStatus ? incidentStatusLabels[stepStatus] : stepLabels[type];
  if (!existing || !fallback) return model;

  const older = eventTime < existing.statusAt;
  const terminalEvent = type === 'incident.resolved' || type === 'incident.escalated';
  if (!incidentIsActive(existing) && eventStatus !== existing.status && (terminalEvent || !older)) return model;
  const reportedStatus = payloadStatus ?? eventStatus;
  const currentStatus = older ? undefined : reportedStatus;
  const newHumanNeeded = type === 'approval.decided' ? true : older ? undefined : humanNeeded;
  const detail = textField(payload.detail) ?? textField(payload.reason);
  return withIncident(model, {
    ...existing,
    status: currentStatus ?? existing.status,
    statusAt: currentStatus ? eventTime : existing.statusAt,
    human_needed: newHumanNeeded ?? existing.human_needed,
    lines: mergeLine(existing.lines, {
      t, text: detail ?? fallback, status: stepStatus, statusOnly: Boolean(stepStatus && !detail),
    }),
  });
}

export function createDashboardSession(onChange: (model: DashboardModel) => void) {
  let model = emptyModel();
  let pendingEvents: LiveEvent[] | undefined = [];
  let lastSequence = 0;
  const request = new AbortController();
  const lifetime = new AbortController();
  const unsubscribe = subscribeToLiveEvents(({ connection, events }) => {
    model = { ...model, connection };
    const latest = events[0];
    if (latest && latest.sequence > lastSequence) {
      lastSequence = latest.sequence;
      pendingEvents?.push(latest.event);
      model = applyEvent(model, latest.event);
      if (latest.event.type === 'state.reset' && latest.event.payload.sample !== true) request.abort();
    }
    onChange(model);
  });

  void fetch(JAGA_PATHS.state, { signal: request.signal })
    .then((response) => response.ok ? response.json() : undefined)
    .then((snapshot: unknown) => {
      if (request.signal.aborted || snapshot === undefined) return;
      const initial = fromSnapshot(snapshot);
      initial.connection = model.connection;
      initial.pendingCommand = model.pendingCommand;
      initial.commandError = model.commandError;
      initial.providerDown = model.providerDown;
      initial.owner = { ...initial.owner, language: model.owner.language, answered: model.owner.answered };
      model = (pendingEvents ?? []).reduce(applyEvent, initial);
      onChange(model);
    })
    .catch(() => { /* The stream can still populate the dashboard. */ })
    .finally(() => { pendingEvents = undefined; });

  async function post(
    command: DashboardCommand, path: string, updated: (current: DashboardModel) => DashboardModel,
    body?: ApprovalRequest | Pick<Settings, 'language'>,
    confirmedByStream?: (current: DashboardModel) => boolean,
  ) {
    if (lifetime.signal.aborted || model.pendingCommand) return;
    model = { ...model, pendingCommand: command, commandError: undefined };
    onChange(model);
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(commandTimeoutMs[command])]);
    try {
      const response = await fetch(path, {
        method: 'POST', signal,
        ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      if (!lifetime.signal.aborted) model = updated(model);
    } catch {
      if (!confirmedByStream?.(model)) model = { ...model, commandError: command };
    } finally {
      model = { ...model, pendingCommand: undefined };
      if (!lifetime.signal.aborted) onChange(model);
    }
  }

  return {
    stop() {
      request.abort();
      lifetime.abort();
      unsubscribe();
    },
    async selectLanguage(language: OwnerLanguage) {
      if (language === model.owner.language) return;
      await post('language', JAGA_PATHS.settings, (current) => ({
        ...current, owner: { ...current.owner, language },
      }), { language });
    },
    async answerApproval(id: string, decision: ApprovalDecision) {
      if (!model.owner.approvals.some((approval) => approval.id === id)) return;
      const path = JAGA_PATHS.approval.replace(':id', encodeURIComponent(id));
      await post('decision', path, (current) => ({ ...current, owner: markAnswered(current.owner, id) }),
        { decision }, (current) => current.owner.answered.includes(id));
    },
    async breakShop(path: DemoFailurePath) {
      const previousReset = model.resetVersion;
      await post('break', path, (current) => {
        if (current.resetVersion !== previousReset) return current;
        if (path === BREAK_PATHS.provider_down) return { ...current, providerDown: true };
        if (path === BREAK_PATHS.provider_up) return { ...current, providerDown: false };
        return current;
      });
    },
    async resetDemo(confirm = () => window.confirm('Reset the demo?')) {
      if (model.pendingCommand || lifetime.signal.aborted || !confirm()) return;
      const previousReset = model.resetVersion;
      await post('reset', JAGA_PATHS.reset, (current) => {
        request.abort();
        return current.resetVersion === previousReset ? resetDashboard(current) : current;
      }, undefined, (current) => current.resetVersion !== previousReset);
    },
  };
}

export type DashboardSession = ReturnType<typeof createDashboardSession>;

export function subscribeToDashboard(onChange: (model: DashboardModel) => void): () => void {
  return createDashboardSession(onChange).stop;
}
