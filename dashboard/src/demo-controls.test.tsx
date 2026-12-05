import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BREAK_PATHS, HOST, JAGA_PATHS, PORTS, type JagaState, type LiveEvent } from '../../shared/src/contracts.ts';
import { BUTTON_COPY, OWNER_COPY, OWNER_ERROR_COPY } from '../../shared/src/copy.ts';
import viteConfig from '../vite.config.ts';
import { createDashboardSession, type DashboardModel } from './dashboard-state.ts';
import { DashboardView } from './dashboard.tsx';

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

const startTime = '2026-12-05T02:01:00.000Z';
const nextTime = '2026-12-05T02:01:02.000Z';
const emptyState: JagaState = {
  journeys: { menu: [], cart: [], checkout: [] },
  incidents: [], runbooks: [], metrics: {}, owner_messages: [], audit: [],
};

const detected = {
  en: OWNER_COPY.detected.en.replace('{what}', 'customers cannot check out'),
  ms: OWNER_COPY.detected.ms.replace('{what}', 'pelanggan tidak boleh membuat bayaran'),
  zh: OWNER_COPY.detected.zh.replace('{what}', '顾客无法结账'),
};
const breakPaths = [BREAK_PATHS.bad_release, BREAK_PATHS.bad_config, BREAK_PATHS.disk_full, BREAK_PATHS.provider_down];
const commandPaths = new Set<string>([JAGA_PATHS.settings, JAGA_PATHS.reset, ...breakPaths, BREAK_PATHS.provider_up]);
const nativeFetch = globalThis.fetch;
let server: Server | undefined;
let stopSession: (() => void) | undefined;

async function start(snapshot = emptyState) {
  const posts: { path: string; body: unknown }[] = [];
  const failures = new Set<string>();
  const stalls = new Set<string>();
  server = createServer(async (request, response) => {
    const path = request.url ?? '';
    if (request.method === 'POST') {
      let data = '';
      request.setEncoding('utf8');
      for await (const chunk of request) data += chunk;
      posts.push({ path, body: data ? JSON.parse(data) : undefined });
      if (stalls.has(path)) return;
      const supported = commandPaths.has(path) || path.startsWith(JAGA_PATHS.approval.split(':id')[0]);
      const ok = supported && !failures.has(path);
      response.writeHead(ok ? 200 : 501, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ ok }));
      return;
    }
    response.writeHead(path === JAGA_PATHS.state ? 200 : 404, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(snapshot));
  });
  await once(server.listen(0, HOST), 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture did not acquire a port');

  const loaded = Promise.withResolvers<void>();
  const onFetch = vi.fn((path: string, init?: RequestInit) =>
    nativeFetch(new URL(path, `http://${HOST}:${address.port}`), init).then((response) => {
      if (path === JAGA_PATHS.state) loaded.resolve();
      return response;
    }));
  vi.stubGlobal('fetch', onFetch);
  let model: DashboardModel;
  const session = createDashboardSession((next) => { model = next; });
  stopSession = session.stop;
  const source = TestEventSource.current;
  source.dispatchEvent(new Event('open'));
  await loaded.promise;
  return {
    session, posts, failures, stalls,
    markup: () => renderToStaticMarkup(<DashboardView model={model} theme="light" onThemeChange={() => {}} commands={session} />),
    send: (type: LiveEvent['type'], payload: LiveEvent['payload'], time = startTime) => source.send({ type, payload, t: time }),
  };
}

beforeEach(() => vi.stubGlobal('EventSource', TestEventSource));
afterEach(async () => {
  stopSession?.();
  stopSession = undefined;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (server) {
    const listeningServer = server;
    server = undefined;
    await new Promise<void>((resolve, reject) => {
      listeningServer.close((error) => error ? reject(error) : resolve());
      listeningServer.closeAllConnections();
    });
  }
});

function controlTimeout() {
  const deadline = new AbortController();
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
  return { timeout, elapse: () => deadline.abort(new DOMException('Timed out', 'TimeoutError')) };
}

it('renders snapshot and live chat bubbles in the language chosen through settings', async () => {
  const page = await start({
    ...emptyState,
    owner_messages: [{ t: startTime, incident_id: 'first', key: 'detected', message: detected }],
  });
  page.send('owner.message', { incident_id: 'first', key: 'reminder', message: OWNER_COPY.reminder }, nextTime);
  await vi.waitFor(() => expect(page.markup()).toContain(detected.en));
  expect(page.markup().match(/class="chat-bubble"/g)).toHaveLength(2);
  for (const label of ['EN', 'BM', '中文']) expect(page.markup()).toContain(`>${label}</button>`);
  await page.session.selectLanguage('ms');
  expect(page.markup()).toContain(detected.ms);
  expect(page.markup()).toContain(OWNER_COPY.reminder.ms);
  await page.session.selectLanguage('zh');
  expect(page.markup()).toContain(detected.zh);
  expect(page.markup()).toContain(OWNER_COPY.reminder.zh);
  expect(page.markup()).not.toContain(detected.en);
  expect(page.posts).toEqual([
    { path: JAGA_PATHS.settings, body: { language: 'ms' } },
    { path: JAGA_PATHS.settings, body: { language: 'zh' } },
  ]);
  page.failures.add(JAGA_PATHS.settings);
  await page.session.selectLanguage('en');
  expect(page.markup()).toContain(detected.zh);
  expect(page.markup()).toContain('role="alert"');
  expect(page.markup()).toContain(OWNER_ERROR_COPY.language.zh);
});

it('sends Approve and No, keeps failed requests available, and hides answered buttons', async () => {
  const page = await start();
  for (const decision of ['approve', 'deny'] as const) {
    const id = `test ${decision}`;
    const path = JAGA_PATHS.approval.replace(':id', encodeURIComponent(id));
    page.send('approval.requested', { approval_id: id });
    expect(page.markup()).toContain(`>${BUTTON_COPY.approve.en}</button>`);
    expect(page.markup()).toContain(`>${BUTTON_COPY.deny.en}</button>`);
    page.failures.add(path);
    await page.session.answerApproval(id, decision);
    expect(page.markup()).toContain(`>${BUTTON_COPY.approve.en}</button>`);
    page.failures.delete(path);
    await page.session.answerApproval(id, decision);
    expect(page.posts.at(-1)).toEqual({ path, body: { decision } });
    expect(page.markup()).not.toContain(`>${BUTTON_COPY.approve.en}</button>`);
    expect(page.markup()).not.toContain(`>${BUTTON_COPY.deny.en}</button>`);
  }
  page.send('approval.requested', { approval_id: 'remote' });
  page.send('approval.decided', { approval_id: 'remote', decision: 'approve' }, nextTime);
  expect(page.markup()).not.toContain(`>${BUTTON_COPY.approve.en}</button>`);
});

it('offers four failure buttons and posts to their break panel paths', async () => {
  const page = await start();
  const before = page.markup();
  expect(before).toContain('Break it');
  const drawer = before.match(/<details[^>]*class="break-drawer"[^>]*>.*?<\/details>/s)?.[0] ?? '';
  expect(drawer.match(/<button\b/g)).toHaveLength(4);
  expect(drawer).not.toMatch(/roll.?back|restore|free up|pay at pickup/i);
  for (const path of breakPaths) await page.session.breakShop(path);
  expect(page.posts).toEqual(breakPaths.map((path) => ({ path, body: undefined })));
});

it('brings the payment provider back with the same button and resets the choice with the demo', async () => {
  const page = await start();
  const providerDown = BREAK_PATHS.provider_down;
  const providerUp = BREAK_PATHS.provider_up;
  const drawer = () => page.markup().match(/<details[^>]*class="break-drawer"[^>]*>.*?<\/details>/s)?.[0] ?? '';
  expect(drawer()).toContain('Payment provider down');
  page.failures.add(providerDown);
  await page.session.breakShop(providerDown);
  expect(drawer()).toContain('Payment provider down');
  expect(drawer()).not.toContain('Payment provider back');
  page.failures.delete(providerDown);
  await page.session.breakShop(providerDown);
  expect(drawer()).toContain('Payment provider back');
  expect(drawer()).not.toContain('Payment provider down');
  expect(drawer().match(/<button\b/g)).toHaveLength(4);

  page.failures.add(providerUp);
  await page.session.breakShop(providerUp);
  expect(drawer()).toContain('Payment provider back');
  page.failures.delete(providerUp);
  await page.session.breakShop(providerUp);
  expect(drawer()).toContain('Payment provider down');
  expect(page.posts.at(-1)).toEqual({ path: providerUp, body: undefined });

  await page.session.breakShop(providerDown);
  await page.session.resetDemo(() => true);
  expect(drawer()).toContain('Payment provider down');
  expect(drawer()).not.toContain('Payment provider back');
  expect(drawer().match(/<button\b/g)).toHaveLength(4);
  expect(viteConfig.server?.proxy?.['/chaos']).toBe(`http://${HOST}:${PORTS.world}`);
});

it('asks once before reset and returns the dashboard to its start in under 5 seconds', async () => {
  const page = await start();
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
  page.send('journey.sample', { env: 'prod', journey: 'checkout', ok: false });
  page.send('incident.opened', { incident_id: 'first' });
  page.send('approval.requested', { incident_id: 'first', approval_id: 'proposal' });
  page.send('owner.message', { incident_id: 'first', key: 'detected', message: detected }, nextTime);
  page.send('runbook.created', { runbook_id: 'one' }, nextTime);
  expect(page.markup()).toContain('Reset demo');
  await page.session.resetDemo(confirm);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(page.posts).toEqual([]);
  expect(page.markup()).toContain(detected.en);
  const started = performance.now();
  await page.session.resetDemo(confirm);
  expect(performance.now() - started).toBeLessThan(5_000);
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(page.posts).toEqual([{ path: JAGA_PATHS.reset, body: undefined }]);
  expect(page.markup()).toContain('Waiting for the first incident. Press a break button.');
  expect(page.markup()).toMatch(/Learned fixes<\/dt><dd[^>]*>0/);
  expect(page.markup()).not.toContain(detected.en);
  expect(page.markup()).not.toContain(`>${BUTTON_COPY.approve.en}</button>`);
});

it.each([
  { command: 'language', path: JAGA_PATHS.settings, ms: 5_000, error: 'Could not change the language.' },
  { command: 'decision', path: JAGA_PATHS.approval.replace(':id', 'waiting'), ms: 60_000, error: 'Could not send your answer. Try again.' },
  { command: 'break', path: BREAK_PATHS.bad_config, ms: 10_000, error: 'Could not start the failure.' },
] as const)('restores Reset demo after a stalled $command request times out', async ({ command, path, ms, error }) => {
  const page = await start();
  page.stalls.add(path);
  page.send('approval.requested', { approval_id: 'waiting' });
  const deadline = controlTimeout();
  const actions = {
    language: () => page.session.selectLanguage('ms'),
    decision: () => page.session.answerApproval('waiting', 'approve'),
    break: () => page.session.breakShop(BREAK_PATHS.bad_config),
  };
  const result = actions[command]();
  await vi.waitFor(() => expect(page.posts).toHaveLength(1));
  expect(page.markup()).toMatch(/<button[^>]*disabled=""[^>]*>Reset demo<\/button>/);
  expect(deadline.timeout).toHaveBeenCalledWith(ms);
  deadline.elapse();
  await result;
  expect(page.markup()).toContain(error);
  expect(page.markup()).toContain('role="alert"');
  expect(page.markup()).toContain('<button type="button">Reset demo</button>');
  expect(page.markup()).toContain(`>${BUTTON_COPY.approve.en}</button>`);
  await page.session.resetDemo(() => true);
  expect(page.posts.at(-1)?.path).toBe(JAGA_PATHS.reset);
  expect(page.markup()).not.toContain('role="alert"');
});

it('keeps an approval answered by the stream when its HTTP response times out', async () => {
  const page = await start();
  page.send('approval.requested', { approval_id: 'waiting' });
  page.stalls.add(JAGA_PATHS.approval.replace(':id', 'waiting'));
  const deadline = controlTimeout();
  const result = page.session.answerApproval('waiting', 'approve');
  await vi.waitFor(() => expect(page.posts).toHaveLength(1));
  page.send('approval.decided', { approval_id: 'waiting', decision: 'approve' }, nextTime);
  expect(deadline.timeout).toHaveBeenCalledWith(60_000);
  deadline.elapse();
  await result;
  expect(page.markup()).not.toContain(`>${BUTTON_COPY.approve.en}</button>`);
  expect(page.markup()).not.toContain('role="alert"');
  expect(page.markup()).toContain('<button type="button">Reset demo</button>');
});

it('recovers after five seconds without erasing new data when reset arrived on the stream', async () => {
  const page = await start();
  page.stalls.add(JAGA_PATHS.reset);
  const deadline = controlTimeout();
  page.send('incident.opened', { incident_id: 'before' });
  const result = page.session.resetDemo(() => true);
  await vi.waitFor(() => expect(page.posts).toHaveLength(1));
  page.send('state.reset', {}, nextTime);
  page.send('incident.opened', { incident_id: 'after' }, nextTime);
  expect(deadline.timeout).toHaveBeenCalledWith(5_000);
  deadline.elapse();
  await result;
  expect(page.markup()).not.toContain('Incident before');
  expect(page.markup()).toContain('Incident after');
  expect(page.markup()).not.toContain('role="alert"');
  expect(page.markup()).toContain('<button type="button">Reset demo</button>');
});

it('appends investigator progress as it arrives through a 20 second wait', async () => {
  const page = await start();
  page.send('incident.opened', { incident_id: 'progress' });
  const first = '2026-12-05T02:01:05.000Z';
  const second = '2026-12-05T02:01:20.000Z';
  page.send('investigator.progress', { incident_id: 'progress', detail: 'Reviewed the shop logs' }, first);
  expect(page.markup()).toContain(`dateTime="${first}"`);
  expect(page.markup()).toContain('Reviewed the shop logs');
  expect(page.markup()).not.toContain('Compared recent changes');
  page.send('investigator.progress', { incident_id: 'progress', detail: 'Compared recent changes' }, second);
  const timeline = page.markup();
  expect(Date.parse(second) - Date.parse(startTime)).toBe(20_000);
  expect(timeline).toContain(`dateTime="${second}"`);
  expect(timeline.indexOf('Reviewed the shop logs')).toBeLessThan(timeline.indexOf('Compared recent changes'));
});
