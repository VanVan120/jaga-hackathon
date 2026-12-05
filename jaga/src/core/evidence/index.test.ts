import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  ACTION_NAMES, EVIDENCE_DIR, EVIDENCE_FILES, HOST, JAGA_PATHS, PLATFORM_PATHS, PORTS, SECRET_MASK, platformPath,
  type Environment, type PlatformChange, type PlatformConfig, type PlatformDependencies,
  type PlatformResources, type Runbook, type ShopLog,
} from '../../../../shared/src/contracts.ts';
import { createJagaRuntime } from '../api/runtime.ts';
import { attachEvidenceCollector } from './index.ts';

const secret = 'test-planted-payment-value';
const nestedSecret = 'test-planted-token-value';
const historicalSecret = 'test-planted-previous-value';
const patchSecret = 'plain text password from patch';
const firstFailure = Date.now() - 5_000;
const changeTime = firstFailure - 600_000;
const iso = (t: number) => new Date(t).toISOString();
const releaseChange: PlatformChange = { t: iso(changeTime), type: 'release', actor: 'developer', detail: {} };
const configChange: PlatformChange = {
  t: iso(changeTime), type: 'config', actor: 'developer',
  detail: { key: 'PAYMENT_SECRET', value: historicalSecret, nested: { service_token: nestedSecret } },
};
const runbook: Runbook = {
  id: 'settings', title: `Settings report ${secret}`, when: 'Settings changed',
  signature: { change_correlation: 'config', resource_flags: [], dependency_down: [] },
  confirm: [], action: 'restore_config', action_params_rule: {}, recreate: {},
  owner_message: { en: '', ms: '', zh: '' }, level: 'shadow', cap: 'auto',
  successes_in_a_row: 0, real_successes: 0, drills_passed: 0,
};

let opsDirectory: string;
const detach: (() => void)[] = [];

beforeEach(() => {
  opsDirectory = mkdtempSync(join(tmpdir(), 'jaga-b2-'));
});

afterEach(() => {
  detach.splice(0).forEach((stop) => stop());
  rmSync(opsDirectory, { recursive: true, force: true });
});

function platform(options: {
  changes?: PlatformChange[];
  config?: PlatformConfig;
  disk?: number;
  memory?: number;
  down?: boolean;
  logs?: ShopLog[];
  releaseAt?: number;
  patch?: string;
  env?: Environment;
  unavailable?: string;
} = {}) {
  const requests: URL[] = [];
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const env = options.env ?? 'prod';
    expect(url.hostname).toBe(HOST);
    expect(url.port).toBe(String(PORTS.world));
    expect(init?.method).toBe('GET');
    expect(init?.redirect).toBe('error');
    requests.push(url);
    if (url.pathname === options.unavailable) return new Response(secret, { status: 503 });
    switch (url.pathname) {
      case platformPath('config', env):
        return Response.json(options.config ?? { version: 2, values: {
          PAYMENT_SECRET: secret, LOG_LEVEL: 'info', apiKey: 'example-api-key', serverPassword: 'example-password',
          key: 'example-standalone-key', value: 'ordinary setting',
        } } satisfies PlatformConfig);
      case platformPath('changes', env):
        expect(url.searchParams.get('minutes')).toBe('30');
        return Response.json(options.changes ?? []);
      case platformPath('logs', env): {
        const since = Date.parse(url.searchParams.get('since') ?? '');
        return Response.json((options.logs ?? []).filter(({ t }) => Date.parse(t) >= since));
      }
      case platformPath('resources', env):
        return Response.json({ disk_used_pct: options.disk ?? 94.99, disk_used_mb: 19, quota_mb: 20,
          memory_mb: options.memory ?? 30, uptime_s: 25, restarts_last_hour: 1 } satisfies PlatformResources);
      case platformPath('dependencies', env):
        return Response.json({
          database: { status: 'up', p95_ms: 10 },
          payment_provider: { status: options.down ? 'down' : 'up', p95_ms: 20 },
        } satisfies PlatformDependencies);
      case platformPath('releases', env):
        return Response.json([
          { n: 12, created_at: iso(options.releaseAt ?? changeTime), summary: 'Change checkout', current: true, files_changed: ['checkout.ts'] },
          { n: 7, created_at: iso((options.releaseAt ?? changeTime) - 1_000), summary: 'Prior release', current: false, files_changed: ['menu.ts'] },
        ]);
      case platformPath('release_diff', env):
        expect(url.searchParams.get('from')).toBe('7');
        expect(url.searchParams.get('to')).toBe('12');
        return new Response(options.patch ?? `+ checkout warning ${secret} ${nestedSecret} ${historicalSecret}\n+ payment_password='${patchSecret}'`);
      default:
        throw new Error(`Unexpected evidence request ${url.pathname}`);
    }
  };
  return { transport, requests };
}

function start(options: Parameters<typeof platform>[0] = {}) {
  const { transport, requests } = platform(options);
  const runtime = createJagaRuntime(opsDirectory, transport);
  detach.push(attachEvidenceCollector(runtime, opsDirectory, transport));
  return { runtime, requests };
}

function open(runtime: ReturnType<typeof createJagaRuntime>, env: Environment = 'prod', lastSuccess = firstFailure - 2_000) {
  runtime.state.recordSamples([
    { t: iso(firstFailure - 65_000), env, journey: 'checkout', ok: false, duration_ms: 200, error: 'Old failure' },
    { t: iso(lastSuccess), env, journey: 'checkout', ok: true, duration_ms: 20 },
    ...[0, 1_000, 2_000].map((delay) => ({
      t: iso(firstFailure + delay), env, journey: 'checkout' as const,
      ok: false, duration_ms: 200, error: `Checkout failed ${secret}`,
    })),
  ]);
  runtime.state.openIncident(env);
  const id = runtime.state.snapshot().incidents.at(-1)!.id;
  const directory = join(opsDirectory, 'incidents', id, EVIDENCE_DIR);
  return { id, directory, read: (file: string) => readFileSync(join(directory, file), 'utf8') };
}

async function waitForSignature(runtime: ReturnType<typeof createJagaRuntime>, id: string) {
  return vi.waitFor(() => {
    const incident = runtime.state.getIncident(id);
    expect(incident?.signature).not.toBeNull();
    return incident!.signature;
  }, { interval: 10, timeout: 3_000 });
}

it('writes every evidence file within 3 seconds from incident.opened', async () => {
  const { runtime, requests } = start({ changes: [releaseChange] });
  runtime.state.recordSamples([
    { t: iso(firstFailure), env: 'staging', journey: 'checkout', ok: false, duration_ms: 100, error: 'Staging only' },
  ]);
  expect(requests).toHaveLength(0);
  runtime.state.saveRunbook(runbook);

  const started = performance.now();
  const { id, directory, read } = open(runtime);
  await waitForSignature(runtime, id);
  expect(readdirSync(directory).sort()).toEqual([...EVIDENCE_FILES].sort());
  expect(performance.now() - started).toBeLessThan(3_000);
  expect(runtime.state.getIncident(id)?.status).toBe('investigating');
  const restarted = createJagaRuntime(opsDirectory);
  expect(restarted.state.getIncident(id)?.signature).toEqual({
    change_correlation: 'release', resource_flags: [], dependency_down: [],
  });
  expect(read('release_diff.patch')).toContain('checkout warning');
  expect(JSON.parse(read('journeys.json')).checkout).toEqual(expect.arrayContaining([
    expect.objectContaining({ env: 'prod', journey: 'checkout', ok: false }),
  ]));
  expect(read('journeys.json')).not.toContain('Staging only');
  for (const name of ACTION_NAMES) expect(read('actions.json')).toContain(name);
  expect(read('runbooks_index.md')).toContain(runbook.id);
  const readme = read('README.md');
  for (const name of EVIDENCE_FILES) expect(readme).toContain(name);
  for (const name of ['status', 'releases', 'logs']) expect(readme).toContain(`\`${name}\``);
});

it('masks the planted PAYMENT_SECRET and other sensitive values across every evidence file', async () => {
  const { runtime } = start({
    changes: [releaseChange, { ...configChange, t: iso(changeTime - 1_000) }],
    logs: [{ t: iso(firstFailure), level: 'error', route: '/api/checkout', status: 500,
      msg: `Payment ${secret} ${nestedSecret}`, err: `Payment ${secret} ${nestedSecret} ${historicalSecret} ${patchSecret}` }],
  });
  runtime.state.saveRunbook(runbook);
  const { id, directory, read } = open(runtime);
  await waitForSignature(runtime, id);
  for (const file of readdirSync(directory)) {
    const contents = read(file);
    for (const value of [secret, nestedSecret, historicalSecret, patchSecret,
      'example-api-key', 'example-password', 'example-standalone-key']) {
      expect(contents, file).not.toContain(value);
    }
  }
  expect(read('config_diff.txt')).toContain('PAYMENT_SECRET');
  expect(read('config_diff.txt')).toContain(SECRET_MASK);
  expect(read('config_diff.txt')).toContain('LOG_LEVEL');
  expect(read('errors.txt')).toContain(`Payment ${SECRET_MASK} ${SECRET_MASK}`);
  expect(read('release_diff.patch')).toContain(`checkout warning ${SECRET_MASK} ${SECRET_MASK}`);
});

it('masks previous and new secret setting values and numeric secrets repeated in log text', async () => {
  const oldValue = 'test-rotated-previous-secret';
  const newValue = 'test-rotated-current-secret';
  const numericSecret = 630471288;
  const { runtime } = start({
    changes: [{ ...configChange, detail: { key: 'PAYMENT_SECRET', previous_value: oldValue, new_value: newValue } }],
    config: { version: 3, values: { PAYMENT_SECRET: SECRET_MASK, PAYMENT_KEY: numericSecret, LOG_LEVEL: 'info' } },
    logs: [{ t: iso(firstFailure), level: 'error', route: '/api/checkout', status: 500,
      msg: `Payment failed with ${oldValue} ${newValue} ${numericSecret}` }],
  });
  const { id, directory, read } = open(runtime);
  await waitForSignature(runtime, id);
  for (const file of readdirSync(directory)) {
    for (const value of [oldValue, newValue, String(numericSecret)]) expect(read(file), file).not.toContain(value);
  }
  expect(JSON.parse(read('changes.json'))[0]).toMatchObject({ type: 'config', actor: 'developer', t: configChange.t });
  expect(read('errors.txt')).toContain(`Payment failed with ${SECRET_MASK} ${SECRET_MASK} ${SECRET_MASK}`);
});

it('masks numeric secret copies in structured evidence and preserves config version metadata', async () => {
  const numericSecret = 98.41672;
  const { runtime } = start({
    changes: [{ ...configChange, detail: {
      key: 'PAYMENT_SECRET', previous_value: numericSecret, new_value: secret, version: 19,
    } }],
    disk: numericSecret,
  });
  const { id, directory, read } = open(runtime);
  expect(await waitForSignature(runtime, id)).toMatchObject({ resource_flags: ['disk_full'] });
  for (const file of readdirSync(directory)) expect(read(file), file).not.toContain(String(numericSecret));
  expect(JSON.parse(read('resources.json')).disk_used_pct).toBe(SECRET_MASK);
  expect(JSON.parse(read('changes.json'))[0].detail.version).toBe(19);
});

it('masks a digit-only PAYMENT_SECRET echoed as a number in platform resources', async () => {
  const paymentSecret = '730641285';
  const { runtime } = start({
    config: { version: 2, values: { PAYMENT_SECRET: paymentSecret } },
    memory: Number(paymentSecret),
  });
  const { id, directory, read } = open(runtime);
  await waitForSignature(runtime, id);
  for (const file of readdirSync(directory)) expect(read(file), file).not.toContain(paymentSecret);
  expect(JSON.parse(read('resources.json')).memory_mb).toBe(SECRET_MASK);
});

it('stores four different stable signatures using the 10-minute window and 95 percent disk threshold', async () => {
  const recentConfig = { ...configChange, t: iso(firstFailure - 5_000) };
  const staleRelease = { ...releaseChange, t: iso(changeTime - 1) };
  const afterFailure = { ...configChange, t: iso(firstFailure) };
  const unrelatedFlag = { ...configChange, type: 'flag' as const, t: iso(firstFailure - 1) };
  const cases = [
    { changes: [releaseChange, afterFailure, unrelatedFlag] },
    { changes: [recentConfig, staleRelease] },
    { changes: [staleRelease, afterFailure], disk: 95 },
    { changes: [staleRelease], down: true },
  ];
  const signatures = [];
  const { runtime } = start();
  detach.pop()!();
  for (const options of cases) {
    const { transport, requests } = platform(options);
    const stop = attachEvidenceCollector(runtime, opsDirectory, transport);
    detach.push(stop);
    const pair = [];
    for (let repetition = 0; repetition < 2; repetition++) {
      const { id, directory } = open(runtime);
      pair.push(await waitForSignature(runtime, id));
      expect(existsSync(join(directory, 'release_diff.patch'))).toBe(true);
      runtime.state.transition(id, 'escalated');
    }
    expect(requests.filter(({ pathname }) => pathname === platformPath('release_diff', 'prod'))).toHaveLength(2);
    expect(pair[0]).toEqual(pair[1]);
    signatures.push(pair[0]);
    stop();
  }
  expect(signatures).toEqual([
    { change_correlation: 'release', resource_flags: [], dependency_down: [] },
    { change_correlation: 'config', resource_flags: [], dependency_down: [] },
    { change_correlation: 'none', resource_flags: ['disk_full'], dependency_down: [] },
    { change_correlation: 'none', resource_flags: [], dependency_down: ['payment_provider'] },
  ]);
});

it('uses the first shop error after the last successful check to reject changes after failure', async () => {
  const firstError = firstFailure - 2_000;
  const lastSuccess = firstFailure - 3_000;
  const log: ShopLog = { t: iso(firstError), level: 'error', route: '/api/checkout', status: 500,
    msg: 'First checkout failure' };
  const { runtime, requests } = start({ changes: [{ ...configChange, t: iso(firstError + 1_000) }], logs: [
    { ...log, t: iso(lastSuccess - 1), msg: 'Old checkout failure' }, log,
  ] });
  const { id, read } = open(runtime, 'prod', lastSuccess);
  expect(await waitForSignature(runtime, id)).toMatchObject({ change_correlation: 'none' });
  expect(requests.find(({ pathname }) => pathname === platformPath('logs', 'prod'))?.searchParams.get('since')).toBe(iso(lastSuccess));
  expect(read('errors.txt')).toContain(`first_seen=${iso(firstError)}`);
  expect(read('errors.txt')).not.toContain('Old checkout failure');
});

it('includes an 11-minute-old release diff without correlating that release in the signature', async () => {
  const releaseAt = firstFailure - 11 * 60_000;
  const { runtime } = start({ changes: [{ ...releaseChange, t: iso(releaseAt) }], releaseAt });
  const { id, read } = open(runtime);
  expect(await waitForSignature(runtime, id)).toMatchObject({ change_correlation: 'none' });
  expect(read('release_diff.patch')).toContain('checkout warning');
});

it('includes a release from after the first error and before incident opening solely as evidence', async () => {
  const releaseAt = firstFailure + 1_000;
  const { runtime } = start({ changes: [{ ...releaseChange, t: iso(releaseAt) }], releaseAt });
  const { id, read } = open(runtime);
  expect(await waitForSignature(runtime, id)).toMatchObject({ change_correlation: 'none' });
  expect(read('release_diff.patch')).toContain('checkout warning');
});

it('groups repeated errors on one line with a count and the first seen time', async () => {
  const log: ShopLog = { t: iso(firstFailure), level: 'error', route: '/api/checkout', status: 500,
    msg: 'Checkout error', err: 'Payment timed out' };
  const { runtime, requests } = start({ env: 'staging', logs: [
    { ...log, t: iso(firstFailure + 2_000) },
    { ...log, err: 'Disk unavailable' },
    log,
    { ...log, t: iso(firstFailure + 1_000) },
    { ...log, level: 'info', status: 200, err: undefined, msg: 'Successful checkout' },
  ] });
  const { id, directory, read } = open(runtime, 'staging');
  await waitForSignature(runtime, id);
  expect(existsSync(join(directory, 'release_diff.patch'))).toBe(false);
  expect(requests.some(({ pathname }) => pathname === platformPath('release_diff', 'staging'))).toBe(false);
  const errors = read('errors.txt').trim().split('\n');
  expect(errors).toHaveLength(2);
  const [repeated] = errors.filter((line) => line.includes('Payment timed out'));
  expect(repeated).toContain('count=3');
  expect(repeated).toContain(`first_seen=${iso(firstFailure)}`);
  expect(errors.find((line) => line.includes('Disk unavailable'))).toContain('count=1');
});

it('escalates an unavailable platform read without publishing a partial bundle or signature', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const { runtime } = start({ unavailable: platformPath('dependencies', 'prod') });
    const { id, directory } = open(runtime);
    await vi.waitFor(() => expect(runtime.state.getIncident(id)?.status).toBe('escalated'));
    expect(runtime.state.getIncident(id)?.signature).toBeNull();
    expect(existsSync(directory)).toBe(false);
    expect(log.mock.calls.flat().join(' ')).not.toContain(secret);
  } finally {
    log.mockRestore();
  }
});

it('never publishes evidence for an incident cleared by a concurrent reset', async () => {
  const { transport: fixture } = platform();
  const { promise: hold, resolve: release } = Promise.withResolvers<void>();
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === PLATFORM_PATHS.reset && init?.method === 'POST') return Response.json({ ok: true });
    if (url.pathname === platformPath('dependencies', 'prod')) await hold;
    return fixture(input, init);
  };
  const runtime = createJagaRuntime(opsDirectory, transport);
  detach.push(attachEvidenceCollector(runtime, opsDirectory, transport));
  const { id, directory } = open(runtime);
  try {
    const response = await runtime.respond('POST', JAGA_PATHS.reset);
    expect(response.status).toBe(200);
  } finally {
    release();
  }
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(runtime.state.getIncident(id)).toBeUndefined();
  expect(existsSync(directory)).toBe(false);
});

it('collects evidence after restart for an incident persisted in the open state', async () => {
  const { transport } = platform({ changes: [releaseChange] });
  const beforeRestart = createJagaRuntime(opsDirectory, transport);
  const { id, directory } = open(beforeRestart);
  expect(beforeRestart.state.getIncident(id)?.status).toBe('open');
  expect(existsSync(directory)).toBe(false);

  const restarted = createJagaRuntime(opsDirectory, transport);
  detach.push(attachEvidenceCollector(restarted, opsDirectory, transport));
  expect(await waitForSignature(restarted, id)).toMatchObject({ change_correlation: 'release' });
  expect(readdirSync(directory).sort()).toEqual([...EVIDENCE_FILES].sort());
});

it('recovers the saved evidence signature after interruption between publishing evidence and updating state', async () => {
  const logger = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { transport } = platform({ changes: [releaseChange], disk: 95, down: true });
  const original = createJagaRuntime(opsDirectory, transport);
  const transition = vi.fn(() => { throw new Error('Interrupted state write'); });
  const stop = attachEvidenceCollector({ ...original, state: { ...original.state, transition } }, opsDirectory, transport);
  detach.push(stop);
  const { id, directory, read } = open(original);
  try {
    await vi.waitFor(() => expect(transition).toHaveBeenCalledWith(id, 'investigating', expect.anything()));
    expect(original.state.getIncident(id)?.status).toBe('open');
    expect(readdirSync(directory).sort()).toEqual([...EVIDENCE_FILES].sort());
  } finally {
    stop();
    logger.mockRestore();
  }
  const contents = readdirSync(directory).map(read);
  const offlineTransport = vi.fn<typeof fetch>(async () => new Response(null, { status: 503 }));
  const restarted = createJagaRuntime(opsDirectory, offlineTransport);
  detach.push(attachEvidenceCollector(restarted, opsDirectory, offlineTransport));
  expect(await waitForSignature(restarted, id)).toEqual({
    change_correlation: 'release', resource_flags: ['disk_full'], dependency_down: ['payment_provider'],
  });
  expect(readdirSync(directory).map(read)).toEqual(contents);
  expect(offlineTransport).not.toHaveBeenCalled();
});

it('completes evidence collection when an unsuccessful reset restores the open incident', async () => {
  const { transport: fixture } = platform({ changes: [releaseChange] });
  const evidence = Promise.withResolvers<void>();
  const world = Promise.withResolvers<void>();
  const transport: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === PLATFORM_PATHS.reset && init?.method === 'POST') {
      await world.promise;
      return new Response(null, { status: 503 });
    }
    if (url.pathname === platformPath('dependencies', 'prod')) await evidence.promise;
    return fixture(input, init);
  };
  const runtime = createJagaRuntime(opsDirectory, transport);
  detach.push(attachEvidenceCollector(runtime, opsDirectory, transport));
  const { id, directory } = open(runtime);
  const reset = runtime.respond('POST', JAGA_PATHS.reset);
  expect(runtime.state.getIncident(id)).toBeUndefined();
  evidence.resolve();
  try {
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(existsSync(directory)).toBe(false);
  } finally {
    world.resolve();
  }
  expect((await reset).status).toBe(502);
  expect(await waitForSignature(runtime, id)).toMatchObject({ change_correlation: 'release' });
  expect(readdirSync(directory).sort()).toEqual([...EVIDENCE_FILES].sort());
});

it('keeps config setting names, masks both secret values and redacts copies throughout evidence', async () => {
  const normal = { key: 'PAYMENT_URL', value: 'http://healthy.local', previous_value: 'http://old.local' };
  const sensitive = { key: 'UNLISTED_TOKEN', value: 'new-sensitive-value', previous_value: 'prior-sensitive-value' };
  const { runtime } = start({
    changes: [normal, sensitive].map(detail => ({ ...configChange, detail })),
    logs: [{ t: iso(firstFailure), level: 'error', route: '/api/checkout', status: 500,
      msg: `Request failed ${sensitive.value} ${sensitive.previous_value}` }],
  });
  const { id, directory, read } = open(runtime);
  await waitForSignature(runtime, id);
  expect(JSON.parse(read('changes.json')).map((c: PlatformChange) => c.detail)).toEqual([
    normal, { key: sensitive.key, value: SECRET_MASK, previous_value: SECRET_MASK },
  ]);
  expect(read('config_diff.txt')).toContain(sensitive.key);
  for (const file of readdirSync(directory)) {
    expect(read(file)).not.toContain(sensitive.value);
    expect(read(file)).not.toContain(sensitive.previous_value);
  }
});

it('continues masking unrecognized secret change fields and their values in other evidence', async () => {
  const opaque = 'opaque-historical-payload';
  const { runtime } = start({
    changes: [{ ...configChange, detail: { key: 'PAYMENT_SECRET', vendor_history: { before: opaque } } }],
    logs: [{ t: iso(firstFailure), level: 'error', route: '/api/checkout', status: 500, msg: opaque }],
  });
  const { id, directory, read } = open(runtime);
  await waitForSignature(runtime, id);
  for (const file of readdirSync(directory)) expect(read(file)).not.toContain(opaque);
});

it('preserves literal config setting names when they contain a known secret value', async () => {
  const token = { key: 'PAYMENT_TOKEN', value: 'PAYMENT', previous_value: 'key' };
  const normal = { key: 'PAYMENT_URL', value: 'https://shop.example', previous_value: 'https://old.example' };
  const { runtime } = start({
    changes: [token, normal].map(detail => ({ ...configChange, detail })),
    logs: [{ t: iso(firstFailure), level: 'error', route: '/api/checkout', status: 500, msg: 'PAYMENT and key' }],
  });
  const { id, read } = open(runtime);
  await waitForSignature(runtime, id);
  expect(JSON.parse(read('changes.json')).map((change: PlatformChange) => change.detail)).toEqual([
    { key: 'PAYMENT_TOKEN', value: SECRET_MASK, previous_value: SECRET_MASK }, normal,
  ]);
  expect(read('config_diff.txt')).toContain('"key": "PAYMENT_URL"');
  expect(read('errors.txt')).toContain(SECRET_MASK + ' and ' + SECRET_MASK);
});

it('records current journey errors when platform logs contain no errors', async () => {
  const { runtime } = start();
  const { id, read } = open(runtime);
  await waitForSignature(runtime, id);
  const errors = read('errors.txt');
  expect(errors).toContain('checkout journey');
  expect(errors).toContain(`first_seen=${iso(firstFailure)} count=3`);
  expect(errors).toContain('Checkout failed');
  expect(errors).not.toContain('Old failure');
  expect(errors).not.toContain(secret);
});

it('masks sensitive quoted, computed and Unicode-escaped assignments in stored errors and release diffs', async () => {
  const assignments = [
    '{"PAYMENT_SECRET v2":"planted-space"}',
    'settings["PAYMENT_SECRET@v2"] = "planted-punctuation"',
    String.raw`{"PAYMENT_SECR\u0045T":"planted-unicode"}`,
  ];
  const { runtime } = start({
    changes: [releaseChange],
    patch: ['+public change', ...assignments.map(line => '+' + line)].join('\n'),
    logs: assignments.map(msg => ({ t:iso(firstFailure), level:'error', route:'/api/checkout', status:500, msg })),
  });
  const { id, read } = open(runtime);
  await waitForSignature(runtime, id);
  for (const name of ['errors.txt', 'release_diff.patch']) {
    expect(read(name)).toContain(SECRET_MASK);
    expect(read(name)).not.toContain('planted-');
  }
  expect(read('release_diff.patch')).toContain('+public change');
  expect(read('errors.txt')).toContain('/api/checkout');
});
