import { TRUST_LEVELS, type Incident, type JagaState } from '../../../../shared/src/contracts.ts';
import type { createEvents } from '../api/events.ts';
import { approvalReminders } from '../approvals/reminder.ts';
import type { createGuard } from '../guard/index.ts';
import type { createStateStore } from '../incidents/state.ts';
import { askFields, detectedFields, formatOwnerMessage, observedOutcome } from './messages.ts';
import { ownerPlatform } from './platform.ts';
import { paymentRecovery } from './recovery.ts';
import { createOwnerStore } from './store.ts';

export function attachOwner(
  opsDirectory: string, state: ReturnType<typeof createStateStore>, events: ReturnType<typeof createEvents>,
  guard: ReturnType<typeof createGuard>, transport: typeof fetch,
) {
  const store = createOwnerStore(opsDirectory);
  const platform = ownerPlatform(transport);
  const pickupRepairs = new Set<string>();

  function send(id: string | undefined, key: Parameters<typeof formatOwnerMessage>[0],
    fields?: Parameters<typeof formatOwnerMessage>[1], runbookId?: string) {
    const t = new Date().toISOString();
    const { language } = store.settings();
    const observed = id && (key === 'back_to_normal' || key === 'escalate')
      ? observedOutcome(key, state.snapshot().audit.filter(entry => entry.incident_id === id))
      : undefined;
    const message = observed ?? formatOwnerMessage(key, fields);
    const payload = { ...(id && { incident_id: id }), ...(runbookId && { runbook_id: runbookId }),
      key, language, text: message[language], message };
    store.append({ t, ...payload });
    // Subscribers may transition an incident in response to the same originating event.
    queueMicrotask(() => {
      if (!id || state.getIncident(id)) events.publish({ type: 'owner.message', t, payload });
    });
  }

  const reminders = approvalReminders(id => {
    const incident = state.getIncident(id);
    return incident && incident.status === 'awaiting_approval';
  }, id => send(id, 'reminder'));
  const recovery = paymentRecovery(platform.providerHealthy, id => guard.undo(id, 'jaga'), id => send(id, 'back_to_normal'));

  async function reportFixed(incident: Incident, t: string) {
    if (incident.time_to_repair_s === null) return;
    const seconds = incident.time_to_repair_s;
    if (!incident.human_needed) {
      send(incident.id, 'auto_fixed', { seconds });
      return;
    }
    try {
      const orders = await platform.failedCheckouts(incident, t);
      if (state.getIncident(incident.id)?.status === 'resolved') send(incident.id, 'fixed', { seconds, orders });
    } catch {
      if (state.getIncident(incident.id)?.status !== 'resolved') return;
      const orders = { en: 'An unknown number of', ms: 'Sejumlah', zh: '未知数量的' };
      send(incident.id, 'fixed', { seconds, orders });
      console.error('Could not count failed checkouts for incident ' + incident.id);
    }
  }

  async function ownerUndo(id: string) {
    const incident = state.getIncident(id);
    if (!incident || incident.env !== 'prod' || !await guard.undo(id, 'owner')) return false;
    recovery.cancelFor(id);
    const snapshot = state.snapshot();
    const undo = snapshot.audit.findLast(line => line.type === 'undo' && line.incident_id === id);
    const runbook = snapshot.runbooks.find(entry => entry.id === incident.runbook_id);
    if (runbook && undo?.written === true && undo.actor === 'owner') {
      const level = TRUST_LEVELS[Math.max(0, TRUST_LEVELS.indexOf(runbook.level) - 1)];
      state.saveRunbook({ ...runbook, level, successes_in_a_row: 0 });
      if (level !== runbook.level) events.publish({
        type: 'ladder.changed', t: new Date().toISOString(),
        payload: { runbook_id: runbook.id, from: runbook.level, to: level },
      });
    }
    return true;
  }

  events.subscribe(({ type, payload, t }) => {
    if (type === 'state.reset') {
      reminders.clear();
      recovery.cancel();
      pickupRepairs.clear();
      store.reset();
      return;
    }
    if (type === 'ladder.changed' && payload.to === 'auto') {
      const runbook = state.snapshot().runbooks.find(r => r.id === payload.runbook_id);
      if (runbook) send(undefined, 'promoted', { n: runbook.successes_in_a_row }, runbook.id);
      return;
    }
    const id = payload.incident_id;
    if (typeof id !== 'string') return;
    const incident = state.getIncident(id);
    if (incident?.env !== 'prod') return;
    switch (type) {
      case 'incident.opened':
        send(id, 'detected', detectedFields(state.snapshot().journeys));
        break;
      case 'approval.requested': {
        const fields = askFields(payload.action);
        if (fields) send(id, 'ask', fields);
        reminders.schedule(id);
        break;
      }
      case 'approval.decided':
        reminders.cancel(id);
        break;
      case 'action.started': {
        const params = payload.action_params;
        if (payload.action === 'set_flag' && params && typeof params === 'object'
          && 'flag' in params && params.flag === 'pay_at_pickup' && 'value' in params && params.value === true) {
          pickupRepairs.add(id);
        } else pickupRepairs.delete(id);
        break;
      }
      case 'incident.escalated':
        reminders.cancel(id);
        pickupRepairs.delete(id);
        send(id, 'escalate');
        break;
      case 'incident.resolved':
        reminders.cancel(id);
        if (pickupRepairs.delete(id)) {
          send(id, 'not_ours');
          recovery.monitor(id);
        } else void reportFixed(incident, t);
        break;
    }
  });

  // The guard keeps pending proposals in memory. After a restart their answers cannot be executed.
  for (const incident of state.snapshot().incidents) {
    if (incident.env === 'prod' && incident.status === 'awaiting_approval') {
      state.transition(incident.id, 'escalated', {}, 'The pending approval expired when Jaga restarted.');
    }
  }

  function snapshot(): JagaState {
    const current = state.snapshot();
    const ids = new Set(current.incidents.map(entry => entry.id));
    const books = new Set(current.runbooks.map(entry => entry.id));
    current.owner_messages = store.messages().filter(message =>
      typeof message.incident_id === 'string' ? ids.has(message.incident_id) : books.has(String(message.runbook_id)));
    return current;
  }

  return { snapshot, undo: ownerUndo, updateSettings: store.updateSettings };
}
