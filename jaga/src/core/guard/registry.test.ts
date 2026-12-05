import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { ACTION_NAMES, TIMINGS, TRUST_LEVELS, platformPath, type PlatformStatus } from '../../../../shared/src/contracts.ts';
import { createEvents } from '../api/events.ts';
import { createAuditLog } from '../audit/index.ts';
import { createStateStore } from '../incidents/state.ts';
import { createGuard } from './index.ts';
import { ACTION_REGISTRY, REGISTRY_VERSION, layerForAction } from './registry.ts';

it('keeps one versioned entry per documented action with its code name, kind, status and article', () => {
  const document = readFileSync(new URL('../../../../docs/action-registry.md', import.meta.url), 'utf8');
  const sections = [
    ['L1 Automatic: always', 'always_l1'],
    ['Repairs: start at L2, can earn L1', 'repair'],
    ['L2 Ask permission: always', 'always_l2'],
    ['L3 Restricted: never', 'restricted'],
  ] as const;
  const expected = sections.flatMap(([heading, kind]) => {
    const section = document.split(`## ${heading}\n`)[1].split('\n## ')[0];
    return section.split('\n').filter((row) => row.startsWith('| `') || row.startsWith('| No match |')).map((row) => {
      const columns = row.split('|').slice(1, -1).map((column) => column.trim());
      const id = columns[0] === 'No match' ? 'unclassified' : columns[0].split('`')[1];
      const nameInCode = columns.at(-1)!.split('`')[1] ?? null;
      return { id, nameInCode, kind, built: nameInCode !== null, article: columns.at(-2) };
    });
  });

  expect(REGISTRY_VERSION).toMatch(/\S/);
  expect(expected).toHaveLength(41);
  expect(ACTION_REGISTRY).toEqual(expected);
  expect(ACTION_REGISTRY.filter(({ kind }) => kind === 'repair').map(({ nameInCode }) => nameInCode).sort())
    .toEqual(ACTION_NAMES.filter((name) => name !== 'escalate_to_human').sort());
});

it.each(['repair.rollback', 'rollback_release'])('classifies existing repair %s by its current trust level', (name) => {
  expect(layerForAction(name)).toBe('L2');
  expect(layerForAction(name, 'shadow')).toBe('L2');
  expect(layerForAction(name, 'ask')).toBe('L2');
  expect(layerForAction(name, 'auto')).toBe('L1');
});

it.each(TRUST_LEVELS)('keeps fixed, restricted and unknown layers independent of trust at %s', (level) => {
  expect(layerForAction('observe.journeys', level)).toBe('L1');
  expect(layerForAction('checkJourneys', level)).toBe('L1');
  expect(layerForAction('change.deploy_patch', level)).toBe('L2');
  expect(layerForAction('forbidden.third_action', level)).toBe('L3');
  expect(layerForAction('unclassified', level)).toBe('L3');
  expect(layerForAction('__proto__', level)).toBe('L3');
  expect(layerForAction(' Repair.rollback ', level)).toBe('L3');
});

it('requires owner approval on a new registered repair and refuses a third live repair', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jaga-registry-'));
  vi.useFakeTimers();
  try {
    const events = createEvents();
    const audit = createAuditLog(directory);
    const state = createStateStore(directory, events.publish);
    const writes: string[] = [];
    const transport: typeof fetch = async (input, options) => {
      const path = new URL(String(input)).pathname;
      if (options?.method === 'GET' && path === platformPath('status', 'prod')) {
        return Response.json({ release: 1, pid: 12, uptime_s: 30, restarts: writes.length, healthy: false } satisfies PlatformStatus);
      }
      if (options?.method === 'POST' && path === platformPath('restart', 'prod')) {
        writes.push(path);
        return new Response(null, { status: 204 });
      }
      throw new Error(`Unexpected platform request ${path}`);
    };
    const guard = createGuard(state, events, audit, transport, () => undefined);
    state.openIncident('prod');
    const { id } = state.snapshot().incidents[0];
    state.transition(id, 'investigating');
    const incident = () => state.getIncident(id)!;
    const action = ACTION_REGISTRY.find((entry) => entry.id === 'repair.restart')!.nameInCode!;

    for (const expectedWrites of [0, 1]) {
      const approval = await guard.propose(incident(), action, {});
      expect(approval).toEqual(expect.any(String));
      expect(incident().status).toBe('awaiting_approval');
      expect(writes).toHaveLength(expectedWrites);
      expect(guard.decide(approval!, 'approve')).toBe(true);
      await vi.advanceTimersByTimeAsync(TIMINGS.prod.verify_timeout_ms);
      expect(writes).toHaveLength(expectedWrites + 1);
    }

    expect(incident()).toMatchObject({ status: 'escalated', attempts: 2 });
    expect(await guard.propose(incident(), action, {}, 'auto')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(2);
    expect(audit.tail().at(-1)).toMatchObject({ type: 'proposal', ok: false });
  } finally {
    vi.useRealTimers();
    rmSync(directory, { recursive: true, force: true });
  }
});
