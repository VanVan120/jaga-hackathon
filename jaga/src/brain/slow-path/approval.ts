import type { ActionName, ActionParams, Incident } from '../../../../shared/src/contracts.ts';
import type { createGuard } from '../../core/guard/index.ts';
import type { createStateStore } from '../../core/incidents/state.ts';

type Repair = Exclude<ActionName, 'escalate_to_human'>;
export type VerifiedAction = { [Name in Repair]: { action: Name; action_params: ActionParams[Name] } }[Repair];

export async function requestApproval(
  state: ReturnType<typeof createStateStore>, guard: ReturnType<typeof createGuard>, incident: Incident, repair: VerifiedAction,
) {
  const approval = await guard.propose(incident, repair.action, repair.action_params, 'ask');
  if (!approval && state.getIncident(incident.id)?.status === 'investigating') {
    const reason = repair.action === 'restore_config'
      ? 'The shop settings could not be checked for a safe repair.'
      : 'The guard could not confirm it was safe to apply the recommended repair.';
    state.transition(incident.id, 'escalated', {}, reason);
  }
}
