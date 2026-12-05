import {
  DISK_FULL_FLAG, type ConfigRequest, type Incident, type InvestigatorAnswer, type LiveEvent,
  type PlatformChange, type Runbook, type Signature,
} from '../../../../shared/src/contracts.ts';
import { runbooksIndex } from '../../core/evidence/files.ts';
import type { createStateStore } from '../../core/incidents/state.ts';
import { actionParamsRule, positiveInteger, type VerifiedAction } from '../matcher/actions.ts';
import { confirmationChecks, sameSignature } from '../matcher/signature.ts';
import { configRecipeKey } from './config-diff.ts';
import { readIncidentEvidence } from './evidence.ts';
import { opsRoot, saveRunbookFiles } from './files.ts';
import { runbookSkill } from './skill.ts';

function runbookId(title: string, runbooks: Runbook[]) {
  const slug = title.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 48).replace(/^-|-$/g, '');
  const prefix = `runbook-${slug || 'incident'}`;
  let id = prefix;
  for (let number = 2; runbooks.some((entry) => entry.id === id); number++) id = `${prefix}-${number}`;
  return id;
}

function recreateRecipe(signature: Signature, change: PlatformChange | undefined, config: ConfigRequest | undefined): Runbook['recreate'] {
  return {
    ...(signature.change_correlation === 'release' && change?.type === 'release' && positiveInteger(change.detail.release)
      ? { release: change.detail.release } : {}),
    ...(signature.change_correlation === 'config' && config ? { config: { [config.key]: config.value } } : {}),
    ...(signature.resource_flags.includes(DISK_FULL_FLAG) ? { [DISK_FULL_FLAG]: true } : {}),
    ...(signature.dependency_down.includes('payment_provider') ? { payment_provider: { name: 'payment_provider', up: false } } : {}),
  };
}

export function createRunbookStore(
  opsDirectory: string,
  state: Pick<ReturnType<typeof createStateStore>, 'saveRunbook' | 'snapshot'>,
  publish: (event: LiveEvent<'runbook.created'>) => void,
  { ladderRecordsSuccess = false } = {},
) {
  const root = opsRoot(opsDirectory);

  function match(signature: Signature) {
    return state.snapshot().runbooks.find((runbook) => sameSignature(runbook.signature, signature));
  }

  function recordResolved(incident: Incident, answer: InvestigatorAnswer | undefined, repair: VerifiedAction) {
    const { signature } = incident;
    if (incident.status !== 'resolved' || !signature) return;

    const current = state.snapshot().runbooks;
    const existing = current.find((entry) => sameSignature(entry.signature, signature));
    const drafted = incident.path === 'slow' && answer
      ? { title: answer.runbook_title, when: answer.runbook_when, owner_message: answer.owner_message }
      : undefined;
    const inherited = incident.path === 'fast' && existing?.id === incident.runbook_id ? existing : undefined;
    const copy = drafted ?? inherited;
    if (!copy) return;

    const evidence = readIncidentEvidence(root, incident);
    if (!sameSignature(signature, evidence.signature)) throw new Error('Saved evidence conflicts with the resolved incident signature.');
    const mask = evidence.mask(drafted ? answer : undefined, current);
    const title = mask.text(copy.title).replace(/\s+/g, ' ').trim() || 'Repair the shop';
    const when = mask.text(copy.when).replace(/\s+/g, ' ').trim() || 'The confirmed symptoms appear.';
    const recreate = recreateRecipe(signature, evidence.change, evidence.config);
    const rule = actionParamsRule(repair, evidence.change);
    const sameFix = existing?.action === repair.action
      && JSON.stringify(existing.action_params_rule) === JSON.stringify(rule)
      && configRecipeKey(existing.recreate.config) === evidence.config?.key;
    const initialCount = ladderRecordsSuccess ? 0 : 1;
    const runbook: Runbook = {
      id: existing?.id ?? runbookId(title, current), title, when,
      signature: structuredClone(signature), confirm: confirmationChecks(signature),
      action: repair.action, action_params_rule: rule, recreate,
      owner_message: {
        en: mask.text(copy.owner_message.en), ms: mask.text(copy.owner_message.ms), zh: mask.text(copy.owner_message.zh),
      },
      level: sameFix ? existing.level : 'ask', cap: sameFix ? existing.cap : 'auto',
      successes_in_a_row: sameFix ? existing.successes_in_a_row : initialCount,
      real_successes: sameFix ? existing.real_successes : initialCount,
      drills_passed: sameFix ? existing.drills_passed : 0,
    };
    const next = existing ? current.map((entry) => entry.id === existing.id ? runbook : entry) : [...current, runbook];
    saveRunbookFiles(root, runbook.id, runbookSkill(runbook), runbooksIndex(next, mask), () => state.saveRunbook(runbook, incident.id));
    if (!existing) {
      publish({ type: 'runbook.created', t: new Date().toISOString(), payload: {
        runbook_id: runbook.id, incident_id: incident.id, title: runbook.title, level: runbook.level,
      } });
    }
    return runbook;
  }

  return { match, recordResolved };
}
