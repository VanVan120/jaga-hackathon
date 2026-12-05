import React, { useEffect, useState, type ReactNode } from 'react';
import { EVIDENCE_FILES, LIKELIHOODS, TIMINGS } from '../../shared/src/contracts.ts';
import {
  AgentTrace, agentPanelStyles, investigatorSettings, readAction, safeTraceText, subscribeToAgentTrace,
  triggerLabel, trustLabel, type AgentIncident,
} from './agent-trace.tsx';
import { HeadlineNumber } from './headline-number.tsx';
import { IncidentBanner } from './incident-banner.tsx';

const missing = '—';

function callDetails(incident: AgentIncident) {
  const { entries } = incident;
  const started = entries.find(({ type, payload }) => type === 'incident.step' && payload.detail === 'Reviewing the shop evidence.');
  const progress = entries.find(({ type }) => type === 'investigator.progress');
  const firstCause = entries.find(({ type, payload }) => type === 'incident.step' && payload.likelihood);
  const proposal = entries.findLast(({ type, payload }) => type === 'incident.step' && readAction(payload));
  const guard = entries.findLast(({ type }) => type === 'guard.proposal' || type === 'approval.requested');
  const decision = entries.findLast(({ type }) => type === 'approval.decided');
  const called = !!(progress || firstCause);
  const answered = firstCause ?? (called ? proposal : undefined);
  const action = proposal && readAction(proposal.payload);
  const launch = started ?? progress;
  const answerSeconds = launch && answered && Date.parse(answered.t) >= Date.parse(launch.t)
    ? ((Date.parse(answered.t) - Date.parse(launch.t)) / 1000).toFixed(1) : undefined;
  const causes = entries.flatMap(({ payload }) => {
    const cause = safeTraceText(payload.cause);
    const likelihood = LIKELIHOODS.find(value => value === payload.likelihood);
    return cause && likelihood ? [{ cause, likelihood }] : [];
  });
  const observations = entries.flatMap(({ payload }) => safeTraceText(payload.evidence) ?? []);
  const evidenceFiles = EVIDENCE_FILES.filter(file => observations.some(observation => observation.includes(file)));
  return { called, started, action, answerSeconds, causes, evidenceFiles, guard, decision };
}

export function AgentCallCard({ incident }: { incident?: AgentIncident }) {
  const call = incident && callDetails(incident);
  const fast = incident?.path === 'fast';
  const path = fast ? `Fast path · runbook ${incident.runbookTitle ?? missing} · no Codex run`
    : incident?.path === 'slow' ? `Slow path · ${call?.called ? 'Codex called' : 'Codex investigator'}` : missing;
  const approval = call?.decision?.payload.decision;
  const trust = incident?.level && trustLabel[incident.level];
  const guard = call?.guard;
  const guardLabel = guard?.type === 'approval.requested' || guard?.payload.ok === true ? 'Guard allowed'
    : guard?.payload.ok === false ? 'Guard refused' : missing;
  const decision = approval === 'approve' ? 'Owner approved' : approval === 'deny' ? 'Owner declined'
    : guard?.payload.ok === true && guard.payload.level === 'auto' ? 'Automatic'
      : guard?.type === 'approval.requested' || guard?.payload.approval_id ? 'Waiting for owner approval' : missing;

  return (
    <aside className="pane agent-call" aria-labelledby="agent-call-title">
      <h2 className="pane-title" id="agent-call-title">How the agent was called</h2>
      <dl>
        <dt>Path</dt><dd>{path}</dd>
        <dt>Trigger</dt>
        <dd>{incident?.trigger
          ? `${triggerLabel(incident.trigger)} (prod rule: ${TIMINGS.prod.failures_to_open} in a row, every ${TIMINGS.prod.journey_interval_ms / 1000} s)`
          : missing}</dd>
        <dt>Codex run</dt>
        <dd>{fast ? 'No Codex run' : call?.called || call?.started
          ? `${investigatorSettings} · time to first answer ${call.answerSeconds === undefined ? missing : `${call.answerSeconds} s`}`
          : missing}</dd>
        {!fast && <><dt>Summary</dt><dd>{missing}</dd></>}
        {!fast && (
          <>
            <dt>Top causes</dt>
            <dd>{call?.causes.length ? <ul>{call.causes.map(({ cause, likelihood }, index) => (
              <li key={`${cause}:${index}`}>{cause} · {likelihood} likelihood</li>
            ))}</ul> : missing}</dd>
          </>
        )}
        <dt>Recommended action</dt>
        <dd>{call?.action ? <><code>{call.action.action}</code> <code>{JSON.stringify(call.action.params)}</code></> : missing}</dd>
        {!fast && (
          <>
            <dt>Confidence</dt><dd>{missing}</dd>
            <dt>Why reversible</dt><dd>{missing}</dd>
            <dt>Cited evidence files</dt>
            <dd>{call?.evidenceFiles.length ? <ul>{call.evidenceFiles.map(file => <li key={file}><code>{file}</code></li>)}</ul> : missing}</dd>
          </>
        )}
        <dt>Decision</dt>
        <dd>{guardLabel}{decision !== missing && ` · ${decision}`}{trust && trust !== decision && ` (${trust})`}</dd>
      </dl>
      {call?.called && !fast && <p>Written by a Codex run in a read-only sandbox. It cannot change anything itself.</p>}
    </aside>
  );
}

export function AgentPanels({ shop, phone, initialTimeline, renderTimeline, selected }: {
  shop: ReactNode;
  phone: ReactNode;
  initialTimeline: ReactNode;
  renderTimeline: (timeline: ReactNode) => ReactNode;
  selected: boolean;
}) {
  const [incidents, setIncidents] = useState<AgentIncident[]>();
  const [selectedId, select] = useState('');
  useEffect(() => subscribeToAgentTrace(setIncidents), []);
  if (!incidents) return <div className="panes">{shop}{renderTimeline(initialTimeline)}{phone}</div>;
  const earlier = incidents.find(incident => incident.id === selectedId);
  const incident = earlier ?? incidents[0];
  return (
    <>
      <style>{agentPanelStyles}</style>
      <IncidentBanner incidents={incidents} />
      <HeadlineNumber incidents={incidents} incident={incident} />
      <div className="agent-panels">
        {shop}
        {renderTimeline(<AgentTrace incidents={incidents} incident={incident} selectedId={earlier?.id} onSelect={select} selected={selected} />)}
        <AgentCallCard incident={incident} />
        {phone}
      </div>
    </>
  );
}
