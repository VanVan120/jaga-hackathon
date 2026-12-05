import type { RequestListener } from 'node:http';
import {
  DEFAULT_QUOTA_MB, ENVIRONMENTS, HOST, PLATFORM_PATHS, PORTS, SECRET_MASK, platformPath,
  type Environment, type FreeDiskResponse, type PlatformChange, type PlatformConfig,
  type PlatformDependencies, type PlatformRelease, type PlatformResources, type PlatformStatus,
  type ShopLog,
} from '../../../shared/src/contracts.ts';
import { json, notFound, requestPath, unavailable } from '../http-response.ts';

const platformWrites = ['deploy', 'rollback', 'config', 'config_restore', 'restart', 'flags'] as const;
const stagingWrites = ['drill_fill_disk', 'drill_dependency', 'drill_reset'] as const;
const stagingOnly = { error: 'This operation is available only in staging.' };
const noSpaceFreed = { freed_mb: 0 } satisfies FreeDiskResponse;
const createdAt = new Date().toISOString();

function reads(env: Environment): Record<string, object> {
  return {
    [platformPath('status', env)]: {
      release: 1, pid: 0, uptime_s: 0, restarts: 0, healthy: true,
    } satisfies PlatformStatus,
    [platformPath('releases', env)]: [{
      n: 1, created_at: createdAt, summary: 'Skeleton release', files_changed: [], current: true,
    }] satisfies PlatformRelease[],
    [platformPath('changes', env)]: [] satisfies PlatformChange[],
    [platformPath('config', env)]: {
      version: 1,
      values: {
        PAYMENT_URL: `http://${HOST}:${PORTS.payment[env]}`,
        PAYMENT_SECRET: SECRET_MASK,
        QUOTA_MB: DEFAULT_QUOTA_MB,
      },
    } satisfies PlatformConfig,
    [platformPath('logs', env)]: [] satisfies ShopLog[],
    [platformPath('resources', env)]: {
      disk_used_pct: 0, disk_used_mb: 0, quota_mb: DEFAULT_QUOTA_MB, memory_mb: 0, uptime_s: 0,
      restarts_last_hour: 0,
    } satisfies PlatformResources,
    [platformPath('dependencies', env)]: {
      payment_provider: { status: 'up', p95_ms: 0 },
      database: { status: 'up', p95_ms: 0 },
    } satisfies PlatformDependencies,
  };
}

type Reply = readonly [status: number, body: object | string];
const replies = new Map<string, Reply>([[`POST ${PLATFORM_PATHS.reset}`, [501, unavailable]]]);

for (const env of ENVIRONMENTS) {
  for (const [path, body] of Object.entries(reads(env))) {
    replies.set(`GET ${path}`, [200, body]);
  }
  replies.set(`GET ${platformPath('release_diff', env)}`, [200, '']);
  replies.set(`POST ${platformPath('free_disk', env)}`, [501, { ...unavailable, ...noSpaceFreed }]);
  for (const endpoint of platformWrites) {
    replies.set(`POST ${platformPath(endpoint, env)}`, [501, unavailable]);
  }
  for (const endpoint of stagingWrites) {
    replies.set(`POST ${platformPath(endpoint, env)}`, env === 'staging'
      ? [501, unavailable]
      : [403, stagingOnly]);
  }
}

export const handlePlatform: RequestListener = (request, response) => {
  const reply = replies.get(`${request.method} ${requestPath(request)}`);
  if (!reply) return notFound(response);

  const [status, body] = reply;
  if (typeof body === 'string') {
    response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end(body);
    return;
  }
  json(response, status, body);
};
