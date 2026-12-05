import { realpath } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import {
  DEFAULT_QUOTA_MB, FEATURE_FLAGS, HOST, SECRET_MASK, SHOP_SETTINGS,
  type ConfigValue, type PlatformConfig,
} from '../../../shared/src/contracts.ts';
import { fileInfo, inside, isSecretKey, megabyte, ownFile, PlatformError, redactText } from './files.ts';

const flagsAndSettings = new Set<string>([...SHOP_SETTINGS, ...FEATURE_FLAGS]);

export function ordersDatabasePath(data: string): string {
  return join(data, 'orders.sqlite');
}

export function initialConfig(data: string, paymentPort: number, secret: string | undefined): PlatformConfig {
  return {
    version: 1,
    values: {
      PAYMENT_URL: `http://${HOST}:${paymentPort}`,
      DB_PATH: ordersDatabasePath(data),
      DATA_DIR: data,
      QUOTA_MB: DEFAULT_QUOTA_MB,
      LOG_LEVEL: 'info',
      PAYMENT_SECRET: secret ?? null,
      pay_at_pickup: false,
    },
  };
}

export function maskedConfig(config: PlatformConfig, secrets: readonly string[]): PlatformConfig {
  const values = Object.fromEntries(Object.entries(config.values)
    .map(([key, value]) => [key, isSecretKey(key) ? SECRET_MASK : typeof value === 'string' ? redactText(value, secrets) : value]));
  return { version: config.version, values };
}

export function configEnv(config: PlatformConfig): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(config.values)
    .map(([key, value]) => [key, value === null ? undefined : String(value)]));
}

export function stagingSetting(
  key: string, value: unknown, runtime: string, livePaymentUrl: string, stagingPaymentUrl: string,
): unknown {
  if (typeof value !== 'string') return value;
  if (key === 'PAYMENT_URL') {
    const url = URL.parse(value);
    if (url?.origin === livePaymentUrl) {
      url.host = new URL(stagingPaymentUrl).host;
      return url.href;
    }
  }
  if (key === 'DB_PATH' || key === 'DATA_DIR') {
    const liveData = join(runtime, 'prod', 'data');
    if (inside(liveData, value)) {
      return join(runtime, 'staging', 'data', relative(liveData, value));
    }
  }
  return value;
}

export async function validateDataPath(data: string, target: string): Promise<void> {
  if (!inside(data, target) || relative(data, target) === '') {
    throw new PlatformError(400, 'Database paths must stay inside the shop data folder.');
  }
  await Promise.all(['', '-journal', '-wal', '-shm'].map((suffix) => ownFile(target + suffix)));
  let existing = target;
  while (inside(data, existing) && !await fileInfo(existing)) existing = dirname(existing);
  if (!inside(data, existing) || relative(existing, await realpath(existing)) !== '') {
    throw new PlatformError(400, 'Database paths must stay inside the shop data folder.');
  }
}

export async function validatedSetting(data: string, mockUrl: string, key: string, value: unknown): Promise<ConfigValue> {
  if (!flagsAndSettings.has(key)) throw new PlatformError(400, 'Unknown shop setting.');
  switch (key) {
    case 'PAYMENT_URL': {
      const url = typeof value === 'string' ? URL.parse(value) : null;
      if (!url || url.origin !== mockUrl
        || url.username || url.password || url.search || url.hash) {
        throw new PlatformError(400, 'Payment URLs must address the local payment mock.');
      }
      return url.href.replace(/\/$/, '');
    }
    case 'DB_PATH': {
      if (typeof value !== 'string' || !value.trim() || /[<>|?*\u0000-\u001F]/.test(value)) break;
      const path = resolve(data, value);
      if (relative(data, path).includes(':')) break;
      await validateDataPath(data, path);
      return path;
    }
    case 'DATA_DIR':
      if (typeof value === 'string' && resolve(data, value) === data) return data;
      break;
    case 'QUOTA_MB':
      if (typeof value === 'number' && Number.isFinite(value) && value > 0
        && value * megabyte <= Number.MAX_SAFE_INTEGER) return value;
      break;
    case 'LOG_LEVEL':
      if (typeof value === 'string' && ['debug', 'info', 'warn', 'error', 'silent'].includes(value)) return value;
      break;
    case 'PAYMENT_SECRET':
      if (value === null || typeof value === 'string') return value;
      break;
    case 'pay_at_pickup':
      if (typeof value === 'boolean') return value;
      break;
  }
  throw new PlatformError(400, 'Invalid value for the shop setting.');
}
