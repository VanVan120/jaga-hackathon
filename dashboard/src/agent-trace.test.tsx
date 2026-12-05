import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { JAGA_PATHS, type Incident, type LiveEvent } from '../../shared/src/contracts.ts';
import { AgentCallCard } from './agent-call-card.tsx';
import { AgentTrace, readAgentTrace, subscribeToAgentTrace } from './agent-trace.tsx';
import { HeadlineNumber } from './headline-number.tsx';

const openedAt = '2026-12-05T06:25:06.516Z';
const when = (ms: number) => new Date(Date.parse(openedAt) + ms).toISOString();
const releaseSignature = { change_correlation: 'release', resource_flags: [], dependency_down: [] } as const;
const first: Incident = {
  id: 'incident-first', env: 'prod', opened_at: openedAt, status: 'open', signature: null,
  path: null, runbook_id: null, steps: [], attempts: 0, time_to_repair_s: null, affected_orders: 0, human_needed: false,
};
const repeat: Incident = { ...first, id: 'incident-repeat', opened_at: when(40_000) };
const releaseSteps = [
  { t: when(48), status: 'investigating' },
  { t: when(49), detail: 'Reviewing the shop evidence.' },
  { t: when(2_571), cause: 'A release broke the optional promo code.', likelihood: 'high', detail: 'A release broke the optional promo code.' },
  { t: when(2_572), cause: 'A release broke the optional promo code.', evidence: 'errors.txt records failed checkout.', detail: 'errors.txt records failed checkout.' },
  { t: when(2_573), action: 'rollback_release', action_params: { to_release: 1 }, detail: 'Proposed repair: go back to the last version.' },
];
function event(type: LiveEvent['type'], ms: number, fields: LiveEvent['payload'], id = first.id): LiveEvent {
  return { type, t: when(ms), payload: { incident_id: id, ...fields } };
}
const open = (incident: Incident, ms = 0) => event('incident.opened', ms, { incident }, incident.id);
const approval = event('approval.requested', 2_579, { approval_id: 'approve-1', action: 'rollback_release', action_params: { to_release: 1 }, level: 'ask' });
const approved = event('approval.decided', 3_010, { approval_id: 'approve-1', action: 'rollback_release', decision: 'approve' });
const learned = event('runbook.created', 21_004, { runbook_id: 'runbook-release', title: 'Restore the checkout release', level: 'ask' });
const checkoutFailures = [-4_000, -2_000, -10].map(ms => ({ t: when(ms), env: 'prod', journey: 'checkout', ok: false }));
const snapshot = (incidents: Incident[], audit: Record<string, unknown>[] = [], runbooks: Record<string, unknown>[] = []) => ({
  incidents, audit, runbooks, journeys: { checkout: checkoutFailures, menu: [], cart: [] },
});
const slowAtApproval = { ...first, status: 'awaiting_approval', path: 'slow', signature: { ...releaseSignature, resource_flags: [], dependency_down: [] }, steps: releaseSteps } as const;

function trace(data: ReturnType<typeof readAgentTrace>) {
  return renderToStaticMarkup(<AgentTrace incidents={data} />);
}

it('renders one timestamped line per incident update, with a recoverable history selector', () => {
  const progress = event('investigator.progress', 118, { attempt: 1, detail: 'Checking the shop data.' });
  const streamedSteps = releaseSteps.map(({ t, ...fields }) => ({ ...event('incident.step', 0, fields), t }));
  const input = snapshot([slowAtApproval]);
  const live = [open(first), ...streamedSteps, progress, approval, approved,
    event('verify.passed', 21_000, { action: 'rollback_release', action_params: { to_release: 1 } }),
    event('incident.resolved', 21_002, { time_to_repair_s: 4.2, affected_orders: 2 }), learned];
  const markup = trace(readAgentTrace(input, live));
  expect(markup).toContain('3 failed checkout checks');
  expect(markup.match(/Checking the shop data\./g)).toHaveLength(1);
  expect(markup).toContain(`dateTime="${progress.t}"`);
  expect(markup).toContain('+0.1s');
  expect(markup).toContain('WHAT CHANGED');
  expect(markup).toContain('OWNER');
  expect(markup).toContain('Approved');
  expect(markup).toContain('VERIFIED');
  expect(markup).toContain('LEARNED');
  const later = trace(readAgentTrace(input, [...live, open(repeat, 40_000)]));
  expect(later).toContain('<option value="incident-first"');
  expect(later).toContain('<option value="incident-repeat"');
  expect(later).not.toContain('Checking the shop data.');
});

it('renders the slow invocation, structured cause, cited file, action parameters, and observed decisions', () => {
  const [incident] = readAgentTrace(snapshot([slowAtApproval]), [approval, approved,
    event('investigator.progress', 118, { attempt: 1, detail: 'Checking the shop data.' })]);
  const markup = renderToStaticMarkup(<AgentCallCard incident={incident} />);
  for (const expected of ['Slow path', 'Codex called', '3 failed checkout checks', 'every 2 s', 'read-only', 'No network',
    'stdin closed', '60 s', 'A release broke the optional promo code.', 'high', 'errors.txt', 'rollback_release', 'to_release',
    'Guard allowed', 'Owner approved', 'Summary', 'Confidence', 'Why reversible']) expect(markup).toContain(expected);
  expect(markup).toContain('—');
  expect(markup).not.toContain('0.99');
});

it('renders the fast route and provider action from the state and guard events without fabricating a Codex run', () => {
  const fast: Incident = {
    ...repeat, path: 'fast', status: 'acting', runbook_id: 'runbook-release',
    steps: [{ t: when(40_090), action: 'rollback_release', action_params: { to_release: 1 }, detail: 'Proposed repair: roll back.' }],
  };
  const runbook = { id: 'runbook-release', title: 'Restore the checkout release', level: 'auto' };
  const guard = { ...fast.steps[0], incident_id: fast.id, type: 'proposal', ok: true, level: 'auto' };
  const data = readAgentTrace(snapshot([fast], [guard], [runbook]), []);
  const markup = trace(data);
  expect(markup).toContain('known fix');
  expect(markup).toContain('Restore the checkout release');
  expect(markup).toContain('Automatic');
  expect(markup).toContain('no Codex run');
  expect(markup).not.toContain('CODEX CALLED');
  expect(renderToStaticMarkup(<AgentCallCard incident={data[0]} />)).toContain('Fast path');

  const provider = event('incident.step', 500, {
    action: 'set_flag', action_params: { flag: 'pay_at_pickup', value: true }, detail: 'Proposed repair: switch on pay at pickup.',
  });
  const providerMarkup = trace(readAgentTrace(snapshot([{ ...first, path: 'slow' }]), [provider]));
  expect(providerMarkup).toContain('set_flag');
  expect(providerMarkup).toContain('pay at pickup');
  expect(providerMarkup).not.toContain('rollback_release');
});

it('pairs the earliest two verified repairs of the same runbook and uses the measured owner and repair fields', () => {
  const initial = { ...first, path: 'slow', status: 'resolved', time_to_repair_s: 34.25, human_needed: true } as const;
  const other = { ...repeat, id: 'another-fix', status: 'resolved', runbook_id: 'other', time_to_repair_s: 1, human_needed: false } as const;
  const resolved = { ...repeat, path: 'fast', status: 'resolved', runbook_id: 'runbook-release', time_to_repair_s: 6.4 } as const;
  const render = (incidents: Incident[]) => renderToStaticMarkup(<HeadlineNumber incidents={readAgentTrace(snapshot(incidents), [learned])} />);
  const waiting = render([initial]);
  expect(waiting).toContain('34.25 s');
  expect(waiting).toContain('needed the owner');
  expect(waiting).toContain('Practising');
  const paired = render([other, resolved, initial]);
  expect(paired).toContain('34.25 s');
  expect(paired).toContain('6.4 s');
  expect(paired).toContain('no human');
  expect(paired).not.toContain('>1 s<');
  expect(paired).not.toContain('Practising');
});

it('does not label a known repeat as the first fix when the snapshot lacks the original runbook link', () => {
  const signature = { ...releaseSignature, resource_flags: [], dependency_down: [] };
  const initial: Incident = {
    ...first, signature, path: 'slow', status: 'resolved', time_to_repair_s: 34.25, human_needed: true,
  };
  const resolved: Incident = {
    ...repeat, signature, path: 'fast', status: 'resolved', runbook_id: 'runbook-release', time_to_repair_s: 6.4,
  };
  const data = readAgentTrace(snapshot([initial, resolved]), []);
  const markup = renderToStaticMarkup(<HeadlineNumber incidents={data} incident={data[0]} />);
  expect(markup).toContain('—');
  expect(markup).not.toMatch(/First fix|Same problem again|Practising/);
});

it('keeps sample and staging records out and suppresses sensitive fields and break names', () => {
  const traceData = readAgentTrace(snapshot([first, { ...repeat, env: 'staging' }]), [
    event('incident.opened', 10, { sample: true, incident: { ...first, id: 'sample-id' } }, 'sample-id'),
    event('investigator.progress', 90, { attempt: 1, detail: 'Reading PAYMENT_SECRET=literal-private-value from bad-config' }),
    event('incident.step', 200, { action: 'restore_config', action_params: { version: 2, extra_token: 'literal-private-value' } }),
  ]);
  const markup = trace(traceData) + renderToStaticMarkup(<AgentCallCard incident={traceData[0]} />);
  expect(markup).not.toMatch(/sample-id|incident-repeat|literal-private-value|bad-config/);
  expect(markup).toContain('restore_config');
});

class WireEventSource extends EventTarget {
  static current: WireEventSource;
  constructor(readonly url: string) { super(); WireEventSource.current = this; }
  close = vi.fn();
  send(message: LiveEvent) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) })); }
}

afterEach(() => vi.unstubAllGlobals());

it('grows from real API routes and shows owner approval immediately, within two seconds even during snapshot fetch', async () => {
  const fetchState = vi.fn().mockResolvedValue(Response.json(snapshot([])));
  vi.stubGlobal('fetch', fetchState);
  vi.stubGlobal('EventSource', WireEventSource);
  let data: ReturnType<typeof readAgentTrace> = [];
  const stop = subscribeToAgentTrace(next => { data = next; });
  const source = WireEventSource.current;
  try {
    expect(source.url).toBe(JAGA_PATHS.stream);
    await vi.waitFor(() => expect(fetchState).toHaveBeenCalledWith(JAGA_PATHS.state, expect.any(Object)));
    source.send(open(first));
    expect(trace(data)).toContain('TRIGGERED');
    source.send(approval);
    expect(trace(data)).not.toContain('Approved');
    source.send(approved);
    await vi.waitFor(() => expect(trace(data)).toContain('Approved'), { timeout: 2_000 });
    source.send(event('state.reset', 21_020, {}));
    expect(data).toHaveLength(0);
  } finally {
    stop();
  }
  expect(source.close).toHaveBeenCalledOnce();
});
