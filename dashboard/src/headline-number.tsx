import React from 'react';
import type { AgentIncident } from './agent-trace.tsx';

function compareRepairs(incidents: AgentIncident[], incident: AgentIncident | undefined) {
  const repaired = incidents
    .filter(item => item.status === 'resolved')
    .sort((left, right) => left.opened_at.localeCompare(right.opened_at));
  const groups = new Map<string, AgentIncident[]>();
  for (const item of repaired) {
    if (!item.runbook_id) continue;
    const group = groups.get(item.runbook_id) ?? [];
    group.push(item);
    groups.set(item.runbook_id, group);
  }
  const selected = incident?.runbook_id ? groups.get(incident.runbook_id) : undefined;
  if (selected?.length) return selected[0].path === 'fast' ? [] : selected;
  if (incident?.path === 'fast') return [];
  const firstPair = [...groups.values()].find(group => group.length >= 2 && group[0].path !== 'fast');
  return firstPair ?? (incident?.status === 'resolved' ? [incident] : repaired.filter(item => item.path !== 'fast').slice(0, 1));
}

function Result({ label, result }: { label: string; result: AgentIncident }) {
  const human = result.human_needed === true ? 'needed the owner' : result.human_needed === false ? 'no human' : '—';
  return <li>{label} <strong>{result.time_to_repair_s === undefined ? '—' : `${result.time_to_repair_s} s`}</strong> · {human}</li>;
}

export function HeadlineNumber({ incidents, incident }: { incidents: AgentIncident[]; incident?: AgentIncident }) {
  const [first, repeat] = compareRepairs(incidents, incident);
  return (
    <section className="pane agent-headline" aria-labelledby="agent-headline-title" aria-live="polite">
      <h2 className="pane-title" id="agent-headline-title">First time vs next time</h2>
      {first ? (
        <ol>
          <Result label="First fix" result={first} />
          {repeat ? <Result label="Same problem again" result={repeat} /> : <li>Practising…</li>}
        </ol>
      ) : <p>—</p>}
    </section>
  );
}
