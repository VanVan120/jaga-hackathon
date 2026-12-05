import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  BREAK_PATHS, DEFAULT_QUOTA_MB, ENVIRONMENTS, HOST, PLATFORM_PATHS, SECRET_MASK, SHOP_PATHS, platformPath,
  type FreeDiskResponse, type PlatformConfig, type PlatformResources, type PlatformStatus,
} from '../../shared/src/contracts.ts';
import { handleWorld } from './http.ts';
import { installPlatform, startPlatform } from './platform/index.ts';

const server = createServer(handleWorld);
const paymentSecret = 'world-route-test-credential';
let directory: string;
let source: string;
let base: string;
let platform: Awaited<ReturnType<typeof startPlatform>>;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'jaga-world-http-'));
  directory = await realpath(directory);
  source = join(directory, 'source');
  await mkdir(source);
  const menu = await readFile(new URL('../../patient/src/menu.ts', import.meta.url), 'utf8');
  await writeFile(join(source, 'menu.ts'), menu.replace('Nasi Lemak Biasa', 'Nasi Lemak Special'));
  platform = await startPlatform({
    runtime: join(directory, 'runtime'),
    deploymentRoots: [source],
    shopPorts: { prod: 0, staging: 0 },
    paymentPorts: { prod: 0, staging: 0 },
    paymentSecret,
  });
  installPlatform(platform.handle);
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, HOST, resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('World HTTP server did not bind.');
  base = `http://${HOST}:${address.port}`;
});

afterAll(async () => {
  if (server.listening) {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  }
  await platform?.close();
  if (directory) await rm(directory, { recursive: true, force: true });
});

async function jsonResponse(response: Response, status = 200): Promise<unknown> {
  expect(response.status).toBe(status);
  expect(response.headers.get('content-type')).toMatch(/^application\/json\b/);
  return response.json();
}

async function read(path: string): Promise<unknown> {
  return jsonResponse(await fetch(base + path));
}

async function post(path: string, body?: object, status = 200): Promise<unknown> {
  const response = await fetch(base + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return jsonResponse(response, status);
}

it.each(ENVIRONMENTS)('serves the platform read contracts for %s', async (env) => {
  const health = await jsonResponse(await fetch(platform.shopUrl(env) + SHOP_PATHS.health));
  expect(health).toMatchObject({ release: 1 });
  const status = await read(platformPath('status', env)) as PlatformStatus;
  expect(status).toEqual({
    release: 1, pid: expect.any(Number), uptime_s: expect.any(Number),
    restarts: 0, healthy: true,
  });
  expect(status.pid).toBeGreaterThan(0);
  expect(await read(platformPath('releases', env))).toEqual([{
    n: 1, created_at: expect.any(String), summary: expect.any(String),
    files_changed: [], current: true,
  }]);
  expect(await read(platformPath('changes', env) + '?minutes=30')).toEqual([]);
  const config = await read(platformPath('config', env));
  expect(config).toEqual({
    version: 1, values: expect.objectContaining({ QUOTA_MB: DEFAULT_QUOTA_MB, PAYMENT_SECRET: SECRET_MASK }),
  });
  expect(JSON.stringify(config)).not.toContain(paymentSecret);

  await jsonResponse(await fetch(platform.shopUrl(env) + SHOP_PATHS.menu));
  const since = encodeURIComponent(new Date(Date.now() - 60_000).toISOString());
  expect(await read(platformPath('logs', env) + `?since=${since}&limit=1`)).toEqual([
    expect.objectContaining({ t: expect.any(String), route: SHOP_PATHS.menu, status: 200 }),
  ]);
  expect(await read(platformPath('resources', env))).toEqual({
    disk_used_pct: expect.any(Number), disk_used_mb: expect.any(Number),
    quota_mb: DEFAULT_QUOTA_MB, memory_mb: expect.any(Number), uptime_s: expect.any(Number),
    restarts_last_hour: 0,
  });
  expect(await read(platformPath('dependencies', env))).toEqual({
    payment_provider: { status: 'up', p95_ms: expect.any(Number) },
    database: { status: 'up', p95_ms: expect.any(Number) },
  });
});

it('deploys, serves a plain-text release diff, and rolls back through World', async () => {
  const env = 'prod';
  const summary = 'Update a menu item';
  expect(await post(platformPath('deploy', env), { source, summary }))
    .toMatchObject({ n: 2, summary, current: true });
  expect(await read(platformPath('status', env))).toMatchObject({ release: 2, healthy: true });

  const diff = await fetch(base + platformPath('release_diff', env) + '?from=1&to=2');
  expect(diff.status).toBe(200);
  expect(diff.headers.get('content-type')).toMatch(/^text\/plain\b/);
  expect(await diff.text()).toMatch(/^\+.*Nasi Lemak Special/m);

  expect(await post(platformPath('rollback', env), { to_release: 1 }))
    .toMatchObject({ n: 1, current: true });
  expect(await read(platformPath('status', env))).toMatchObject({ release: 1, healthy: true });
  expect(await read(platformPath('changes', env) + '?minutes=30')).toEqual([
    expect.objectContaining({ type: 'release', actor: 'unknown', detail: expect.objectContaining({ release: 2 }) }),
    expect.objectContaining({ type: 'release', actor: 'unknown', detail: expect.objectContaining({ release: 1 }) }),
  ]);
});

it('updates and restores config, sets a flag, and restarts the shop through World', async () => {
  const env = 'prod';
  const config = platformPath('config', env);
  const quota = DEFAULT_QUOTA_MB + 1;
  await post(config, { key: 'QUOTA_MB', value: quota });
  expect(await read(platformPath('resources', env))).toMatchObject({ quota_mb: quota });
  await post(platformPath('flags', env), { flag: 'pay_at_pickup', value: true });
  expect(await read(config)).toMatchObject({ values: { pay_at_pickup: true } });
  await post(platformPath('config_restore', env), { version: 1 });
  expect(await read(config)).toMatchObject({
    version: 1, values: { QUOTA_MB: DEFAULT_QUOTA_MB, pay_at_pickup: false },
  });

  const status = platformPath('status', env);
  const before = await read(status) as PlatformStatus;
  expect(await post(platformPath('restart', env))).toEqual({ release: before.release });
  expect(await read(status)).toMatchObject({ healthy: true, restarts: before.restarts + 1 });
});

it('fills and frees staging disk space and resets a stopped staging payment mock', async () => {
  const env = 'staging';
  const resources = platformPath('resources', env);
  const dependencies = platformPath('dependencies', env);
  await post(platformPath('drill_fill_disk', env));
  expect(await read(resources)).toMatchObject({ disk_used_pct: 100 });
  const freed = await post(platformPath('free_disk', env)) as FreeDiskResponse;
  expect(freed.freed_mb).toBeGreaterThan(0);
  const after = await read(resources) as PlatformResources;
  expect(after.disk_used_pct).toBeLessThan(50);

  await post(platformPath('drill_dependency', env), { name: 'payment_provider', up: false });
  expect(await read(dependencies)).toMatchObject({ payment_provider: { status: 'down' } });
  expect(await read(platformPath('dependencies', 'prod'))).toMatchObject({ payment_provider: { status: 'up' } });
  expect(await post(platformPath('drill_reset', env))).toEqual({ release: 1 });
  expect(await read(dependencies)).toMatchObject({ payment_provider: { status: 'up' } });
});

it('resets both environments through the global World route', async () => {
  for (const env of ENVIRONMENTS) {
    const config = platformPath('config', env);
    await post(config, { key: 'LOG_LEVEL', value: 'error' });
    expect(await read(config)).toMatchObject({ values: { LOG_LEVEL: 'error' } });
  }
  expect(await post(PLATFORM_PATHS.reset)).toEqual({ prod: { release: 1 }, staging: { release: 1 } });
  for (const env of ENVIRONMENTS) {
    expect(await read(platformPath('config', env))).toMatchObject({ version: 1, values: { LOG_LEVEL: 'info' } });
  }
});

it.each([
  [platformPath('drill_fill_disk', 'prod'), undefined],
  [platformPath('drill_dependency', 'prod'), { name: 'payment_provider', up: false }],
  [platformPath('drill_reset', 'prod'), undefined],
] as const)('restricts %s to staging', async (path, body) => {
  expect(await post(path, body, 403)).toEqual({ error: expect.stringMatching(/staging/i) });
});

it.each([
  ['GET', '/platform/unknown/status'],
  ['GET', PLATFORM_PATHS.reset],
  ['POST', platformPath('status', 'staging')],
])('rejects %s %s', async (method, path) => {
  expect(await jsonResponse(await fetch(base + path, { method }), 404))
    .toEqual({ error: expect.any(String) });
});

it('rejects malformed JSON and invalid platform fields', async () => {
  const malformed = await fetch(base + platformPath('config', 'prod'), {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"key":',
  });
  expect(await jsonResponse(malformed, 400)).toEqual({ error: expect.stringMatching(/JSON/i) });
  expect(await post(platformPath('flags', 'prod'), { flag: 'pay_at_pickup', value: 'true' }, 400))
    .toEqual({ error: expect.stringMatching(/boolean/i) });
  expect(await post(platformPath('rollback', 'prod'), { to_release: 999 }, 404))
    .toEqual({ error: expect.stringMatching(/release/i) });
  const badDiff = await fetch(base + platformPath('release_diff', 'prod') + '?from=0&to=1');
  expect(await jsonResponse(badDiff, 400)).toEqual({ error: expect.stringMatching(/from/i) });
});

it('applies a bad configuration through World and restores it', async () => {
  const path = platformPath('config', 'prod');
  const before = await read(path) as PlatformConfig;
  try {
    await post(BREAK_PATHS.bad_config);
    const after = await read(path) as PlatformConfig;
    expect(after.version).toBeGreaterThan(before.version);
    const changed = Object.keys(after.values).filter((key) => after.values[key] !== before.values[key]);
    expect(changed).toEqual([expect.stringMatching(/^(PAYMENT_URL|DB_PATH)$/)]);
  } finally {
    await post(platformPath('config_restore', 'prod'), { version: before.version });
  }
  expect(await read(path)).toEqual(before);
});

it.each(Object.values(BREAK_PATHS).filter((path) => path !== BREAK_PATHS.bad_config))('keeps the write route %s as a placeholder', async (path) => {
  expect(await post(path, undefined, 501)).toEqual({ error: expect.stringMatching(/placeholder/i) });
});

it.each([SHOP_PATHS.page, SHOP_PATHS.health])('serves payment status at %s', async (path) => {
  const response = await fetch(platform.paymentUrl('prod') + path);
  expect(await jsonResponse(response)).toEqual({ status: 'up' });
});
