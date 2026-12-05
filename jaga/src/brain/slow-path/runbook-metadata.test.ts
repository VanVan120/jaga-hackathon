import { expect, it } from 'vitest';
import type { InvestigatorAnswer } from '../../../../shared/src/contracts.ts';
import recorded from '../workers/investigator/recorded-answer.json';
import { withRunbookMetadata } from './runbook-metadata.ts';

const draft = { ...recorded, causes: [] };

it('names the switch back to card payments when the repair switches pay at pickup off', () => {
  const answer: InvestigatorAnswer = {
    ...draft,
    recommended_action: 'set_flag',
    action_params: { flag: 'pay_at_pickup', value: false },
    runbook_title: '',
    runbook_when: 'No recorded runbook',
  };

  expect(withRunbookMetadata(answer)).toEqual({
    ...answer,
    runbook_title: 'Switch card payments back on',
    runbook_when: 'The shop still only accepts pay at pickup after the payment company recovers.',
  });
});

it.each([
  'No known runbooks',
  'No existing runbook',
  'No available runbook',
  'There is no applicable runbook.',
  'No known applicable runbook',
])(
  'replaces the placeholder "%s" and preserves the usable symptom sentence',
  runbook_title => {
    const answer: InvestigatorAnswer = {
      ...draft,
      recommended_action: 'restore_config',
      action_params: { version: 1 },
      runbook_title,
      runbook_when: 'The shop stops taking orders after a settings change.',
    };

    expect(withRunbookMetadata(answer)).toEqual({ ...answer, runbook_title: 'Restore the last working shop settings' });
  },
);
