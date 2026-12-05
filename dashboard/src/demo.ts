import { BREAK_PATHS } from '../../shared/src/contracts.ts';

export const DEMO_FAILURES = [
  { label: 'Bad release', path: BREAK_PATHS.bad_release },
  { label: 'Bad configuration', path: BREAK_PATHS.bad_config },
  { label: 'Disk full', path: BREAK_PATHS.disk_full },
  { label: 'Payment provider down', path: BREAK_PATHS.provider_down },
] as const;

export const PROVIDER_BACK = { label: 'Payment provider back', path: BREAK_PATHS.provider_up } as const;

export type DemoFailurePath = typeof DEMO_FAILURES[number]['path'] | typeof PROVIDER_BACK.path;
export type DashboardCommand = 'language' | 'decision' | 'break' | 'reset';
