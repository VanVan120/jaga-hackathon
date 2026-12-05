import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  DEFAULT_QUOTA_MB, ENVIRONMENTS, HOST, PLATFORM_PATHS, SECRET_MASK, SHOP_PATHS, platformPath,
  type CartResponse, type ChangeActor, type Environment, type MenuItem, type PlatformChange,
  type PlatformConfig, type PlatformDependencies, type PlatformRelease, type PlatformResources,
} from '../../../shared/src/contracts.ts';
import { startPlatform } from './index.ts';

const megabyte = 1024 ** 2;
const testSecret = 'mock-credential-held-by-the-platform';
let directory: string;
let runtime: string;
let source: string;
let base: string;
let server: Server | undefined;
let platform: Awaited<ReturnType<typeof startPlatform>> | undefined;

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'jaga-platform-test-')));
  runtime = join(directory, 'runtime');
  source = join(directory, 'source');
  await mkdir(join(source, 'src'), { recursive: true });
  const menu = await readFile(new URL('../../../patient/src/menu.ts', import.meta.url), 'utf8');
  await writeFile(join(source, 'src', 'menu.ts'), menu.replace('Nasi Lemak Biasa', 'Nasi Lemak Istimewa'));
  platform = await startPlatform({ runtime, deploymentRoots: [source], shopPorts: { prod: 0, staging: 0 },
    paymentPorts: { prod: 0, staging: 0 }, paymentSecret: testSecret });
  server = createServer(platform.handle);
  await new Promise<void>((resolve, reject) => server!.once('error', reject).listen(0, HOST, resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Platform HTTP server did not bind.');
  base = `http://${HOST}:${address.port}`;
});

afterEach(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  await platform?.close();
  server = undefined;
  platform = undefined;
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function send(path: string, body?: object, actor: ChangeActor = 'developer') {
  return fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', actor },
    body: JSON.stringify(body ?? {}),
  });
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  expect(response.status).toBe(200);
  return await response.json() as T;
}

function shop(env: Environment, path: string): string {
  return platform!.shopUrl(env) + path;
}

async function checkout(env: Environment) {
  const [menu] = await getJson<MenuItem[]>(shop(env, SHOP_PATHS.menu));
  const cart = await fetch(shop(env, SHOP_PATHS.cart), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ item_id: menu.id, qty: 1 }),
  });
  expect(cart.status).toBe(200);
  const { cart_id } = await cart.json() as CartResponse;
  return fetch(shop(env, SHOP_PATHS.checkout), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cart_id, customer: 'Platform test customer' }),
  });
}

async function deploy(env: Environment) {
  return send(platformPath('deploy', env), { source, summary: 'Update the menu' });
}

it('deploys and rolls back the serving release, with each switch within 3 seconds', async () => {
  const env = 'prod';
  const url = shop(env, SHOP_PATHS.health);
  expect(await getJson(url)).toMatchObject({ release: 1 });
  const startedDeploy = performance.now();
  expect((await deploy(env)).status).toBe(200);
  expect(await getJson(url)).toMatchObject({ release: 2 });
  expect(performance.now() - startedDeploy).toBeLessThan(3000);
  expect(await getJson(shop(env, SHOP_PATHS.menu))).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'Nasi Lemak Istimewa' }),
  ]));
  const releases = await getJson<PlatformRelease[]>(base + platformPath('releases', env));
  expect(releases.find(({ n }) => n === 2)).toMatchObject({ current: true, summary: 'Update the menu' });
  const diff = await fetch(base + platformPath('release_diff', env) + '?from=1&to=2');
  expect(diff.status).toBe(200);
  expect(await diff.text()).toMatch(/^\+.*Nasi Lemak Istimewa/m);

  const startedRollback = performance.now();
  expect((await send(platformPath('rollback', env), { to_release: 1 }, 'jaga')).status).toBe(200);
  expect(await getJson(url)).toMatchObject({ release: 1 });
  expect(performance.now() - startedRollback).toBeLessThan(3000);
}, 7000);

it('restarts with new config and restores the earlier working config while masking the secret', async () => {
  const env = 'prod';
  const path = platformPath('config', env);
  const original = await getJson<PlatformConfig>(base + path);
  expect(original).toMatchObject({ version: 1, values: { PAYMENT_SECRET: SECRET_MASK } });
  expect(JSON.stringify(original)).not.toContain(testSecret);
  expect(await (await checkout(env)).json()).toMatchObject({ payment: 'card' });
  const wrong = `${platform!.paymentUrl(env)}/unavailable`;
  expect((await send(path, { key: 'PAYMENT_URL', value: wrong })).status).toBe(200);
  expect(await getJson(base + path)).toMatchObject({ version: 2, values: { PAYMENT_URL: wrong } });
  expect((await checkout(env)).status).toBe(502);
  expect((await send(platformPath('config_restore', env), { version: 1 }, 'jaga')).status).toBe(200);
  expect(await getJson(base + path)).toEqual(original);
  expect(await (await checkout(env)).json()).toMatchObject({ payment: 'card' });
});

it('appends each successful write with the contract type and actor', async () => {
  const env = 'prod';
  expect((await deploy(env)).status).toBe(200);
  expect((await send(platformPath('rollback', env), { to_release: 1 }, 'jaga')).status).toBe(200);
  expect((await send(platformPath('config', env), { key: 'LOG_LEVEL', value: 'error' })).status).toBe(200);
  expect((await send(platformPath('config_restore', env), { version: 1 }, 'jaga')).status).toBe(200);
  expect((await send(platformPath('flags', env), { flag: 'pay_at_pickup', value: true }, 'jaga')).status).toBe(200);
  expect(await (await checkout(env)).json()).toMatchObject({ payment: 'pay_at_pickup' });
  expect((await send(platformPath('restart', env), {}, 'unknown')).status).toBe(200);
  expect((await send(platformPath('free_disk', env), {}, 'jaga')).status).toBe(200);

  const changes = await getJson<PlatformChange[]>(base + platformPath('changes', env) + '?minutes=30');
  expect(changes.map(({ type, actor }) => [type, actor])).toEqual([
    ['release', 'developer'], ['release', 'jaga'], ['config', 'developer'], ['config', 'jaga'],
    ['flag', 'jaga'], ['restart', 'unknown'], ['restart', 'jaga'],
  ]);
  expect(changes.every(({ t }) => Number.isFinite(Date.parse(t)))).toBe(true);
});

it('measures quota and frees temporary files and rotated logs while preserving all order bytes', async () => {
  const env = 'prod';
  expect((await checkout(env)).status).toBe(200);
  const database = join(runtime, env, 'data', 'orders.sqlite');
  const oldBytes = await readFile(database);
  const tmp = join(runtime, env, 'tmp');
  const rotated = join(runtime, env, 'logs', 'app.log.1');
  await mkdir(tmp, { recursive: true });
  await writeFile(join(tmp, 'temporary.bin'), Buffer.alloc(12 * megabyte));
  await writeFile(rotated, 'old logs');
  const url = base + platformPath('resources', env);
  const before = await getJson<PlatformResources>(url);
  expect(before.quota_mb).toBe(DEFAULT_QUOTA_MB);
  expect(before.disk_used_mb).toBeGreaterThan(12);
  expect(before.disk_used_pct).toBeGreaterThan(50);
  expect(before.memory_mb).toBeGreaterThan(0);

  const response = await send(platformPath('free_disk', env), {}, 'jaga');
  expect(response.status).toBe(200);
  expect((await response.json()).freed_mb).toBeGreaterThanOrEqual(12);
  expect((await getJson<PlatformResources>(url)).disk_used_pct).toBeLessThan(50);
  expect(await readFile(database)).toEqual(oldBytes);
  await expect(readFile(rotated)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(join(runtime, env, 'logs', 'app.log'), 'utf8')).toContain(SHOP_PATHS.checkout);
});

it('detects the stopped staging mock within 4 seconds while prod still answers', async () => {
  const env = 'staging';
  const url = base + platformPath('dependencies', env);
  expect((await getJson<PlatformDependencies>(url)).payment_provider.status).toBe('up');
  const started = performance.now();
  expect((await send(platformPath('drill_dependency', env), { name: 'payment_provider', up: false }, 'drill')).status)
    .toBe(200);
  expect((await getJson<PlatformDependencies>(url)).payment_provider.status).toBe('down');
  expect(performance.now() - started).toBeLessThan(4000);
  await expect(fetch(platform!.paymentUrl(env) + SHOP_PATHS.health)).rejects.toThrow();
  expect((await getJson<PlatformDependencies>(base + platformPath('dependencies', 'prod'))).payment_provider.status)
    .toBe('up');
}, 5000);

it('resets both real shops to release 1 within 5 seconds with fresh ordering data and payment up', async () => {
  await Promise.all(ENVIRONMENTS.map(async (env) => {
    expect((await checkout(env)).status).toBe(200);
    expect((await deploy(env)).status).toBe(200);
    expect((await send(platformPath('config', env), { key: 'LOG_LEVEL', value: 'error' })).status).toBe(200);
    expect(await getJson(shop(env, SHOP_PATHS.health))).toMatchObject({ release: 2 });
  }));
  expect((await send(platformPath('drill_dependency', 'staging'), { name: 'payment_provider', up: false })).status)
    .toBe(200);
  const started = performance.now();
  expect((await send(PLATFORM_PATHS.reset)).status).toBe(200);
  for (const env of ENVIRONMENTS) expect(await getJson(shop(env, SHOP_PATHS.health))).toMatchObject({ release: 1 });
  expect(performance.now() - started).toBeLessThan(5000);
  for (const env of ENVIRONMENTS) {
    expect(await getJson(shop(env, SHOP_PATHS.orders))).toEqual([]);
    expect(await getJson(base + platformPath('config', env))).toMatchObject({ version: 1 });
    expect(await getJson(base + platformPath('dependencies', env)))
      .toMatchObject({ payment_provider: { status: 'up' } });
  }
}, 9000);
