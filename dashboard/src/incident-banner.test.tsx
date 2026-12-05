import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import type { AgentIncident } from './agent-trace.tsx';
import { IncidentBanner } from './incident-banner.tsx';

const openedAt = '2026-12-05T07:30:00.000Z';
const when = (ms: number) => new Date(Date.parse(openedAt) + ms).toISOString();
const cause = 'A settings change broke the payment address.';
const slowEntries: AgentIncident['entries'] = [
  { type: 'incident.step', t: when(50), payload: { detail: 'Reviewing the shop evidence.' } },
  { type: 'incident.step', t: when(17_000), payload: { cause, likelihood: 'high' } },
  { type: 'incident.step', t: when(17_001), payload: { action: 'restore_config', action_params: { version: 1 } } },
  { type: 'approval.requested', t: when(17_010), payload: { approval_id: 'a-1', action: 'restore_config', action_params: { version: 1 }, level: 'ask' } },
];
const base: AgentIncident = {
  id: 'incident-1', opened_at: openedAt, status: 'awaiting_approval', path: 'slow',
  trigger: { journey: 'checkout', count: 3 }, entries: slowEntries,
};
const banner = (incidents: AgentIncident[]) => renderToStaticMarkup(<IncidentBanner incidents={incidents} />);

it('stays calm when there is no bug', () => {
  const markup = banner([]);
  expect(markup).toContain('data-state="idle"');
  expect(markup).toContain('No bug right now');
  expect(markup).toContain('Press Break it to create one.');
  expect(markup).toContain('href="/owner.html"');
});

it('shows an open bug in red with what Codex found and the proposed fix', () => {
  const markup = banner([base]);
  expect(markup).toContain('data-state="bug"');
  expect(markup).toContain('Bug found');
  expect(markup).toContain('Customers cannot pay. Checkout is failing.');
  expect(markup).toContain(`Codex found the cause: ${cause}`);
  expect(markup).toContain('Proposed fix: restore the last working settings.');
  expect(markup).toContain('Waiting for the owner');
  expect(markup).toContain('Open owner page');
  expect(markup).toContain('aria-label="Codex diagnosed: done"');
  expect(markup).not.toContain('restore_config');
});

it('shows a solved slow-path bug in green with whole seconds', () => {
  const markup = banner([{ ...base, status: 'resolved', human_needed: true, time_to_repair_s: 18.027 }]);
  expect(markup).toContain('data-state="fixed"');
  expect(markup).toContain('Fixed in 18 s');
  expect(markup).toContain(`Codex found: ${cause}`);
  expect(markup).toContain('Baiki did: restored the last working settings. Verified with real customer journeys.');
  expect(markup).toContain('aria-label="Verified: done"');
});

it('says when Baiki fixed a known bug alone', () => {
  const markup = banner([{
    ...base, id: 'incident-2', status: 'resolved', path: 'fast', human_needed: false, time_to_repair_s: 2.012,
    entries: [{ type: 'incident.step', t: when(6_000), payload: { action: 'restore_config', action_params: { version: 1 } } }],
  }]);
  expect(markup).toContain('Fixed in 2 s');
  expect(markup).toContain('Baiki had seen this bug before. It fixed it alone, with no Codex call and no human.');
  expect(markup).toContain('aria-label="Known fix found: done"');
  expect(markup).not.toContain('Codex found');
});
