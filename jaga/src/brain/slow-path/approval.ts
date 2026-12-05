import type { Incident, TrustLevel } from '../../../../shared/src/contracts.ts';
import type { createGuard } from '../../core/guard/index.ts';
import type { createStateStore } from '../../core/incidents/state.ts';

import type { VerifiedAction } from '../matcher/actions.ts';
export type { VerifiedAction } from '../matcher/actions.ts';

export async function requestApproval(
  state: ReturnType<typeof createStateStore>, guard: ReturnType<typeof createGuard>, incident: Incident, repair: VerifiedAction,
  level: TrustLevel = 'ask',
) {
  const result = await guard.proposeWithResult(incident, repair.action, repair.action_params, level);
  if (state.getIncident(incident.id)?.status !== 'investigating') return;
  if (result === 'shadow') {
    state.transition(incident.id, 'escalated', {}, 'This runbook can only suggest a repair. A developer needs to help.');
  } else if (!result) {
    const reason = repair.action === 'restore_config'
      ? 'The shop settings could not be checked for a safe repair.'
      : 'The guard could not confirm it was safe to apply the recommended repair.';
    state.transition(incident.id, 'escalated', {}, reason);
  }
}
