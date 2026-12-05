import type { Incident } from '../../../../shared/src/contracts.ts';
import type { createEvents } from '../../core/api/events.ts';
import type { createStateStore } from '../../core/incidents/state.ts';
import type { createIncidentPaths } from './index.ts';

export function watchInvestigations(
  state: ReturnType<typeof createStateStore>, events: ReturnType<typeof createEvents>, paths: ReturnType<typeof createIncidentPaths>,
) {
  function route(incident: Incident) {
    if (incident.env === 'prod' && incident.status === 'investigating' && incident.signature) {
      void paths.route(incident);
    }
  }

  const unsubscribe = events.subscribe(({ type, payload }) => {
    if (type === 'state.reset') return paths.reset();
    const id = payload.incident_id;
    if (typeof id !== 'string') return;
    if (type === 'verify.passed' || type === 'verify.failed') {
      return paths.verification(id, payload.action, payload.action_params, type === 'verify.passed');
    }
    if (type !== 'incident.resolved' && type !== 'incident.escalated'
      && !(type === 'incident.step' && payload.status === 'investigating')) return;
    const incident = state.getIncident(id);
    if (!incident) return;
    if (type === 'incident.step') route(incident);
    else paths.finish(incident);
  });
  for (const incident of state.snapshot().incidents) route(incident);

  return () => { unsubscribe(); paths.stop(); };
}
