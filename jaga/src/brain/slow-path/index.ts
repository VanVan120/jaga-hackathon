import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  EVIDENCE_DIR, type Incident, type InvestigatorAnswer, type Runbook, type TrustLevel,
} from '../../../../shared/src/contracts.ts';
import { ACTION_COPY } from '../../../../shared/src/copy.ts';
import type { createEvents } from '../../core/api/events.ts';
import type { createGuard } from '../../core/guard/index.ts';
import type { createStateStore } from '../../core/incidents/state.ts';
import { levelOf, recordLadderResult } from '../ladder/index.ts';
import { createMatcher } from '../matcher/index.ts';
import { createRunbookStore } from '../runbooks/index.ts';
import { investigate } from '../workers/investigator/index.ts';
import type { CodexCommand } from '../workers/investigator/process.ts';
import { requestApproval, type VerifiedAction } from './approval.ts';
import { withRunbookMetadata } from './runbook-metadata.ts';

export interface SlowPathOptions {
  command?: CodexCommand | false;
  recordResolved?: (incident: Incident, answer: InvestigatorAnswer, repair: VerifiedAction) => unknown;
}

export function createIncidentPaths(
  opsDirectory: string, state: ReturnType<typeof createStateStore>, events: ReturnType<typeof createEvents>,
  guard: ReturnType<typeof createGuard>, pendingReset: () => Promise<Response> | undefined, options: SlowPathOptions,
) {
  const runbooks = createRunbookStore(opsDirectory, state, events.publish, { ladderRecordsSuccess: true });
  const matcher = createMatcher(opsDirectory, runbooks, { slowPath, propose });
  const running = new Set<string>();
  const recommendations = new Map<string, { answer?: InvestigatorAnswer; repair: VerifiedAction; verified: boolean }>();
  let stopped = false;

  function investigating(id: string) {
    return !stopped && state.getIncident(id)?.status === 'investigating';
  }

  function escalate(id: string, reason: string) {
    if (investigating(id)) state.transition(id, 'escalated', {}, reason);
  }

  async function offer(incident: Incident, repair: VerifiedAction, runbookId: string | null, level: TrustLevel = 'ask') {
    const { id, signature } = incident;
    if (!investigating(id)) return;
    if (signature?.dependency_down.includes('payment_provider')
      && (repair.action !== 'set_flag' || repair.action_params.flag !== 'pay_at_pickup' || repair.action_params.value !== true)) {
      escalate(id, 'The recommended repair does not address the unavailable payment company.');
      return;
    }
    state.recordStep(id, { ...repair, detail: 'Proposed repair: ' + ACTION_COPY[repair.action].en + '.' },
      { path: runbookId === null ? 'slow' : 'fast', runbook_id: runbookId });
    await requestApproval(state, guard, incident, repair, level);
  }

  async function propose(incident: Incident, repair: VerifiedAction, runbook: Runbook) {
    recommendations.set(incident.id, { repair, verified: false });
    await offer(incident, repair, runbook.id, levelOf(runbook));
  }

  async function slowPath(incident: Incident) {
    const { id } = incident;
    if (!investigating(id) || running.has(id) || options.command === false) return;
    running.add(id);
    try {
      state.recordStep(id, { detail: 'Reviewing the shop evidence.' }, { path: 'slow', runbook_id: null });
      const result = await investigate(join(opsDirectory, 'incidents', id, EVIDENCE_DIR), {
        command: options.command,
        emit: event => { if (investigating(id)) events.publish(event); },
      });
      // Reset clears state provisionally. A rejected reset restores this incident.
      await pendingReset();
      if (!investigating(id)) return;
      if (!result.ok) return escalate(id, result.reason);
      const { answer } = result;
      for (const { cause, likelihood, evidence } of answer.causes) {
        state.recordStep(id, { cause, likelihood, detail: cause });
        for (const observation of evidence) {
          state.recordStep(id, { cause, evidence: observation, detail: observation });
        }
      }

      if (answer.recommended_action === 'escalate_to_human') {
        state.recordStep(id, { action: answer.recommended_action, action_params: {}, detail: 'The investigator recommends contacting a developer.' });
        await guard.propose(incident, answer.recommended_action, answer.action_params);
        return;
      }
      // C1 validates the association between the catalog action and its parameters.
      const repair = { action: answer.recommended_action, action_params: answer.action_params } as VerifiedAction;
      const previous = recommendations.get(id);
      if (incident.attempts && previous?.repair.action === repair.action
        && isDeepStrictEqual(previous.repair.action_params, repair.action_params)) {
        return escalate(id, 'The recommended repair already failed verification.');
      }
      recommendations.set(id, { answer, repair, verified: false });
      await offer(incident, repair, null);
    } catch {
      await pendingReset();
      escalate(id, 'The investigation could not be completed safely.');
    } finally {
      running.delete(id);
    }
  }

  function verification(id: string, action: unknown, params: unknown, passed: boolean) {
    const recommendation = recommendations.get(id);
    if (!recommendation || recommendation.repair.action !== action
      || !isDeepStrictEqual(recommendation.repair.action_params, params)) return;
    recommendation.verified = passed;
    const runbookId = state.getIncident(id)?.runbook_id;
    if (!passed && runbookId) recordLadderResult(state, events, runbookId, 'real', false);
  }

  function finish(incident: Incident) {
    const recommendation = recommendations.get(incident.id);
    recommendations.delete(incident.id);
    if (incident.status !== 'resolved' || !recommendation?.verified) return;
    const { answer: draft, repair } = recommendation;
    const answer = draft && withRunbookMetadata(draft);
    const book = runbooks.recordResolved(incident, answer, repair);
    if (book) recordLadderResult(state, events, book.id, 'real', true);
    if (answer) options.recordResolved?.(state.getIncident(incident.id)!, answer, repair);
  }

  async function route(incident: Incident) {
    try {
      if (incident.attempts) await slowPath(incident);
      else await matcher.route(incident);
    } catch {
      await pendingReset();
      escalate(incident.id, 'The proposed repair could not be checked safely.');
    }
  }

  return { route, verification, finish, reset: () => recommendations.clear(), stop: () => { stopped = true; recommendations.clear(); } };
}
