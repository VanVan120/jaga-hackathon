import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
  DEFAULT_QUOTA_MB, ENVIRONMENTS, HOST, NO_SPACE_LEFT, PLATFORM_PATHS, SECRET_MASK, SHOP_PATHS, platformPath,
  type CartResponse, type ChangeActor, type CheckoutResponse, type Environment, type MenuItem, type PlatformChange,
  type PlatformConfig, type PlatformDependencies, type PlatformRelease, type PlatformResources, type PlatformStatus,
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

async function startCart(env: Environment) {
  const [menu] = await getJson<MenuItem[]>(shop(env, SHOP_PATHS.menu));
  const cart = await fetch(shop(env, SHOP_PATHS.cart), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ item_id: menu.id, qty: 1 }),
  });
  expect(cart.status).toBe(200);
  return (await cart.json() as CartResponse).cart_id;
}

async function checkout(env: Environment, cart_id?: string) {
  return fetch(shop(env, SHOP_PATHS.checkout), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ cart_id: cart_id ?? await startCart(env), customer: 'Platform test customer' }),
  });
}

async function deploy(env: Environment) {
  return send(platformPath('deploy', env), { source, summary: 'Update the menu' });
}

async function readChangeArchives(env: Environment) {
  const folder = join(runtime, env);
  const archives = (await readdir(folder)).filter((name) => /^changes-.+\.jsonl$/.test(name));
  return Promise.all(archives.map((name) => readFile(join(folder, name))));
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

it('archives both change histories and starts fresh logs on global reset', async () => {
  const before = await Promise.all(ENVIRONMENTS.map(async (env) => {
    expect((await send(platformPath('config', env), { key: 'LOG_LEVEL', value: 'error' })).status).toBe(200);
    expect(await getJson(base + platformPath('changes', env))).toEqual([
      expect.objectContaining({ type: 'config', detail: expect.objectContaining({ key: 'LOG_LEVEL', value: 'error' }) }),
    ]);
    const path = join(runtime, env, 'changes.jsonl');
    return { env, path, history: await readFile(path) };
  }));

  expect((await send(PLATFORM_PATHS.reset)).status).toBe(200);
  for (const { env, path, history } of before) {
    expect(await getJson(base + platformPath('changes', env))).toEqual([]);
    expect(await readFile(path, 'utf8')).toBe('');
    expect(await readChangeArchives(env)).toEqual([history]);
  }
}, 9000);

it('archives only staging history on drill reset and keeps earlier archives on repeat resets', async () => {
  const prodChanges = base + platformPath('changes', 'prod');
  const stagingChanges = base + platformPath('changes', 'staging');
  const stagingLog = join(runtime, 'staging', 'changes.jsonl');
  expect((await send(platformPath('config', 'prod'), { key: 'LOG_LEVEL', value: 'error' })).status).toBe(200);
  const prodHistory = await getJson<PlatformChange[]>(prodChanges);
  expect(prodHistory).toHaveLength(1);
  const prodLog = join(runtime, 'prod', 'changes.jsonl');
  const prodBytes = await readFile(prodLog);

  const history: Buffer[] = [];
  for (const value of ['error', 'warn']) {
    expect((await send(platformPath('config', 'staging'), { key: 'LOG_LEVEL', value })).status).toBe(200);
    expect(await getJson(stagingChanges)).toEqual([
      expect.objectContaining({ type: 'config', detail: expect.objectContaining({ key: 'LOG_LEVEL', value }) }),
    ]);
    history.push(await readFile(stagingLog));

    expect((await send(platformPath('drill_reset', 'staging'), {}, 'drill')).status).toBe(200);
    expect(await getJson(stagingChanges)).toEqual([]);
    expect(await readFile(stagingLog, 'utf8')).toBe('');
    const archives = await readChangeArchives('staging');
    expect(archives).toHaveLength(history.length);
    expect(archives).toEqual(expect.arrayContaining(history));
    expect(await getJson(prodChanges)).toEqual(prodHistory);
    expect(await readFile(prodLog)).toEqual(prodBytes);
    expect(await readChangeArchives('prod')).toEqual([]);
  }
}, 9000);

it('replays a numbered live release on staging after prod has rolled back', async () => {
  const file = join(source, 'src', 'menu.ts');
  const menu = await readFile(file, 'utf8');
  await writeFile(file, menu.replace('price: 4.50', 'price: NaN'));
  const deployed = await deploy('prod');
  expect(deployed.status).toBe(200);
  const { n } = await deployed.json() as PlatformRelease;
  const failed = await fetch(shop('prod', SHOP_PATHS.menu));
  expect(failed.status).toBe(500);
  const failure = await failed.json();
  expect((await send(platformPath('rollback', 'prod'), { to_release: 1 })).status).toBe(200);

  // Removing the source overlay also proves replay uses the numbered snapshot.
  await rm(file);
  const body = { source: join(runtime, 'prod', 'releases', String(n)), summary: 'Replay menu change' };
  expect((await send(platformPath('deploy', 'prod'), body, 'drill')).status).toBe(400);
  const staged = await send(platformPath('deploy', 'staging'), body, 'drill');
  expect(staged.status).toBe(200);
  const replay = await staged.json() as PlatformRelease;
  expect(await getJson(shop('staging', SHOP_PATHS.health))).toMatchObject({ release: replay.n });
  const stagingFailure = await fetch(shop('staging', SHOP_PATHS.menu));
  expect(stagingFailure.status).toBe(500);
  expect(await stagingFailure.json()).toEqual(failure);
  expect((await checkout('prod')).status).toBe(200);
  expect(await getJson(base + platformPath('changes', 'staging'))).toEqual([
    expect.objectContaining({ type: 'release', actor: 'drill', detail: expect.objectContaining({ release: replay.n }) }),
  ]);
}, 9000);

it.each(['PAYMENT_URL', 'DB_PATH'] as const)('replays the recorded live %s change with staging resources', async (key) => {
  const valueFor = (env: Environment) => key === 'PAYMENT_URL'
    ? platform!.paymentUrl(env) + '/unavailable'
    : join(runtime, env, 'data', 'missing-folder', 'orders.sqlite');
  const prodPath = platformPath('config', 'prod');
  expect((await send(prodPath, { key, value: valueFor('prod') })).status).toBe(200);
  const failed = await checkout('prod');
  const status = key === 'DB_PATH' ? 500 : 502;
  expect(failed.status).toBe(status);
  const failure = await failed.json();
  const [observed] = await getJson<PlatformChange[]>(base + platformPath('changes', 'prod'));
  expect(observed.detail).toMatchObject({ key, value: valueFor('prod') });
  expect((await send(platformPath('config_restore', 'prod'), { version: 1 })).status).toBe(200);

  const path = platformPath('config', 'staging');
  const replay = await send(path, { key: observed.detail.key, value: observed.detail.value }, 'drill');
  expect(replay.status).toBe(200);
  expect(await getJson(base + path)).toMatchObject({ values: { [key]: valueFor('staging') } });
  const stagingFailure = await checkout('staging');
  expect(stagingFailure.status).toBe(status);
  expect(await stagingFailure.json()).toEqual(failure);
  expect((await checkout('prod')).status).toBe(200);
}, 9000);

it('fills the staging quota, toggles its mock, and resets staging while refusing all three drill writes on prod', async () => {
  const env = 'staging';
  const payment = { name: 'payment_provider', up: false };
  for (const [endpoint, body] of [
    ['drill_fill_disk', {}], ['drill_dependency', payment], ['drill_reset', {}],
  ] as const) {
    const refused = await send(platformPath(endpoint, 'prod'), body, 'drill');
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: expect.stringMatching(/staging/i) });
  }

  expect((await deploy(env)).status).toBe(200);
  expect((await send(platformPath('config', env), { key: 'LOG_LEVEL', value: 'error' })).status).toBe(200);
  expect((await checkout(env)).status).toBe(200);
  const cart = await startCart(env);
  expect((await send(platformPath('drill_fill_disk', env), {}, 'drill')).status).toBe(200);
  expect(await getJson(base + platformPath('resources', env))).toMatchObject({ disk_used_pct: 100 });
  const full = await checkout(env, cart);
  expect(full.status).toBe(507);
  expect(await full.json()).toMatchObject({ error: NO_SPACE_LEFT });
  expect((await send(platformPath('free_disk', env))).status).toBe(200);

  const dependency = platformPath('drill_dependency', env);
  expect((await send(dependency, payment, 'drill')).status).toBe(200);
  expect((await checkout(env)).status).toBe(502);
  expect((await send(dependency, { ...payment, up: true }, 'drill')).status).toBe(200);
  expect((await checkout(env)).status).toBe(200);
  expect((await send(dependency, payment, 'drill')).status).toBe(200);
  expect((await send(platformPath('drill_fill_disk', env), {}, 'drill')).status).toBe(200);

  const reset = await send(platformPath('drill_reset', env), {}, 'drill');
  expect(reset.status).toBe(200);
  expect(await reset.json()).toEqual({ release: 1 });
  expect(await getJson(shop(env, SHOP_PATHS.health))).toMatchObject({ release: 1 });
  expect(await getJson(base + platformPath('config', env))).toMatchObject({ version: 1 });
  expect(await getJson(shop(env, SHOP_PATHS.orders))).toEqual([]);
  expect(await getJson(base + platformPath('dependencies', env))).toMatchObject({ payment_provider: { status: 'up' } });
  expect((await checkout(env)).status).toBe(200);
}, 9000);

it('keeps live menu, cart, checkout, orders, release, and settings across staging drills', async () => {
  const env = 'prod';
  expect((await deploy(env)).status).toBe(200);
  expect((await send(platformPath('config', env), { key: 'LOG_LEVEL', value: 'error' })).status).toBe(200);
  const first = await checkout(env);
  expect(first.status).toBe(200);
  const order = await first.json() as CheckoutResponse;
  const status = await getJson<PlatformStatus>(base + platformPath('status', env));
  const config = await getJson<PlatformConfig>(base + platformPath('config', env));
  const operations = [
    ['drill_fill_disk', {}],
    ['drill_dependency', { name: 'payment_provider', up: false }],
    ['drill_reset', {}],
  ] as const;
  for (const [endpoint, body] of operations) {
    const [drill, live] = await Promise.all([
      send(platformPath(endpoint, 'staging'), body, 'drill'),
      checkout(env),
    ]);
    expect(drill.status).toBe(200);
    expect(live.status).toBe(200);
    expect(await live.json()).toMatchObject({ payment: 'card' });
    const after = await checkout(env);
    expect(after.status).toBe(200);
    expect(await after.json()).toMatchObject({ payment: 'card' });
  }
  expect(await getJson(shop(env, SHOP_PATHS.menu))).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: 'Nasi Lemak Istimewa' }),
  ]));
  expect(await getJson(shop(env, SHOP_PATHS.orders))).toContainEqual(order);
  expect(await getJson(base + platformPath('status', env)))
    .toMatchObject({ release: status.release, pid: status.pid, restarts: status.restarts, healthy: true });
  expect(await getJson(base + platformPath('config', env))).toEqual(config);
}, 9000);
