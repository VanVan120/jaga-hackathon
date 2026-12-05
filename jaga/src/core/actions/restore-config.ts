import type { ConfigRestoreRequest, PlatformChange } from '../../../../shared/src/contracts.ts';
import { verifyJourneys } from './verification.ts';

export function isConfigVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function precheck(params: unknown, current: number, changes: PlatformChange[], previous?: number): ConfigRestoreRequest | undefined {
  if (!params || typeof params !== 'object' || Object.keys(params).length !== 1
    || !('version' in params) || !isConfigVersion(params.version) || params.version === current) return;
  const version = params.version;
  const recorded = changes.some(({ type, detail }) =>
    type === 'config' && (detail?.version === version || detail?.previous_version === version));
  if (recorded || version === previous) return { version };
}

export const restoreConfig = {
  name: 'restore_config',
  risk: 'reversible',
  cap: 'ask',
  precheck,
  verify: verifyJourneys,
  execute: (write: (params: ConfigRestoreRequest) => Promise<void>, params: ConfigRestoreRequest) => write(params),
  undo: (write: (params: ConfigRestoreRequest) => Promise<void>, previous: number) => write({ version: previous }),
} as const;
