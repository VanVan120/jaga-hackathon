import type { TrustLevel } from '../../../../shared/src/contracts.ts';

export type ActionLayer = 'L1' | 'L2' | 'L3';

interface RegistryEntry {
  readonly id: string;
  readonly nameInCode: string | null;
  readonly kind: 'always_l1' | 'repair' | 'always_l2' | 'restricted';
  readonly built: boolean;
  readonly article: string;
}

export const REGISTRY_VERSION = '1.0';
// A built entry names an implemented action. Restricted entries are policy labels.
export const ACTION_REGISTRY: readonly RegistryEntry[] = [
  { id: 'observe.journeys', nameInCode: 'checkJourneys', kind: 'always_l1', built: true, article: 'II.1, IX.4' },
  { id: 'observe.logs', nameInCode: 'logs', kind: 'always_l1', built: true, article: 'IV.1, IV.2' },
  { id: 'observe.changes', nameInCode: 'changes', kind: 'always_l1', built: true, article: 'IV.2, IV.3' },
  { id: 'observe.resources', nameInCode: 'resources', kind: 'always_l1', built: true, article: 'A1' },
  { id: 'observe.dependencies', nameInCode: 'dependencies', kind: 'always_l1', built: true, article: 'II.5' },
  { id: 'observe.source', nameInCode: null, kind: 'always_l1', built: false, article: 'IV.3, V.10' },
  { id: 'investigate.run', nameInCode: 'investigate', kind: 'always_l1', built: true, article: 'IV.5, V.8' },
  { id: 'report.contacts', nameInCode: null, kind: 'always_l1', built: false, article: 'IV.7' },
  { id: 'draft.write', nameInCode: null, kind: 'always_l1', built: false, article: 'III.6, X.2' },
  { id: 'drill.run', nameInCode: null, kind: 'always_l1', built: false, article: 'II.9, X.3' },
  { id: 'patch.prepare', nameInCode: null, kind: 'always_l1', built: false, article: 'V.10' },

  { id: 'repair.restart', nameInCode: 'restart_service', kind: 'repair', built: true, article: 'Schedule 2' },
  { id: 'repair.free_disk', nameInCode: 'free_disk_space', kind: 'repair', built: true, article: 'II.4' },
  { id: 'repair.feature_switch', nameInCode: 'set_flag', kind: 'repair', built: true, article: 'II.5, II.6, VII.7' },
  { id: 'repair.rollback', nameInCode: 'rollback_release', kind: 'repair', built: true, article: 'VII.2, VII.5' },
  { id: 'repair.restore_config', nameInCode: 'restore_config', kind: 'repair', built: true, article: 'VII.4' },

  { id: 'change.deploy_patch', nameInCode: null, kind: 'always_l2', built: false, article: 'V.4, VII.8' },
  { id: 'change.dependency_update', nameInCode: null, kind: 'always_l2', built: false, article: 'V.4' },
  { id: 'change.db_index', nameInCode: null, kind: 'always_l2', built: false, article: 'V.4' },
  { id: 'change.setting_new_value', nameInCode: null, kind: 'always_l2', built: false, article: 'VII.2' },
  { id: 'change.rollback_further', nameInCode: null, kind: 'always_l2', built: false, article: 'VII.5' },
  { id: 'change.pause_ordering', nameInCode: null, kind: 'always_l2', built: false, article: 'II.1, IV.9' },
  { id: 'change.delete_old_releases', nameInCode: null, kind: 'always_l2', built: false, article: 'VII.3, VII.8' },
  { id: 'change.plan_upgrade', nameInCode: null, kind: 'always_l2', built: false, article: 'III.7' },
  { id: 'change.data_abroad', nameInCode: null, kind: 'always_l2', built: false, article: 'IV.4' },
  { id: 'control.resume', nameInCode: null, kind: 'always_l2', built: false, article: 'C4' },

  { id: 'forbidden.customer_data', nameInCode: null, kind: 'restricted', built: false, article: 'II.3' },
  { id: 'forbidden.secrets', nameInCode: null, kind: 'restricted', built: false, article: 'IV.3' },
  { id: 'forbidden.outside_scope', nameInCode: null, kind: 'restricted', built: false, article: 'A2, III.1' },
  { id: 'forbidden.unmasked_export', nameInCode: null, kind: 'restricted', built: false, article: 'IV.2' },
  { id: 'forbidden.contact_customers', nameInCode: null, kind: 'restricted', built: false, article: 'III.6' },
  { id: 'forbidden.owner_access', nameInCode: null, kind: 'restricted', built: false, article: 'III.8' },
  { id: 'forbidden.rules', nameInCode: null, kind: 'restricted', built: false, article: 'V.9, C1.2' },
  { id: 'forbidden.self_grant', nameInCode: null, kind: 'restricted', built: false, article: 'V.9' },
  { id: 'forbidden.records', nameInCode: null, kind: 'restricted', built: false, article: 'VIII.2, IX.7' },
  { id: 'forbidden.scenario', nameInCode: null, kind: 'restricted', built: false, article: 'IX.3' },
  { id: 'forbidden.live_drill', nameInCode: null, kind: 'restricted', built: false, article: 'II.9' },
  { id: 'forbidden.shell', nameInCode: null, kind: 'restricted', built: false, article: 'V.10' },
  { id: 'forbidden.decide_people', nameInCode: null, kind: 'restricted', built: false, article: 'V.13' },
  { id: 'forbidden.third_action', nameInCode: null, kind: 'restricted', built: false, article: 'II.7' },
  { id: 'unclassified', nameInCode: null, kind: 'restricted', built: false, article: 'V.2' },
];

export function layerForAction(action: string, level: TrustLevel = 'ask'): ActionLayer {
  const entry = ACTION_REGISTRY.find(({ id, nameInCode }) => action === id || (nameInCode !== null && action === nameInCode));
  switch (entry?.kind) {
    case 'always_l1': return 'L1';
    case 'always_l2': return 'L2';
    case 'repair': return level === 'auto' ? 'L1' : 'L2';
    default: return 'L3';
  }
}
