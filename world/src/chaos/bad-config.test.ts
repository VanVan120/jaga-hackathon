import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  BREAK_PATHS, HOST, SHOP_PATHS, platformPath,
  type CartResponse, type CheckoutResponse, type Environment, type MenuItem, type PlatformConfig, type PlatformDependencies, type ShopLog,
} from '../../../shared/src/contracts.ts';
import { handleWorld } from '../http.ts';
import { installPlatform, startPlatform } from '../platform/index.ts';

let directory: string;
let runtime: string;
let base: string;
let server: Server | undefined;
let platform: Awaited<ReturnType<typeof startPlatform>> | undefined;

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'jaga-break-test-')));
  runtime = join(directory, 'runtime');
  platform = await startPlatform({
    runtime,
    shopPorts: { prod: 0, staging: 0 },
    paymentPorts: { prod: 0, staging: 0 },
  });
  installPlatform(platform.handle);
  server = createServer(handleWorld);
  await new Promise<void>((resolve, reject) => server!.once('error', reject).listen(0, HOST, resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('World did not bind a test port.');
  base = `http://${HOST}:${address.port}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (server?.listening) {
    await new Promise<void>((resolve) => {
      server!.close(() => resolve());
      server!.closeAllConnections();
    });
  }
  await platform?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function post(url: string, body?: object) {
  return fetch(url, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
}

async function read<T>(url: string): Promise<T> {
  const response = await fetch(url);
  expect(response.status).toBe(200);
  return await response.json() as T;
}

async function shopCheckout(env: Environment) {
  const url = platform!.shopUrl(env);
  const [item] = await read<MenuItem[]>(url + SHOP_PATHS.menu);
  const cart = await post(url + SHOP_PATHS.cart, { item_id: item.id, qty: 1 });
  expect(cart.status).toBe(200);
  const { cart_id } = await cart.json() as CartResponse;
  return post(url + SHOP_PATHS.checkout, { cart_id, customer: 'Configuration test customer' });
}

async function triggerBreak(randomValue: number) {
  const random = vi.spyOn(Math, 'random').mockReturnValue(randomValue);
  try {
    return await post(base + BREAK_PATHS.bad_config);
  } finally {
    random.mockRestore();
  }
}

it('breaks live checkout via PAYMENT_URL within 5 seconds and restores it', async () => {
  const config = base + platformPath('config', 'prod');
  const stagingConfig = base + platformPath('config', 'staging');
  const before = await read<PlatformConfig>(config);
  const staging = await read<PlatformConfig>(stagingConfig);
  const initial = await shopCheckout('prod');
  expect(initial.status).toBe(200);
  const firstOrder = await initial.json() as CheckoutResponse;
  const ordersFile = join(runtime, 'prod', 'data', 'orders.sqlite');
  const initialOrders = await readFile(ordersFile);

  const begun = performance.now();
  expect((await triggerBreak(0.1)).status).toBe(200);
  expect((await shopCheckout('prod')).status).toBe(502);
  expect(performance.now() - begun).toBeLessThan(5000);

  const broken = await read<PlatformConfig>(config);
  expect(broken.version).toBe(before.version + 1);
  expect(broken.values.PAYMENT_URL).not.toBe(before.values.PAYMENT_URL);
  expect(await read<PlatformConfig>(stagingConfig)).toEqual(staging);
  expect((await shopCheckout('staging')).status).toBe(200);
  expect(await readFile(ordersFile)).toEqual(initialOrders);

  const changes = await read(base + platformPath('changes', 'prod'));
  expect(changes).toEqual([expect.objectContaining({
    type: 'config', actor: 'developer',
    detail: { key: 'PAYMENT_URL', value: broken.values.PAYMENT_URL, previous_value: before.values.PAYMENT_URL,
      previous_version: before.version, version: broken.version, restarted: true },
  })]);
  const dependencies = await read<PlatformDependencies>(base + platformPath('dependencies', 'prod'));
  expect(dependencies).toMatchObject({ database: { status: 'up' }, payment_provider: { status: 'up' } });
  const logs = await read<ShopLog[]>(base + platformPath('logs', 'prod'));
  expect(logs).toContainEqual(expect.objectContaining({ route: SHOP_PATHS.checkout, status: 502 }));
  expect(JSON.stringify({ broken, changes, logs })).not.toMatch(/bad[-_ ]config|\/chaos\b/i);

  expect((await post(base + platformPath('config_restore', 'prod'), { version: before.version })).status).toBe(200);
  expect(await read<PlatformConfig>(config)).toEqual(before);
  expect((await shopCheckout('prod')).status).toBe(200);
  expect(await read(platform!.shopUrl('prod') + SHOP_PATHS.orders)).toContainEqual(firstOrder);
});

it('changes PAYMENT_URL on both presses when the live settings are restored in between', async () => {
  const config = base + platformPath('config', 'prod');
  const restore = base + platformPath('config_restore', 'prod');
  const before = await read<PlatformConfig>(config);

  for (const randomValue of [0.1, 0.9]) {
    expect((await triggerBreak(randomValue)).status).toBe(200);
    const broken = await read<PlatformConfig>(config);
    expect(broken.values.PAYMENT_URL).not.toBe(before.values.PAYMENT_URL);
    expect(broken.values.DB_PATH).toBe(before.values.DB_PATH);
    expect((await shopCheckout('prod')).status).toBe(502);

    expect((await post(restore, { version: before.version })).status).toBe(200);
    expect(await read<PlatformConfig>(config)).toEqual(before);
    expect((await shopCheckout('prod')).status).toBe(200);
  }
});

it('reports a corrupt orders database as down even when a different configured path works', async () => {
  expect((await shopCheckout('prod')).status).toBe(200);
  const changed = await post(base + platformPath('config', 'prod'), { key: 'DB_PATH', value: 'alternate.sqlite' });
  expect(changed.status).toBe(200);
  expect((await shopCheckout('prod')).status).toBe(200);

  await writeFile(join(runtime, 'prod', 'data', 'orders.sqlite'), 'invalid SQLite file');
  const live = await read<PlatformDependencies>(base + platformPath('dependencies', 'prod'));
  const staging = await read<PlatformDependencies>(base + platformPath('dependencies', 'staging'));
  expect(live.database.status).toBe('down');
  expect(staging.database.status).toBe('up');
});

it('uses a database setting when the live shop is accepting pay at pickup', async () => {
  const flag = await post(base + platformPath('flags', 'prod'), { flag: 'pay_at_pickup', value: true });
  expect(flag.status).toBe(200);
  const { version, values } = await flag.json() as PlatformConfig;
  const before = await shopCheckout('prod');
  expect(before.status).toBe(200);
  expect(await before.json()).toMatchObject({ payment: 'pay_at_pickup' });

  const begun = performance.now();
  expect((await triggerBreak(0.1)).status).toBe(200);
  expect((await shopCheckout('prod')).status).toBe(500);
  expect(performance.now() - begun).toBeLessThan(5000);
  const changed = await read<PlatformConfig>(base + platformPath('config', 'prod'));
  expect(changed.values.DB_PATH).not.toBe(values.DB_PATH);
  expect(changed.values.PAYMENT_URL).toBe(values.PAYMENT_URL);

  const restored = await post(base + platformPath('config_restore', 'prod'), { version });
  expect(restored.status).toBe(200);
  const after = await shopCheckout('prod');
  expect(after.status).toBe(200);
  expect(await after.json()).toMatchObject({ payment: 'pay_at_pickup' });
});

it('uses a database setting if secret masking obscures the payment URL', async () => {
  const config = base + platformPath('config', 'prod');
  const restore = base + platformPath('config_restore', 'prod');
  const initial = await read<PlatformConfig>(config);
  // Historical payment secrets still mask matching text in later config versions.
  expect((await post(config, { key: 'PAYMENT_SECRET', value: 'http' })).status).toBe(200);
  expect((await post(restore, { version: initial.version })).status).toBe(200);
  const masked = await read<PlatformConfig>(config);
  expect(masked.values.PAYMENT_URL).not.toBe(initial.values.PAYMENT_URL);
  expect((await shopCheckout('prod')).status).toBe(200);

  expect((await triggerBreak(0.1)).status).toBe(200);
  expect((await shopCheckout('prod')).status).toBe(500);
  const changed = await read<PlatformConfig>(config);
  expect(changed.values.DB_PATH).not.toBe(masked.values.DB_PATH);
  expect(changed.values.PAYMENT_URL).toBe(masked.values.PAYMENT_URL);
  expect((await post(restore, { version: initial.version })).status).toBe(200);
  expect((await shopCheckout('prod')).status).toBe(200);
});
