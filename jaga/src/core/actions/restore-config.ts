import {
  FEATURE_FLAGS, SECRET_KEY_PARTS, SHOP_SETTINGS,
  type ConfigRestoreRequest, type PlatformChange,
} from '../../../../shared/src/contracts.ts';

export const configHistoryRefusal = 'The settings history cannot confirm that this restore preserves secrets.';

export class UnsafeConfigHistory extends Error {
  constructor() {
    super(configHistoryRefusal);
  }
}

const features = new Set<string>(FEATURE_FLAGS);
const settings = new Set<string>([...SHOP_SETTINGS, ...FEATURE_FLAGS]);

export function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function configRestoreParams(params: unknown, current: number): ConfigRestoreRequest | undefined {
  if (!params || typeof params !== 'object' || Object.keys(params).length !== 1
    || !Object.hasOwn(params, 'version') || !('version' in params)
    || !isPositiveInteger(params.version) || params.version === current) return;
  return { version: params.version };
}

interface ConfigOrigin {
  previous: number;
  key: string;
  type: 'config' | 'flag';
}

export function preservesConfigSecrets(current: number, target: number, changes: PlatformChange[]): boolean {
  const origins = new Map<number, ConfigOrigin | null>();
  for (const change of changes) {
    if (change?.type !== 'config' && change?.type !== 'flag') continue;
    const { key, version, previous_version: previous } = change.detail ?? {};
    // Restores name versions but do not create them or prove how their settings differ.
    if (!isPositiveInteger(version) || typeof key !== 'string') continue;
    const origin = origins.get(version);
    if (!isPositiveInteger(previous) || previous >= version || origin === null
      || (origin && (origin.previous !== previous || origin.key !== key || origin.type !== change.type))) {
      origins.set(version, null);
    } else {
      origins.set(version, { previous, key, type: change.type });
    }
  }

  function ancestors(start: number) {
    const versions = new Set<number>();
    let version = start;
    while (true) {
      const origin = origins.get(version);
      if (origin === null) break;
      versions.add(version);
      if (!origin) break;
      const known = origin.type === 'flag' ? features.has(origin.key) : settings.has(origin.key);
      if (!known || SECRET_KEY_PARTS.some((part) => origin.key.toUpperCase().includes(part))) break;
      version = origin.previous;
    }
    return versions;
  }

  // Versions that descend from the same snapshot through only known non-secret
  // edits inherit identical secrets. Masked values cannot establish equality.
  const currentAncestors = ancestors(current);
  return [...ancestors(target)].some((version) => currentAncestors.has(version));
}
