import {
  DISK_FULL_FLAG, FEATURE_FLAGS, type ActionName, type ActionParams, type ConfigRequest, type PlatformChange, type Runbook,
} from '../../../../shared/src/contracts.ts';
import { configRecipeKey } from '../runbooks/config-diff.ts';

type RepairAction = Exclude<ActionName, 'escalate_to_human'>;
export type VerifiedAction = { [Name in RepairAction]: { action: Name; action_params: ActionParams[Name] } }[RepairAction];

export function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function actionParamsRule(repair: VerifiedAction, change: PlatformChange | undefined): Runbook['action_params_rule'] {
  const { action, action_params } = repair;
  if (action === 'rollback_release' && change?.type === 'release' && action_params.to_release === change.detail.previous_release) {
    return { to_release: 'previous_release' };
  }
  if (action === 'restore_config' && change?.type === 'config' && action_params.version === change.detail.previous_version) {
    return { version: 'previous_version' };
  }
  return { ...action_params };
}

export function confirmedAction(runbook: Runbook, change: PlatformChange | undefined, config: ConfigRequest | undefined): VerifiedAction | undefined {
  const { action, action_params_rule: rule, recreate, signature } = runbook;
  switch (action) {
    case 'rollback_release': {
      if (change?.type !== 'release' || !positiveInteger(change.detail.release)) return;
      const to_release = rule.to_release === 'previous_release' ? change.detail.previous_release : rule.to_release;
      if (positiveInteger(to_release) && to_release !== change.detail.release
        && (rule.to_release === 'previous_release' || recreate.release === change.detail.release)) {
        return { action, action_params: { to_release } };
      }
      return;
    }
    case 'restore_config': {
      if (!config || config.key !== configRecipeKey(recreate.config) || !positiveInteger(change?.detail.version)) return;
      const version = change.detail.previous_version;
      if (positiveInteger(version) && version !== change.detail.version
        && (rule.version === 'previous_version' || rule.version === version)) {
        return { action, action_params: { version } };
      }
      return;
    }
    case 'free_disk_space':
      if (signature.resource_flags.includes(DISK_FULL_FLAG)) return { action, action_params: {} };
      return;
    case 'set_flag': {
      const flag = FEATURE_FLAGS.find((name) => rule.flag === name);
      if (flag !== undefined && typeof rule.value === 'boolean') return { action, action_params: { flag, value: rule.value } };
      return;
    }
    case 'restart_service':
      return { action, action_params: {} };
  }
}
