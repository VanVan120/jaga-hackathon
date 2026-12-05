import React from 'react';
import type { ActionName, JourneyName } from '../../shared/src/contracts.ts';
import { readAction, safeTraceText, type AgentIncident } from './agent-trace.tsx';
import { ChangeView } from './change-view.tsx';

type StepState = 'done' | 'active' | 'waiting';
type BannerState = 'idle' | 'bug' | 'fixed' | 'help';

const ownerPage = '/owner.html';
const cannot: Record<JourneyName, string> = {
  menu: 'Customers cannot open the menu.',
  cart: 'Customers cannot add items to the cart.',
  checkout: 'Customers cannot pay. Checkout is failing.',
};
const plan: Record<ActionName, string> = {
  rollback_release: 'go back to the last version of the shop that worked',
  restore_config: 'restore the last working settings',
  free_disk_space: 'clear temporary files to free space',
  set_flag: 'switch on pay at pickup',
  restart_service: 'restart the shop',
  escalate_to_human: 'call a human',
};
const done: Record<ActionName, string> = {
  rollback_release: 'went back to the last version of the shop that worked',
  restore_config: 'restored the last working settings',
  free_disk_space: 'cleared temporary files to free space',
  set_flag: 'switched on pay at pickup',
  restart_service: 'restarted the shop',
  escalate_to_human: 'called a human',
};
const stepMark: Record<StepState, string> = { done: '✓', active: '●', waiting: '○' };

function isActive(incident: AgentIncident) {
  return incident.status !== 'resolved' && incident.status !== 'escalated';
}

function read(incident: AgentIncident) {
  const { entries, status, path } = incident;
  const causes = entries.flatMap(({ payload }) => {
    const cause = safeTraceText(payload.cause);
    return cause && payload.likelihood ? [{ cause, high: payload.likelihood === 'high' }] : [];
  });
  const cause = (causes.find(item => item.high) ?? causes[0])?.cause;
  const proposal = entries.findLast(({ payload }) => readAction(payload));
  const action = proposal && readAction(proposal.payload)?.action;
  const investigatorRan = entries.some(({ type, payload }) => type === 'investigator.progress'
    || payload.detail === 'Reviewing the shop evidence.' || payload.likelihood);
  const slow = path === 'slow' || (path === undefined && investigatorRan);
  const requested = entries.findLast(({ type }) => type === 'approval.requested');
  const decided = requested && entries.some(({ type, payload }) =>
    type === 'approval.decided' && payload.approval_id === requested.payload.approval_id);
  const waitingForOwner = status === 'awaiting_approval' || (!!requested && !decided && isActive(incident));
  const repaired = status === 'verifying' || status === 'resolved'
    || entries.some(({ type, payload }) => type === 'action.finished' && payload.ok !== false);
  return { cause, action, slow, waitingForOwner, repaired, diagnosed: !!(cause || action) };
}

function view(incident: AgentIncident | undefined) {
  if (!incident) {
    return { state: 'idle' as BannerState, title: 'No bug right now', lines: ['Press Break it to create one.'], steps: [] };
  }
  const { status, trigger, time_to_repair_s, human_needed } = incident;
  const { cause, action, slow, waitingForOwner, repaired, diagnosed } = read(incident);
  const what = trigger ? cannot[trigger.journey] : 'Customers cannot complete an order in the shop.';
  const second = slow ? 'Codex diagnosed' : 'Known fix found';
  const step = (label: string, isDone: boolean, isNow: boolean) =>
    ({ label, state: (isDone ? 'done' : isNow ? 'active' : 'waiting') as StepState });
  const lines: React.ReactNode[] = [];

  if (status === 'resolved') {
    const alone = !slow && human_needed === false;
    if (slow && cause) lines.push(`Codex found: ${cause}`);
    if (alone) lines.push('Baiki had seen this bug before. It fixed it alone, with no Codex call and no human.');
    else if (!slow) lines.push('Baiki had seen this bug before. No Codex call was needed. The owner approved the fix.');
    lines.push(`Baiki did: ${action ? done[action] : 'repaired the shop'}. Verified with real customer journeys.`);
    const seconds = time_to_repair_s === undefined ? undefined : Math.max(1, Math.round(time_to_repair_s));
    return {
      state: 'fixed' as BannerState,
      title: seconds === undefined ? 'Fixed' : `Fixed in ${seconds} s`,
      what: `The bug was: ${what}`,
      lines,
      steps: [step('Detected', true, false), step(second, true, false), step('Repaired', true, false), step('Verified', true, false)],
    };
  }

  if (status === 'escalated') {
    if (cause) lines.push(`Codex found: ${cause}`);
    lines.push('Baiki could not fix this safely. It called a human.');
    return {
      state: 'help' as BannerState, title: 'A human is needed', what, lines,
      steps: [step('Detected', true, false), step(second, diagnosed, false), step('Repaired', false, false), step('Verified', false, false)],
    };
  }

  if (slow && !diagnosed) lines.push('Codex is investigating…');
  if (cause) lines.push(slow ? `Codex found the cause: ${cause}` : `Known cause: ${cause}`);
  if (!slow && !cause && diagnosed) lines.push('Baiki has seen this bug before. No Codex call is needed.');
  if (action) lines.push(`Proposed fix: ${plan[action]}.`);
  if (waitingForOwner) {
    lines.push(<>Waiting for the owner’s approval. <a href={ownerPage} target="_blank" rel="noreferrer">Open owner page ↗</a></>);
  } else if (status === 'acting') lines.push('Baiki is repairing…');
  else if (status === 'verifying') lines.push('Baiki is checking the repair with real customer journeys…');
  return {
    state: 'bug' as BannerState, title: 'Bug found', what, lines,
    steps: [
      step('Detected', true, false),
      step(second, diagnosed, !diagnosed),
      step('Repaired', repaired, diagnosed && !repaired && !waitingForOwner),
      step('Verified', false, status === 'verifying'),
    ],
  };
}

export function IncidentBanner({ incidents }: { incidents: AgentIncident[] }) {
  const incident = incidents.find(isActive) ?? incidents[0];
  const { state, title, what, lines, steps } = view(incident);
  return (
    <section className="incident-banner" data-state={state} role="status" aria-live="polite"
      aria-labelledby="incident-banner-title">
      <div className="incident-banner-head">
        <h2 id="incident-banner-title">
          {state === 'bug' && <span className="incident-banner-tag">Bug</span>}
          {state === 'fixed' && <span className="incident-banner-tag">Solved</span>}
          {title}
        </h2>
        <a className="incident-banner-owner" href={ownerPage} target="_blank" rel="noreferrer">Owner page ↗</a>
      </div>
      {what && <p className="incident-banner-what">{what}</p>}
      <ul className="incident-banner-lines">
        {lines.map((line, index) => <li key={index}>{line}</li>)}
      </ul>
      {incident?.change && (state === 'bug' || state === 'fixed') && (
        <ChangeView key={incident.id} id={incident.id} change={incident.change} stage={incident.status}
          fixed={state === 'fixed'} />
      )}
      {steps.length > 0 && (
        <ol className="incident-banner-steps" aria-label="Repair progress">
          {steps.map(({ label, state: stepState }) => (
            <li key={label} data-step={stepState} aria-label={`${label}: ${stepState}`}>
              <span aria-hidden="true">{stepMark[stepState]}</span> {label}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
