import { lstatSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { HOST, PLATFORM_PATHS, PORTS, type Runbook } from '../../../../shared/src/contracts.ts';
import { startDrillsForRunbook } from '../../brain/drills/index.ts';
import { createIncidentPaths, type SlowPathOptions } from '../../brain/slow-path/index.ts';
import { watchInvestigations } from '../../brain/slow-path/route.ts';
import { createAuditLog } from '../audit/index.ts';
import { createGuard } from '../guard/index.ts';
import { attachOwner } from '../owner/index.ts';
import { createStateStore } from '../incidents/state.ts';
import { createWatcher } from '../watcher/index.ts';
import { createEvents } from './events.ts';
import { createResponder } from './responder.ts';

function runbookSkillsDirectory(opsDirectory: string) {
  const agents = join(opsDirectory, '.agents');
  const skills = join(agents, 'skills');
  for (const directory of [agents, skills]) {
    const entry = lstatSync(directory, { throwIfNoEntry: false });
    if (!entry) return;
    if (!entry.isDirectory()) throw new Error('Invalid runbook skill directory');
  }
  return skills;
}

function stageRunbookRemoval(opsDirectory: string) {
  const skills = runbookSkillsDirectory(opsDirectory);
  if (!skills) return;

  const runbooks = readdirSync(skills, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('runbook-'));
  if (!runbooks.length) return;

  const quarantine = mkdtempSync(join(opsDirectory, '.runbook-reset-'));
  const moved: string[] = [];

  function finish(restore: boolean) {
    if (restore) {
      if (!runbookSkillsDirectory(opsDirectory)) throw new Error('Missing runbook skill directory');
      for (const name of moved) renameSync(join(quarantine, name), join(skills, name));
    }
    rmSync(quarantine, { recursive: true, force: true });
  }

  try {
    for (const { name } of runbooks) {
      renameSync(join(skills, name), join(quarantine, name));
      moved.push(name);
    }
  } catch (error) {
    finish(true);
    throw error;
  }
  return finish;
}

function resetError(error: string, status: number) {
  return Response.json({ ok: false, error }, { status });
}

interface RuntimeOptions extends SlowPathOptions {
  startDrillsForRunbook?: (runbook: Runbook) => void | Promise<void>;
}

export function createJagaRuntime(opsDirectory: string, transport: typeof fetch = fetch, options: RuntimeOptions = {}) {
  const events = createEvents();
  const audit = createAuditLog(opsDirectory);
  let resetting: Promise<Response> | undefined;
  let resetInProgress = false;
  const state = createStateStore(opsDirectory, events.publish, () => resetInProgress ? [] : audit.tail());
  const watcher = createWatcher(state, transport);
  const guard = createGuard(state, events, audit, transport, () => resetting);
  const owner = attachOwner(opsDirectory, state, events, guard, transport);
  const drillDependencies = { opsDirectory, state, events, guard, transport };
  const startDrills = options.startDrillsForRunbook ?? ((runbook: Runbook) =>
    startDrillsForRunbook(runbook, drillDependencies));
  events.subscribe(({ type, payload }) => {
    if (type !== 'runbook.created' || payload.sample === true) return;
    // Read after the repair's synchronous ladder update. Drill startup runs independently.
    void Promise.resolve().then(() => {
      const book = state.snapshot().runbooks.find(entry => entry.id === payload.runbook_id);
      if (book) return startDrills(book);
    }).catch(() => console.error('Could not start drills for runbook ' + payload.runbook_id));
  });
  let stopWatching: (() => void) | undefined;

  function startWatching() {
    if (stopWatching) return stopWatching;
    const stopPaths = options.command === false ? undefined : watchInvestigations(state, events,
      createIncidentPaths(opsDirectory, state, events, guard, () => resetting, options));
    const stopWatcher = watcher.start();
    stopWatching = () => {
      stopPaths?.();
      stopWatcher();
      stopWatching = undefined;
    };
    return stopWatching;
  }

  async function performReset() {
    let finishRunbookRemoval: ReturnType<typeof stageRunbookRemoval>;
    let restoreState: () => void;
    try {
      finishRunbookRemoval = stageRunbookRemoval(opsDirectory);
      restoreState = state.clearForReset();
    } catch {
      try {
        finishRunbookRemoval?.(true);
      } catch {
        return resetError('Installed runbooks could not be restored', 500);
      }
      return resetError('Jaga state could not be cleared', 500);
    }

    let platformReset = false;
    try {
      const response = await transport(`http://${HOST}:${PORTS.world}${PLATFORM_PATHS.reset}`, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
      });
      platformReset = response.ok;
      await response.body?.cancel().catch(() => {});
    } catch {
      // A transport failure takes the same rollback path as a rejected reset.
    }

    if (!platformReset) {
      try {
        try {
          restoreState();
        } finally {
          finishRunbookRemoval?.(true);
        }
      } catch {
        return resetError('Platform reset failed and Jaga state could not be restored', 500);
      }
      return resetError('Platform reset failed', 502);
    }

    try {
      finishRunbookRemoval?.(false);
      watcher.reset();
      guard.reset();
      audit.append('reset');
      events.publish({ type: 'state.reset', t: new Date().toISOString(), payload: {} });
      return Response.json({ ok: true });
    } catch {
      return resetError('Old runbook files could not be removed after reset', 500);
    }
  }

  async function reset() {
    if (!resetting) {
      if (guard.isActive()) return resetError('A settings repair is in progress', 409);
      resetInProgress = true;
      const resume = watcher.pause();
      resetting = performReset().finally(() => {
        resume();
        resetInProgress = false;
        resetting = undefined;
      });
    }
    return (await resetting).clone();
  }

  return {
    state,
    events,
    guard,
    subscribe: events.subscribe,
    startWatching,
    respond: createResponder({
      state: { snapshot: owner.snapshot, getIncident: state.getIncident }, stream: events.stream,
      reset, decideApproval: guard.decide, undo: owner.undo, updateSettings: owner.updateSettings,
      startDrill: (runbook, reportStart) => startDrillsForRunbook(runbook, {
        ...drillDependencies, count: 1, reportStart,
      }),
    }),
  };
}
