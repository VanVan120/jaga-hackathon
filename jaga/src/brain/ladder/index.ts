import { TRUST_LEVELS, type LiveEvent, type Runbook, type TrustLevel } from '../../../../shared/src/contracts.ts';
import type { createEvents } from '../../core/api/events.ts';
import type { createStateStore } from '../../core/incidents/state.ts';

export type ResultKind = 'real' | 'drill' | 'undo';

export type LadderChangedPayload = Runbook & {
  runbook_id: Runbook['id'];
  from: TrustLevel;
  to: TrustLevel;
  reason?: 'promoted' | 'demoted' | 'drills_passed' | 'failure' | 'undo';
};

const demotedLevel: Record<TrustLevel, TrustLevel> = { auto: 'ask', ask: 'shadow', shadow: 'shadow' };

export function levelOf(runbook: Runbook): TrustLevel {
  return TRUST_LEVELS[Math.min(TRUST_LEVELS.indexOf(runbook.level), TRUST_LEVELS.indexOf(runbook.cap))];
}

export function recordResult(runbook: Runbook, kind: ResultKind, passed: boolean): Runbook {
  const level = levelOf(runbook);
  if (!passed || kind === 'undo') {
    return {
      ...runbook,
      level: kind === 'drill' ? level : demotedLevel[level],
      successes_in_a_row: 0,
      real_successes: 0,
    };
  }

  // Shadow never acts on a live incident, so a reported live success earns no trust there.
  if (level === 'shadow' && kind === 'real') return { ...runbook, level };

  // A persisted undo can reset the streak without updating the real success count.
  const realSuccesses = Math.min(runbook.real_successes, runbook.successes_in_a_row);
  const next = {
    ...runbook,
    level,
    successes_in_a_row: runbook.successes_in_a_row + 1,
    real_successes: realSuccesses + Number(kind === 'real'),
    drills_passed: runbook.drills_passed + Number(kind === 'drill'),
  };
  if (level === 'shadow' && runbook.cap !== 'shadow' && next.successes_in_a_row >= 2) {
    next.level = 'ask';
  }
  if (level === 'ask' && runbook.cap === 'auto' && next.successes_in_a_row >= 3 && next.real_successes > 0) {
    next.level = 'auto';
  }
  return next;
}

function changeReason(from: TrustLevel, to: TrustLevel, kind: ResultKind): LadderChangedPayload['reason'] {
  if (to === 'auto') return 'promoted';
  if (from === 'shadow') return 'drills_passed';
  return kind === 'undo' ? 'undo' : 'failure';
}

export function recordLadderResult(
  state: Pick<ReturnType<typeof createStateStore>, 'snapshot' | 'saveRunbook'>,
  events: Pick<ReturnType<typeof createEvents>, 'publish'>,
  runbookId: Runbook['id'], kind: ResultKind, passed: boolean,
): Runbook | undefined {
  const runbook = state.snapshot().runbooks.find(({ id }) => id === runbookId);
  if (!runbook) return;

  const from = levelOf(runbook);
  const next = recordResult(runbook, kind, passed);
  state.saveRunbook(next);
  const to = next.level;
  if (from === to) return next;

  // The owner listener reads the saved runbook to format its promotion message.
  const payload = { ...next, runbook_id: next.id, from, to, reason: changeReason(from, to, kind) } satisfies LadderChangedPayload;
  const event: LiveEvent<'ladder.changed'> = { type: 'ladder.changed', t: new Date().toISOString(), payload };
  events.publish(event);
  return next;
}
