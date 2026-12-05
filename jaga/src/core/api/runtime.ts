import { lstatSync, mkdtempSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { HOST, PLATFORM_PATHS, PORTS } from '../../../../shared/src/contracts.ts';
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

export function createJagaRuntime(opsDirectory: string, transport: typeof fetch = fetch) {
  const events = createEvents();
  const state = createStateStore(opsDirectory, events.publish);
  const watcher = createWatcher(state, transport);
  let resetting: Promise<Response> | undefined;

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
      events.publish({ type: 'state.reset', t: new Date().toISOString(), payload: {} });
      return Response.json({ ok: true });
    } catch {
      return resetError('Old runbook files could not be removed after reset', 500);
    }
  }

  async function reset() {
    if (!resetting) {
      const resume = watcher.pause();
      resetting = performReset().finally(() => {
        resume();
        resetting = undefined;
      });
    }
    return (await resetting).clone();
  }

  return {
    state,
    subscribe: events.subscribe,
    startWatching: watcher.start,
    respond: createResponder({ state, stream: events.stream, reset }),
  };
}
