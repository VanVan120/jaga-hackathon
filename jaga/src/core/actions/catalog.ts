import {
  DISK_FULL_PCT, FEATURE_FLAGS, type ActionName, type PlatformChange, type TrustLevel,
} from '../../../../shared/src/contracts.ts';
import type { PlatformCommand, PlatformReads } from '../guard/platform.ts';
import { configRestoreParams, isPositiveInteger, preservesConfigSecrets, UnsafeConfigHistory } from './restore-config.ts';

export const ACTION_POLICY = {
  rollback_release: { risk: 'reversible', cap: 'auto' },
  restore_config: { risk: 'reversible', cap: 'auto' },
  restart_service: { risk: 'temporary_interruption', cap: 'auto' },
  free_disk_space: { risk: 'temporary_files_only', cap: 'auto' },
  set_flag: { risk: 'reversible', cap: 'auto' },
  escalate_to_human: { risk: 'no_shop_change', cap: 'ask' },
} satisfies Record<ActionName, { risk: string; cap: TrustLevel }>;

export type SelectConfig = (current: number, changes: PlatformChange[]) => number | undefined;

export interface PreparedRepair {
  command: PlatformCommand;
  ready: () => Promise<boolean>;
  restoresDatabasePath?: boolean;
  reversal?: {
    command: PlatformCommand;
    needed: () => Promise<boolean>;
  };
}

function fields(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  if (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) {
    return value as Record<string, unknown>;
  }
}

export function noParams(value: unknown) {
  const params = fields(value);
  return params !== undefined && Reflect.ownKeys(params).length === 0;
}

function reversible<T extends number | boolean>(
  command: PlatformCommand,
  inverse: PlatformCommand,
  before: T,
  after: T,
  current: () => Promise<T>,
  ready: () => Promise<boolean> = async () => await current() === before,
): PreparedRepair {
  return {
    command,
    ready,
    reversal: {
      command: inverse,
      needed: async () => {
        const value = await current();
        if (value === before) return false;
        if (value === after) return true;
        throw new Error('Shop state changed since the repair');
      },
    },
  };
}

async function restoreConfig(params: unknown, platform: PlatformReads, select?: SelectConfig) {
  const changes = await platform.configHistory();
  const before = await platform.configVersion();
  const selected = select?.(before, changes);
  const target = configRestoreParams(select ? { version: selected } : params, before);
  if (!target) return;
  if (!preservesConfigSecrets(before, target.version, changes)) throw new UnsafeConfigHistory();
  const restoresDatabasePath = !select && changes.some(({ type, detail }) =>
    type === 'config' && detail?.key === 'DB_PATH'
    && detail.version === before && detail.previous_version === target.version);

  async function stillSafe(current: number, next: number) {
    const history = await platform.configHistory();
    return preservesConfigSecrets(current, next, history) && await platform.configVersion() === current;
  }

  return {
    command: { action: 'restore_config', params: target },
    restoresDatabasePath,
    ready: () => stillSafe(before, target.version),
    reversal: {
      command: { action: 'restore_config', params: { version: before } },
      needed: async () => {
        if (await platform.configVersion() === before) return false;
        if (!await stillSafe(target.version, before)) throw new UnsafeConfigHistory();
        return true;
      },
    },
  } satisfies PreparedRepair;
}

async function rollbackRelease(params: unknown, platform: PlatformReads) {
  const body = fields(params);
  if (!body || Object.keys(body).length !== 1 || !isPositiveInteger(body.to_release)) return;
  const to_release = body.to_release;
  const releases = await platform.releases();
  const current = releases.filter(({ current }) => current === true);
  const before = current.length === 1 ? current[0].n : undefined;
  if (!isPositiveInteger(before) || to_release >= before || !releases.some(({ n }) => n === to_release)) return;

  return reversible(
    { action: 'rollback_release', params: { to_release } },
    { action: 'rollback_release', params: { to_release: before } },
    before, to_release, async () => (await platform.status()).release,
    async () => {
      const current = await platform.releases();
      return current.some(({ n }) => n === to_release)
        && current.filter((release) => release.current === true).length === 1
        && current.some(({ n, current }) => current === true && n === before);
    },
  );
}

async function setFlag(params: unknown, platform: PlatformReads) {
  const body = fields(params);
  if (!body || Object.keys(body).length !== 2 || typeof body.value !== 'boolean') return;
  const flag = FEATURE_FLAGS.find((flag) => body.flag === flag);
  if (!flag) return;
  const value = body.value;

  const dependenciesAllow = async () => {
    const dependencies = await platform.dependencies();
    return dependencies.database?.status === 'up'
      && dependencies.payment_provider?.status === (value ? 'down' : 'up');
  };
  const [before, allowed] = await Promise.all([platform.flag(flag), dependenciesAllow()]);
  if (before.value === value || !allowed) return;

  return reversible(
    { action: 'set_flag', params: { flag, value } },
    { action: 'set_flag', params: { flag, value: before.value } },
    before.value, value, async () => (await platform.flag(flag)).value,
    async () => {
      const [latest, allowed] = await Promise.all([platform.flag(flag), dependenciesAllow()]);
      return latest.version === before.version && latest.value === before.value && allowed;
    },
  );
}

export async function prepareRepair(
  action: PlatformCommand['action'], params: unknown, platform: PlatformReads, select?: SelectConfig,
): Promise<PreparedRepair | undefined> {
  switch (action) {
    case 'restore_config': return restoreConfig(params, platform, select);
    case 'rollback_release': return rollbackRelease(params, platform);
    case 'set_flag': return setFlag(params, platform);
    case 'restart_service': {
      if (!noParams(params)) return;
      const before = await platform.status();
      if (before.healthy !== false || !isPositiveInteger(before.release)) return;
      return {
        command: { action, params: {} },
        ready: async () => {
          const latest = await platform.status();
          return latest.healthy === false && latest.release === before.release && latest.restarts === before.restarts;
        },
        // A restart uses the same release, configuration, and data.
      };
    }
    case 'free_disk_space': {
      if (!noParams(params)) return;
      const ready = async () => {
        const { disk_used_pct } = await platform.resources();
        return Number.isFinite(disk_used_pct) && disk_used_pct >= DISK_FULL_PCT;
      };
      if (!await ready()) return;
      // World clears only temporary files and rotated logs through this operation.
      return { command: { action, params: {} }, ready };
    }
  }
}
