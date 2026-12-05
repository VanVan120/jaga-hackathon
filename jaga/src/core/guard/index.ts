import { randomUUID } from 'node:crypto';
import {
  ACTION_NAMES, DISK_FULL_FLAG, MAX_ACTION_ATTEMPTS, TRUST_LEVELS,
  type ApprovalDecision, type Environment, type EventType, type Incident, type TrustLevel,
} from '../../../../shared/src/contracts.ts';
import { levelOf } from '../../brain/ladder/index.ts';
import { ACTION_POLICY, noParams, prepareRepair, type PreparedRepair, type SelectConfig } from '../actions/catalog.ts';
import { UnsafeConfigHistory } from '../actions/restore-config.ts';
import { verifyJourneys } from '../actions/verification.ts';
import type { createAuditLog } from '../audit/index.ts';
import type { createEvents } from '../api/events.ts';
import type { createStateStore } from '../incidents/state.ts';
import { guardedPlatform } from './platform.ts';
import { ACTION_REGISTRY, REGISTRY_VERSION, layerForAction } from './registry.ts';

interface Proposal {
  incident: Incident;
  repair: PreparedRepair;
  level: TrustLevel;
  decision?: ApprovalDecision;
}

const limitReason = 'The repair attempt limit was reached.';

function evidenceConflicts({ signature }: Incident, repair: PreparedRepair) {
  if (!signature) return false;
  const { action } = repair.command;
  return signature.resource_flags.some((flag) => action !== 'free_disk_space' || flag !== DISK_FULL_FLAG)
    || signature.dependency_down.some((dependency) => {
      if (action === 'set_flag' && dependency === 'payment_provider') return false;
      // A database path change can itself account for a failed database check.
      return !(repair.restoresDatabasePath && signature.change_correlation === 'config' && dependency === 'database');
    });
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
  const active = new Map<Environment, symbol>();
  const lastRepair = new Map<Environment, Proposal>();
  const pickupRecovery = new Map<Environment, Proposal>();

  function publish(type: EventType, payload: Record<string, unknown>) {
    events.publish({ type, t: new Date().toISOString(), payload });
  }

  function escalate(id: string, reason: string) {
    const current = state.getIncident(id);
    if (current && current.status !== 'resolved' && current.status !== 'escalated') {
      state.transition(id, 'escalated', {}, reason);
    }
  }

  function record(
    type: Parameters<typeof audit.append>[0], fields: Record<string, unknown> & { action: string }, level: TrustLevel,
  ) {
    // The catalog's owner handoff performs no repair and is capped at ask.
    const layer = fields.action === 'escalate_to_human' ? 'L2' : layerForAction(fields.action, level);
    audit.append(type, { ...fields, layer, registry_version: REGISTRY_VERSION });
  }

  function refusal(id: string, reason: string, action: string, level: TrustLevel = 'ask') {
    record('proposal', { incident_id: id, action, ok: false, reason }, level);
  }

  function proposalBlock(incident: Incident | undefined) {
    if (incident && incident.attempts >= MAX_ACTION_ATTEMPTS) return limitReason;
    if (incident?.status !== 'investigating' || pendingReset() || active.has(incident.env)) {
      return 'Incident cannot accept a proposal';
    }
  }

  function actionPayload({ incident, repair }: Proposal) {
    return { incident_id: incident.id, action: repair.command.action, action_params: repair.command.params };
  }

  async function compensate(proposal: Proposal, actor?: 'owner' | 'jaga') {
    const { incident, repair } = proposal;
    const reversal = repair.reversal;
    if (!reversal) return { restored: true, audited: true };
    let ok = false;
    let written = false;
    try {
      if (await reversal.needed()) {
        await platform.apply(incident.env, reversal.command);
        written = true;
      }
      ok = true;
    } catch {
      // Another change or an unreadable platform can prevent safe compensation.
    }
    let audited = false;
    try {
      record('undo', {
        incident_id: incident.id, action: repair.command.action, action_params: reversal.command.params,
        ok, written, ...(actor && { actor }),
      }, proposal.level);
      audited = true;
    } catch {
      console.error(`Could not record the undo for incident ${incident.id}.`);
    }
    return { restored: ok, audited };
  }

  async function undo(incidentId: string, actor: 'owner' | 'jaga' = 'owner') {
    const current = state.getIncident(incidentId);
    if (current?.status !== 'resolved' || pendingReset() || active.has(current.env)) return false;
    const proposal = (actor === 'jaga' ? pickupRecovery : lastRepair).get(current.env);
    if (proposal?.incident.id !== incidentId || !proposal.repair.reversal) return false;

    const token = Symbol();
    active.set(current.env, token);
    try {
      const { restored, audited } = await compensate(proposal, actor);
      if (restored) {
        if (lastRepair.get(current.env) === proposal) lastRepair.delete(current.env);
        if (pickupRecovery.get(current.env) === proposal) pickupRecovery.delete(current.env);
      }
      return restored && audited;
    } finally {
      release(current.env, token);
    }
  }

  async function applyAndVerify(proposal: Proposal) {
    const { incident: { id, env }, repair } = proposal;
    const payload = actionPayload(proposal);
    let ok = false;
    try {
      await platform.apply(env, repair.command);
      ok = true;
    } catch {
      // A transport error can occur after the platform has applied the change.
    }
    record('action', { ...payload, ok }, proposal.level);
    publish('action.finished', { ...payload, ok });
    if (!ok) return undefined;

    state.transition(id, 'verifying');
    const firstPassing = await verifyJourneys(env, events.subscribe);
    const passed = firstPassing !== undefined;
    record('verification', { ...payload, ok: passed }, proposal.level);
    publish(passed ? 'verify.passed' : 'verify.failed', payload);
    return firstPassing;
  }

  function release(env: Environment, token: symbol) {
    if (active.get(env) === token) active.delete(env);
  }

  function trustRefusal({ incident, repair, level }: Proposal) {
    if (incident.env === 'staging' || !incident.runbook_id) return;
    const book = state.snapshot().runbooks.find(entry => entry.id === incident.runbook_id);
    if (!book || book.action !== repair.command.action || TRUST_LEVELS.indexOf(levelOf(book)) < TRUST_LEVELS.indexOf(level)) {
      return 'The runbook no longer permits this repair at the proposed trust level.';
    }
  }

  async function execute(proposal: Proposal, token: symbol) {
    const { incident, repair, level } = proposal;
    const { id, env } = incident;
    const current = state.getIncident(id);
    const requiredStatus = level === 'auto' ? 'investigating' : 'awaiting_approval';
    if (current?.status !== requiredStatus) return;

    let reason: string | undefined;
    if (current.attempts >= MAX_ACTION_ATTEMPTS) reason = limitReason;
    else if (evidenceConflicts(current, repair)) reason = 'The shop has additional problems that this repair cannot address.';
    else if (!await repair.ready().catch(() => false)) reason = 'The shop changed or could not be checked before the repair.';
    reason ??= trustRefusal(proposal);
    if (reason) {
      record('action', { ...actionPayload(proposal), ok: false, reason }, level);
      escalate(id, reason);
      return;
    }

    const attempts = current.attempts + 1;
    state.transition(id, 'acting', { attempts });
    publish('action.started', actionPayload(proposal));
    // Synchronous subscribers can change trust while handling the transition or action.started.
    const withdrawn = trustRefusal(proposal);
    if (withdrawn) {
      const payload = { ...actionPayload(proposal), ok: false, reason: withdrawn };
      record('action', payload, level);
      publish('action.finished', payload);
      escalate(id, withdrawn);
      return;
    }

    let interrupted = false;
    try {
      const firstPassing = await applyAndVerify(proposal);
      if (firstPassing !== undefined) {
        lastRepair.set(env, proposal);
        state.transition(id, 'resolved', {
          time_to_repair_s: Math.max(0, (firstPassing - Date.parse(incident.opened_at)) / 1_000),
        });
        const { command } = repair;
        if (command.action === 'set_flag' && command.params.flag === 'pay_at_pickup') {
          if (command.params.value) pickupRecovery.set(env, proposal);
          else pickupRecovery.delete(env);
        }
        return;
      }
    } catch {
      interrupted = true;
      if (lastRepair.get(env) === proposal) lastRepair.delete(env);
      console.error(`Could not complete the repair for incident ${id}.`);
    }

    // Compensate even when auditing or updating incident state failed after the platform write.
    const { restored, audited } = await compensate(proposal);
    if (!restored) {
      escalate(id, 'The previous shop state could not be restored safely.');
    } else if (interrupted || !audited) {
      escalate(id, 'The repair could not be completed because of an internal error.');
    } else if (attempts >= MAX_ACTION_ATTEMPTS) {
      escalate(id, limitReason);
    } else {
      // The next cause can be proposed as soon as investigation resumes.
      release(env, token);
      state.transition(id, 'investigating');
    }
  }

  function startExecution(proposal: Proposal) {
    const { id, env } = proposal.incident;
    const token = Symbol();
    active.set(env, token);
    void Promise.resolve().then(() => execute(proposal, token)).catch(() => {
      try {
        escalate(id, 'The repair could not be completed.');
      } catch {
        console.error(`Could not record the escalation for incident ${id}.`);
      }
    }).finally(() => release(env, token));
  }

  async function prepare(
    incident: Incident, action: string, params: unknown, requestedLevel: TrustLevel, select?: SelectConfig,
  ) {
    const name = ACTION_NAMES.find((name) => name === action);
    if (!name) {
      const restricted = ACTION_REGISTRY.find((entry) => entry.kind === 'restricted' && entry.id === action);
      const reason = 'Action is outside the catalog';
      try {
        refusal(incident.id, reason, restricted?.id ?? 'unclassified');
      } finally {
        if (!preparing.has(incident.id) && !proposalBlock(state.getIncident(incident.id))) {
          escalate(incident.id, reason);
        }
      }
      return;
    }
    if (!TRUST_LEVELS.includes(requestedLevel)) return refusal(incident.id, 'Invalid trust level', name);

    const cap = ACTION_POLICY[name].cap;
    const level = TRUST_LEVELS.indexOf(requestedLevel) > TRUST_LEVELS.indexOf(cap) ? cap : requestedLevel;
    const latest = state.getIncident(incident.id);
    const blocked = proposalBlock(latest);
    if (!latest || blocked || preparing.has(incident.id)) {
      return refusal(incident.id, blocked ?? 'Incident cannot accept a proposal', name, level);
    }
    if (name === 'escalate_to_human') {
      if (!noParams(params)) return refusal(incident.id, 'Action precheck failed', name, level);
      const payload = { incident_id: incident.id, action: name, action_params: {}, level };
      record('proposal', { ...payload, ok: true }, level);
      if (level === 'shadow') {
        publish('incident.step', payload);
        return;
      }
      // Escalating alerts the owner without spending a shop repair attempt.
      record('action', { ...payload, ok: true }, level);
      escalate(incident.id, 'The shop needs a developer to check it safely.');
      return;
    }

    preparing.add(incident.id);
    try {
      let repair: PreparedRepair | undefined;
      let precheckFailure: string | undefined;
      try {
        repair = await prepareRepair(name, params, platform.reads(latest.env), select);
      } catch (error) {
        precheckFailure = error instanceof UnsafeConfigHistory ? error.message : 'Action precheck could not read the platform';
      }
      // Reset temporarily clears state. Keep the result until reset commits or rolls back.
      const reset = pendingReset();
      if (reset) {
        await reset;
        if (!state.getIncident(incident.id)) return;
      }
      const blocked = proposalBlock(state.getIncident(incident.id));
      if (blocked) return refusal(incident.id, blocked, name, level);
      if (precheckFailure) {
        refusal(incident.id, precheckFailure, name, level);
        if (select) throw new Error(precheckFailure);
        return;
      }
      if (!repair) {
        if (select) {
          const reason = 'The settings history has no confirmed previous version to restore.';
          refusal(incident.id, reason, name, level);
          escalate(incident.id, reason);
        } else refusal(incident.id, 'Action precheck failed', name, level);
        return;
      }
      const proposal: Proposal = { incident: latest, repair, level };
      const payload = { ...actionPayload(proposal), level };
      const previous = repair.reversal?.command;
      const previousVersion = previous?.action === 'restore_config' ? { previous_version: previous.params.version } : {};
      if (level === 'ask') {
        const id = randomUUID();
        const request = { ...payload, approval_id: id };
        record('proposal', { ...request, ...previousVersion, ok: true }, level);
        state.transition(incident.id, 'awaiting_approval');
        proposals.set(id, proposal);
        publish('approval.requested', request);
        return { approvalId: id };
      }

      record('proposal', { ...payload, ...previousVersion, ok: true }, level);
      if (level === 'auto') startExecution(proposal);
      else publish('incident.step', payload);
      return level;
    } finally {
      preparing.delete(incident.id);
    }
  }

  async function propose(incident: Incident, action: string, params: unknown, level: TrustLevel = 'ask') {
    const result = await prepare(incident, action, params, level);
    return typeof result === 'object' ? result.approvalId : undefined;
  }

  async function proposePreviousConfig(incident: Incident, select: SelectConfig) {
    const result = await prepare(incident, 'restore_config', undefined, 'ask', select);
    return typeof result === 'object' ? result.approvalId : undefined;
  }

  function decide(id: string, decision: ApprovalDecision) {
    if (pendingReset()) return false;
    const proposal = proposals.get(id);
    if (!proposal) return false;
    if (proposal.decision) return proposal.decision === decision;
    const { incident, repair } = proposal;
    if (state.getIncident(incident.id)?.status !== 'awaiting_approval' || active.has(incident.env)) return false;

    const payload = { incident_id: incident.id, action: repair.command.action, approval_id: id, decision };
    record('approval', payload, proposal.level);
    proposal.decision = decision;
    if (decision === 'approve') startExecution(proposal);
    publish('approval.decided', payload);
    if (decision === 'deny') escalate(incident.id, 'The owner declined the proposed repair.');
    return true;
  }

  return {
    propose, proposeWithResult: prepare, proposePreviousConfig, decide, undo,
    isActive: () => active.size > 0,
    reset: () => { proposals.clear(); lastRepair.clear(); pickupRecovery.clear(); },
  };
}
