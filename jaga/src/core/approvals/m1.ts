import type { Incident, PlatformChange } from '../../../../shared/src/contracts.ts';
import type { createEvents } from '../api/events.ts';
import type { createGuard } from '../guard/index.ts';
import type { createStateStore } from '../incidents/state.ts';

function selectPreviousVersion(current: number, changes: PlatformChange[]) {
  const latest = changes.filter(({ type }) => type === 'config')
    .sort((left, right) => Date.parse(right.t) - Date.parse(left.t))[0];
  if (!latest) {
    console.info('No settings restore proposed because recent settings changes were unavailable.');
    return;
  }
  const previous = latest.detail?.previous_version;
  const target = Number.isSafeInteger(previous) ? previous as number : current - 1;
  if (target < 1) {
    console.info('No settings restore proposed because no previous settings version was available.');
    return;
  }
  return target;
}

export function attachM1Approval(
  state: ReturnType<typeof createStateStore>, events: ReturnType<typeof createEvents>, guard: ReturnType<typeof createGuard>,
) {
  function onInvestigating(incident: Incident) {
    if (incident.env !== 'prod' || !incident.signature) return;
    if (incident.attempts) {
      state.transition(incident.id, 'escalated', {}, 'The settings repair was undone and no other repair is available.');
    } else {
      void guard.proposePreviousConfig(incident, selectPreviousVersion).catch(() => {
        if (state.getIncident(incident.id)?.status === 'investigating') {
          state.transition(incident.id, 'escalated', {}, 'The shop settings could not be checked for a safe repair.');
        }
      });
    }
  }

  const opened = new Set<string>();
  events.subscribe(({ type, payload }) => {
    if (type === 'state.reset') opened.clear();
    const id = payload.incident_id;
    if (typeof id !== 'string') return;
    if (type === 'incident.opened' && state.getIncident(id)?.env === 'prod') opened.add(id);
    if (type === 'incident.resolved' || type === 'incident.escalated') opened.delete(id);
    if (type !== 'incident.step' || payload.status !== 'investigating' || !opened.has(id)) return;
    const incident = state.getIncident(id);
    if (incident) onInvestigating(incident);
  });
}
