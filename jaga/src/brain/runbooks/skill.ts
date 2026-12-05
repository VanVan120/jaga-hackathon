import { DISK_FULL_FLAG, type ActionName, type Runbook } from '../../../../shared/src/contracts.ts';
import { actions } from '../../core/evidence/files.ts';

const actionText: Record<ActionName, string> = {
  rollback_release: 'Have the guard apply the verified release rollback rule.',
  restore_config: 'Have the guard restore the settings version selected by the verified rule.',
  restart_service: 'Have the guard restart the shop service.',
  free_disk_space: 'Have the guard clear re-creatable temporary files and rotated logs.',
  set_flag: 'Have the guard apply the verified feature flag setting.',
  escalate_to_human: 'Ask a developer to investigate.',
};

const checkText: Record<string, string> = {
  release: 'A release change preceded the first error.',
  config: 'A settings change preceded the first error.',
  none: 'No recent release or settings change was linked to the first error.',
  [DISK_FULL_FLAG]: 'Disk usage crossed the incident threshold.',
  payment_provider: 'The payment provider was unavailable.',
  database: 'The database was unavailable.',
};

const catalog = JSON.parse(actions) as { name: ActionName; undo: string }[];

export function runbookSkill(runbook: Runbook) {
  const undo = catalog.find(({ name }) => name === runbook.action)?.undo;
  const description = `Use when ${runbook.when}`;
  return [
    '---', `name: ${runbook.id}`, `description: ${JSON.stringify(description)}`, '---', '',
    `# ${runbook.title}`, '',
    '## Recognise', '', runbook.when, '',
    '## Confirm', '', ...runbook.confirm.map((check) => `- ${checkText[check] ?? check}`), '',
    '## Act', '', actionText[runbook.action], '',
    '## Verify', '', 'Check that menu, cart, and checkout journeys stay healthy throughout the verification hold.', '',
    '## Undo', '', undo ?? 'Ask a developer to investigate.', '',
  ].join('\n');
}
