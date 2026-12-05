import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DISK_FULL_FLAG, HOST, PORTS, SECRET_MASK, platformPath,
  type ConfigRequest, type DeployRequest, type DrillDependencyRequest, type Runbook,
} from '../../../../shared/src/contracts.ts';
import { positiveInteger } from '../matcher/actions.ts';
import { configRecipeKey } from '../runbooks/config-diff.ts';

const defaultRuntime = fileURLToPath(new URL('../../../../runtime', import.meta.url));

type StagingWrites = {
  deploy: DeployRequest;
  config: ConfigRequest;
  drill_dependency: DrillDependencyRequest;
  drill_fill_disk: Record<string, never>;
  drill_reset: Record<string, never>;
};

function configChange(settings: unknown): ConfigRequest {
  const key = configRecipeKey(settings);
  if (!key) throw new Error('The recipe does not identify a public shop setting.');
  const value = (settings as Record<string, unknown>)[key];
  if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
    || (typeof value === 'string' && !value.includes(SECRET_MASK))) return { key, value };
  throw new Error('The recipe has no usable setting value.');
}

export function stagingPlatform(transport: typeof fetch, runtimeDirectory = defaultRuntime) {
  async function apply<Endpoint extends keyof StagingWrites>(endpoint: Endpoint, body: StagingWrites[Endpoint], signal: AbortSignal) {
    const address = new URL(platformPath(endpoint, 'staging'), `http://${HOST}:${PORTS.world}`);
    const response = await transport(address, {
      method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', actor: 'drill' },
      body: JSON.stringify(body), signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    });
    await response.body?.cancel().catch(() => {});
    if (!response.ok) throw new Error('Staging rejected the drill operation.');
  }

  async function recreate(recipe: Runbook['recreate'], signal: AbortSignal) {
    const { release, config, [DISK_FULL_FLAG]: diskFull, payment_provider: payment } = recipe;
    if (release !== undefined && !positiveInteger(release)) throw new Error('The recipe has no valid release.');
    const setting = config === undefined ? undefined : configChange(config);
    if (diskFull !== undefined && diskFull !== true) throw new Error('The disk recipe is invalid.');
    if (payment !== undefined && (!payment || typeof payment !== 'object' || !('name' in payment)
      || payment.name !== 'payment_provider' || !('up' in payment) || payment.up !== false)) {
      throw new Error('The payment recipe is invalid.');
    }
    if (!release && !setting && !diskFull && !payment) throw new Error('The runbook has no staging recipe.');

    if (positiveInteger(release)) {
      // The platform copies the numbered snapshot into staging and restarts staging only.
      await apply('deploy', { source: join(runtimeDirectory, 'prod', 'releases', String(release)), summary: 'Replay a shop release' }, signal);
    }
    if (setting) await apply('config', setting, signal);
    if (diskFull === true) await apply('drill_fill_disk', {}, signal);
    if (payment) await apply('drill_dependency', { name: 'payment_provider', up: false }, signal);
  }

  return { recreate, reset: (signal: AbortSignal) => apply('drill_reset', {}, signal) };
}
