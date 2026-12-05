import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  JAGA_PATHS, JOURNEY_NAMES, OWNER_LANGUAGES, PLATFORM_PATHS, SHOP_PATHS, platformPath,
  type LiveEvent, type Runbook, type ShopLog,
} from '../../../../shared/src/contracts.ts';
import { ACTION_COPY, OWNER_COPY, SAFETY_COPY } from '../../../../shared/src/copy.ts';
import { createJagaRuntime } from '../api/runtime.ts';

let directory: string;
const epoch = Date.parse('2026-12-05T02:00:00Z');
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(epoch);
  directory = mkdtempSync(join(tmpdir(), 'jaga-owner-'));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const shop = { release: 8, pickup: false, provider: 'down', writes: 0 };
  const logs: Partial<ShopLog>[] = [];
  const path = (name: Parameters<typeof platformPath>[0]) => platformPath(name, 'prod');
  const transport: typeof fetch = async (address, options) => {
    const url = new URL(String(address));
    if (options?.method === 'POST') {
      const body = JSON.parse(String(options.body));
      if (url.pathname === path('flags')) shop.pickup = body.value;
      else if (url.pathname === path('rollback')) shop.release = body.to_release;
      else throw Error('Unexpected write to ' + url.pathname);
      shop.writes++;
      return Response.json({});
    }
    switch (url.pathname) {
      case path('releases'): return Response.json([5, 8].map(n => ({ n, current: n === shop.release })));
      case path('status'): return Response.json({ release: shop.release });
      case path('config'): return Response.json({ version: 1, values: { pay_at_pickup: shop.pickup } });
      case path('dependencies'): return Response.json({ payment_provider: { status: shop.provider }, database: { status: 'up' } });
      case path('logs'): return Response.json(logs);
      default: throw Error('Unexpected read of ' + url.pathname);
    }
  };
  const runtime = createJagaRuntime(directory, transport);
  const events: LiveEvent[] = [];
  runtime.subscribe(event => events.push(event));
  const post = (path: string, body: unknown = {}) => runtime.respond('POST', path, async () => body);
  const snapshot = async () => (await runtime.respond('GET', JAGA_PATHS.state)).json();
  const open = (runbook_id: string | null = null) => {
    runtime.state.openIncident('prod');
    const id = runtime.state.snapshot().incidents.at(-1)!.id;
    runtime.state.transition(id, 'investigating', { runbook_id });
    return runtime.state.getIncident(id)!;
  };
  async function verify() {
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 9; i++) {
      await vi.advanceTimersByTimeAsync(2_000);
      runtime.state.recordSamples(JOURNEY_NAMES.map(journey => ({
        env: 'prod', t: new Date().toISOString(), journey, ok: true, duration_ms: 0,
      })));
    }
    await vi.advanceTimersByTimeAsync(0);
  }
  const decide = (id: string, decision: string) => post(JAGA_PATHS.approval.replace(':id', id), { decision });
  const messages = (key: string) => events.filter(e => e.type === 'owner.message' && e.payload.key === key);
  return { runtime, events, shop, logs, post, snapshot, open, decide, verify, messages, transport };
}

it('takes no action while waiting, sends exactly one reminder at 30 seconds, and escalates a denial', async () => {
  const f = fixture();
  const incident = f.open();
  const approval = await f.runtime.guard.propose(incident, 'rollback_release', { to_release: 5 });
  await vi.advanceTimersByTimeAsync(29_999);
  expect(f.messages('reminder')).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(f.messages('reminder')).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(f.messages('reminder')).toHaveLength(1);
  expect(f.shop.writes).toBe(0);
  expect((await f.decide(approval!, 'deny')).ok).toBe(true);
  expect(f.runtime.state.getIncident(incident.id)?.status).toBe('escalated');
  expect(f.messages('escalate')).toHaveLength(1);
  expect(f.shop.writes).toBe(0);
});

it.each(OWNER_LANGUAGES)('sends shared owner copy and plain-language action and safety text in %s', async language => {
  const f = fixture();
  expect((await f.post(JAGA_PATHS.settings, { language })).ok).toBe(true);
  const incident = f.open();
  await f.runtime.guard.propose(incident, 'rollback_release', { to_release: 5 });
  const { owner_messages } = await f.snapshot();
  const ask = owner_messages.find((m: { key: string }) => m.key === 'ask');
  expect(ask.language).toBe(language);
  expect(ask.text).toBe(ask.message[language]);
  expect(ask.text).toContain(ACTION_COPY.rollback_release[language]);
  expect(ask.text).toContain(SAFETY_COPY.rollback_release[language]);
  expect(ask.text).not.toMatch(/rollback_release|\{\w+\}/);
  expect(ask.text.startsWith(OWNER_COPY.ask[language].split('{cause}')[0])).toBe(true);
  expect(owner_messages[0].key).toBe('detected');
});

it('reports verified repair time and actual failed checkout requests in the incident window', async () => {
  const f = fixture();
  const incident = f.open();
  for (const [offset, route, status] of [
    [-1, SHOP_PATHS.checkout, 502], [100, SHOP_PATHS.checkout, 502], [100, SHOP_PATHS.checkout, 502],
    [200, SHOP_PATHS.menu, 500], [500, SHOP_PATHS.checkout, 200], [600, SHOP_PATHS.checkout, 400],
    [100_000, SHOP_PATHS.checkout, 503],
  ] as const) f.logs.push({ t: new Date(epoch + offset).toISOString(), route, status });
  const approval = await f.runtime.guard.propose(incident, 'rollback_release', { to_release: 5 });
  await f.decide(approval!, 'approve');
  await f.verify();
  expect(f.runtime.state.getIncident(incident.id)?.time_to_repair_s).toBe(2);
  expect(f.messages('fixed').map(e => e.payload.text)).toEqual([
    OWNER_COPY.fixed.en.replace('{seconds}', '2').replace('{orders}', '3'),
  ]);
});

function runbook(): Runbook {
  return {
    id: 'repair', title: 'Repair', when: '', signature: { change_correlation: 'none', resource_flags: [], dependency_down: [] },
    confirm: [], action: 'set_flag', action_params_rule: {}, recreate: {}, owner_message: { en: '', ms: '', zh: '' },
    level: 'auto', cap: 'auto', successes_in_a_row: 3, real_successes: 1, drills_passed: 2,
  };
}

it('reverses the guarded pickup flag only after 15 continuous seconds of provider health', async () => {
  const f = fixture();
  f.runtime.state.saveRunbook(runbook());
  const incident = f.open('repair');
  await f.runtime.guard.propose(incident, 'set_flag', { flag: 'pay_at_pickup', value: true }, 'auto');
  await f.verify();
  expect(f.shop.pickup).toBe(true);
  expect(f.messages('not_ours')).toHaveLength(1);
  f.shop.provider = 'up';
  await vi.advanceTimersByTimeAsync(10_000);
  f.shop.provider = 'down';
  await vi.advanceTimersByTimeAsync(2_000);
  f.shop.provider = 'up';
  await vi.advanceTimersByTimeAsync(14_999);
  expect(f.shop.pickup).toBe(true);
  await vi.advanceTimersByTimeAsync(2_001);
  expect(f.shop.pickup).toBe(false);
  expect(f.messages('back_to_normal')).toHaveLength(1);
  expect(f.runtime.state.snapshot().runbooks[0]).toEqual(runbook());
  expect(f.runtime.state.snapshot().audit.filter(e => e.type === 'undo')).toEqual([
    expect.objectContaining({ written: true, ok: true, actor: 'jaga' }),
  ]);
  expect(f.runtime.state.snapshot().audit.filter(e => e.type === 'undo' && e.actor === 'owner')).toEqual([]);
});

it('owner undo reverses the last action once and demotes its runbook one level', async () => {
  const f = fixture();
  f.runtime.state.saveRunbook({ ...runbook(), action: 'rollback_release' });
  const incident = f.open('repair');
  await f.runtime.guard.propose(incident, 'rollback_release', { to_release: 5 }, 'auto');
  await f.verify();
  expect(f.shop.release).toBe(5);
  const path = JAGA_PATHS.undo.replace(':incident_id', incident.id);
  expect((await f.post(path)).ok).toBe(true);
  expect(f.shop.release).toBe(8);
  expect((await f.post(path)).ok).toBe(false);
  expect(f.runtime.state.snapshot().runbooks[0]).toMatchObject({ level: 'ask', successes_in_a_row: 0 });
  expect(f.events.filter(e => e.type === 'ladder.changed')).toHaveLength(1);
  expect(f.runtime.state.snapshot().audit).toContainEqual(expect.objectContaining({ type: 'undo', actor: 'owner', written: true }));
});

it('persists both settings across restart and accepts a language-only update', async () => {
  const f = fixture();
  expect((await f.post(JAGA_PATHS.settings, { language: 'ms', background_workers: false })).ok).toBe(true);
  const restarted = createJagaRuntime(directory, f.transport);
  const update = await restarted.respond('POST', JAGA_PATHS.settings, async () => ({ language: 'zh' }));
  expect(update.ok).toBe(true);
  expect(await update.json()).toMatchObject({ language: 'zh', background_workers: false });
  expect((await restarted.respond('POST', JAGA_PATHS.settings, async () => ({ language: 'invalid' }))).status).toBe(400);
  restarted.state.openIncident('prod');
  const state = await (await restarted.respond('GET', JAGA_PATHS.state)).json();
  expect(state.owner_messages[0]).toMatchObject({ language: 'zh', text: state.owner_messages[0].message.zh });
});

it.each(['ask', 'auto'] as const)('records human involvement on verified %s repairs', async level => {
  const f = fixture();
  const incident = f.open();
  const id = await f.runtime.guard.propose(incident, 'rollback_release', { to_release: 5 }, level);
  if (level === 'ask') await f.decide(id!, 'approve');
  await f.verify();
  expect(f.runtime.state.getIncident(incident.id)).toMatchObject({ status: 'resolved', human_needed: level === 'ask' });
  expect(f.messages(level === 'ask' ? 'fixed' : 'auto_fixed')).toHaveLength(1);
});

it('keeps approval attribution when loading verified incidents written before owner messages existed', async () => {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const f = fixture();
  const incident = f.open();
  const approval = await f.runtime.guard.propose(incident, 'rollback_release', { to_release: 5 });
  await f.decide(approval!, 'approve');
  await f.verify();
  const file = join(directory, 'state', 'state.json');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  saved.incidents[0].human_needed = false;
  writeFileSync(file, JSON.stringify(saved));
  expect(createJagaRuntime(directory, f.transport).state.getIncident(incident.id)?.human_needed).toBe(true);
});

it('does not present sample owner messages in the real event stream', async () => {
  const f = fixture();
  const stream = (await f.runtime.respond('GET', JAGA_PATHS.stream)).body!.getReader();
  try {
    const first = await stream.read();
    const batch = new TextDecoder().decode(first.value).trim().split('\n\n').map(frame => JSON.parse(frame.slice(6)));
    expect(batch.filter(event => event.type === 'owner.message' && event.payload.sample)).toEqual([]);
    const incident = f.open();
    const observed: LiveEvent[] = [];
    for (let count = 0; count < 3 && !observed.some(event => event.type === 'owner.message'); count++) {
      const next = await stream.read();
      observed.push(JSON.parse(new TextDecoder().decode(next.value).trim().slice(6)));
    }
    expect(observed).toContainEqual(expect.objectContaining({ type: 'owner.message',
      payload: expect.objectContaining({ key: 'detected', incident_id: incident.id }),
    }));
  } finally {
    await stream.cancel();
  }
});

it('reports a verified repair even if the checkout count cannot be read', async () => {
  const f = fixture();
  const runtime = createJagaRuntime(directory, (input, init) => {
    if (new URL(String(input)).pathname === platformPath('logs', 'prod')) return Promise.resolve(new Response(null, { status: 503 }));
    return f.transport(input, init);
  });
  runtime.state.openIncident('prod');
  const incident = runtime.state.snapshot().incidents[0];
  runtime.state.transition(incident.id, 'awaiting_approval');
  runtime.state.transition(incident.id, 'acting');
  runtime.state.transition(incident.id, 'verifying');
  runtime.state.transition(incident.id, 'resolved', { time_to_repair_s: 7 });
  await vi.advanceTimersByTimeAsync(10_000);
  const { owner_messages } = await (await runtime.respond('GET', JAGA_PATHS.state)).json();
  const message = owner_messages.find((item: { key: string }) => item.key === 'fixed');
  expect(message?.text).toContain('Fixed in 7 seconds.');
  expect(message?.text).not.toMatch(/\b0 orders failed/);
});

it('removes undecided approvals safely on restart and tells their owner', async () => {
  const f = fixture();
  const incident = f.open();
  await f.runtime.guard.propose(incident, 'rollback_release', { to_release: 5 });
  const restarted = createJagaRuntime(directory, f.transport);
  expect(restarted.state.getIncident(incident.id)?.status).toBe('escalated');
  const { owner_messages } = await (await restarted.respond('GET', JAGA_PATHS.state)).json();
  expect(owner_messages.filter((m: { key: string }) => m.key === 'escalate')).toHaveLength(1);
  expect(f.shop.writes).toBe(0);
});

it('delivers a due reminder once when a concurrent reset rolls back', async () => {
  const f = fixture();
  const resetting = Promise.withResolvers<Response>();
  const runtime = createJagaRuntime(directory, (input, options) =>
    new URL(String(input)).pathname === PLATFORM_PATHS.reset ? resetting.promise : f.transport(input, options));
  runtime.state.openIncident('prod');
  const incident = runtime.state.snapshot().incidents[0];
  runtime.state.transition(incident.id, 'investigating');
  await runtime.guard.propose(runtime.state.getIncident(incident.id)!, 'rollback_release', { to_release: 5 });
  await vi.advanceTimersByTimeAsync(29_999);
  const reset = runtime.respond('POST', JAGA_PATHS.reset);
  await vi.advanceTimersByTimeAsync(2);
  resetting.resolve(new Response(null, { status: 503 }));
  expect((await reset).ok).toBe(false);
  await vi.advanceTimersByTimeAsync(1_000);
  const { owner_messages } = await (await runtime.respond('GET', JAGA_PATHS.state)).json();
  expect(owner_messages.filter((m: { key: string }) => m.key === 'reminder')).toHaveLength(1);
  expect(f.shop.writes).toBe(0);
});

it('restores card payments after a newer verified rollback and preserves manual undo for that rollback', async () => {
  const f = fixture();
  const pickup = f.open();
  await f.runtime.guard.propose(pickup, 'set_flag', { flag: 'pay_at_pickup', value: true }, 'auto');
  await f.verify();
  expect(f.runtime.state.getIncident(pickup.id)?.status).toBe('resolved');
  expect(f.shop.pickup).toBe(true);

  const rollback = f.open();
  await f.runtime.guard.propose(rollback, 'rollback_release', { to_release: 5 }, 'auto');
  await f.verify();
  expect(f.runtime.state.getIncident(rollback.id)?.status).toBe('resolved');
  expect(f.shop).toMatchObject({ pickup: true, provider: 'down', release: 5 });
  expect((await f.post(JAGA_PATHS.undo.replace(':incident_id', pickup.id))).ok).toBe(false);
  expect(f.shop.pickup).toBe(true);

  f.shop.provider = 'up';
  await vi.advanceTimersByTimeAsync(40_000);
  expect(f.shop.pickup).toBe(false);
  expect(f.messages('back_to_normal')).toHaveLength(1);
  expect(f.runtime.state.snapshot().audit).toContainEqual(expect.objectContaining({
    type: 'undo', actor: 'jaga', action: 'set_flag', incident_id: pickup.id, written: true,
  }));
  expect(f.shop.release).toBe(5);
  expect((await f.post(JAGA_PATHS.undo.replace(':incident_id', rollback.id))).ok).toBe(true);
  expect(f.shop.release).toBe(8);
  expect(f.runtime.state.snapshot().audit).toContainEqual(expect.objectContaining({
    type: 'undo', actor: 'owner', action: 'rollback_release', incident_id: rollback.id, written: true,
  }));
});

it('announces that cards work again without claiming a write when someone else already restored them', async () => {
  const f = fixture();
  await f.post(JAGA_PATHS.settings, { language: 'ms' });
  const incident = f.open();
  await f.runtime.guard.propose(incident, 'set_flag', { flag: 'pay_at_pickup', value: true }, 'auto');
  await f.verify();
  expect(f.shop.pickup).toBe(true);
  f.shop.pickup = false;
  f.shop.provider = 'up';
  await vi.advanceTimersByTimeAsync(40_000);
  expect(f.shop.writes).toBe(1);
  expect(f.runtime.state.snapshot().audit).toContainEqual(expect.objectContaining({
    incident_id: incident.id, type: 'undo', actor: 'jaga', ok: true, written: false,
  }));
  const messages = f.messages('back_to_normal');
  expect(messages).toHaveLength(1);
  expect(messages[0].payload).toMatchObject({
    text: 'Pelanggan boleh membayar dengan kad semula.',
    message: {
      en: 'Customers can pay by card again.',
      ms: 'Pelanggan boleh membayar dengan kad semula.',
      zh: '顾客可以再次刷卡付款了。',
    },
  });
});

it('tells the owner a previous shop version was applied and needs a developer when the rollback undo fails', async () => {
  const f = fixture();
  await f.post(JAGA_PATHS.settings, { language: 'zh' });
  const incident = f.open();
  const approval = await f.runtime.guard.propose(incident, 'rollback_release', { to_release: 5 });
  await f.decide(approval!, 'approve');
  await vi.advanceTimersByTimeAsync(0);
  expect(f.shop.release).toBe(5);
  f.shop.release = 7; // An external change makes rolling forward unsafe.
  await vi.advanceTimersByTimeAsync(45_001);
  expect(f.runtime.state.getIncident(incident.id)?.status).toBe('escalated');
  const audit = f.runtime.state.snapshot().audit;
  expect(audit).toContainEqual(expect.objectContaining({ type: 'action', action: 'rollback_release', ok: true, incident_id: incident.id }));
  expect(audit).toContainEqual(expect.objectContaining({ type: 'undo', action: 'rollback_release', ok: false, incident_id: incident.id }));
  const messages = f.messages('escalate');
  expect(messages).toHaveLength(1);
  expect(messages[0].payload).toMatchObject({
    text: '我已将您的商店恢复到之前的版本，但无法撤销这次更改。请联系开发人员，并把这份报告交给他们。',
    message: {
      en: 'I changed your shop to a previous version and could not undo that change. Please contact a developer and show them this report.',
      ms: 'Saya menukar kedai anda kepada versi terdahulu dan tidak dapat membatalkan perubahan itu. Sila hubungi pembangun dan tunjukkan laporan ini.',
      zh: '我已将您的商店恢复到之前的版本，但无法撤销这次更改。请联系开发人员，并把这份报告交给他们。',
    },
  });
});
