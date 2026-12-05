import { existsSync } from 'node:fs';
import { mkdtemp, readFile, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EVIDENCE_DIR, INVESTIGATOR_TIMEOUT_MS, type LiveEvent } from '../../../../../shared/src/contracts.ts';
import { investigate } from './index.ts';
import recordedAnswer from './recorded-answer.json';

const fakeCodex = fileURLToPath(new URL('./fake-codex.mjs', import.meta.url));
const command = { file: process.execPath, args: [fakeCodex] };
let opsDir: string;
let evidenceDir: string;

beforeEach(async () => {
  opsDir = await realpath(await mkdtemp(join(tmpdir(), 'jaga-investigator-test-')));
  evidenceDir = join(opsDir, 'incidents', 'shop-42', EVIDENCE_DIR);
  await mkdir(evidenceDir, { recursive: true });
  await writeFile(join(evidenceDir, 'README.md'), 'Release 2 was followed by checkout failures.');
  await writeFile(join(evidenceDir, 'changes.json'), 'Release 1 previously served successful checkouts.');
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(opsDir, { recursive: true, force: true });
});

async function arrange(responses: unknown[]) {
  await writeFile(join(opsDir, 'test-responses.json'), JSON.stringify(responses));
}

async function invocations(): Promise<string[][]> {
  return (await readFile(join(opsDir, 'test-invocations.jsonl'), 'utf8'))
    .trim().split('\n').map((line) => JSON.parse(line));
}

it('returns the recorded rollback recommendation in under 40 seconds with the read-only command', async () => {
  await arrange([{ answer: recordedAnswer }]);
  const started = performance.now();
  expect(await investigate(evidenceDir, { command })).toEqual({ ok: true, answer: recordedAnswer });
  expect(performance.now() - started).toBeLessThan(40_000);
  const [[...args]] = await invocations();
  expect(args.slice(0, 11)).toEqual([
    'exec', '-s', 'read-only', '--skip-git-repo-check', '--ignore-user-config',
    '-C', opsDir, '-m', 'gpt-6.2-sol', '-c', 'model_reasoning_effort="low"',
  ]);
  expect(args.slice(11, 17)).toEqual([
    '--output-schema', expect.any(String), '-o', expect.any(String), '--json', '--ephemeral',
  ]);
  expect(args[17]).toContain('Release 2 was followed by checkout failures.');
  expect(args[17]?.endsWith(evidenceDir)).toBe(true);
  expect(args).toHaveLength(18);
}, 40_000);

it('starts with stdin closed and returns promptly when Codex exits', async () => {
  await arrange([{ answer: recordedAnswer }]);
  expect(await investigate(evidenceDir, { command })).toEqual({ ok: true, answer: recordedAnswer });
  expect(existsSync(join(opsDir, 'test-stdin-ended-1'))).toBe(true);
}, 5_000);

it('passes investigator progress to an event stream before the process exits', async () => {
  await arrange([{ answer: recordedAnswer, wait: true }]);
  const stream = new PassThrough({ encoding: 'utf8' });
  const line = new Promise<string>((resolve) => stream.once('data', resolve));
  let completed = false;
  const pending = investigate(evidenceDir, {
    command,
    emit(event: LiveEvent<'investigator.progress'>) {
      stream.write('data: ' + JSON.stringify(event) + '\n\n');
    },
  }).finally(() => { completed = true; });
  try {
    const event = JSON.parse((await line).slice('data: '.length));
    expect(event).toMatchObject({
      type: 'investigator.progress',
      t: expect.any(String),
      payload: { incident_id: 'shop-42', attempt: 1, detail: 'Checking the shop data.' },
    });
    expect(completed).toBe(false);
  } finally {
    await writeFile(join(opsDir, 'test-release-1'), '');
    await pending;
    stream.destroy();
  }
}, 8_000);

it('stops each timed-out process at 60 seconds, retries once, and returns a failure', async () => {
  await arrange([{ wait: true }, { wait: true }]);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  let firstReady!: () => void;
  let secondReady!: () => void;
  const first = new Promise<void>((resolve) => { firstReady = resolve; });
  const second = new Promise<void>((resolve) => { secondReady = resolve; });
  const pending = investigate(evidenceDir, {
    command,
    emit(event) {
      if (event.payload.attempt === 1) firstReady();
      if (event.payload.attempt === 2) secondReady();
    },
  });
  await first;
  await vi.advanceTimersByTimeAsync(59_999);
  expect(await invocations()).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  await second;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(INVESTIGATOR_TIMEOUT_MS).toBe(60_000);
  expect(await pending).toEqual({ ok: false, reason: expect.stringContaining('60 seconds') });
  expect(await invocations()).toHaveLength(2);
  for (const attempt of [1, 2]) {
    const pid = Number(await readFile(join(opsDir, 'test-stdin-ended-' + attempt), 'utf8'));
    expect(() => process.kill(pid, 0)).toThrow();
  }
}, 8_000);

it('rejects malformed or invalid answers and retries only once', async () => {
  await arrange([{ raw: '{' }, { answer: { ...recordedAnswer, causes: [{ ...recordedAnswer.causes[0], likelihood: 'certain' }] } }]);
  expect(await investigate(evidenceDir, { command })).toEqual({ ok: false, reason: expect.any(String) });
  expect(await invocations()).toHaveLength(2);
});

it('rejects an action outside the catalog and mismatched action parameters', async () => {
  await arrange([
    { answer: { ...recordedAnswer, recommended_action: 'deploy_patch' } },
    { answer: { ...recordedAnswer, action_params: { version: 1 } } },
  ]);
  expect(await investigate(evidenceDir, { command })).toEqual({ ok: false, reason: expect.any(String) });
  expect(await invocations()).toHaveLength(2);
});

it('collects the requested evidence for the next run and refuses a third run', async () => {
  const request = { ...recordedAnswer, need_more_evidence: ['release_diff.patch'] };
  await arrange([{ answer: request }, { answer: request }]);
  const addEvidence = vi.fn(async () => {
    await writeFile(join(evidenceDir, 'release_diff.patch'), 'New evidence of the checkout regression.');
  });
  expect(await investigate(evidenceDir, { command, addEvidence })).toEqual({
    ok: false, reason: expect.stringContaining('more evidence'),
  });
  expect(addEvidence).toHaveBeenCalledExactlyOnceWith(['release_diff.patch']);
  const [first, second] = await invocations();
  expect(first.at(-1)).not.toContain('New evidence of the checkout regression.');
  expect(second.at(-1)).toContain('New evidence of the checkout regression.');
  expect(await invocations()).toHaveLength(2);
});

it('succeeds if the requested evidence resolves the diagnosis on the second run', async () => {
  await arrange([
    { answer: { ...recordedAnswer, need_more_evidence: ['release_diff.patch'] } },
    { answer: recordedAnswer },
  ]);
  const addEvidence = async () => {
    await writeFile(join(evidenceDir, 'release_diff.patch'), 'A checkout fix appeared in release 2.');
  };
  expect(await investigate(evidenceDir, { command, addEvidence })).toEqual({ ok: true, answer: recordedAnswer });
  expect(await invocations()).toHaveLength(2);
});

it('includes only the recognized evidence files and caps the Windows command size', async () => {
  await arrange([{ answer: recordedAnswer }]);
  await writeFile(join(evidenceDir, 'local-settings.txt'), 'EXCLUDE-THIS-CONTENT');
  await writeFile(join(evidenceDir, 'errors.txt'), '"'.repeat(100_000));
  await writeFile(join(evidenceDir, 'config_diff.txt'), 'PAYMENT_SECRET=MASK-THIS-VALUE');
  expect(await investigate(evidenceDir, { command })).toEqual({ ok: true, answer: recordedAnswer });
  const [args] = await invocations();
  expect(args.at(-1)).not.toContain('EXCLUDE-THIS-CONTENT');
  expect(args.at(-1)).not.toContain('MASK-THIS-VALUE');
  expect(args.at(-1)).toContain('truncated');
  expect(args.at(-1)?.length).toBeLessThan(16_000);
});
