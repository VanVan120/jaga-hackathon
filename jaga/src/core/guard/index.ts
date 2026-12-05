import { randomUUID } from 'node:crypto';
import {
  MAX_ACTION_ATTEMPTS, type ApprovalDecision, type ConfigRestoreRequest, type EventType, type Incident,
} from '../../../../shared/src/contracts.ts';
import { restoreConfig } from '../actions/restore-config.ts';
import type { createAuditLog } from '../audit/index.ts';
import type { createEvents } from '../api/events.ts';
import type { createStateStore } from '../incidents/state.ts';
import { guardedPlatform } from './platform.ts';

interface Proposal {
  id: string;
  incident: Incident;
  params: ConfigRestoreRequest;
  previous: number;
  decision?: ApprovalDecision;
}

export function createGuard(
  state: ReturnType<typeof createStateStore>,
  events: ReturnType<typeof createEvents>,
  audit: ReturnType<typeof createAuditLog>,
  transport: typeof fetch,
  pendingReset: () => Promise<Response> | undefined,
) {
  const platform = guardedPlatform(transport);
  const proposals = new Map<string, Proposal>();
  const preparing = new Set<string>();
  const active = new Set<string>();

  function publish(type: EventType, payload: Record<string, unknown>) {
    events.publish({ type, t: new Date().toISOString(), payload });
  }

  function escalate(incident: Incident, reason: string) {
    const current = state.getIncident(incident.id);
    if (current && current.status !== 'resolved' && current.status !== 'escalated') {
      state.transition(incident.id, 'escalated', {}, reason);
    }
  }

  function placeProposal(incident: Incident, params: unknown, current: number,
    changes: Awaited<ReturnType<typeof platform.configHistory>>, selected?: number) {
    const latest = state.getIncident(incident.id);
    if (pendingReset() || latest?.status !== 'investigating' || latest.attempts >= MAX_ACTION_ATTEMPTS) return;
    const incident_id = incident.id;
    const proposal = restoreConfig.precheck(params, current, changes, selected);
    if (!proposal) {
      audit.append('proposal', { incident_id, action: restoreConfig.name, ok: false, reason: 'Config precheck failed' });
      return;
    }
    const id = randomUUID();
    const payload = { incident_id, action: restoreConfig.name, action_params: proposal, approval_id: id, level: restoreConfig.cap };
    audit.append('proposal', { ...payload, ok: true, previous_version: current });
    proposals.set(id, { id, incident: latest, params: proposal, previous: current });
    state.transition(incident_id, 'awaiting_approval');
    publish('approval.requested', payload);
    return id;
  }

  async function prepare(
    incident: Incident,
    action: string,
    params: unknown,
    select?: (current: number, changes: Awaited<ReturnType<typeof platform.configHistory>>) => number | undefined,
  ) {
    const latest = state.getIncident(incident.id);
    if (action !== restoreConfig.name || pendingReset() || latest?.status !== 'investigating'
      || latest.attempts >= MAX_ACTION_ATTEMPTS || preparing.has(incident.id)) {
      audit.append('proposal', {
        incident_id: incident.id, ok: false,
        reason: action === restoreConfig.name ? 'Incident cannot accept a proposal' : 'Action is outside the catalog',
      });
      return;
    }
    preparing.add(incident.id);
    try {
      const readings = await Promise.all([
        platform.configVersion(latest.env), platform.configHistory(latest.env),
      ]).catch(() => undefined);
      // Reset temporarily clears state. Keep the result until the reset commits or rolls back.
      const reset = pendingReset();
      if (reset) {
        await reset;
        if (!state.getIncident(incident.id)) return;
      }
      if (!readings) {
        const reason = 'Config precheck could not read platform history';
        audit.append('proposal', { incident_id: incident.id, ok: false, reason });
        if (select) throw new Error(reason);
        return;
      }
      const [current, changes] = readings;
      if (!select) return placeProposal(latest, params, current, changes);
      const version = select(current, changes);
      if (version !== undefined) return placeProposal(latest, { version }, current, changes, version);
    } finally {
      preparing.delete(incident.id);
    }
  }

  function propose(incident: Incident, action: string, params: unknown) {
    return prepare(incident, action, params);
  }

  function proposePreviousConfig(incident: Incident, select: NonNullable<Parameters<typeof prepare>[3]>) {
    return prepare(incident, restoreConfig.name, undefined, select);
  }

  async function undo(proposal: Proposal) {
    const { incident, params, previous } = proposal;
    let ok = false;
    try {
      const current = await platform.configVersion(incident.env);
      if (current === params.version) {
        await restoreConfig.undo((body) => platform.restore(incident.env, body), previous);
      } else if (current !== previous) {
        throw new Error('Config changed during the attempt');
      }
      ok = true;
    } catch {
      // Escalate when the previous config cannot be restored safely.
    }
    let audited = false;
    try {
      audit.append('undo', { incident_id: incident.id, action: restoreConfig.name, version: previous, ok });
      audited = true;
    } catch {
      console.error(`Could not record the settings undo for incident ${incident.id}.`);
    }
    return { restored: ok, audited };
  }

  async function applyAndVerify(proposal: Proposal, payload: Record<string, unknown>) {
    const { incident, params } = proposal;
    const { id, env } = incident;
    let ok = false;
    try {
      await restoreConfig.execute((body) => platform.restore(env, body), params);
      ok = true;
    } catch {
      // A transport error can happen after the platform has applied the change.
    }
    audit.append('action', { ...payload, ok });
    publish('action.finished', { ...payload, ok });
    if (!ok) return false;

    state.transition(id, 'verifying');
    const firstPassing = await restoreConfig.verify(env, events.subscribe);
    const passed = firstPassing !== undefined;
    audit.append('verification', { ...payload, ok: passed });
    publish(passed ? 'verify.passed' : 'verify.failed', payload);
    if (!passed) return false;
    state.transition(id, 'resolved', {
      time_to_repair_s: Math.max(0, (firstPassing - Date.parse(incident.opened_at)) / 1_000),
    });
    return true;
  }

  async function execute(proposal: Proposal) {
    const { incident, params, previous } = proposal;
    const { id: incident_id, env } = incident;
    const payload = { incident_id, action: restoreConfig.name, action_params: params };
    const current = state.getIncident(incident_id);
    if (current?.status !== 'awaiting_approval' || current.attempts >= MAX_ACTION_ATTEMPTS) return;
    const signature = current.signature;
    if (signature && (signature.dependency_down.length || signature.resource_flags.length)) {
      audit.append('action', { ...payload, ok: false, reason: 'Evidence conflicts with a config restore' });
      escalate(incident, 'The shop has additional problems that a settings restore cannot address.');
      return;
    }
    if (await platform.configVersion(env) !== previous) {
      audit.append('action', { ...payload, ok: false, reason: 'Config changed before approval' });
      escalate(incident, 'The shop settings changed before approval.');
      return;
    }
    const attempts = current.attempts + 1;
    state.transition(incident_id, 'acting', { attempts });
    publish('action.started', payload);

    let interrupted = false;
    try {
      if (await applyAndVerify(proposal, payload)) return;
    } catch {
      interrupted = true;
      console.error(`Could not complete the settings repair for incident ${incident_id}.`);
    }

    // Compensate once even when an audit or incident-state write failed after the platform change.
    const { restored, audited } = await undo(proposal);
    if (!restored) {
      escalate(incident, 'The previous settings could not be restored safely.');
    } else if (interrupted || !audited) {
      escalate(incident, 'The settings repair was undone after an internal error.');
    } else if (attempts >= MAX_ACTION_ATTEMPTS) {
      escalate(incident, 'The repair attempt limit was reached.');
    } else {
      state.transition(incident_id, 'investigating');
    }
  }

  function decide(id: string, decision: ApprovalDecision) {
    if (pendingReset()) return false;
    const proposal = proposals.get(id);
    if (!proposal) return false;
    if (proposal.decision) return proposal.decision === decision;
    const { incident } = proposal;
    const payload = { incident_id: incident.id, action: restoreConfig.name, approval_id: id, decision };
    audit.append('approval', payload);
    proposal.decision = decision;
    if (decision === 'approve') active.add(incident.id);
    publish('approval.decided', payload);
    if (decision === 'deny') {
      escalate(incident, 'The owner declined the proposed repair.');
    } else {
      void execute(proposal).catch(() => {
        try {
          escalate(incident, 'The settings repair could not be completed.');
        } catch {
          console.error(`Could not record the escalation for incident ${incident.id}.`);
        }
      }).finally(() => active.delete(incident.id));
    }
    return true;
  }

  return {
    propose, proposePreviousConfig, decide,
    isActive: () => active.size > 0,
    reset: () => proposals.clear(),
  };
}
