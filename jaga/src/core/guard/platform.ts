import {
  CHANGE_LOOKBACK_MINUTES, HOST, PORTS, platformPath,
  type ActionName, type ActionParams, type Environment, type FeatureFlag, type PlatformChange,
  type PlatformConfig, type PlatformDependencies, type PlatformRelease, type PlatformResources, type PlatformStatus,
} from '../../../../shared/src/contracts.ts';

type ReadEndpoint = 'config' | 'changes' | 'releases' | 'status' | 'resources' | 'dependencies';
type WriteEndpoint = 'config_restore' | 'rollback' | 'restart' | 'free_disk' | 'flags';
type Repair = Exclude<ActionName, 'escalate_to_human'>;

export type PlatformCommand = {
  [Name in Repair]: { action: Name; params: ActionParams[Name] };
}[Repair];

const endpoints = {
  restore_config: 'config_restore',
  rollback_release: 'rollback',
  restart_service: 'restart',
  free_disk_space: 'free_disk',
  set_flag: 'flags',
} satisfies Record<Repair, WriteEndpoint>;

export function guardedPlatform(transport: typeof fetch) {
  function url(endpoint: ReadEndpoint | WriteEndpoint, env: Environment) {
    return new URL(`http://${HOST}:${PORTS.world}${platformPath(endpoint, env)}`);
  }

  async function read<T>(address: URL): Promise<T> {
    const response = await transport(address, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(2_500) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error('Platform read failed');
    }
    return response.json() as Promise<T>;
  }

  async function config(env: Environment) {
    const snapshot = await read<PlatformConfig>(url('config', env));
    if (!Number.isSafeInteger(snapshot?.version) || snapshot.version < 1) throw new Error('Invalid config version');
    return snapshot;
  }

  async function configHistory(env: Environment) {
    const address = url('changes', env);
    address.searchParams.set('minutes', String(CHANGE_LOOKBACK_MINUTES));
    const changes = await read<PlatformChange[]>(address);
    if (!Array.isArray(changes)) throw new Error('Invalid platform history');
    return changes;
  }

  async function releases(env: Environment) {
    const releases = await read<PlatformRelease[]>(url('releases', env));
    if (!Array.isArray(releases)) throw new Error('Invalid platform releases');
    return releases;
  }

  async function flag(env: Environment, name: FeatureFlag) {
    const snapshot = await config(env);
    const value = snapshot.values?.[name];
    if (typeof value !== 'boolean') throw new Error('Invalid feature flag value');
    return { version: snapshot.version, value };
  }

  async function apply(env: Environment, { action, params }: PlatformCommand) {
    const response = await transport(url(endpoints[action], env), {
      method: 'POST',
      headers: { 'content-type': 'application/json', actor: 'jaga' },
      body: JSON.stringify(params),
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    await response.body?.cancel().catch(() => {});
    if (!response.ok) throw new Error('Platform repair failed');
  }

  return {
    apply,
    reads: (env: Environment) => ({
      configVersion: async () => (await config(env)).version,
      configHistory: () => configHistory(env),
      releases: () => releases(env),
      status: () => read<PlatformStatus>(url('status', env)),
      resources: () => read<PlatformResources>(url('resources', env)),
      dependencies: () => read<PlatformDependencies>(url('dependencies', env)),
      flag: (name: FeatureFlag) => flag(env, name),
    }),
  };
}

export type PlatformReads = ReturnType<ReturnType<typeof guardedPlatform>['reads']>;
