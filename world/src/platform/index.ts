import type { IncomingMessage, RequestListener } from 'node:http';
import { parse, resolve } from 'node:path';
import {
  CHANGE_ACTORS, CHANGE_LOOKBACK_MINUTES, DEPENDENCY_NAMES, ENVIRONMENTS, FEATURE_FLAGS, PLATFORM_PATHS, PORTS, platformPath,
  type ChangeActor, type Environment,
} from '../../../shared/src/contracts.ts';
import { json, notFound } from '../http-response.ts';
import { startEnvironment } from './environment.ts';
import { ownDirectory, PlatformError } from './files.ts';
import { defaultDeploymentRoots, defaultRuntime } from './releases.ts';

interface PlatformOptions {
  runtime?: string;
  deploymentRoots?: readonly string[];
  shopPorts?: Record<Environment, number>;
  paymentPorts?: Record<Environment, number>;
  paymentSecret?: string;
}

export interface LiveShopControls {
  fillDisk(): Promise<void>;
  setPayment(up: boolean): Promise<void>;
}

type ShopEnvironment = Awaited<ReturnType<typeof startEnvironment>>;
type Endpoint = Exclude<keyof typeof PLATFORM_PATHS, 'reset'>;
type Operation = { env: Environment; endpoint: Endpoint };

const reads = ['status', 'releases', 'release_diff', 'changes', 'config', 'logs', 'resources', 'dependencies'] as const;
const writes = ['deploy', 'rollback', 'config', 'config_restore', 'restart', 'free_disk', 'flags',
  'drill_fill_disk', 'drill_dependency', 'drill_reset'] as const;
const stagingOnly = new Set<Endpoint>(['drill_fill_disk', 'drill_dependency', 'drill_reset']);
const operations = new Map<string, Operation>();
for (const env of ENVIRONMENTS) {
  for (const endpoint of reads) operations.set(`GET ${platformPath(endpoint, env)}`, { env, endpoint });
  for (const endpoint of writes) operations.set(`POST ${platformPath(endpoint, env)}`, { env, endpoint });
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 64 * 1024) {
      request.resume();
      throw new PlatformError(413, 'The request is too large.');
    }
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new PlatformError(400, 'Expected a JSON request body.');
  }
  if (typeof body !== 'object' || !body || Array.isArray(body)) throw new PlatformError(400, 'Expected a JSON object.');
  return body as Record<string, unknown>;
}

function numberField(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new PlatformError(400, `${field} must be a positive integer.`);
  }
  return value;
}

function stringField(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new PlatformError(400, `${field} must be text.`);
  return value;
}

function actorFor(request: IncomingMessage, drill = false): ChangeActor {
  const actor = request.headers.actor;
  if (Array.isArray(actor) || !CHANGE_ACTORS.includes(actor as ChangeActor)) return drill ? 'drill' : 'unknown';
  return actor as ChangeActor;
}

async function readEndpoint(shop: ShopEnvironment, endpoint: Endpoint, query: URLSearchParams) {
  switch (endpoint) {
    case 'status': return shop.status();
    case 'releases': return shop.releases();
    case 'release_diff': return shop.diff(numberField(Number(query.get('from')), 'from'), numberField(Number(query.get('to')), 'to'));
    case 'changes': return shop.changes(numberField(Number(query.get('minutes') ?? CHANGE_LOOKBACK_MINUTES), 'minutes'));
    case 'config': return shop.config();
    case 'logs': {
      const since = query.get('since');
      const timestamp = since ? Date.parse(since) : 0;
      if (!Number.isFinite(timestamp)) throw new PlatformError(400, 'since must be a timestamp.');
      const limit = Math.min(1000, numberField(Number(query.get('limit') ?? 100), 'limit'));
      return shop.logs(timestamp, limit);
    }
    case 'resources': return shop.resources();
    case 'dependencies': return shop.dependencies();
    default: throw new PlatformError(404, 'Not found.');
  }
}

async function writeEndpoint(
  shop: ShopEnvironment, endpoint: Endpoint, body: Record<string, unknown>, actor: ChangeActor, livePaymentUrl: string,
) {
  switch (endpoint) {
    case 'deploy': return shop.deploy(stringField(body.source, 'source'), stringField(body.summary, 'summary'), actor);
    case 'rollback': return shop.rollback(numberField(body.to_release, 'to_release'), actor);
    case 'config': return shop.setConfig(stringField(body.key, 'key'), body.value, actor, livePaymentUrl);
    case 'config_restore': return shop.restoreConfig(numberField(body.version, 'version'), actor);
    case 'restart': return shop.restart(actor);
    case 'free_disk': return shop.freeDisk(actor);
    case 'flags':
      if (!FEATURE_FLAGS.some((flag) => flag === body.flag) || typeof body.value !== 'boolean') {
        throw new PlatformError(400, 'Expected a known flag and a boolean value.');
      }
      return shop.setFlag(String(body.flag), body.value, actor);
    case 'drill_fill_disk': return shop.fillDisk(actor);
    case 'drill_dependency':
      if (body.name !== DEPENDENCY_NAMES[0] || typeof body.up !== 'boolean') {
        throw new PlatformError(400, 'Expected the payment provider and a boolean up value.');
      }
      return shop.setPayment(body.up, actor);
    case 'drill_reset': return shop.reset(actor);
    default: throw new PlatformError(404, 'Not found.');
  }
}

export async function startPlatform(options: PlatformOptions = {}) {
  const runtime = resolve(options.runtime ?? defaultRuntime);
  await ownDirectory(parse(runtime).root, runtime);
  const deploymentRoots = (options.deploymentRoots ?? defaultDeploymentRoots).map((folder) => resolve(folder));
  const knownSecrets = new Set<string>();
  const started = await Promise.allSettled(ENVIRONMENTS.map(async (env) => [env, await startEnvironment({
    env, runtime, deploymentRoots, knownSecrets, shopPort: (options.shopPorts ?? PORTS.shop)[env],
    paymentPort: (options.paymentPorts ?? PORTS.payment)[env], paymentSecret: options.paymentSecret ?? process.env.PAYMENT_SECRET,
  })] as const));
  const pairs = started.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  const failure = started.find((result) => result.status === 'rejected');
  if (failure) {
    await Promise.allSettled(pairs.map(([, shop]) => shop.close()));
    throw failure.reason;
  }
  const environments = Object.fromEntries(pairs) as Record<Environment, ShopEnvironment>;
  let queued: Promise<unknown> = Promise.resolve();
  let closing = false;

  function queue<T>(run: () => Promise<T>): Promise<T> {
    if (closing) throw new PlatformError(503, 'The platform is stopping.');
    const next = queued.then(run);
    queued = next.catch(() => {});
    return next;
  }

  function runLiveOperation(run: (shop: ShopEnvironment) => Promise<unknown>): Promise<void> {
    return queue(async () => {
      const shop = environments.prod;
      await shop.ensureDirectories();
      await run(shop);
    });
  }

  const liveControls: LiveShopControls = {
    fillDisk: () => runLiveOperation((shop) => shop.fillDisk('developer')),
    setPayment: (up) => runLiveOperation((shop) => shop.setPayment(up, 'developer')),
  };

  const handle: RequestListener = async (request, response) => {
    try {
      if (closing) return json(response, 503, { error: 'The platform is stopping.' });
      const url = new URL(request.url ?? '/', 'http://localhost');
      const key = `${request.method} ${url.pathname}`;
      if (key === `POST ${PLATFORM_PATHS.reset}`) {
        const actor = actorFor(request);
        await readBody(request);
        const result = await queue(async () => {
          const reset = await Promise.allSettled(ENVIRONMENTS.map(async (env) => {
            await environments[env].ensureDirectories();
            return [env, await environments[env].reset(actor)] as const;
          }));
          const failed = reset.find((entry) => entry.status === 'rejected');
          if (failed) throw failed.reason;
          return Object.fromEntries(reset.flatMap((entry) => entry.status === 'fulfilled' ? [entry.value] : []));
        });
        return json(response, 200, result);
      }
      const operation = operations.get(key);
      if (!operation) return notFound(response);
      const { env, endpoint } = operation;
      const shop = environments[env];
      const drill = stagingOnly.has(endpoint);
      if (drill && env !== 'staging') return json(response, 403, { error: 'This operation is available only in staging.' });
      if (request.method === 'GET') {
        const result = await queue(async () => {
          await shop.ensureDirectories();
          return readEndpoint(shop, endpoint, url.searchParams);
        });
        if (typeof result === 'string') {
          response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
          response.end(result);
          return;
        }
        return json(response, 200, result);
      }
      const body = await readBody(request);
      const actor = actorFor(request, drill);
      const result = await queue(async () => {
        await shop.ensureDirectories();
        return writeEndpoint(shop, endpoint, body, actor, environments.prod.paymentUrl());
      });
      json(response, 200, result);
    } catch (error) {
      request.resume();
      const known = error instanceof PlatformError;
      json(response, known ? error.status : 500, { error: known ? error.message : 'The platform operation failed.' });
    }
  };

  return {
    handle,
    liveControls,
    shopUrl: (env: Environment) => environments[env].shopUrl(),
    paymentUrl: (env: Environment) => environments[env].paymentUrl(),
    async close(): Promise<void> {
      closing = true;
      await queued;
      await Promise.all(ENVIRONMENTS.map((env) => environments[env].close()));
    },
  };
}

let installed: RequestListener | undefined;

export function installPlatform(handle: RequestListener): void {
  installed = handle;
}

export const handlePlatform: RequestListener = (request, response) => {
  if (!installed) return json(response, 503, { error: 'The platform is not started.' });
  installed(request, response);
};
