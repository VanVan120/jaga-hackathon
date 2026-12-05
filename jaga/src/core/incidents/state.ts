import { randomUUID } from 'node:crypto';
import {
  lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { AUDIT_TAIL_LIMIT, MAX_ACTION_ATTEMPTS } from '../../../../shared/src/contracts.ts';
import type {
  Environment, Incident, IncidentStatus, JagaState, LiveEvent, Runbook,
} from '../../../../shared/src/contracts.ts';
import type { JourneySample } from '../watcher/journeys.ts';

const JOURNEY_HISTORY_LIMIT = 600;

const allowedTransitions: Record<IncidentStatus, readonly IncidentStatus[]> = {
  open: ['investigating', 'awaiting_approval', 'acting', 'escalated'],
  investigating: ['awaiting_approval', 'acting', 'escalated'],
  awaiting_approval: ['acting', 'escalated'],
  acting: ['verifying', 'investigating', 'escalated'],
  verifying: ['resolved', 'investigating', 'awaiting_approval', 'acting', 'escalated'],
  resolved: [],
  escalated: [],
};

type IncidentChanges = Partial<Omit<Incident, 'id' | 'env' | 'opened_at' | 'status' | 'steps'>>;

function emptyState(): JagaState {
  return {
    journeys: { menu: [], cart: [], checkout: [] },
    incidents: [],
    runbooks: [],
    metrics: {},
    owner_messages: [],
    audit: [],
  };
}

export function createStateStore(
  opsDirectory: string, publish: (event: LiveEvent) => void, auditTail?: () => JagaState['audit'],
) {
  const directory = join(opsDirectory, 'state');
  const file = join(directory, 'state.json');
  mkdirSync(directory, { recursive: true });

  function checkDirectory() {
    if (!lstatSync(directory).isDirectory()) throw new Error('Invalid state directory');
  }

  checkDirectory();
  const saved = lstatSync(file, { throwIfNoEntry: false });
  if (saved && !saved.isFile()) throw new Error('Invalid state file');
  let state = saved ? JSON.parse(readFileSync(file, 'utf8')) as JagaState : emptyState();

  function commit(next: JagaState) {
    checkDirectory();
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    try {
      writeFileSync(temporary, JSON.stringify(next), { flag: 'wx', mode: 0o600 });
      renameSync(temporary, file);
    } finally {
      rmSync(temporary, { force: true });
    }
    state = next;
  }

  if (state.incidents.some(incident => incident.status === 'resolved' && !incident.human_needed
    && incident.steps.some(step => step.status === 'awaiting_approval'))) {
    commit({ ...state, incidents: state.incidents.map(incident =>
      incident.status === 'resolved' && incident.steps.some(step => step.status === 'awaiting_approval')
        ? { ...incident, human_needed: true } : incident) });
  }

  function snapshot(): JagaState {
    return structuredClone({ ...state, audit: auditTail?.() ?? state.audit.slice(-AUDIT_TAIL_LIMIT) });
  }

  function getIncident(id: string) {
    return structuredClone(state.incidents.find((incident) => incident.id === id));
  }

  function recordSamples(samples: JourneySample[]) {
    const journeys = { ...state.journeys };
    for (const sample of samples) {
      journeys[sample.journey] = [...journeys[sample.journey], sample].slice(-JOURNEY_HISTORY_LIMIT);
    }
    commit({ ...state, journeys });
    for (const { t, ...payload } of samples) publish({ type: 'journey.sample', t, payload });
  }

  function openIncident(env: Environment) {
    if (state.incidents.some((incident) => incident.env === env && allowedTransitions[incident.status].length > 0)) return;
    const t = new Date().toISOString();
    const incident: Incident = {
      id: randomUUID(), env, opened_at: t, status: 'open', signature: null, path: null,
      runbook_id: null, steps: [], attempts: 0, time_to_repair_s: null, affected_orders: 0, human_needed: false,
    };
    commit({ ...state, incidents: [...state.incidents, incident] });
    publish({
      type: 'incident.opened', t,
      payload: { incident_id: incident.id, incident: structuredClone(incident) },
    });
  }

  function transition(id: string, status: IncidentStatus, changes: IncidentChanges = {}, reason?: string) {
    const incident = state.incidents.find((entry) => entry.id === id);
    if (!incident) throw new Error(`Unknown incident ${id}`);
    if (!allowedTransitions[incident.status].includes(status)) {
      throw new Error(`Invalid incident transition from ${incident.status} to ${status}`);
    }

    const attempts = changes.attempts ?? incident.attempts;
    if (!Number.isInteger(attempts) || attempts < incident.attempts || attempts > MAX_ACTION_ATTEMPTS) {
      throw new Error('Invalid number of action attempts');
    }
    const t = new Date().toISOString();
    const step = { t, status, ...(reason && { reason }) };
    const updated: Incident = {
      ...incident, ...structuredClone(changes), status, attempts, steps: [...incident.steps, step],
      human_needed: status === 'escalated' || incident.human_needed || changes.human_needed === true
        || (incident.status === 'awaiting_approval' && status === 'acting'),
    };
    commit({ ...state, incidents: state.incidents.map((entry) => entry.id === id ? updated : entry) });
    publish({ type: 'incident.step', t, payload: { incident_id: id, status, ...(reason && { reason }) } });
    if (status === 'resolved') {
      publish({
        type: 'incident.resolved', t, payload: {
          incident_id: id, time_to_repair_s: updated.time_to_repair_s, affected_orders: updated.affected_orders,
        },
      });
    } else if (status === 'escalated') {
      publish({ type: 'incident.escalated', t, payload: { incident_id: id, ...(reason && { reason }) } });
    }
  }

  function recordStep(id: string, fields: { detail: string; [key: string]: unknown },
    route?: Pick<Incident, 'path' | 'runbook_id'>) {
    const incident = state.incidents.find(entry => entry.id === id);
    if (incident?.status !== 'investigating') return;
    const t = new Date().toISOString();
    const step = { ...structuredClone(fields), t };
    const updated = { ...incident, ...route, steps: [...incident.steps, step] };
    commit({ ...state, incidents: state.incidents.map(entry => entry.id === id ? updated : entry) });
    publish({ type: 'incident.step', t, payload: { ...fields, incident_id: id } });
  }

  function saveRunbook(runbook: Runbook, resolvedIncidentId?: string) {
    const entry = structuredClone(runbook);
    const runbooks = state.runbooks.some(({ id }) => id === entry.id)
      ? state.runbooks.map((existing) => existing.id === entry.id ? entry : existing)
      : [...state.runbooks, entry];
    const incidents = resolvedIncidentId
      ? state.incidents.map(incident => incident.id === resolvedIncidentId && incident.status === 'resolved'
        ? { ...incident, runbook_id: runbook.id } : incident)
      : state.incidents;
    commit({ ...state, runbooks, incidents });
  }

  function clearForReset() {
    const previous = state;
    commit(emptyState());
    return () => commit(previous);
  }

  return { snapshot, getIncident, openIncident, transition, recordStep, recordSamples, saveRunbook, clearForReset };
}
