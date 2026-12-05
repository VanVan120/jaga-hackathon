import { appendFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_QUOTA_MB, HOST, NO_SPACE_LEFT, PORTS, SHOP_LOG_PATH } from '../../shared/src/contracts.ts';
import type { Environment, ShopLog } from '../../shared/src/contracts.ts';

const runtimeDirectory = fileURLToPath(new URL('../../runtime/', import.meta.url));
const logLevels = ['debug', 'info', 'warn', 'error', 'silent'];
const bytesPerMegabyte = 1024 * 1024;

export class ShopError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function shopSettings(env: Environment, settings: NodeJS.ProcessEnv) {
  const dataDirectory = resolve(settings.DATA_DIR ?? join(runtimeDirectory, env, 'data'));
  const environmentDirectory = dirname(dataDirectory);
  const quotaMb = Number(settings.QUOTA_MB ?? DEFAULT_QUOTA_MB);
  const level = settings.LOG_LEVEL?.toLowerCase() ?? 'info';

  return {
    dataDirectory,
    tmpDirectory: join(environmentDirectory, 'tmp'),
    logFile: join(environmentDirectory, ...SHOP_LOG_PATH),
    logLevel: logLevels.includes(level) ? level : 'info',
    dbPath: settings.DB_PATH ?? join(dataDirectory, 'orders.sqlite'),
    quotaBytes: (Number.isFinite(quotaMb) && quotaMb > 0 ? quotaMb : DEFAULT_QUOTA_MB) * bytesPerMegabyte,
    paymentUrl: settings.PAYMENT_URL ?? `http://${HOST}:${PORTS.payment[env]}`,
    paymentSecret: settings.PAYMENT_SECRET,
    payAtPickup: settings.pay_at_pickup === 'true' || settings.pay_at_pickup === '1',
  };
}

export type ShopSettings = ReturnType<typeof shopSettings>;

function directoryBytes(directory: string): number {
  try {
    return readdirSync(directory, { withFileTypes: true }).reduce((total, entry) => {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) return total + directoryBytes(path);
      return total + (entry.isFile() ? statSync(path).size : 0);
    }, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    throw error;
  }
}

export function checkQuota(settings: ShopSettings): void {
  if (directoryBytes(settings.dataDirectory) + directoryBytes(settings.tmpDirectory) >= settings.quotaBytes) {
    throw new ShopError(507, NO_SPACE_LEFT);
  }
}

export function logRequest(settings: ShopSettings, route: string, status: number, error?: Error): void {
  const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
  if (logLevels.indexOf(level) < logLevels.indexOf(settings.logLevel)) return;
  const entry: ShopLog = {
    t: new Date().toISOString(),
    level,
    msg: error?.message ?? (status < 400 ? 'Request succeeded' : 'Request rejected'),
    route,
    status,
    err: error?.message,
    stack: error?.stack,
  };
  try {
    mkdirSync(dirname(settings.logFile), { recursive: true });
    appendFileSync(settings.logFile, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch {
    console.error('Could not write the shop log.');
  }
}
