import {
  SECRET_KEY_PARTS, SECRET_MASK, SHOP_SETTINGS, type ConfigRequest, type ConfigValue, type PlatformChange,
  type PlatformConfig,
} from '../../../../shared/src/contracts.ts';
import { readEvidenceFile } from './files.ts';

function publicSetting(key: unknown): key is string {
  return typeof key === 'string' && SHOP_SETTINGS.some((name) => name === key)
    && !SECRET_KEY_PARTS.some((part) => key.toUpperCase().includes(part));
}

export function configRecipeKey(config: unknown): string | undefined {
  if (!config || typeof config !== 'object') return;
  const keys = Object.keys(config);
  if (keys.length === 1 && publicSetting(keys[0])) return keys[0];
}

function publicValue(value: unknown): value is ConfigValue {
  return value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
    || (typeof value === 'string' && !value.includes(SECRET_MASK));
}

export function readConfigChange(directory: string, change: PlatformChange | undefined): ConfigRequest | undefined {
  if (change?.type !== 'config') return;
  const { key, value, version, previous_version, previous_value } = change.detail;
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1 || !publicValue(value)) return;
  if (publicSetting(key)) return { key, value };
  if (key !== SECRET_MASK) return;

  try {
    const diff = readEvidenceFile(directory, 'config_diff.txt');
    const sections = /^Recorded config changes\r?\n([\s\S]+?)\r?\nCurrent masked config\r?\n([\s\S]+)$/.exec(diff);
    if (!sections) return;
    const changes = JSON.parse(sections[1]) as PlatformChange[];
    const snapshot = JSON.parse(sections[2]) as PlatformConfig;
    if (snapshot?.version !== version || !snapshot.values || typeof snapshot.values !== 'object'
      || Array.isArray(snapshot.values) || !Array.isArray(changes)) return;

    const matching = changes.filter((entry) => entry?.type === 'config' && entry.t === change.t
      && entry.actor === change.actor && entry.detail?.version === version && entry.detail.previous_version === previous_version);
    if (matching.length !== 1) return;
    const detail = matching[0].detail;
    if (!Object.is(detail.value, value) || !Object.is(detail.previous_value, previous_value)) return;

    if (publicSetting(detail.key) && Object.hasOwn(snapshot.values, detail.key) && Object.is(snapshot.values[detail.key], value)) {
      return { key: detail.key, value };
    }
    if (detail.key !== SECRET_MASK) return;

    // A masked change row can be linked only to a unique value in its exact post-change config version.
    const candidates = Object.keys(snapshot.values).filter((name) => Object.is(snapshot.values[name], value));
    if (candidates.length === 1 && publicSetting(candidates[0])) return { key: candidates[0], value };
  } catch {
    // An absent or unreadable diff leaves the setting unconfirmed.
  }
}
