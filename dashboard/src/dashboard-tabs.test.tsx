import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { JAGA_PATHS, type Incident, type JagaState, type LiveEvent, type Runbook } from '../../shared/src/contracts.ts';
import { createDashboardSession, type DashboardModel } from './dashboard-state.ts';
import { DashboardView } from './dashboard.tsx';

class TestEventSource extends EventTarget {
  static current: TestEventSource;

  constructor(readonly url: string) {
    super();
    TestEventSource.current = this;
  }

  close() {}

  send({ type, t, payload }: LiveEvent) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type, t, payload }) }));
  }
}

const first = '2026-12-05T02:01:00.000Z';
const second = '2026-12-05T02:01:20.000Z';
const third = '2026-12-05T02:02:00.000Z';
const fourth = '2026-12-05T02:02:10.000Z';

const emptyState: JagaState = {
  journeys: { menu: [], cart: [], checkout: [] }, incidents: [], runbooks: [], metrics: {}, owner_messages: [], audit: [],
};

const runbook: Runbook = {
  id: 'restore-settings', title: 'Restore the last working settings', when: 'Checkout stopped after settings changed',
  signature: { change_correlation: 'config', resource_flags: [], dependency_down: [] },
  confirm: [], action: 'restore_config', action_params_rule: {}, recreate: {}, owner_message: { en: '', ms: '', zh: '' },
  level: 'ask', cap: 'auto', successes_in_a_row: 1, real_successes: 1, drills_passed: 0,
};

let stop: (() => void) | undefined;
beforeEach(() => vi.stubGlobal('EventSource', TestEventSource));
afterEach(() => {
  stop?.();
  vi.unstubAllGlobals();
});

function start(snapshot: JagaState = emptyState) {
  const fetch = vi.fn(async (path: string, _init?: RequestInit) => path === JAGA_PATHS.state
    ? Response.json(snapshot) : new Response(null, { status: 501 }));
  vi.stubGlobal('fetch', fetch);
  let model: DashboardModel;
  const session = createDashboardSession((next) => { model = next; });
  stop = session.stop;
  const source = TestEventSource.current;
  source.dispatchEvent(new Event('open'));
  return {
    fetch, session,
    markup: () => renderToStaticMarkup(<DashboardView model={model} theme="light" onThemeChange={() => {}} commands={session} />),
    send: (type: LiveEvent['type'], payload: LiveEvent['payload'], t = first) => source.send({ type, t, payload }),
  };
}

function incident(id: string, opened_at: string, human_needed: boolean): Incident {
  return {
    id, opened_at, env: 'prod', status: 'resolved', signature: null, path: null, runbook_id: null,
    steps: [], attempts: 1, time_to_repair_s: 48, affected_orders: 0, human_needed,
  };
}

function tabMarkup(markup: string, tab: 'trust' | 'learning' | 'audit' | 'reports'): string {
  return markup.match(new RegExp(`id="panel-${tab}"[^>]*>(.*?)</section>`, 's'))?.[1] ?? '';
}

it('places the tab bar after all three panes and selects Timeline first', () => {
  const markup = start().markup();
  const tabs = markup.match(/role="tablist"[^>]*>(.*?)<\/[^>]+>\s*<[^>]*role="tabpanel"/s)?.[1] ?? '';
  expect(markup.indexOf('Owner’s phone')).toBeLessThan(markup.indexOf('role="tablist"'));
  expect(Array.from(tabs.matchAll(/role="tab"[^>]*>([^<]+)/g), ([, label]) => label)).toEqual([
    'Timeline', 'Trust ladder', 'Learning', 'Audit log', 'Reports', 'How we built',
  ]);
  expect(tabs).toMatch(/aria-selected="true"[^>]*>Timeline<\/button>/);
});

it('names the three trust levels on their runbook cards', async () => {
  const page = start({ ...emptyState, runbooks: [
    runbook,
    { ...runbook, id: 'clear-space', title: 'Clear temporary files', level: 'auto' },
    { ...runbook, id: 'restart', title: 'Restart the shop', level: 'shadow' },
  ] });
  await vi.waitFor(() => expect(page.markup()).toContain(runbook.title));

  const trust = page.markup().match(/id="panel-trust"[^>]*>(.*?)<\/section>/s)?.[1] ?? '';
  const cards = Array.from(trust.matchAll(/<h3>([^<]+)<\/h3><p[^>]*>([^<]+)<\/p>/g), ([, title, level]) => [title, level]);
  expect(cards).toEqual([
    [runbook.title, 'L2 Ask permission'],
    ['Clear temporary files', 'L1 Automatic'],
    ['Restart the shop', 'Shadow'],
  ]);
});

it('lists exactly the five L3 restrictions on the Trust ladder even without runbooks', () => {
  const markup = start().markup();
  const trust = markup.match(/id="panel-trust"[^>]*>(.*?)<\/section>/s)?.[1] ?? '';
  expect(trust).toContain('No runbooks yet');
  const restrictions = trust.match(/<h3>L3 Restricted: never, even with approval<\/h3><ul[^>]*>(.*?)<\/ul><\/article>/s)?.[1] ?? '';
  expect(Array.from(restrictions.matchAll(/<li[^>]*>([^<]+)<\/li>/g), ([, label]) => label)).toEqual([
    'Customer data',
    'Secrets',
    'Files outside the app',
    'Messages to customers',
    'A third action in one incident',
  ]);
});

it('shows runbook counts and promotion history and keeps Run drill usable after HTTP 501', async () => {
  const page = start({ ...emptyState, runbooks: [runbook] });
  await vi.waitFor(() => expect(page.markup()).toContain(runbook.title));
  expect(page.markup()).toContain('L2 Ask permission');
  page.send('ladder.changed', {
    runbook_id: runbook.id, from: 'ask', to: 'auto',
    runbook: { ...runbook, level: 'auto', successes_in_a_row: 3, drills_passed: 2 },
  }, second);
  page.send('ladder.changed', { runbook_id: runbook.id, from: 'auto', to: 'ask' }, third);
  const promoted = page.markup();
  expect(promoted).toContain('Real successes');
  expect(promoted).toContain('Drills passed');
  expect(promoted).toContain('Promoted from L2 Ask permission to L1 Automatic');
  expect(promoted).toContain('Demoted from L1 Automatic to L2 Ask permission');
  expect(promoted).toMatch(/Drills passed<\/dt><dd>2<\/dd>/);
  expect(promoted).toContain('>Run drill</button>');

  await page.session.runDrill(runbook.id);
  expect(page.fetch).toHaveBeenCalledWith(JAGA_PATHS.drills, expect.objectContaining({
    method: 'POST', body: JSON.stringify({ runbook_id: runbook.id }),
  }));
  expect(page.markup()).toContain('Could not start the drill. Try again.');
  expect(page.markup()).toMatch(/<button(?![^>]*disabled)[^>]*>Run drill<\/button>/);
});

it('ignores sample runbook creation and trust changes in the Trust ladder', async () => {
  const realRunbook = { ...runbook, id: 'real-runbook', title: 'Restore a real shop setting' };
  const page = start({ ...emptyState, runbooks: [realRunbook] });
  await vi.waitFor(() => expect(tabMarkup(page.markup(), 'trust')).toContain(realRunbook.title));

  page.send('runbook.created', {
    runbook_id: 'sample-runbook', title: 'Restore the last working settings', level: 'shadow', sample: true,
  }, first);
  page.send('ladder.changed', { runbook_id: 'sample-runbook', from: 'shadow', to: 'ask', sample: true }, second);
  page.send('ladder.changed', { runbook_id: realRunbook.id, from: 'ask', to: 'auto', sample: true }, third);

  const trust = tabMarkup(page.markup(), 'trust');
  expect(trust).not.toContain('Restore the last working settings');
  expect(trust).not.toContain('Promoted from');
  expect(trust).toContain('L2 Ask permission');

  page.send('ladder.changed', { runbook_id: realRunbook.id, from: 'ask', to: 'auto', sample: false }, fourth);
  expect(tabMarkup(page.markup(), 'trust')).toContain('Promoted from L2 Ask permission to L1 Automatic');
});

it('charts snapshot and live repair times with the fixed-alone share and labels', async () => {
  const supervised = { ...incident('first', first, false), steps: [{ t: second, status: 'awaiting_approval' }] };
  const page = start({ ...emptyState, incidents: [supervised] });
  await vi.waitFor(() => expect(page.markup()).toContain('48 s'));
  page.send('incident.opened', { incident_id: 'second', env: 'prod', human_needed: false }, second);
  page.send('incident.resolved', { incident_id: 'second', time_to_repair_s: 12 }, third);
  page.send('incident.opened', { incident_id: 'third', env: 'prod' }, third);
  page.send('incident.escalated', { incident_id: 'third' }, fourth);

  const markup = page.markup();
  const learning = markup.match(/id="panel-learning"[^>]*>(.*?)<\/section>/s)?.[1] ?? '';
  expect(learning).toMatch(/>33%<[^>]+>[^]*of incidents fixed alone/);
  expect(learning).toMatch(/Incident first[^]*width:100%[^]*48 s[^]*asked the owner/);
  expect(learning).toMatch(/Incident second[^]*width:25%[^]*12 s[^]*fixed alone/);
  expect(learning).not.toContain('Incident third');
  expect(markup).toContain('<h3>Incident third</h3>');
});

it('keeps sample incidents in the timeline and out of Learning and real audit activity', async () => {
  const realIncident = { ...incident('real-incident', first, false), status: 'open' as const, time_to_repair_s: null };
  const page = start({ ...emptyState, incidents: [realIncident], audit: [{ t: first, type: 'proposal', action: 'restore_config' }] });
  await vi.waitFor(() => expect(page.markup()).toContain('<h3>Incident real-incident</h3>'));
  const audit = tabMarkup(page.markup(), 'audit');

  page.send('incident.opened', { incident_id: 'sample-incident', env: 'prod', human_needed: true, sample: true }, second);
  expect(page.markup()).toContain('<h3>Incident sample-incident</h3>');
  page.send('incident.resolved', { incident_id: 'sample-incident', time_to_repair_s: 12, sample: true }, third);
  page.send('incident.resolved', { incident_id: realIncident.id, time_to_repair_s: 24, sample: true }, third);
  page.send('state.reset', { sample: true }, third);

  const learning = tabMarkup(page.markup(), 'learning');
  expect(learning).toContain('No completed repairs yet');
  expect(learning).toMatch(/>—<[^>]+>[^]*of incidents fixed alone/);
  expect(tabMarkup(page.markup(), 'audit')).toBe(audit);

  page.send('incident.resolved', { incident_id: realIncident.id, time_to_repair_s: 6 }, fourth);
  const repaired = tabMarkup(page.markup(), 'learning');
  expect(repaired).toMatch(/>100%<[^>]+>[^]*of incidents fixed alone/);
  expect(repaired).toMatch(/Incident real-incident[^]*6 s[^]*fixed alone/);
  expect(repaired).not.toContain('sample-incident');
});

it('shows the latest audit entries first in everyday language', async () => {
  const page = start({ ...emptyState, audit: [
    { t: first, type: 'proposal', action: 'restore_config', ok: true },
    { t: third, type: 'verification', ok: true },
    { t: second, type: 'approval', decision: 'approve' },
  ] });
  await vi.waitFor(() => expect(page.markup()).toContain('Shop checks passed'));
  const markup = page.markup();
  expect(markup.indexOf('Shop checks passed')).toBeLessThan(markup.indexOf('Owner approved the repair'));
  expect(markup.indexOf('Owner approved the repair')).toBeLessThan(markup.indexOf('Proposed to put back the last settings that worked'));
  expect(markup).not.toContain('restore_config');
});

it('shows reports from the existing event, changes languages locally, and clears on reset', async () => {
  const page = start();
  expect(page.markup()).toContain('No reports yet');
  const report = { en: 'Fixed in 12 seconds.', ms: 'Selesai dibaiki dalam 12 saat.', zh: '已在 12 秒内修复。' };
  page.send('report.ready', { report_id: 'first-report', incident_id: 'first', report }, second);
  await vi.waitFor(() => expect(page.markup()).toContain(report.en));
  expect(page.markup()).not.toContain('No reports yet');
  const languages = page.markup().match(/aria-label="Report language"[^>]*>(.*?)<\/div>/s)?.[1] ?? '';
  for (const label of ['EN', 'BM', '中文']) expect(languages).toContain(`>${label}</button>`);

  page.session.selectReportLanguage('ms');
  expect(page.markup()).toContain(report.ms);
  page.session.selectReportLanguage('zh');
  expect(page.markup()).toContain(report.zh);
  expect(page.fetch.mock.calls.map(([path]) => path)).toEqual([JAGA_PATHS.state]);
  page.send('state.reset', {}, third);
  expect(page.markup()).toContain('No reports yet');
  expect(page.markup()).not.toContain(report.zh);
});

it('ignores sample reports with or without text and displays real reports with text', () => {
  const page = start();
  const report = { incident_id: 'report-incident', report_id: 'first-report' };
  page.send('report.ready', { ...report, sample: true }, first);
  page.send('report.ready', { ...report, sample: true, en: 'Sample report text' }, second);
  expect(page.markup()).toContain('No reports yet');
  expect(page.markup()).not.toContain('Sample report text');

  page.send('report.ready', report, third);
  expect(page.markup()).toContain('No reports yet');
  expect(page.markup()).not.toContain('Incident report-incident');

  page.send('report.ready', { ...report, en: 'The shop is working again.' }, fourth);
  expect(page.markup()).toContain('The shop is working again.');
  expect(page.markup()).not.toContain('No reports yet');
  page.session.selectReportLanguage('zh');
  expect(page.markup()).toContain('Report text is unavailable in this language.');
  expect(page.markup()).not.toContain('No reports yet');
});

it('shows locally editable counts and the four documented Codex worker sandboxes', () => {
  const markup = start().markup();
  expect(markup).toContain('cannot change anything, cannot reach the network');
  expect(markup).toContain('Runbook writer');
  expect(markup).toContain('drafts folder');
  expect(markup).toContain('Report writer');
  expect(markup).toContain('reports folder');
  expect(markup).toMatch(/Patch engineer[^]*Stretch[^]*separate working copy/);
  expect(markup).not.toContain('only see the evidence folder');
  const counts = JSON.parse(readFileSync(new URL('../build-counts.json', import.meta.url), 'utf8'));
  expect(markup).toContain(`Tasks logged</dt><dd>${counts.tasks}</dd>`);
  expect(markup).toContain(`Git commits</dt><dd>${counts.commits}</dd>`);
});
