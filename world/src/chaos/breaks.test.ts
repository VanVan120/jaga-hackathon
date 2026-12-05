import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  BREAK_PATHS, HOST, NO_SPACE_LEFT, SHOP_LOG_PATH, SHOP_PATHS, TIMINGS, platformPath,
  type CartResponse, type CheckoutResponse, type Environment, type FreeDiskResponse,
  type MenuItem, type PlatformChange, type PlatformDependencies, type PlatformRelease,
  type PlatformResources, type PlatformStatus, type ShopLog,
} from '../../../shared/src/contracts.ts';
import { handleWorld } from '../http.ts';
import { installPlatform, startPlatform } from '../platform/index.ts';
import { deployLiveVariant, releases } from './bad-release.ts';
import { installBreakPanel } from './index.ts';

let directory: string;
let runtime: string;
let world: string;
let worldPort: number;
let server: Server | undefined;
let platform: Awaited<ReturnType<typeof startPlatform>>;

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'jaga-world-test-')));
  runtime = join(directory, 'runtime');
  platform = await startPlatform({ runtime, shopPorts: { prod: 0, staging: 0 }, paymentPorts: { prod: 0, staging: 0 } });
  installPlatform(platform.handle);
  installBreakPanel(platform.liveControls);
  server = createServer(handleWorld);
  await new Promise<void>((resolve, reject) => server!.once('error', reject).listen(0, HOST, resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('World did not bind a test port.');
  worldPort = address.port;
  world = `http://${HOST}:${worldPort}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (server?.listening) {
    await new Promise<void>((resolve) => {
      server!.close(() => resolve());
      server!.closeAllConnections();
    });
  }
  installBreakPanel();
  await platform?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

function post(url: string, body?: object, signal?: AbortSignal) {
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
}

async function read<T>(url: string): Promise<T> {
  const response = await fetch(url);
  expect(response.status).toBe(200);
  return await response.json() as T;
}

async function write<T>(url: string, body?: object): Promise<T> {
  const response = await post(url, body);
  expect(response.status).toBe(200);
  return await response.json() as T;
}

function platformUrl(endpoint: Parameters<typeof platformPath>[0], env: Environment = 'prod') {
  return world + platformPath(endpoint, env);
}

function shopUrl(path: string, env: Environment = 'prod') {
  return platform.shopUrl(env) + path;
}

async function cart(env: Environment) {
  const [item] = await read<MenuItem[]>(shopUrl(SHOP_PATHS.menu, env));
  return write<CartResponse>(shopUrl(SHOP_PATHS.cart, env), { item_id: item.id, qty: 1 });
}

function checkoutRequest({ cart_id }: CartResponse, promo_code?: string) {
  return { cart_id, customer: 'Live journey customer', promo_code };
}

async function order(env: Environment = 'prod', promo?: string) {
  return write<CheckoutResponse>(shopUrl(SHOP_PATHS.checkout, env), checkoutRequest(await cart(env), promo));
}

async function evidence(diff = '') {
  const [changes, logs, releases, config, resources, dependencies, rawChanges, rawLogs] = await Promise.all([
    read<PlatformChange[]>(platformUrl('changes')),
    read<ShopLog[]>(platformUrl('logs')),
    read(platformUrl('releases')),
    read(platformUrl('config')),
    read(platformUrl('resources')),
    read(platformUrl('dependencies')),
    readFile(join(runtime, 'prod', 'changes.jsonl'), 'utf8'),
    readFile(join(runtime, 'prod', ...SHOP_LOG_PATH), 'utf8'),
  ]);
  expect(JSON.stringify({ changes, logs, releases, config, resources, dependencies, diff, rawChanges, rawLogs }))
    .not.toMatch(/bad[-_ ](?:release|config)|disk[-_ ]full|provider[-_ ](?:up|down)|chaos|variants/i);
  return { changes, logs };
}

it.each(releases)('deploys $summary normally, breaks the live journey within 5 seconds, and rolls back',
  async (release) => {
    const { directory, summary } = release;
    const first = await order();
    const started = performance.now();
    await deployLiveVariant(worldPort, release);

    let slowResponse: Promise<number> | undefined;
    if (directory === 'menu-refresh') {
      const menu = await fetch(shopUrl(SHOP_PATHS.menu));
      expect(menu.status).toBe(500);
      await menu.body?.cancel();
    } else if (directory === 'promo-validation') {
      const failed = await post(shopUrl(SHOP_PATHS.checkout), checkoutRequest(await cart('prod')));
      expect(failed.status).toBe(500);
      await failed.body?.cancel();
    } else {
      const payload = checkoutRequest(await cart('prod'));
      const unbounded = checkoutRequest(await cart('prod'));
      const observingSince = performance.now();
      slowResponse = write<CheckoutResponse>(shopUrl(SHOP_PATHS.checkout), unbounded).then(() => performance.now() - observingSince);
      const signal = AbortSignal.timeout(TIMINGS.prod.journey_interval_ms - 100);
      await expect(post(shopUrl(SHOP_PATHS.checkout), payload, signal)).rejects.toHaveProperty('name', 'TimeoutError');
    }
    expect(performance.now() - started).toBeLessThan(5000);

    if (directory === 'promo-validation') expect((await order('prod', 'SAMBAL10')).payment).toBe('card');
    if (slowResponse) expect(await slowResponse).toBeGreaterThan(5000);
    expect((await order('staging')).payment).toBe('card');
    const current = await read<PlatformRelease[]>(platformUrl('releases'));
    expect(current).toContainEqual(expect.objectContaining({ n: 2, summary, current: true, files_changed: ['patient/src/shop.ts'] }));
    const diffResponse = await fetch(platformUrl('release_diff') + '?from=1&to=2');
    expect(diffResponse.status).toBe(200);
    const diff = await diffResponse.text();
    expect(diff).toContain('+++ b/patient/src/shop.ts');
    const { changes, logs } = await evidence(diff);
    expect(changes).toEqual([expect.objectContaining({ type: 'release', actor: 'developer',
      detail: { previous_release: 1, release: 2, summary, restarted: true },
    })]);
    if (directory === 'menu-refresh') expect(logs).toContainEqual(expect.objectContaining({ route: SHOP_PATHS.menu, status: 500, err: expect.stringMatching(/price/) }));
    if (directory === 'promo-validation') expect(logs).toContainEqual(expect.objectContaining({ route: SHOP_PATHS.checkout, status: 500, err: expect.stringMatching(/trim/) }));

    await write<PlatformRelease>(platformUrl('rollback'), { to_release: 1 });
    const verifyingSince = performance.now();
    expect((await order()).payment).toBe('card');
    expect(performance.now() - verifyingSince).toBeLessThan(5000);
    expect(await read(shopUrl(SHOP_PATHS.orders))).toContainEqual(first);
  }, 15_000);

it('deploys menu-refresh on two consecutive bad-release button presses', async () => {
  const pick = vi.spyOn(Math, 'random');
  for (const [release, randomValue] of [[2, 0.5], [3, 0.9]] as const) {
    pick.mockReturnValue(randomValue);
    await write(world + BREAK_PATHS.bad_release);

    const current = await read<PlatformRelease[]>(platformUrl('releases'));
    expect(current).toContainEqual(expect.objectContaining({ n: release, summary: 'Refresh the menu', current: true }));
    const menu = await fetch(shopUrl(SHOP_PATHS.menu));
    expect(menu.status).toBe(500);
    await menu.body?.cancel();
  }
});

it('replaces the previous release defect when explicitly deploying a different variant', async () => {
  const first = await order();
  const [promoValidation, menuRefresh] = releases;
  await deployLiveVariant(worldPort, menuRefresh);
  const invalidMenu = await fetch(shopUrl(SHOP_PATHS.menu));
  expect(invalidMenu.status).toBe(500);
  await invalidMenu.body?.cancel();

  await deployLiveVariant(worldPort, promoValidation);

  const failed = await post(shopUrl(SHOP_PATHS.checkout), checkoutRequest(await cart('prod')));
  expect(failed.status).toBe(500);
  await failed.body?.cancel();
  expect((await order('prod', 'SAMBAL10')).payment).toBe('card');

  const diffResponse = await fetch(platformUrl('release_diff') + '?from=1&to=3');
  expect(diffResponse.status).toBe(200);
  const diff = await diffResponse.text();
  expect(diff.match(/^\+\+\+ /gm)).toHaveLength(1);
  const { changes } = await evidence(diff);
  expect(changes).toEqual([
    expect.objectContaining({ type: 'release', actor: 'developer', detail: expect.objectContaining({ previous_release: 1, release: 2 }) }),
    expect.objectContaining({ type: 'release', actor: 'developer', detail: expect.objectContaining({ previous_release: 2, release: 3 }) }),
  ]);
  await write(platformUrl('rollback'), { to_release: 1 });
  expect((await order()).payment).toBe('card');
  expect(await read(shopUrl(SHOP_PATHS.orders))).toContainEqual(first);
});

it('fills only the live temporary allowance, fails checkout within 5 seconds, and recovers after freeing space', async () => {
  const first = await order();
  const payload = checkoutRequest(await cart('prod'));
  const ordersFile = join(runtime, 'prod', 'data', 'orders.sqlite');
  const before = await readFile(ordersFile);
  const started = performance.now();
  await write(world + BREAK_PATHS.disk_full);
  const response = await post(shopUrl(SHOP_PATHS.checkout), payload);
  expect(response.status).toBe(507);
  expect(await response.json()).toEqual({ error: NO_SPACE_LEFT });
  expect(performance.now() - started).toBeLessThan(5000);
  expect(await readFile(ordersFile)).toEqual(before);
  expect((await read<PlatformResources>(platformUrl('resources'))).disk_used_pct).toBeGreaterThanOrEqual(100);
  expect((await order('staging')).payment).toBe('card');
  const { changes } = await evidence();
  expect(changes).toEqual([expect.objectContaining({ actor: 'developer', detail: { disk_used_mb: expect.any(Number) } })]);

  const freed = await write<FreeDiskResponse>(platformUrl('free_disk'));
  expect(freed.freed_mb).toBeGreaterThan(0);
  expect(await readFile(ordersFile)).toEqual(before);
  expect((await order()).payment).toBe('card');
  expect(await read(shopUrl(SHOP_PATHS.orders))).toContainEqual(first);
});

it('stops live card checkout within 5 seconds and supports pickup followed by card recovery', async () => {
  const first = await order();
  const before = await read<PlatformStatus>(platformUrl('status'));
  const payload = checkoutRequest(await cart('prod'));
  const started = performance.now();
  await write(world + BREAK_PATHS.provider_down);
  const response = await post(shopUrl(SHOP_PATHS.checkout), payload);
  expect(response.status).toBe(502);
  expect(await response.json()).toEqual({ error: 'payment provider unavailable' });
  expect(performance.now() - started).toBeLessThan(5000);
  expect(await read<PlatformStatus>(platformUrl('status'))).toMatchObject({ release: before.release, pid: before.pid, healthy: true });
  expect((await read<PlatformDependencies>(platformUrl('dependencies'))).payment_provider.status).toBe('down');
  expect((await order('staging')).payment).toBe('card');

  await write(platformUrl('flags'), { flag: 'pay_at_pickup', value: true });
  expect((await order()).payment).toBe('pay_at_pickup');
  await write(world + BREAK_PATHS.provider_up);
  expect((await read<PlatformDependencies>(platformUrl('dependencies'))).payment_provider.status).toBe('up');
  await write(platformUrl('flags'), { flag: 'pay_at_pickup', value: false });
  expect((await order()).payment).toBe('card');
  expect(await read(shopUrl(SHOP_PATHS.orders))).toContainEqual(first);
  const { changes } = await evidence();
  expect(changes).toEqual([
    expect.objectContaining({ actor: 'developer', detail: { name: 'payment_provider', up: false } }),
    expect.objectContaining({ type: 'flag' }),
    expect.objectContaining({ actor: 'developer', detail: { name: 'payment_provider', up: true } }),
    expect.objectContaining({ type: 'flag' }),
  ]);
});

it('keeps all public drill operations staging-only even with a developer actor', async () => {
  for (const endpoint of ['drill_fill_disk', 'drill_dependency', 'drill_reset'] as const) {
    const response = await fetch(platformUrl(endpoint), {
      method: 'POST', headers: { actor: 'developer', 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'payment_provider', up: false }),
    });
    expect(response.status).toBe(403);
    await response.body?.cancel();
  }
  expect((await order()).payment).toBe('card');
});
