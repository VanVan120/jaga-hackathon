import { OWNER_LANGUAGES, TRUST_LEVELS, type LiveEvent, type OwnerTranslations, type TrustLevel } from '../../shared/src/contracts.ts';
import { nonnegativeNumber, record, textField, timestamp } from './record-fields.ts';

interface LevelChange {
  t: string;
  from: TrustLevel;
  to: TrustLevel;
}

interface RunbookCard {
  id: string;
  title?: string;
  level?: TrustLevel;
  successes_in_a_row?: number;
  real_successes?: number;
  drills_passed?: number;
  history: LevelChange[];
}

interface IncidentReport {
  id: string;
  incidentId?: string;
  t: string;
  text: Partial<OwnerTranslations>;
}

export interface DashboardDetails {
  runbooks: RunbookCard[];
  reports: IncidentReport[];
  audit: (Record<string, unknown> & { t: string; type: string })[];
}

export function emptyDetails(): DashboardDetails {
  return { runbooks: [], reports: [], audit: [] };
}

function level(value: unknown): TrustLevel | undefined {
  return TRUST_LEVELS.find((item) => item === value);
}

function runbookFields(id: string, fields: Record<string, unknown>, previous?: RunbookCard): RunbookCard {
  return {
    id,
    title: textField(fields.title) ?? previous?.title,
    level: level(fields.level) ?? previous?.level,
    successes_in_a_row: nonnegativeNumber(fields.successes_in_a_row) ?? previous?.successes_in_a_row,
    real_successes: nonnegativeNumber(fields.real_successes) ?? previous?.real_successes,
    drills_passed: nonnegativeNumber(fields.drills_passed) ?? previous?.drills_passed,
    history: previous?.history ?? [],
  };
}

export function auditFromSnapshot(snapshot: Record<string, unknown> | undefined): DashboardDetails['audit'] {
  if (!Array.isArray(snapshot?.audit)) return [];
  // The server's tail is append-ordered, including entries written in the same millisecond.
  return snapshot.audit.slice().reverse().flatMap((value) => {
    const line = record(value);
    return line && timestamp(line.t) && typeof line.type === 'string' ? [{ ...line, t: line.t, type: line.type }] : [];
  }).sort((a, b) => Date.parse(b.t) - Date.parse(a.t));
}

export function detailsFromSnapshot(snapshot: Record<string, unknown> | undefined): DashboardDetails {
  const details = emptyDetails();
  details.audit = auditFromSnapshot(snapshot);
  if (Array.isArray(snapshot?.runbooks)) {
    const runbooks = new Map<string, RunbookCard>();
    for (const value of snapshot.runbooks) {
      const raw = record(value);
      const id = textField(raw?.id);
      if (raw && id) runbooks.set(id, runbookFields(id, raw));
    }
    details.runbooks = [...runbooks.values()];
  }
  return details;
}

function applyRunbookEvent(runbooks: RunbookCard[], { type, payload, t }: LiveEvent): RunbookCard[] {
  const raw = record(payload.runbook);
  const id = textField(payload.runbook_id) ?? textField(raw?.id);
  if (!id) return runbooks;
  const previous = runbooks.find((runbook) => runbook.id === id);
  if (type === 'drill.finished' && !previous) return runbooks;

  const from = level(payload.from);
  const to = level(payload.to);
  if (type === 'ladder.changed' && (!timestamp(t) || !from || !to || from === to)) return runbooks;
  const history = previous?.history ?? [];
  const advance = !history[0] || Date.parse(t) >= Date.parse(history[0].t);
  const fields = { ...payload, ...raw };
  const runbook = type === 'runbook.created' && previous
    ? runbookFields(id, previous, runbookFields(id, fields, previous))
    : runbookFields(id, advance ? fields : {}, previous);

  if (type === 'ladder.changed' && from && to) {
    const duplicate = history.some((change) => change.from === from && change.to === to && change.t === t);
    if (duplicate) return runbooks;
    if (advance) runbook.level = to;
    runbook.history = [...history, { t, from, to }]
      .sort((a, b) => Date.parse(b.t) - Date.parse(a.t)).slice(0, 5);
  }

  return previous ? runbooks.map((item) => item.id === id ? runbook : item) : [...runbooks, runbook];
}

function addReport(reports: IncidentReport[], { payload, t }: LiveEvent): IncidentReport[] {
  const incidentId = textField(payload.incident_id);
  const id = textField(payload.report_id) ?? incidentId;
  if (!id || !timestamp(t)) return reports;

  const body = record(payload.report) ?? payload;
  const previous = reports.find((report) => report.id === id);
  if (previous && Date.parse(t) < Date.parse(previous.t)) return reports;
  const text: Partial<OwnerTranslations> = {};
  for (const language of OWNER_LANGUAGES) {
    const translation = textField(body[language]);
    if (translation) text[language] = translation;
  }
  if (Object.keys(text).length === 0) return reports;
  const report: IncidentReport = { id, incidentId: incidentId ?? previous?.incidentId, t, text: { ...previous?.text, ...text } };
  return [report, ...reports.filter((item) => item.id !== id)].sort((a, b) => Date.parse(b.t) - Date.parse(a.t));
}

export function applyDetailsEvent(details: DashboardDetails, event: LiveEvent): DashboardDetails {
  const { type, payload } = event;
  if (payload.sample === true) return details;
  if (type === 'runbook.created' || type === 'ladder.changed' || type === 'drill.finished') {
    const runbooks = applyRunbookEvent(details.runbooks, event);
    return runbooks === details.runbooks ? details : { ...details, runbooks };
  }
  if (payload.env === 'staging' || type !== 'report.ready') return details;
  const reports = addReport(details.reports, event);
  return reports === details.reports ? details : { ...details, reports };
}
