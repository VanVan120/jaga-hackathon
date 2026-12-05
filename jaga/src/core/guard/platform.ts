import {
  CHANGE_LOOKBACK_MINUTES, HOST, PORTS, platformPath,
  type ConfigRestoreRequest, type Environment, type PlatformChange, type PlatformConfig,
} from '../../../../shared/src/contracts.ts';

export function guardedPlatform(transport: typeof fetch) {
  function url(endpoint: 'config' | 'changes' | 'config_restore', env: Environment) {
    return new URL(`http://${HOST}:${PORTS.world}${platformPath(endpoint, env)}`);
  }

  async function read(address: URL) {
    const response = await transport(address, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(2_500) });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new Error('Platform read failed');
    }
    return response.json();
  }

  async function configVersion(env: Environment) {
    const config = await read(url('config', env)) as PlatformConfig;
    if (!Number.isSafeInteger(config?.version) || config.version < 1) throw new Error('Invalid config version');
    return config.version;
  }

  async function configHistory(env: Environment) {
    const address = url('changes', env);
    address.searchParams.set('minutes', String(CHANGE_LOOKBACK_MINUTES));
    const changes = await read(address) as PlatformChange[];
    if (!Array.isArray(changes)) throw new Error('Invalid platform history');
    return changes;
  }

  async function restore(env: Environment, params: ConfigRestoreRequest) {
    const response = await transport(url('config_restore', env), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(params),
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    await response.body?.cancel().catch(() => {});
    if (!response.ok) throw new Error('Platform restore failed');
  }

  return { configHistory, configVersion, restore };
}
