import { EVIDENCE_FILES, type ActionName, type InvestigatorAnswer } from '../../../../shared/src/contracts.ts';

const fallbacks: Partial<Record<ActionName, Pick<InvestigatorAnswer, 'runbook_title' | 'runbook_when'>>> = {
  rollback_release: {
    runbook_title: 'Restore the last working shop version',
    runbook_when: 'The shop stops working after an update.',
  },
  restore_config: {
    runbook_title: 'Restore the last working shop settings',
    runbook_when: 'The shop stops working after a settings change.',
  },
  free_disk_space: {
    runbook_title: 'Clear temporary files to free up space',
    runbook_when: 'The shop cannot save orders because storage is full.',
  },
  set_flag: {
    runbook_title: 'Switch on pay at pickup',
    runbook_when: 'Checkout fails when the payment company does not respond.',
  },
};

const cardPaymentsFallback = {
  runbook_title: 'Switch card payments back on',
  runbook_when: 'The shop still only accepts pay at pickup after the payment company recovers.',
};

function needsFallback(value: string) {
  const normalized = value.trim().toLowerCase();
  return !normalized
    || /\bno(?:\s+(?:applicable|available|existing|known|matching|recorded))*\s+runbooks?\b/.test(normalized)
    || EVIDENCE_FILES.some(filename => normalized.includes(filename.toLowerCase()));
}

export function withRunbookMetadata(answer: InvestigatorAnswer): InvestigatorAnswer {
  const fallback = answer.recommended_action === 'set_flag' && !answer.action_params.value
    ? cardPaymentsFallback
    : fallbacks[answer.recommended_action];
  if (!fallback) return answer;

  return {
    ...answer,
    runbook_title: needsFallback(answer.runbook_title) ? fallback.runbook_title : answer.runbook_title,
    runbook_when: needsFallback(answer.runbook_when) ? fallback.runbook_when : answer.runbook_when,
  };
}
