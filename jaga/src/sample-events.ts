import { EVENT_TYPES } from '../../shared/src/contracts.ts';
import type { EventType, Incident, LiveEvent } from '../../shared/src/contracts.ts';
import { OWNER_COPY } from '../../shared/src/copy.ts';

const SAMPLE_INTERVAL_MS = 3_000;
export const SAMPLE_INCIDENT_ID = 'sample-incident';

export function sampleIncident(t = new Date().toISOString()): Incident {
  return {
    id: SAMPLE_INCIDENT_ID,
    env: 'prod',
    opened_at: t,
    status: 'open',
    signature: null,
    path: null,
    runbook_id: null,
    steps: [],
    attempts: 0,
    time_to_repair_s: null,
    affected_orders: 0,
    human_needed: false,
  };
}

function samplePayloads(t: string): Record<EventType, LiveEvent['payload']> {
  const incident = { incident_id: SAMPLE_INCIDENT_ID };
  const action = { ...incident, action: 'restore_config' };
  const approval = { ...action, approval_id: 'sample-approval' };
  const runbook = { runbook_id: 'sample-runbook' };
  const drill = { ...runbook, drill_id: 'sample-drill', env: 'staging' };

  return {
    'journey.sample': { env: 'prod', journey: 'checkout', ok: true, duration_ms: 75 },
    'incident.opened': { ...incident, incident: sampleIncident(t) },
    'incident.step': { ...incident, status: 'investigating', detail: 'Checking shop activity' },
    'investigator.progress': { ...incident, detail: 'Reviewed the shop logs' },
    'approval.requested': approval,
    'approval.decided': { ...approval, decision: 'approve' },
    'action.started': action,
    'action.finished': { ...action, ok: true },
    'verify.passed': { ...incident, journey: 'checkout' },
    'verify.failed': { ...incident, journey: 'checkout', reason: 'Checkout is still unavailable' },
    'incident.resolved': { ...incident, time_to_repair_s: 12, affected_orders: 2 },
    'incident.escalated': { ...incident, reason: 'A safe fix could not be found' },
    'runbook.created': { ...runbook, title: 'Restore the last working settings', level: 'shadow' },
    'drill.started': drill,
    'drill.finished': { ...drill, passed: true },
    'ladder.changed': { ...runbook, from: 'shadow', to: 'ask' },
    'owner.message': {
      ...incident,
      key: 'detected',
      message: {
        en: OWNER_COPY.detected.en.replace('{what}', 'customers cannot check out'),
        ms: OWNER_COPY.detected.ms.replace('{what}', 'pelanggan tidak boleh membuat bayaran'),
        zh: OWNER_COPY.detected.zh.replace('{what}', '顾客无法结账'),
      },
    },
    'report.ready': { ...incident, report_id: 'sample-report' },
    'state.reset': { reason: 'Sample reset event' },
  };
}

function sampleBatch(): string {
  const t = new Date().toISOString();
  const payloads = samplePayloads(t);
  return EVENT_TYPES.map((type) => {
    const event: LiveEvent = { type, t, payload: { ...payloads[type], sample: true } };
    return `data: ${JSON.stringify(event)}\n\n`;
  }).join('');
}

export function sampleEventStream(): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval>;

  return new ReadableStream({
    start(controller) {
      const publish = () => {
        if (controller.desiredSize && controller.desiredSize > 0) {
          controller.enqueue(encoder.encode(sampleBatch()));
        }
      };
      publish();
      timer = setInterval(publish, SAMPLE_INTERVAL_MS);
    },
    cancel() {
      clearInterval(timer);
    },
  });
}
