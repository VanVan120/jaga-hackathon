import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { EVENT_TYPES, JAGA_PATHS, OPS_DIR_VARIABLE } from '../../shared/src/contracts.ts';
import type { JagaState, LiveEvent } from '../../shared/src/contracts.ts';
import { jagaResponse } from './index.ts';
import { prepareOpsDirectory } from './ops-directory.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it('serves the initial state on the contracted path', async () => {
  const response = jagaResponse('GET', JAGA_PATHS.state);
  expect(response.status).toBe(200);
  const state: JagaState = await response.json();
  expect(state).toEqual({
    journeys: { menu: [], cart: [], checkout: [] },
    incidents: [],
    runbooks: [],
    metrics: {},
    owner_messages: [],
    audit: [],
  });
});

it('serves a complete sample incident and returns 404 for unknown IDs', async () => {
  const response = jagaResponse('GET', JAGA_PATHS.incident.replace(':id', 'sample-incident'));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    id: 'sample-incident',
    env: 'prod',
    opened_at: expect.any(String),
    status: 'open',
    signature: null,
    path: null,
    runbook_id: null,
    steps: [],
    attempts: 0,
    time_to_repair_s: null,
    affected_orders: 0,
    human_needed: false,
  });
  expect(jagaResponse('GET', JAGA_PATHS.incident.replace(':id', 'missing')).status).toBe(404);
});

it.each([
  JAGA_PATHS.approval.replace(':id', 'sample-approval'),
  JAGA_PATHS.undo.replace(':incident_id', 'sample-incident'),
  JAGA_PATHS.drills,
  JAGA_PATHS.settings,
  JAGA_PATHS.reset,
])('returns a JSON placeholder for POST %s', async (path) => {
  const response = jagaResponse('POST', path);
  expect(response.status).toBe(501);
  expect(await response.json()).toEqual({ ok: false, error: expect.any(String) });
  expect(jagaResponse('GET', path).status).toBe(405);
});

it('streams one marked sample of every event type at startup and every 3,000 ms', async () => {
  vi.useFakeTimers();
  const response = jagaResponse('GET', JAGA_PATHS.stream);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/event-stream');
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const readEvents = async (): Promise<LiveEvent[]> => {
    const chunk = await reader.read();
    const frames = decoder.decode(chunk.value).trim().split('\n\n');
    expect(frames.every((frame) => frame.startsWith('data: '))).toBe(true);
    return frames.map((frame) => JSON.parse(frame.slice('data: '.length)));
  };

  try {
    const first = await readEvents();
    expect(first.map((event) => event.type)).toEqual(EVENT_TYPES);
    for (const event of first) {
      expect(event.payload.sample).toBe(true);
      expect(Object.keys(event.payload).length).toBeGreaterThan(1);
      expect(Number.isNaN(Date.parse(event.t))).toBe(false);
    }

    const second = readEvents();
    let receivedSecond = false;
    void second.then(() => { receivedSecond = true; });
    await vi.advanceTimersByTimeAsync(2_999);
    expect(receivedSecond).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect((await second).map((event) => event.type)).toEqual(EVENT_TYPES);
  } finally {
    await reader.cancel();
  }
  expect(vi.getTimerCount()).toBe(0);
});

it('creates the configured operations directory under a temporary path', () => {
  const parent = mkdtempSync(join(tmpdir(), 'jaga-ops-test-'));
  const opsDirectory = join(parent, 'nested', 'ops');
  vi.stubEnv(OPS_DIR_VARIABLE, opsDirectory);
  try {
    expect(prepareOpsDirectory()).toBeTruthy();
    expect(statSync(opsDirectory).isDirectory()).toBe(true);
  } finally {
    rmSync(parent, { recursive: true, force: true });
  }
});

it('rejects an operations path inside this repository', () => {
  vi.stubEnv(OPS_DIR_VARIABLE, fileURLToPath(new URL('../.ops-test-no-write', import.meta.url)));
  expect(() => prepareOpsDirectory()).toThrow(/outside the repository/);
});
