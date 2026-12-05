import {
  CHANGE_LOOKBACK_MINUTES, DEPENDENCY_NAMES, HOST, PORTS, platformPath,
  type Environment, type PlatformChange, type PlatformConfig, type PlatformDependencies,
  type PlatformRelease, type PlatformResources, type ShopLog,
} from '../../../../shared/src/contracts.ts';

type ReadEndpoint = 'changes' | 'config' | 'logs' | 'resources' | 'dependencies' | 'releases' | 'release_diff';

export function platformEvidence(env: Environment, transport: typeof fetch, signal: AbortSignal) {
  async function read(endpoint: ReadEndpoint, query?: Record<string, string>) {
    const url = new URL(`http://${HOST}:${PORTS.world}${platformPath(endpoint, env)}`);
    if (query) url.search = new URLSearchParams(query).toString();
    let response: Response;
    try {
      response = await transport(url, { method: 'GET', redirect: 'error', signal });
    } catch {
      throw new Error(`Platform ${endpoint} read failed`);
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`Platform ${endpoint} returned HTTP ${response.status}`);
    }
    return response;
  }

  async function json<T>(endpoint: ReadEndpoint, query?: Record<string, string>): Promise<T> {
    const response = await read(endpoint, query);
    try {
      return await response.json() as T;
    } catch {
      throw new Error(`Platform ${endpoint} returned invalid JSON`);
    }
  }

  async function snapshot(since: string) {
    const [changes, config, logs, resources, dependencies] = await Promise.all([
      json<PlatformChange[]>('changes', { minutes: String(CHANGE_LOOKBACK_MINUTES) }),
      json<PlatformConfig>('config'),
      json<ShopLog[]>('logs', { since, limit: '250' }),
      json<PlatformResources>('resources'),
      json<PlatformDependencies>('dependencies'),
    ]);
    if (!Array.isArray(changes) || !Number.isInteger(config?.version) || !config?.values
      || typeof config.values !== 'object' || Array.isArray(config.values) || !Array.isArray(logs)
      || !Number.isFinite(resources?.disk_used_pct) || !DEPENDENCY_NAMES.every((name) =>
        dependencies?.[name]?.status === 'up' || dependencies?.[name]?.status === 'down')) {
      throw new Error('Platform evidence did not match the expected format');
    }
    return { changes, config, logs, resources, dependencies };
  }

  async function releaseDiff(openedAt: number) {
    const releases = await json<PlatformRelease[]>('releases');
    if (!Array.isArray(releases)) throw new Error('Platform releases returned an invalid list');
    const previousReleases = releases
      .filter(({ created_at }) => Date.parse(created_at) <= openedAt)
      .sort((left, right) => right.n - left.n);
    const target = previousReleases.find(({ current }) => current) ?? previousReleases[0];
    const previous = target && previousReleases.find(({ n }) => n < target.n);
    if (!target || !previous) return;
    const response = await read('release_diff', { from: String(previous.n), to: String(target.n) });
    return response.text();
  }

  return { snapshot, releaseDiff };
}
