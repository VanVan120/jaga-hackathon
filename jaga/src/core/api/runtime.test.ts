import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DISK_FULL_FLAG, JAGA_PATHS, PLATFORM_PATHS, PORTS, SHOP_PATHS, platformPath } from '../../../../shared/src/contracts.ts';
import type { Environment, JagaState, LiveEvent, Runbook } from '../../../../shared/src/contracts.ts';
import { attachEvidenceCollector } from '../evidence/index.ts';
import { createJagaRuntime } from './runtime.ts';

const runbook: Runbook = {
  id: 'restore-settings',
  title: 'Restore settings',
  when: 'Settings are invalid',
  signature: { change_correlation: 'config', resource_flags: [], dependency_down: [] },
  confirm: ['Settings changed'],
  action: 'restore_config',
  action_params_rule: {},
  recreate: {},
  owner_message: { en: 'Restore settings', ms: 'Pulihkan tetapan', zh: '恢复设置' },
  level: 'shadow',
  cap: 'auto',
  successes_in_a_row: 0,
  real_successes: 0,
  drills_passed: 0,
};

const emptyState: JagaState = {
  journeys: { menu: [], cart: [], checkout: [] }, incidents: [], runbooks: [],
  metrics: {}, owner_messages: [], audit: [],
};

let opsDirectory: string;
const stopWatching: (() => void)[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  opsDirectory = mkdtempSync(join(tmpdir(), 'jaga-b1-'));
});

afterEach(() => {
  stopWatching.splice(0).forEach((stop) => stop());
  vi.useRealTimers();
  rmSync(opsDirectory, { recursive: true, force: true });
});

function shopTransport() {
  const requests: { env: Environment; method: string | undefined; path: string; body?: unknown; t: number }[] = [];
  const fail = { prod: new Set<string>(), staging: new Set<string>() };
  const stall = { prod: new Set<string>(), staging: new Set<string>() };
  let activeRequests = 0;
  let peakRequests = 0;

  const transport: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    const env = url.port === String(PORTS.shop.prod) ? 'prod' : 'staging';
    expect(url.hostname).toBe('127.0.0.1');
    expect(url.port).toBe(String(PORTS.shop[env]));
    const body = typeof options?.body === 'string' ? JSON.parse(options.body) : undefined;
    requests.push({ env, method: options?.method, path: url.pathname, body, t: Date.now() });

    if (stall[env].has(url.pathname)) {
      activeRequests++;
      peakRequests = Math.max(peakRequests, activeRequests);
      try {
        await new Promise((_, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
        });
      } finally {
        activeRequests--;
      }
    }
    if (fail[env].has(url.pathname)) return new Response(null, { status: 503 });

    switch (url.pathname) {
      case SHOP_PATHS.menu:
        return Response.json([{ id: `${env}-rice`, name: 'Rice', price: 5 }]);
      case SHOP_PATHS.cart:
        return Response.json({ cart_id: `${env}-cart` });
      case SHOP_PATHS.checkout:
        return Response.json({ order_id: `${env}-order`, payment: 'card' });
      default:
        throw new Error(`Unexpected path ${url.pathname}`);
    }
  };

  return { requests, fail, stall, transport, peakRequests: () => peakRequests };
}

function startRuntime(transport: typeof fetch) {
  const runtime = createJagaRuntime(opsDirectory, transport, { command: false });
  stopWatching.push(runtime.startWatching());
  return runtime;
}

async function snapshot(runtime: ReturnType<typeof createJagaRuntime>): Promise<JagaState> {
  const response = await runtime.respond('GET', JAGA_PATHS.state);
  expect(response.status).toBe(200);
  return response.json();
}

async function nextEvents(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<LiveEvent[]> {
  const chunk = await reader.read();
  expect(chunk.done).toBe(false);
  return new TextDecoder().decode(chunk.value).trim().split('\n\n').map((frame) => {
    expect(frame.startsWith('data: ')).toBe(true);
    return JSON.parse(frame.slice('data: '.length));
  });
}

it('runs real menu, cart and checkout requests every 2 seconds in prod and 1 second in staging', async () => {
  const shop = shopTransport();
  const start = Date.now();
  const runtime = startRuntime(shop.transport);
  await vi.advanceTimersByTimeAsync(4_000);

  for (const [env, intervalMs] of [['prod', 2_000], ['staging', 1_000]] as const) {
    const requests = shop.requests.filter((request) => request.env === env);
    const menus = requests.filter((request) => request.path === SHOP_PATHS.menu);
    expect(menus.length).toBeGreaterThanOrEqual(env === 'prod' ? 2 : 4);
    expect(menus[0].t - start).toBeLessThanOrEqual(intervalMs);
    expect(menus.slice(1).map((menu, index) => menu.t - menus[index].t)).toEqual(
      Array(menus.length - 1).fill(intervalMs),
    );
    for (const menu of menus) {
      expect(requests.filter((request) => request.t === menu.t)).toEqual([
        { env, method: 'GET', path: SHOP_PATHS.menu, body: undefined, t: menu.t },
        { env, method: 'POST', path: SHOP_PATHS.cart, body: { item_id: `${env}-rice`, qty: 1 }, t: menu.t },
        { env, method: 'POST', path: SHOP_PATHS.checkout, body: {
          cart_id: `${env}-cart`, customer: expect.any(String),
        }, t: menu.t },
      ]);
    }
  }
  const state = await snapshot(runtime);
  for (const journey of ['menu', 'cart', 'checkout'] as const) {
    expect(state.journeys[journey]).toEqual(expect.arrayContaining([
      expect.objectContaining({ env: 'prod', journey, ok: true }),
      expect.objectContaining({ env: 'staging', journey, ok: true }),
    ]));
  }
});

it('opens after 3 consecutive prod failures within 10 seconds and 2 consecutive staging failures', async () => {
  const shop = shopTransport();
  const runtime = startRuntime(shop.transport);
  await vi.advanceTimersByTimeAsync(2_001);
  const failureStart = Date.now();
  shop.fail.prod.add(SHOP_PATHS.checkout);
  shop.fail.staging.add(SHOP_PATHS.checkout);

  await vi.advanceTimersByTimeAsync(1_000);
  expect((await snapshot(runtime)).incidents).toEqual([]);
  await vi.advanceTimersByTimeAsync(1_000);
  expect((await snapshot(runtime)).incidents.map(({ env }) => env)).toEqual(['staging']);
  await vi.advanceTimersByTimeAsync(3_998);
  expect((await snapshot(runtime)).incidents.map(({ env }) => env)).toEqual(['staging']);

  await vi.advanceTimersByTimeAsync(1);
  const prod = (await snapshot(runtime)).incidents.find(({ env }) => env === 'prod');
  expect(prod?.status).toBe('open');
  expect(Date.parse(prod!.opened_at) - failureStart).toBeLessThanOrEqual(10_000);
  const incident = await runtime.respond('GET', JAGA_PATHS.incident.replace(':id', prod!.id));
  expect(await incident.json()).toEqual(prod);
  expect((await runtime.respond('GET', JAGA_PATHS.incident.replace(':id', 'missing'))).status).toBe(404);
});

it('opens no incident during 5 minutes of successful journeys', async () => {
  const shop = shopTransport();
  const runtime = startRuntime(shop.transport);
  await vi.advanceTimersByTimeAsync(5 * 60 * 1_000);
  expect(shop.requests.filter(({ path }) => path === SHOP_PATHS.checkout).length).toBeGreaterThanOrEqual(450);
  expect((await snapshot(runtime)).incidents).toEqual([]);
});

it('times out stalled checkout without overlapping checks or counting interrupted failure streaks', async () => {
  const shop = shopTransport();
  const runtime = startRuntime(shop.transport);
  shop.stall.prod.add(SHOP_PATHS.checkout);
  await vi.advanceTimersByTimeAsync(4_000);
  expect((await snapshot(runtime)).incidents).toEqual([]);

  shop.stall.prod.clear();
  await vi.advanceTimersByTimeAsync(4_000);
  shop.stall.prod.add(SHOP_PATHS.checkout);
  await vi.advanceTimersByTimeAsync(4_000);
  expect((await snapshot(runtime)).incidents).toEqual([]);
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await snapshot(runtime)).incidents).toEqual([]);
  await vi.advanceTimersByTimeAsync(2_000);

  expect(shop.peakRequests()).toBe(1);
  expect((await snapshot(runtime)).incidents.map(({ env }) => env)).toEqual(['prod']);
});

it('keeps one active incident and one action when a second prod journey fails', async () => {
  const shop = shopTransport();
  const runtime = startRuntime(shop.transport);
  const opened: LiveEvent[] = [];
  const unsubscribe = runtime.subscribe((event) => {
    if (event.type !== 'incident.opened') return;
    opened.push(event);
    runtime.state.transition(event.payload.incident_id as string, 'acting', { attempts: 1 });
  });

  try {
    shop.fail.prod.add(SHOP_PATHS.checkout);
    await vi.advanceTimersByTimeAsync(6_000);
    const [first] = (await snapshot(runtime)).incidents;
    expect(first).toMatchObject({ env: 'prod', attempts: 1, status: 'acting' });
    expect(() => runtime.state.transition(first.id, 'resolved')).toThrow();
    expect(() => runtime.state.transition(first.id, 'open')).toThrow();
    shop.fail.prod.add(SHOP_PATHS.cart);
    await vi.advanceTimersByTimeAsync(8_000);
    expect((await snapshot(runtime)).incidents).toEqual([first]);
    expect(opened).toHaveLength(1);
  } finally {
    unsubscribe();
  }
});

it('restores incidents and runbooks from state/ after a fresh runtime starts', async () => {
  const shop = shopTransport();
  const runtime = startRuntime(shop.transport);
  shop.fail.prod.add(SHOP_PATHS.checkout);
  await vi.advanceTimersByTimeAsync(6_000);
  const [incident] = (await snapshot(runtime)).incidents;
  expect(incident).toBeDefined();
  runtime.state.transition(incident.id, 'investigating');
  runtime.state.saveRunbook(runbook);
  const saved = await snapshot(runtime);
  expect(saved.incidents).toEqual([{
    ...incident,
    status: 'investigating',
    steps: [{ status: 'investigating', t: expect.any(String) }],
  }]);
  expect(saved.runbooks).toEqual([runbook]);
  stopWatching.pop()!();

  expect(existsSync(join(opsDirectory, 'state'))).toBe(true);
  const restarted = createJagaRuntime(opsDirectory, shop.transport, { command: false });
  expect(await snapshot(restarted)).toEqual(saved);
  stopWatching.push(restarted.startWatching());
  await vi.advanceTimersByTimeAsync(6_000);
  expect((await snapshot(restarted)).incidents).toHaveLength(1);
});

it('starts two staging drills through the injected transport after a real runbook is created', async () => {
  const shop = shopTransport();
  const replay = platformPath('config', 'staging');
  const reset = platformPath('drill_reset', 'staging');
  const writes: string[] = [];
  const runtime = startRuntime(async (input, options) => {
    const url = new URL(String(input));
    if (url.port !== String(PORTS.world)) return shop.transport(input, options);
    writes.push(url.pathname);
    return new Response(null, { status: url.pathname === reset ? 204 : 503 });
  });
  const drills: LiveEvent[] = [];
  const unsubscribe = runtime.subscribe(event => {
    if (event.type === 'drill.started' || event.type === 'drill.finished') drills.push(event);
  });
  const book = { ...runbook, recreate: { config: { DB_PATH: 'missing.db' } } };
  runtime.state.saveRunbook(book);
  const created: LiveEvent = {
    type: 'runbook.created', t: new Date().toISOString(), payload: { runbook_id: book.id },
  };

  try {
    runtime.events.publish({ ...created, payload: { ...created.payload, sample: true } });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(writes).toEqual([]);

    runtime.events.publish(created);
    expect(drills).toEqual([]);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(writes).toEqual([replay, reset, replay, reset]);
    expect(drills.map(({ type, payload }) => [type, payload.runbook_id, payload.env])).toEqual([
      ['drill.started', book.id, 'staging'],
      ['drill.finished', book.id, 'staging'],
      ['drill.started', book.id, 'staging'],
      ['drill.finished', book.id, 'staging'],
    ]);
  } finally {
    unsubscribe();
  }
});

it('POST /api/drills starts exactly one staging drill for the named runbook', async () => {
  const shop = shopTransport();
  const fillDisk = platformPath('drill_fill_disk', 'staging');
  const freeDisk = platformPath('free_disk', 'staging');
  const reset = platformPath('drill_reset', 'staging');
  const writes: string[] = [];
  const transport: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    if (url.port !== String(PORTS.world)) return shop.transport(input, options);
    const checkoutFails = shop.fail.staging;
    if (options?.method === 'POST') {
      writes.push(url.pathname);
      switch (url.pathname) {
        case fillDisk:
          checkoutFails.add(SHOP_PATHS.checkout);
          return new Response(null, { status: 204 });
        case freeDisk:
          checkoutFails.delete(SHOP_PATHS.checkout);
          return Response.json({ freed_mb: 20 });
        case reset:
          checkoutFails.clear();
          return new Response(null, { status: 204 });
      }
    }
    switch (url.pathname) {
      case platformPath('changes', 'staging'):
      case platformPath('logs', 'staging'):
        return Response.json([]);
      case platformPath('config', 'staging'):
        return Response.json({ version: 1, values: { QUOTA_MB: 20 } });
      case platformPath('resources', 'staging'): {
        const diskFull = checkoutFails.has(SHOP_PATHS.checkout);
        return Response.json({
          disk_used_pct: diskFull ? 100 : 0, disk_used_mb: diskFull ? 20 : 0, quota_mb: 20,
          memory_mb: 10, uptime_s: 30, restarts_last_hour: 0,
        });
      }
      case platformPath('dependencies', 'staging'):
        return Response.json({ payment_provider: { status: 'up', p95_ms: 1 }, database: { status: 'up', p95_ms: 1 } });
      default:
        throw new Error(`Unexpected platform request ${url.pathname}`);
    }
  };
  const runtime = startRuntime(transport);
  const collectEvidence = attachEvidenceCollector(runtime, opsDirectory, transport);
  const selected: Runbook = {
    ...runbook, id: 'clear-temporary-files', title: 'Clear temporary files', when: 'The disk is full',
    signature: { change_correlation: 'none', resource_flags: [DISK_FULL_FLAG], dependency_down: [] },
    confirm: ['none', DISK_FULL_FLAG], action: 'free_disk_space', recreate: { [DISK_FULL_FLAG]: true },
    level: 'ask', successes_in_a_row: 1, real_successes: 1,
  };
  const drills: LiveEvent[] = [];
  const unsubscribe = runtime.subscribe(event => {
    if (event.type === 'drill.started' || event.type === 'drill.finished') drills.push(event);
  });
  runtime.state.saveRunbook(runbook);
  runtime.state.saveRunbook(selected);

  try {
    const request = runtime.respond('POST', JAGA_PATHS.drills, async () => ({ runbook_id: selected.id }));
    await vi.advanceTimersByTimeAsync(1_000);
    const response = await request;
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ ok: true });
    expect(drills.map(({ type }) => type)).toEqual(['drill.started']);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(writes).toEqual([fillDisk, freeDisk, reset]);
    expect(drills.map(({ type, payload }) => [type, payload.runbook_id, payload.env, payload.passed])).toEqual([
      ['drill.started', selected.id, 'staging', undefined],
      ['drill.finished', selected.id, 'staging', true],
    ]);
    expect(drills[1].payload.drill_id).toBe(drills[0].payload.drill_id);
    expect((await snapshot(runtime)).runbooks).toEqual(expect.arrayContaining([
      runbook, { ...selected, drills_passed: 1, successes_in_a_row: 2 },
    ]));
  } finally {
    unsubscribe();
    collectEvidence();
  }
});

it.each([
  { body: { runbook_id: '' }, status: 400 },
  { body: { runbook_id: 'unknown' }, status: 404 },
])('POST /api/drills returns $status for invalid runbook selection', async ({ body, status }) => {
  const runtime = createJagaRuntime(opsDirectory, shopTransport().transport, { command: false });
  runtime.state.saveRunbook(runbook);
  expect((await runtime.respond('POST', JAGA_PATHS.drills, async () => body)).status).toBe(status);
});

it('POST /api/drills returns 409 when staging already has an open incident', async () => {
  const transport = vi.fn<typeof fetch>(async () => { throw new Error('Staging is occupied'); });
  const runtime = createJagaRuntime(opsDirectory, transport, { command: false });
  runtime.state.saveRunbook(runbook);
  runtime.state.openIncident('staging');

  const response = await runtime.respond('POST', JAGA_PATHS.drills, async () => ({ runbook_id: runbook.id }));
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ error: 'Staging already has an incident.' });
  expect(transport).not.toHaveBeenCalled();
});

it('uses the supplied drill starter after the synchronous runbook update', async () => {
  const startDrillsForRunbook = vi.fn();
  const shop = shopTransport();
  const runtime = createJagaRuntime(opsDirectory, shop.transport, { command: false, startDrillsForRunbook });
  const drills: LiveEvent[] = [];
  const unsubscribe = runtime.subscribe(event => {
    if (event.type === 'drill.started' || event.type === 'drill.finished') drills.push(event);
  });
  runtime.state.saveRunbook(runbook);

  try {
    runtime.events.publish({
      type: 'runbook.created', t: new Date().toISOString(), payload: { runbook_id: runbook.id },
    });
    const updated = { ...runbook, successes_in_a_row: 1, real_successes: 1 };
    runtime.state.saveRunbook(updated);
    expect(startDrillsForRunbook).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(startDrillsForRunbook).toHaveBeenCalledExactlyOnceWith(updated);
    expect(drills).toEqual([]);
  } finally {
    unsubscribe();
  }
});

it('streams actual journey and incident events, replacing those samples only', async () => {
  const shop = shopTransport();
  const runtime = createJagaRuntime(opsDirectory, shop.transport, { command: false });
  const response = await runtime.respond('GET', JAGA_PATHS.stream);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const reader = response.body!.getReader();
  try {
    const first = await nextEvents(reader);
    expect(first.length).toBeGreaterThan(0);
    expect(first.every((event) => event.payload.sample === true)).toBe(true);
    for (const type of ['journey.sample', 'incident.opened', 'incident.step', 'incident.resolved', 'incident.escalated', 'state.reset', 'runbook.created', 'drill.started', 'drill.finished', 'ladder.changed', 'owner.message']) {
      expect(first.some((event) => event.type === type)).toBe(false);
    }

    for (const type of ['drill.started', 'drill.finished'] as const) {
      const event = { type, t: new Date().toISOString(), payload: { runbook_id: 'live-runbook' } };
      runtime.events.publish(event);
      expect(await nextEvents(reader)).toEqual([event]);
    }

    const observed: LiveEvent[] = [];
    void (async () => {
      while (!observed.some((event) => event.type === 'incident.opened')) {
        observed.push(...await nextEvents(reader));
      }
    })();
    shop.fail.prod.add(SHOP_PATHS.checkout);
    stopWatching.push(runtime.startWatching());
    await vi.advanceTimersByTimeAsync(6_000);
    expect(observed).toContainEqual(expect.objectContaining({
      type: 'journey.sample',
      payload: expect.objectContaining({ env: 'prod', journey: 'checkout', ok: false }),
    }));
    const [incident] = (await snapshot(runtime)).incidents;
    expect(observed).toContainEqual(expect.objectContaining({
      type: 'incident.opened',
      payload: { incident_id: incident.id, incident },
    }));
  } finally {
    await reader.cancel();
  }
});

it('streams incident.opened before a step triggered by an earlier subscriber', async () => {
  const runtime = createJagaRuntime(opsDirectory, shopTransport().transport);
  const unsubscribe = runtime.subscribe((event) => {
    if (event.type === 'incident.opened') {
      runtime.state.transition(event.payload.incident_id as string, 'investigating');
    }
  });
  const stream = (await runtime.respond('GET', JAGA_PATHS.stream)).body!.getReader();
  try {
    await nextEvents(stream);
    runtime.state.openIncident('prod');
    const frames = [...await nextEvents(stream), ...await nextEvents(stream)];
    const [incident] = (await snapshot(runtime)).incidents;
    expect(frames.map(({ type, payload }) => [type, payload.incident_id])).toEqual([
      ['incident.opened', incident.id],
      ['incident.step', incident.id],
    ]);
  } finally {
    unsubscribe();
    await stream.cancel();
  }
});

function installSkill(name: string) {
  const skillDirectory = join(opsDirectory, '.agents', 'skills', name);
  mkdirSync(skillDirectory, { recursive: true });
  const skill = join(skillDirectory, 'SKILL.md');
  writeFileSync(skill, name);
  return skill;
}

it('POST /api/reset clears state and installed skills before calling the platform, then sends state.reset', async () => {
  const shop = shopTransport();
  const platformCalls: {
    path: string; method: string | undefined; state: JagaState; skillInstalled: boolean;
  }[] = [];
  const platformReset = Promise.withResolvers<Response>();
  const runtime = startRuntime((input, options) => {
    const url = new URL(String(input));
    if (url.port !== String(PORTS.world)) return shop.transport(input, options);
    expect(url.hostname).toBe('127.0.0.1');
    platformCalls.push({
      path: url.pathname,
      method: options?.method,
      state: runtime.state.snapshot(),
      skillInstalled: existsSync(installed),
    });
    return platformReset.promise;
  });
  const installed = installSkill('runbook-restore-settings');
  const otherSkill = installSkill('build-task');
  runtime.state.saveRunbook(runbook);

  shop.fail.prod.add(SHOP_PATHS.checkout);
  await vi.advanceTimersByTimeAsync(6_000);
  const prior = await snapshot(runtime);
  expect(prior.incidents).toHaveLength(1);
  const resetting = runtime.respond('POST', JAGA_PATHS.reset);
  const duplicateRequest = runtime.respond('POST', JAGA_PATHS.reset);
  expect(platformCalls).toEqual([{
    path: PLATFORM_PATHS.reset, method: 'POST', state: emptyState, skillInstalled: false,
  }]);
  shop.fail.staging.add(SHOP_PATHS.menu);
  await vi.advanceTimersByTimeAsync(4_000);
  expect(existsSync(installed)).toBe(false);
  expect(await snapshot(runtime)).toEqual(emptyState);
  const stream = (await runtime.respond('GET', JAGA_PATHS.stream)).body!.getReader();
  try {
    await nextEvents(stream);
    platformReset.resolve(new Response(null, { status: 204 }));
    expect((await resetting).ok).toBe(true);
    expect((await duplicateRequest).ok).toBe(true);
    expect(platformCalls).toHaveLength(1);
    expect(await nextEvents(stream)).toEqual([expect.objectContaining({ type: 'state.reset' })]);
    expect(await snapshot(runtime)).toEqual(emptyState);
    expect(await snapshot(createJagaRuntime(opsDirectory, shop.transport))).toEqual(emptyState);
    expect(existsSync(installed)).toBe(false);
    expect(existsSync(otherSkill)).toBe(true);
  } finally {
    await stream.cancel();
  }
});

it('restores state and installed skills if the platform rejects POST /api/reset', async () => {
  const platformReset = Promise.withResolvers<Response>();
  const runtime = createJagaRuntime(opsDirectory, () => platformReset.promise);
  runtime.state.openIncident('prod');
  runtime.state.saveRunbook(runbook);
  const prior = await snapshot(runtime);
  const installed = installSkill('runbook-restore-settings');
  const events: LiveEvent[] = [];
  const unsubscribe = runtime.subscribe((event) => events.push(event));
  const resetting = runtime.respond('POST', JAGA_PATHS.reset);
  expect(await snapshot(runtime)).toEqual(emptyState);
  expect(existsSync(installed)).toBe(false);
  platformReset.resolve(new Response(null, { status: 503 }));
  expect((await resetting).status).toBe(502);
  expect(await snapshot(runtime)).toEqual(prior);
  expect(await snapshot(createJagaRuntime(opsDirectory))).toEqual(prior);
  expect(readFileSync(installed, 'utf8')).toBe('runbook-restore-settings');
  expect(events.some((event) => event.type === 'state.reset')).toBe(false);
  unsubscribe();
});

it('does not call platform reset if local runbook cleanup cannot start', async () => {
  const transport = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
  const runtime = createJagaRuntime(opsDirectory, transport);
  runtime.state.openIncident('prod');
  runtime.state.saveRunbook(runbook);
  const prior = await snapshot(runtime);
  const agents = join(opsDirectory, '.agents');
  mkdirSync(agents);
  const skills = join(agents, 'skills');
  writeFileSync(skills, 'keep this file');

  expect((await runtime.respond('POST', JAGA_PATHS.reset)).status).toBe(500);
  expect(transport).not.toHaveBeenCalled();
  expect(await snapshot(runtime)).toEqual(prior);
  expect(readFileSync(skills, 'utf8')).toBe('keep this file');
});

it('ignores a journey started before reset and clears pre-reset failure streaks', async () => {
  const shop = shopTransport();
  const inFlight = Promise.withResolvers<Response>();
  let holdingCheckout = false;
  const runtime = startRuntime((input, options) => {
    const url = new URL(String(input));
    if (url.port === String(PORTS.world)) return Promise.resolve(new Response(null, { status: 204 }));
    if (holdingCheckout && url.pathname === SHOP_PATHS.checkout && url.port === String(PORTS.shop.prod)) {
      return inFlight.promise;
    }
    return shop.transport(input, options);
  });

  shop.fail.prod.add(SHOP_PATHS.checkout);
  await vi.advanceTimersByTimeAsync(2_000);
  holdingCheckout = true;
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await snapshot(runtime)).incidents).toEqual([]);
  expect((await runtime.respond('POST', JAGA_PATHS.reset)).ok).toBe(true);
  holdingCheckout = false;
  inFlight.resolve(new Response(null, { status: 503 }));
  await vi.advanceTimersByTimeAsync(0);
  expect((await snapshot(runtime)).journeys).toEqual({ menu: [], cart: [], checkout: [] });

  await vi.advanceTimersByTimeAsync(4_000);
  expect((await snapshot(runtime)).incidents).toEqual([]);
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await snapshot(runtime)).incidents.map(({ env }) => env)).toEqual(['prod']);
});

it('does not open an incident when a sample subscriber starts reset at the failure threshold', async () => {
  const shop = shopTransport();
  const platformReset = Promise.withResolvers<Response>();
  const runtime = startRuntime((input, options) => {
    const url = new URL(String(input));
    if (url.port === String(PORTS.world)) return platformReset.promise;
    return shop.transport(input, options);
  });
  let failures = 0;
  let resetting: ReturnType<typeof runtime.respond> | undefined;
  const unsubscribe = runtime.subscribe(({ type, payload }) => {
    if (type === 'journey.sample' && payload.env === 'prod' && payload.journey === 'checkout' && !payload.ok) {
      failures++;
      if (failures === 3) resetting = runtime.respond('POST', JAGA_PATHS.reset);
    }
  });
  try {
    shop.fail.prod.add(SHOP_PATHS.checkout);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(resetting).toBeDefined();
    platformReset.resolve(new Response(null, { status: 204 }));
    expect((await resetting)?.status).toBe(200);
    expect(await snapshot(runtime)).toEqual(emptyState);
  } finally {
    unsubscribe();
  }
});
