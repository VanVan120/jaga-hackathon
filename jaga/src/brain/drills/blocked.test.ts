import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { JAGA_PATHS, TIMINGS, type LiveEvent, type Runbook } from '../../../../shared/src/contracts.ts';
import { createEvents } from '../../core/api/events.ts';
import { createResponder } from '../../core/api/responder.ts';
import { createAuditLog } from '../../core/audit/index.ts';
import { createGuard } from '../../core/guard/index.ts';
import { createStateStore } from '../../core/incidents/state.ts';
import { startDrillsForRunbook } from './index.ts';

const runbook: Runbook = {
  id: 'runbook-payment', title: 'Keep taking orders', when: 'The payment company is unavailable.',
  signature: { change_correlation: 'none', resource_flags: [], dependency_down: ['payment_provider'] },
  confirm: ['none', 'payment_provider'], action: 'set_flag', action_params_rule: { flag: 'pay_at_pickup', value: true },
  recreate: { payment_provider: { name: 'payment_provider', up: false } },
  owner_message: { en: '', ms: '', zh: '' }, level: 'ask', cap: 'auto',
  successes_in_a_row: 1, real_successes: 1, drills_passed: 0,
};

it.each([
  { incident: true, reason: 'Staging already has an incident.' },
  { incident: false, reason: 'Staging did not report a healthy checkout before the drill.' },
])('returns 409 and publishes the same reason when blocked: $reason', async ({ incident, reason }) => {
  const opsDirectory = mkdtempSync(join(tmpdir(), 'c5-blocked-'));
  vi.useFakeTimers();
  try {
    const events = createEvents();
    const state = createStateStore(opsDirectory, events.publish);
    const transport = vi.fn<typeof fetch>(async () => { throw new Error('An occupied staging shop must not be changed.'); });
    const guard = createGuard(state, events, createAuditLog(opsDirectory), transport, () => undefined);
    state.saveRunbook(runbook);
    if (incident) {
      state.openIncident('staging');
      const [opened] = state.snapshot().incidents;
      state.transition(opened.id, 'investigating', { signature: runbook.signature });
    }
    const before = state.snapshot();

    const drillEvents: LiveEvent[] = [];
    events.subscribe(event => { if (event.type.startsWith('drill.')) drillEvents.push(event); });
    let requested: Promise<boolean[]> | undefined;
    const respond = createResponder({
      state, stream: events.stream, decideApproval: guard.decide,
      undo: guard.undo, reset: async () => new Response(null, { status: 409 }), updateSettings: () => undefined,
      startDrill: (book, reportStart) => {
        requested = startDrillsForRunbook(book, { opsDirectory, state, events, guard, transport, count: 1, reportStart });
        return requested;
      },
    });

    const pending = respond('POST', JAGA_PATHS.drills, async () => ({ runbook_id: runbook.id }));
    if (!incident) await vi.advanceTimersByTimeAsync(TIMINGS.staging.journey_interval_ms * 3);
    const response = await pending;
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: reason });
    await expect(requested).resolves.toEqual([false]);
    expect(drillEvents).toEqual([expect.objectContaining({ type: 'drill.finished', payload: expect.objectContaining({
      drill_id: expect.any(String), env: 'staging', runbook_id: runbook.id, passed: false,
      reason,
    }) })]);
    expect(state.snapshot()).toEqual(before);
    expect(transport).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    rmSync(opsDirectory, { recursive: true, force: true });
  }
});
