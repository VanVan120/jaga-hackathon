export const HOST = '127.0.0.1';
export const ENVIRONMENTS = ['prod', 'staging'] as const;
export type Environment = typeof ENVIRONMENTS[number];

export const PORTS = {
  shop: { prod: 4000, staging: 4100 },
  payment: { prod: 4200, staging: 4210 },
  jaga: 4300,
  world: 4500,
  dashboard: 5173,
} as const;

export const SHOP_PATHS = {
  health: '/healthz',
  menu: '/api/menu',
  cart: '/api/cart',
  checkout: '/api/checkout',
  orders: '/api/orders',
  page: '/',
} as const;

export const SHOP_SETTINGS = [
  'PAYMENT_URL',
  'DB_PATH',
  'DATA_DIR',
  'QUOTA_MB',
  'LOG_LEVEL',
  'PAYMENT_SECRET',
] as const;
export const DEFAULT_QUOTA_MB = 20;
export const FEATURE_FLAGS = ['pay_at_pickup'] as const;
export const PAYMENT_METHODS = ['card', 'pay_at_pickup'] as const;
export const NO_SPACE_LEFT = 'no space left';
export type FeatureFlag = typeof FEATURE_FLAGS[number];
export type PaymentMethod = typeof PAYMENT_METHODS[number];

export interface ShopHealth {
  release: number;
  uptime_s: number;
}

export interface MenuItem {
  id: string;
  name: string;
  price: number;
}

export interface CartRequest {
  item_id: string;
  qty: number;
}

export interface CartResponse {
  cart_id: string;
}

export interface CheckoutRequest extends CartResponse {
  customer: string | Record<string, unknown>;
  promo_code?: string;
}

export interface CheckoutResponse {
  order_id: string;
  payment: PaymentMethod;
}

export interface ShopLog {
  t: string;
  level: string;
  msg: string;
  route: string;
  status: number;
  err?: string;
  stack?: string;
}

export const SHOP_LOG_PATH = ['logs', 'app.log'] as const;

export const PLATFORM_PATHS = {
  status: '/platform/:env/status',
  releases: '/platform/:env/releases',
  release_diff: '/platform/:env/release-diff',
  changes: '/platform/:env/changes',
  config: '/platform/:env/config',
  logs: '/platform/:env/logs',
  resources: '/platform/:env/resources',
  dependencies: '/platform/:env/dependencies',
  deploy: '/platform/:env/deploy',
  rollback: '/platform/:env/rollback',
  config_restore: '/platform/:env/config/restore',
  restart: '/platform/:env/restart',
  free_disk: '/platform/:env/free-disk',
  flags: '/platform/:env/flags',
  drill_fill_disk: '/platform/:env/drill/fill-disk',
  drill_dependency: '/platform/:env/drill/dependency',
  drill_reset: '/platform/:env/drill/reset',
  reset: '/platform/reset',
} as const;

export function platformPath(endpoint: keyof typeof PLATFORM_PATHS, env: Environment): string {
  return PLATFORM_PATHS[endpoint].replace(':env', env);
}

export const CHANGE_TYPES = ['release', 'config', 'flag', 'restart'] as const;
export const CHANGE_ACTORS = ['jaga', 'developer', 'drill', 'unknown'] as const;
export const CHANGE_LOOKBACK_MINUTES = 30;
export const DEPENDENCY_NAMES = ['payment_provider', 'database'] as const;
export const DEPENDENCY_STATUSES = ['up', 'down'] as const;
export type ChangeType = typeof CHANGE_TYPES[number];
export type ChangeActor = typeof CHANGE_ACTORS[number];
export type DependencyName = typeof DEPENDENCY_NAMES[number];
export type DependencyStatus = typeof DEPENDENCY_STATUSES[number];
export type ConfigValue = string | number | boolean | null;

export interface PlatformStatus {
  release: number;
  pid: number;
  uptime_s: number;
  restarts: number;
  healthy: boolean;
}

export interface PlatformRelease {
  n: number;
  created_at: string;
  summary: string;
  files_changed: string[];
  current: boolean;
}

export interface PlatformReleaseDiffQuery {
  from: number;
  to: number;
}

export interface PlatformChangesQuery {
  minutes: number;
}

export interface PlatformChange {
  t: string;
  type: ChangeType;
  actor: ChangeActor;
  detail: Record<string, unknown>;
}

export interface PlatformConfig {
  version: number;
  values: Record<string, ConfigValue>;
}

export interface PlatformLogsQuery {
  since?: string;
  limit?: number;
}

export interface PlatformResources {
  disk_used_pct: number;
  disk_used_mb: number;
  quota_mb: number;
  memory_mb: number;
  uptime_s: number;
  restarts_last_hour: number;
}

export type PlatformDependencies = Record<DependencyName, {
  status: DependencyStatus;
  p95_ms: number;
}>;

export interface DeployRequest {
  source: string;
  summary: string;
}

export interface RollbackRequest {
  to_release: number;
}

export interface ConfigRequest {
  key: string;
  value: ConfigValue;
}

export interface ConfigRestoreRequest {
  version: number;
}

export interface FreeDiskResponse {
  freed_mb: number;
}

export interface FlagRequest {
  flag: FeatureFlag;
  value: boolean;
}

export interface DrillDependencyRequest {
  name: 'payment_provider';
  up: boolean;
}

export const BREAK_PATHS = {
  bad_release: '/chaos/bad-release',
  bad_config: '/chaos/bad-config',
  disk_full: '/chaos/disk-full',
  provider_down: '/chaos/provider-down',
  provider_up: '/chaos/provider-up',
} as const;

export const JAGA_PATHS = {
  state: '/api/state',
  stream: '/api/stream',
  incident: '/api/incidents/:id',
  approval: '/api/approvals/:id',
  undo: '/api/undo/:incident_id',
  drills: '/api/drills',
  settings: '/api/settings',
  reset: '/api/reset',
} as const;

export const OPS_DIR_VARIABLE = 'JAGA_OPS_DIR';
export const DEFAULT_OPS_DIR = ['..', 'jaga-ops'] as const;
export const AUDIT_TAIL_LIMIT = 50;
export const APPROVAL_DECISIONS = ['approve', 'deny'] as const;
export const OWNER_LANGUAGES = ['en', 'ms', 'zh'] as const;
export type ApprovalDecision = typeof APPROVAL_DECISIONS[number];
export type OwnerLanguage = typeof OWNER_LANGUAGES[number];
export type OwnerTranslations = Record<OwnerLanguage, string>;

export interface ApprovalRequest {
  decision: ApprovalDecision;
}

export interface DrillRequest {
  runbook_id: string;
}

export interface Settings {
  language: OwnerLanguage;
  background_workers: boolean;
}

export const EVENT_TYPES = [
  'journey.sample',
  'incident.opened',
  'incident.step',
  'investigator.progress',
  'approval.requested',
  'approval.decided',
  'action.started',
  'action.finished',
  'verify.passed',
  'verify.failed',
  'incident.resolved',
  'incident.escalated',
  'runbook.created',
  'drill.started',
  'drill.finished',
  'ladder.changed',
  'owner.message',
  'report.ready',
  'state.reset',
] as const;

export type EventType = typeof EVENT_TYPES[number];
export interface LiveEvent<T extends EventType = EventType> {
  type: T;
  t: string;
  payload: Record<string, unknown>;
}

export const JOURNEY_NAMES = ['menu', 'cart', 'checkout'] as const;
export type JourneyName = typeof JOURNEY_NAMES[number];

export const INCIDENT_STATUSES = [
  'open',
  'investigating',
  'awaiting_approval',
  'acting',
  'verifying',
  'resolved',
  'escalated',
] as const;
export const INCIDENT_PATHS = ['fast', 'slow'] as const;
export type IncidentStatus = typeof INCIDENT_STATUSES[number];
export type IncidentPath = typeof INCIDENT_PATHS[number];

export const CHANGE_CORRELATIONS = ['release', 'config', 'none'] as const;
export const SIGNATURE_CHANGE_MINUTES = 10;
export const DISK_FULL_PCT = 95;
export const DISK_FULL_FLAG = 'disk_full';

export interface Signature {
  change_correlation: typeof CHANGE_CORRELATIONS[number];
  resource_flags: string[];
  dependency_down: DependencyName[];
}

export interface Incident {
  id: string;
  env: Environment;
  opened_at: string;
  status: IncidentStatus;
  signature: Signature | null;
  path: IncidentPath | null;
  runbook_id: string | null;
  steps: Record<string, unknown>[];
  attempts: number;
  time_to_repair_s: number | null;
  affected_orders: number;
  human_needed: boolean;
}

export const TIMINGS = {
  prod: { journey_interval_ms: 2000, failures_to_open: 3, verify_hold_ms: 15000, verify_timeout_ms: 45000 },
  staging: { journey_interval_ms: 1000, failures_to_open: 2, verify_hold_ms: 5000, verify_timeout_ms: 20000 },
} as const;

export const EVIDENCE_DIR = 'evidence';
export const EVIDENCE_FILES = [
  'README.md',
  'journeys.json',
  'errors.txt',
  'changes.json',
  'release_diff.patch',
  'config_diff.txt',
  'resources.json',
  'dependencies.json',
  'actions.json',
  'runbooks_index.md',
] as const;

export const SECRET_KEY_PARTS = ['SECRET', 'KEY', 'TOKEN', 'PASSWORD'] as const;
export const SECRET_MASK = '***';
export const LIKELIHOODS = ['high', 'medium', 'low'] as const;
export const ACTION_NAMES = [
  'rollback_release',
  'restore_config',
  'restart_service',
  'free_disk_space',
  'set_flag',
  'escalate_to_human',
] as const;

export type ActionName = typeof ACTION_NAMES[number];
export type ActionParams = {
  rollback_release: RollbackRequest;
  restore_config: ConfigRestoreRequest;
  restart_service: Record<string, never>;
  free_disk_space: Record<string, never>;
  set_flag: FlagRequest;
  escalate_to_human: Record<string, never>;
};

interface InvestigatorDetails {
  summary: string;
  causes: {
    cause: string;
    likelihood: typeof LIKELIHOODS[number];
    evidence: string[];
  }[];
  confidence: number;
  why_reversible: string;
  owner_message: OwnerTranslations;
  need_more_evidence: string[];
  runbook_title: string;
  runbook_when: string;
}

export type InvestigatorAnswer = {
  [Name in ActionName]: InvestigatorDetails & {
    recommended_action: Name;
    action_params: ActionParams[Name];
  };
}[ActionName];

export const TRUST_LEVELS = ['shadow', 'ask', 'auto'] as const;
export type TrustLevel = typeof TRUST_LEVELS[number];

export interface Runbook {
  id: string;
  title: string;
  when: string;
  signature: Signature;
  confirm: string[];
  action: ActionName;
  action_params_rule: Record<string, unknown>;
  recreate: Record<string, unknown>;
  owner_message: OwnerTranslations;
  level: TrustLevel;
  cap: TrustLevel;
  successes_in_a_row: number;
  real_successes: number;
  drills_passed: number;
}

export interface JagaState {
  journeys: Record<JourneyName, unknown[]>;
  incidents: Incident[];
  runbooks: Runbook[];
  metrics: Record<string, number>;
  owner_messages: Record<string, unknown>[];
  audit: Record<string, unknown>[];
}

export const MAX_ACTION_ATTEMPTS = 2;
export const MAX_INVESTIGATOR_RUNS = 2;
export const INVESTIGATOR_TIMEOUT_MS = 60_000;
export const INVESTIGATOR_MODEL = 'gpt-6.2-sol';

export function investigatorArgs(opsDir: string, schemaFile: string, answerFile: string, prompt: string): string[] {
  return [
    'exec', '-s', 'read-only', '--skip-git-repo-check', '--ignore-user-config',
    '-C', opsDir, '-m', INVESTIGATOR_MODEL, '-c', 'model_reasoning_effort="low"',
    '--output-schema', schemaFile, '-o', answerFile, '--json', '--ephemeral', prompt,
  ];
}
