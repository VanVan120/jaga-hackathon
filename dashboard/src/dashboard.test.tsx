import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { JAGA_PATHS, type Incident, type JagaState, type LiveEvent } from '../../shared/src/contracts.ts';
import { DashboardView } from './dashboard.tsx';
import { subscribeToDashboard, type DashboardModel } from './dashboard-state.ts';
import { readTheme, saveTheme } from './theme.ts';

class TestEventSource extends EventTarget {
  static current: TestEventSource;

  constructor(readonly url: string) {
    super();
    TestEventSource.current = this;
  }

  close() {}

  send(event: LiveEvent) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
  }
}

const t = '2026-12-05T02:01:00.000Z';
const later = '2026-12-05T02:01:02.000Z';
const emptyState: JagaState = {
  journeys: { menu: [], cart: [], checkout: [] },
  incidents: [],
  runbooks: [],
  metrics: {},
  owner_messages: [],
  audit: [],
};

function start(fetchState = vi.fn().mockResolvedValue(Response.json(emptyState))) {
  vi.stubGlobal('fetch', fetchState);
  let model: DashboardModel;
  const stop = subscribeToDashboard((next) => { model = next; });
  const source = TestEventSource.current;
  source.dispatchEvent(new Event('open'));
  return {
    get model() { return model; },
    markup: () => renderToStaticMarkup(<DashboardView model={model} theme="light" onThemeChange={() => {}} />),
    send: (type: LiveEvent['type'], payload: LiveEvent['payload'], time = t) => source.send({ type, t: time, payload }),
    stop,
  };
}

beforeEach(() => vi.stubGlobal('EventSource', TestEventSource));
afterEach(() => vi.unstubAllGlobals());

it('shows live journey percentages and both per-minute charts alongside the snapshot', async () => {
  const fetchState = vi.fn().mockResolvedValue(Response.json({
    ...emptyState,
    journeys: { menu: [{ t, ok: true }], cart: [{ t, ok: false }], checkout: [{ t, ok: true }] },
  }));
  const page = start(fetchState);
  page.send('journey.sample', { env: 'prod', journey: 'checkout', ok: false }, later);
  await vi.waitFor(() => expect(page.markup()).toContain('50%'));
  expect(fetchState).toHaveBeenCalledWith(JAGA_PATHS.state, expect.any(Object));
  expect(page.markup()).toContain('<h3>Customer checks</h3>');
  expect(page.markup()).toMatch(/Menu<\/dt><dd[^>]*>100%/);
  expect(page.markup()).toMatch(/Cart<\/dt><dd[^>]*>0%/);
  expect(page.markup()).toContain('Checkout passes / min');
  expect(page.markup()).toContain('Failed checks / min');
  expect(page.markup()).toContain('Latest minute: 2');
  page.send('journey.sample', { env: 'prod', journey: 'checkout', ok: true }, '2026-12-05T02:01:04.000Z');
  expect(page.markup()).toMatch(/Checkout<\/dt><dd[^>]*>67%/);
  expect(page.markup().match(/Latest minute: 2/g)).toHaveLength(2);
  page.send('journey.sample', { env: 'staging', journey: 'checkout', ok: false }, '2026-12-05T02:01:06.000Z');
  expect(page.markup()).toMatch(/Checkout<\/dt><dd[^>]*>67%/);
  page.stop();
});

it('counts a checkout check once when the snapshot already includes the buffered event', async () => {
  const { promise, resolve } = Promise.withResolvers<Response>();
  const page = start(vi.fn().mockReturnValue(promise));
  page.send('journey.sample', { env: 'prod', journey: 'checkout', ok: false }, later);
  resolve(Response.json({
    ...emptyState,
    journeys: { menu: [], cart: [], checkout: [{ t, ok: true }, { t: later, ok: false }] },
  }));

  await vi.waitFor(() => expect(page.markup()).toMatch(/Checkout<\/dt><dd[^>]*>50%/));
  expect(page.markup()).toContain('Failed checks / min, last five minutes: 0, 0, 0, 0, 1');
  page.stop();
});

it('merges buffered steps without rewinding a newer status-only snapshot', async () => {
  const { promise, resolve } = Promise.withResolvers<Response>();
  const page = start(vi.fn().mockReturnValue(promise));
  const id = 'repairing-incident';
  const repairStarted = '2026-12-05T02:01:06.000Z';
  const extraDetail = '2026-12-05T02:01:04.000Z';
  page.send('incident.step', { incident_id: id, status: 'investigating' }, later);
  page.send('incident.step', { incident_id: id, detail: 'Looked at shop activity' }, extraDetail);
  const incident: Incident = {
    id, env: 'prod', opened_at: t, status: 'acting', signature: null, path: null,
    runbook_id: null, steps: [{ t: later, status: 'investigating' }, { t: repairStarted, status: 'acting' }],
    attempts: 1, time_to_repair_s: null, affected_orders: 0, human_needed: false,
  };
  resolve(Response.json({ ...emptyState, incidents: [incident] }));

  await vi.waitFor(() => expect(page.markup()).toContain('<p>Repairing</p>'));
  const markup = page.markup();
  expect(markup.match(/<span>Investigating<\/span>/g)).toHaveLength(1);
  expect(markup).toContain('<span>Repairing</span>');
  expect(markup).toContain('Looked at shop activity');
  expect(markup).toMatch(/<li class="timeline-line" data-live="true"><time[^>]*>[^<]*<\/time><span>Looked at shop activity<\/span><\/li>/);
  expect(markup).toMatch(/<li class="timeline-line"><time[^>]*>[^<]*<\/time><span>Repairing<\/span><\/li>/);
  expect(markup.indexOf('Looked at shop activity')).toBeLessThan(markup.indexOf('<span>Repairing</span>'));
  page.stop();
});

it('keeps distinct timeline details that share a timestamp and status', async () => {
  const { promise, resolve } = Promise.withResolvers<Response>();
  const page = start(vi.fn().mockReturnValue(promise));
  const id = 'repairing-incident';
  const repairStarted = '2026-12-05T02:01:06.000Z';
  const step = { incident_id: id, status: 'investigating' };
  const firstDetail = { ...step, detail: 'Evidence collected' };
  page.send('incident.step', firstDetail, later);
  page.send('incident.step', { ...step, detail: 'Recent settings change found' }, later);
  page.send('incident.step', firstDetail, later);
  const incident: Incident = {
    id, env: 'prod', opened_at: t, status: 'acting', signature: null, path: null,
    runbook_id: null, steps: [{ t: later, status: 'investigating' }, { t: repairStarted, status: 'acting' }],
    attempts: 1, time_to_repair_s: null, affected_orders: 0, human_needed: false,
  };
  resolve(Response.json({ ...emptyState, incidents: [incident] }));

  await vi.waitFor(() => expect(page.markup()).toContain('<p>Repairing</p>'));
  const markup = page.markup();
  expect(markup.match(/<span>Evidence collected<\/span>/g)).toHaveLength(1);
  expect(markup.match(/<span>Recent settings change found<\/span>/g)).toHaveLength(1);
  expect(markup).not.toContain('<span>Investigating</span>');
  expect(markup.indexOf('Evidence collected')).toBeLessThan(markup.indexOf('Recent settings change found'));
  page.stop();
});

it('appends the open incident’s own timeline, with a time for each line', () => {
  const page = start();
  page.send('incident.opened', { incident_id: 'incident-1', env: 'prod' });
  const opened = page.markup();
  expect(opened).toContain('Incident detected');
  expect(opened).toContain(`dateTime="${t}"`);
  page.send('incident.step', { incident_id: 'another-incident', detail: 'Unrelated' }, later);
  page.send('incident.step', { incident_id: 'incident-1', detail: 'Evidence collected' }, later);
  const timeline = page.markup();
  expect(timeline.indexOf('Incident detected')).toBeLessThan(timeline.indexOf('Evidence collected'));
  expect(timeline).toContain(`dateTime="${later}"`);
  expect(timeline).not.toContain('Unrelated');
  page.stop();
});

it('updates shop status, share of incidents fixed alone, and distinct runbook count', () => {
  const page = start();
  for (const [index, human_needed] of [false, true].entries()) {
    const incident_id = `incident-${index}`;
    page.send('incident.opened', { incident_id, env: 'prod' });
    expect(page.markup()).toContain('Shop needs attention');
    page.send('incident.resolved', { incident_id, human_needed }, later);
  }
  page.send('runbook.created', { runbook_id: 'runbook-1' });
  page.send('runbook.created', { runbook_id: 'runbook-1' });
  page.send('runbook.created', { runbook_id: 'runbook-2' });
  expect(page.markup()).toMatch(/Fixed alone<\/dt><dd[^>]*>50%/);
  expect(page.markup()).toMatch(/Learned fixes<\/dt><dd[^>]*>2/);
  page.send('state.reset', {});
  expect(page.markup()).toContain('Waiting for the first incident. Press a break button.');
  expect(page.markup()).toMatch(/Learned fixes<\/dt><dd[^>]*>0/);
  page.stop();
});

it('counts all finished incidents but only confirmed automatic repairs in the fixed-alone share', () => {
  const page = start();
  page.send('incident.opened', { incident_id: 'automatic', human_needed: false });
  page.send('incident.resolved', { incident_id: 'automatic' }, later);
  page.send('incident.opened', { incident_id: 'escalated', human_needed: false });
  page.send('incident.escalated', { incident_id: 'escalated' }, later);
  page.send('incident.opened', { incident_id: 'unknown' });
  page.send('incident.resolved', { incident_id: 'unknown' }, later);
  page.send('incident.opened', { incident_id: 'active', human_needed: false });

  expect(page.markup()).toMatch(/Fixed alone<\/dt><dd[^>]*>33%/);
  page.stop();
});

it('carries the opening human-needed value through resolution unless later evidence overrides it', () => {
  const page = start();
  function open(id: string, human_needed: boolean) {
    const incident: Incident = {
      id, env: 'prod', opened_at: t, status: 'open', signature: null, path: null,
      runbook_id: null, steps: [], attempts: 0, time_to_repair_s: null,
      affected_orders: 0, human_needed,
    };
    page.send('incident.opened', { incident_id: id, incident });
    return incident;
  }

  open('automatic', false);
  page.send('incident.resolved', { incident_id: 'automatic', time_to_repair_s: 12 }, later);
  expect(page.markup()).toMatch(/Fixed alone<\/dt><dd[^>]*>100%/);

  const supervised = open('supervised', false);
  page.send('approval.decided', { incident_id: supervised.id, incident: supervised, decision: 'approve' }, later);
  page.send('incident.resolved', { incident_id: supervised.id, time_to_repair_s: 12 }, later);
  expect(page.markup()).toMatch(/Fixed alone<\/dt><dd[^>]*>50%/);

  const confirmed = open('confirmed', true);
  page.send('incident.step', { incident_id: confirmed.id, status: 'resolved' }, later);
  page.send('incident.resolved', { incident: { ...confirmed, status: 'resolved', human_needed: false } }, later);
  expect(page.markup()).toMatch(/Fixed alone<\/dt><dd[^>]*>67%/);
  page.stop();
});

it('reports a terminal event after a status-only step and filters conflicting or late activity', () => {
  const page = start();
  page.send('incident.opened', { incident_id: 'incident-1', env: 'prod' });
  page.send('incident.step', { incident_id: 'incident-1', status: 'verifying' }, t);
  page.send('incident.step', { incident_id: 'incident-1', status: 'resolved' }, later);
  page.send('investigator.progress', { incident_id: 'incident-1', detail: 'Late progress' }, later);
  page.send('incident.escalated', { incident_id: 'incident-1', reason: 'Conflicting outcome' }, later);
  page.send('incident.resolved', { incident_id: 'incident-1', time_to_repair_s: 12 }, later);

  const timeline = page.markup();
  expect(timeline).toContain('Repair verified');
  expect(timeline).toContain('<span>Checking the repair</span>');
  expect(timeline).not.toContain('Late progress');
  expect(timeline).not.toContain('Conflicting outcome');
  page.stop();
});

it('lays out three panes with large, high-contrast text for the laptop demo', () => {
  const page = start();
  const markup = page.markup();
  expect(markup).toContain('The shop');
  expect(markup).toContain('Incident timeline');
  expect(markup).toContain('Owner’s phone');
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  expect(css).toMatch(/\.panes\s*\{[^}]*grid-template-columns:\s*minmax\([^;]*minmax\([^;]*minmax\(/s);
  expect(css).toMatch(/\.pane-title\s*\{[^}]*font-size:\s*1\.75rem/s);
  expect(css).toMatch(/\.timeline-line\s*\{[^}]*font-size:\s*1\.375rem/s);
  expect(css).toMatch(/color:\s*var\(--text\)/);
  page.stop();
});

it('emphasizes the Break it drawer control with the violet accent and bold white text', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  const style = css.match(/\.break-drawer\s*>\s*summary\s*\{([^}]+)\}/)?.[1] ?? '';
  expect(style).toMatch(/background:\s*var\(--accent\)/);
  expect(style).toMatch(/color:\s*var\(--white\)/);
  expect(style).toMatch(/font-weight:\s*(?:bold|[7-9]\d\d)\s*;/);
});

it('places the theme switch inside a closed, compact outlined menu', () => {
  const page = start();
  const menu = page.markup().match(/<details class="theme-menu">(.*?)<\/details>/s)?.[1] ?? '';
  expect(menu).toMatch(/<summary[^>]*aria-label="Theme options"[^>]*>⋯<\/summary>/);
  expect(menu).toMatch(/<button[^>]*>Switch to dark mode<\/button>/);
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  const style = css.match(/\.theme-menu > summary\s*\{([^}]+)\}/)?.[1] ?? '';
  expect(style).toMatch(/border:\s*1px solid currentColor/);
  expect(style).toMatch(/background:\s*transparent/);
  expect(style).toMatch(/color:\s*var\(--text\)/);
  expect(style).toMatch(/width:\s*2\.75rem\s*;/);
  page.stop();
});

it('uses the supplied Baiki marks, follows the laptop theme, and remembers the toggle', () => {
  const settings = new Map<string, string>();
  const storage = { getItem: (key: string) => settings.get(key) ?? null, setItem: (key: string, value: string) => { settings.set(key, value); } };
  expect(readTheme(storage, false)).toBe('light');
  expect(readTheme(storage, true)).toBe('dark');
  saveTheme(storage, 'light');
  expect(readTheme(storage, true)).toBe('light');
  saveTheme(storage, 'dark');
  expect(readTheme(storage, false)).toBe('dark');
  const page = start();
  for (const theme of ['light', 'dark'] as const) {
    const file = `baiki-mark-${theme}.png`;
    const html = renderToStaticMarkup(<DashboardView model={page.model} theme={theme} onThemeChange={() => {}} />);
    expect(html).toContain('Baiki');
    expect(html).toContain(`/brand/${file}`);
    expect(html).toContain(theme === 'light' ? 'Switch to dark mode' : 'Switch to light mode');
    expect(readFileSync(new URL(`../public/brand/${file}`, import.meta.url))).toEqual(
      readFileSync(new URL(`../../docs/brand/${file}`, import.meta.url)),
    );
  }
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  expect(css).toContain("[data-theme='dark']");
  expect(css.replace(/^\s*--[\w-]+:[^;]+;/gm, '')).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  page.stop();
});
