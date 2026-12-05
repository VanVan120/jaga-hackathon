import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { applyDetailsEvent, detailsFromSnapshot } from '../../../../dashboard/src/dashboard-details.ts';
import { JAGA_PATHS, OWNER_LANGUAGES, type JagaState, type LiveEvent, type Runbook } from '../../../../shared/src/contracts.ts';
import { OWNER_COPY } from '../../../../shared/src/copy.ts';
import { createEvents } from '../../core/api/events.ts';
import { createResponder } from '../../core/api/responder.ts';
import { createAuditLog } from '../../core/audit/index.ts';
import { createGuard } from '../../core/guard/index.ts';
import { createStateStore } from '../../core/incidents/state.ts';
import { attachOwner } from '../../core/owner/index.ts';
import { levelOf, recordLadderResult, recordResult } from './index.ts';

function newRunbook(overrides: Partial<Runbook> = {}): Runbook {
  return {
    id: 'runbook-checkout', title: 'Restore the shop', when: 'Checkout fails after an update',
    signature: { change_correlation: 'release', resource_flags: [], dependency_down: [] },
    confirm: [], action: 'rollback_release', action_params_rule: {}, recreate: {},
    owner_message: { en: '', ms: '', zh: '' }, level: 'ask', cap: 'auto',
    successes_in_a_row: 0, real_successes: 0, drills_passed: 0,
    ...overrides,
  };
}

it('Ask first: a new runbook starts at ask', () => {
  const runbook = Object.freeze(newRunbook());
  expect(levelOf(runbook)).toBe('ask');
  expect(recordResult(runbook, 'real', true)).toMatchObject({
    level: 'ask', successes_in_a_row: 1, real_successes: 1,
  });
  expect(runbook.successes_in_a_row).toBe(0);
});

it('Automatic: three verified successes in a row need at least one real incident', () => {
  const seededByC3 = newRunbook({ successes_in_a_row: 1, real_successes: 1 });
  const afterFirstDrill = recordResult(seededByC3, 'drill', true);
  expect(afterFirstDrill).toMatchObject({ level: 'ask', successes_in_a_row: 2, drills_passed: 1 });
  expect(recordResult(afterFirstDrill, 'drill', true)).toMatchObject({
    level: 'auto', successes_in_a_row: 3, real_successes: 1, drills_passed: 2,
  });

  const drillsOnly = ['drill', 'drill', 'drill'].reduce(
    (runbook) => recordResult(runbook, 'drill', true), newRunbook(),
  );
  expect(drillsOnly).toMatchObject({ level: 'ask', successes_in_a_row: 3, real_successes: 0, drills_passed: 3 });
  expect(levelOf(recordResult(drillsOnly, 'real', true))).toBe('auto');

  // B4's existing undo path resets the streak but leaves the prior real count in storage.
  const afterOwnerUndo = newRunbook({ real_successes: 1, drills_passed: 2 });
  const drillsAfterUndo = ['drill', 'drill', 'drill'].reduce(
    (runbook) => recordResult(runbook, 'drill', true), afterOwnerUndo,
  );
  expect(drillsAfterUndo).toMatchObject({ level: 'ask', successes_in_a_row: 3, real_successes: 0, drills_passed: 5 });
});

it('One failure demotes: a failed real repair or an owner undo drops one level and resets the streak', () => {
  const automatic = newRunbook({ level: 'auto', successes_in_a_row: 3, real_successes: 1, drills_passed: 2 });
  const demoted = recordResult(automatic, 'real', false);
  expect(demoted).toMatchObject({ level: 'ask', successes_in_a_row: 0, real_successes: 0, drills_passed: 2 });

  const retried = recordResult(demoted, 'real', true);
  const shadow = recordResult(retried, 'undo', false);
  expect(shadow).toMatchObject({ level: 'shadow', successes_in_a_row: 0, real_successes: 0, drills_passed: 2 });
  expect(recordResult(shadow, 'real', false)).toEqual(shadow);
  expect(recordResult(automatic, 'undo', false)).toEqual(demoted);
});

it('A failed fire drill resets the streak and keeps the current level', () => {
  const automatic = newRunbook({ level: 'auto', successes_in_a_row: 3, real_successes: 1, drills_passed: 2 });
  expect(recordResult(automatic, 'drill', false)).toMatchObject({
    level: 'auto', successes_in_a_row: 0, real_successes: 0, drills_passed: 2,
  });

  const ask = newRunbook({ successes_in_a_row: 2, real_successes: 1, drills_passed: 1 });
  const failed = recordResult(ask, 'drill', false);
  const afterThreeDrills = ['drill', 'drill', 'drill'].reduce(
    (runbook) => recordResult(runbook, 'drill', true), failed,
  );
  expect(afterThreeDrills).toMatchObject({ level: 'ask', successes_in_a_row: 3, real_successes: 0 });
});

it('Shadow is not a dead end: two passed drills in a row lift shadow to ask', () => {
  const shadow = newRunbook({ level: 'shadow', drills_passed: 10 });
  const first = recordResult(shadow, 'drill', true);
  expect(levelOf(first)).toBe('shadow');
  const failed = recordResult(first, 'drill', false);
  const restarted = recordResult(failed, 'drill', true);
  expect(levelOf(restarted)).toBe('shadow');
  expect(recordResult(restarted, 'drill', true)).toMatchObject({
    level: 'ask', successes_in_a_row: 2, drills_passed: 13,
  });
});

it('Risky actions have a ceiling: cap ask prevents automatic trust', () => {
  const capped = newRunbook({ cap: 'ask', successes_in_a_row: 2, real_successes: 1, drills_passed: 1 });
  expect(recordResult(capped, 'drill', true)).toMatchObject({ level: 'ask', successes_in_a_row: 3 });
  expect(levelOf({ ...capped, level: 'auto' })).toBe('ask');
});

let directory: string;

beforeEach(() => { directory = mkdtempSync(join(tmpdir(), 'jaga-c4-')); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

function system(runbook: Runbook) {
  const events = createEvents();
  const audit = createAuditLog(directory);
  const state = createStateStore(directory, events.publish, audit.tail);
  const noPlatform: typeof fetch = async () => { throw new Error('A ladder result needs no platform requests'); };
  const guard = createGuard(state, events, audit, noPlatform, () => undefined);
  const owner = attachOwner(directory, state, events, guard, noPlatform);
  const respond = createResponder({
    state: { snapshot: owner.snapshot, getIncident: state.getIncident }, stream: events.stream,
    reset: async () => { throw new Error('Reset is outside the ladder'); },
    decideApproval: guard.decide, undo: owner.undo, updateSettings: owner.updateSettings,
  });

  state.saveRunbook(runbook);
  const published: LiveEvent[] = [];
  const persistedAtPublish: Runbook[][] = [];
  const persisted = () => createStateStore(directory, () => {}).snapshot().runbooks;
  events.subscribe(event => {
    published.push(event);
    if (event.type === 'ladder.changed') persistedAtPublish.push(persisted());
  });
  return {
    record: (kind: Parameters<typeof recordResult>[1], passed: boolean) => recordLadderResult(state, events, runbook.id, kind, passed),
    settings: (language: typeof OWNER_LANGUAGES[number]) => respond('POST', JAGA_PATHS.settings, async () => ({ language })),
    state: async (): Promise<JagaState> => (await respond('GET', JAGA_PATHS.state)).json(),
    changes: () => published.filter(event => event.type === 'ladder.changed'),
    messages: () => published.filter(event => event.type === 'owner.message'),
    persisted, persistedAtPublish,
  };
}

it.each(OWNER_LANGUAGES)('sends the B4 promoted message in %s only on entry to auto', async language => {
  const runbook = newRunbook({ level: 'shadow' });
  const f = system(runbook);
  expect((await f.settings(language)).ok).toBe(true);
  f.record('drill', true);
  f.record('drill', true);
  expect((await f.state()).owner_messages).toEqual([]);

  const promoted = f.record('real', true);
  const afterPromotion = await f.state();
  expect(afterPromotion.runbooks[0]).toMatchObject({ level: 'auto', successes_in_a_row: 3 });
  expect(afterPromotion.owner_messages).toEqual([expect.objectContaining({
    runbook_id: runbook.id, key: 'promoted', language,
    text: OWNER_COPY.promoted[language].replace('{n}', '3'),
  })]);
  expect(f.messages()).toHaveLength(1);
  expect(f.persistedAtPublish[1]).toEqual([promoted]);

  f.record('real', true);
  expect((await f.state()).owner_messages).toEqual(afterPromotion.owner_messages);
  expect(f.messages()).toHaveLength(1);
});

it('publishes updated runbook counters consumed by the dashboard after saving the result', async () => {
  const runbook = newRunbook();
  const f = system(runbook);
  const dashboard = detailsFromSnapshot({ ...await f.state() });

  f.record('real', true);
  f.record('drill', true);
  expect(f.changes()).toEqual([]);
  const promoted = f.record('drill', true);
  const changes = f.changes();
  expect(changes).toHaveLength(1);
  expect(changes[0].payload).toEqual({ ...promoted, runbook_id: runbook.id, from: 'ask', to: 'auto', reason: 'promoted' });
  expect(f.persistedAtPublish).toEqual([[promoted]]);

  expect(applyDetailsEvent(dashboard, changes[0]).runbooks).toEqual([{
    id: runbook.id, title: runbook.title, level: 'auto',
    successes_in_a_row: 3, real_successes: 1, drills_passed: 2,
    history: [{ t: changes[0].t, from: 'ask', to: 'auto' }],
  }]);
});

it('persists a failed drill, a real failure, and an owner undo, emitting only for level changes', () => {
  const runbook = newRunbook({ level: 'auto', successes_in_a_row: 4, real_successes: 2, drills_passed: 2 });
  const f = system(runbook);
  const failedDrill = f.record('drill', false);
  expect(failedDrill).toMatchObject({ level: 'auto', successes_in_a_row: 0, real_successes: 0, drills_passed: 2 });
  expect(f.persisted()).toEqual([failedDrill]);
  expect(f.changes()).toEqual([]);

  const failedReal = f.record('real', false);
  expect(failedReal).toMatchObject({ level: 'ask', successes_in_a_row: 0 });
  const undone = f.record('undo', false);
  expect(undone).toMatchObject({ level: 'shadow', successes_in_a_row: 0 });
  expect(f.persisted()).toEqual([undone]);
  expect(f.persistedAtPublish).toEqual([[failedReal], [undone]]);
  expect(f.changes().map(event => event.payload)).toEqual([
    { ...failedReal, runbook_id: runbook.id, from: 'auto', to: 'ask', reason: 'failure' },
    { ...undone, runbook_id: runbook.id, from: 'ask', to: 'shadow', reason: 'undo' },
  ]);
});
