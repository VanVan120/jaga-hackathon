import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it, vi } from 'vitest';
import {
  EVIDENCE_DIR, platformPath,
  type PlatformChange, type PlatformConfig, type PlatformDependencies, type PlatformResources, type ShopLog,
} from '../../../../shared/src/contracts.ts';
import { makePrompt } from '../../brain/workers/investigator/evidence.ts';
import { investigate } from '../../brain/workers/investigator/index.ts';
import recordedAnswer from '../../brain/workers/investigator/recorded-answer.json';
import { createEvents } from '../api/events.ts';
import { createStateStore } from '../incidents/state.ts';
import { attachEvidenceCollector } from './index.ts';

const checkout = '/api/checkout';

async function captureEvidence({ t, error, logs, config = { version: 1, values: {} }, changes = [], failures = 1 }: {
  t: string;
  error: string;
  logs: ShopLog[];
  config?: PlatformConfig;
  changes?: PlatformChange[];
  failures?: number;
}) {
  const directory = mkdtempSync(join(tmpdir(), 'jaga-personal-data-'));
  const events = createEvents();
  const state = createStateStore(directory, events.publish);
  const transport: typeof fetch = async (input, options) => {
    expect(options?.method).toBe('GET');
    const path = new URL(String(input)).pathname;
    switch (path) {
      case platformPath('changes', 'prod'): return Response.json(changes);
      case platformPath('config', 'prod'): return Response.json(config);
      case platformPath('logs', 'prod'): return Response.json(logs);
      case platformPath('resources', 'prod'): return Response.json({
        disk_used_pct: 10, disk_used_mb: 2, quota_mb: 20, memory_mb: 30, uptime_s: 25, restarts_last_hour: 0,
      } satisfies PlatformResources);
      case platformPath('dependencies', 'prod'): return Response.json({
        payment_provider: { status: 'up', p95_ms: 3 }, database: { status: 'up', p95_ms: 1 },
      } satisfies PlatformDependencies);
      default: throw new Error(`Unexpected evidence request: ${path}`);
    }
  };
  const detach = attachEvidenceCollector({ state, subscribe: events.subscribe }, directory, transport);

  try {
    state.recordSamples(Array.from({ length: failures }, () => ({
      t, env: 'prod', journey: 'checkout', ok: false, duration_ms: 34, error,
    })));
    state.openIncident('prod');
    const { id } = state.snapshot().incidents[0];
    await vi.waitFor(() => expect(state.getIncident(id)?.status).toBe('investigating'), { timeout: 3_000 });
    const evidenceFile = (name: string) => readFileSync(join(directory, 'incidents', id, EVIDENCE_DIR, name), 'utf8');
    return {
      journeys: JSON.parse(evidenceFile('journeys.json')),
      errors: evidenceFile('errors.txt'),
      changes: JSON.parse(evidenceFile('changes.json')),
      config: evidenceFile('config_diff.txt'),
    };
  } finally {
    detach();
    rmSync(directory, { recursive: true, force: true });
  }
}

it('masks Malaysian personal data in journey errors and both shop log message fields', async () => {
  const t = new Date(Date.now() - 1_000).toISOString();
  const fixtures = [
    ['Mobile +60 12-345 6789', 'Mobile [PHONE]'],
    ['Mobile +60 (12) 345 6789', 'Mobile [PHONE]'],
    ['Mobile 011-2345 6789', 'Mobile [PHONE]'],
    ['Mobile +60129876543', 'Mobile [PHONE]'],
    ['Mobile 0179876543', 'Mobile [PHONE]'],
    ['Office +60 3-2345 6789', 'Office [PHONE]'],
    ['Contact ali.r+demo@example.test', 'Contact [EMAIL]'],
    ["Contact 'ali@example.test'", "Contact '[EMAIL]'"],
    ['Contact r&d@example.test', 'Contact [EMAIL]'],
    ['MyKad 900101-14-1231', 'MyKad [MYKAD]'],
    ['Card 4222222222222', 'Card [CARD]'],
    ['Card 4111-1111-1111-1111', 'Card [CARD]'],
    ['Card 4111 1111 1111 1111', 'Card [CARD]'],
    ['Card 4000000000000000006', 'Card [CARD]'],
    ['Card 4111111111111111 42 retries', 'Card [CARD] 42 retries'],
    ['Card 4111 1111 1111 1111 42 retries', 'Card [CARD] 42 retries'],
    ['Card 4111-1111-1111-1111 42 retries', 'Card [CARD] 42 retries'],
    ['42 retries for 4111-1111-1111-1111', '42 retries for [CARD]'],
    ['Cards 4111 1111 1111 1111 4012 8888 8888 1881', 'Cards [CARD] [CARD]'],
    ['Cards 4111-1111-1111-1111 4012-8888-8888-1881', 'Cards [CARD] [CARD]'],
    ['Invalid card 4111111111111112', 'Invalid card 4111111111111112'],
    ['Invalid card 4111 1111 1111 1112', 'Invalid card 4111 1111 1111 1112'],
    ['Too long 41111111111111110000', 'Too long 41111111111111110000'],
    ['Too long 4111-1111-1111-1111-0000', 'Too long 4111-1111-1111-1111-0000'],
    ['Too long 4111 1111 1111 1111 0000', 'Too long 4111 1111 1111 1111 0000'],
  ];
  const message = fixtures.map(([input]) => input).join('; ');
  const masked = fixtures.map(([, expected]) => expected).join('; ');
  const evidence = await captureEvidence({
    t, error: message,
    logs: [
      { t, route: checkout, level: 'error', status: 500, msg: 'Request failed', err: `Failure: ${message}` },
      { t, route: checkout, level: 'error', status: 500, msg: `Diagnostic: ${message}` },
    ],
  });

  expect(evidence.journeys.checkout[0].error).toBe(masked);
  expect(evidence.errors.split('\n')).toEqual([
    `first_seen=${t} count=1 ${checkout} ${JSON.stringify(`Failure: ${masked}`)}`,
    `first_seen=${t} count=1 ${checkout} ${JSON.stringify(`Diagnostic: ${masked}`)}`,
  ]);
});

it('masks fallback grouped journey errors when no shop error was logged', async () => {
  const t = new Date(Date.now() - 1_000).toISOString();
  const evidence = await captureEvidence({ t, error: 'Payment failed for 011-2345 6789', logs: [], failures: 3 });
  expect(evidence.errors).toBe(`first_seen=${t} count=3 checkout journey "Payment failed for [PHONE]"`);
});

it('preserves structured times, release, version, port, URL and setting name', async () => {
  const t = new Date(Date.now() - 1_000).toISOString();
  const epoch = 1_700_000_000_004; // This 13-digit value also passes Luhn.
  const url = 'http://127.0.0.1:4200';
  const setting = 'alerts.fixture@example.test';
  const route = `${checkout}/4222222222222`;
  const detail = { release: 17, previous_release: 16, version: 2, previous_version: 1, epoch_ms: epoch, port: 4200 };
  const config = { version: 2, values: { [setting]: '011-2345 6789', PAYMENT_URL: url, MAINTENANCE_AT: String(epoch) } };
  const log = { t, route, level: 'error', status: 500, msg: 'Checkout timed out' };
  const evidence = await captureEvidence({
    t, error: log.msg, logs: [log, log], config,
    changes: [
      { t, type: 'restart', actor: 'developer', detail },
      { t, type: 'config', actor: 'developer', detail: { key: setting, value: '011-2345 6789' } },
    ],
  });

  expect(evidence.journeys.checkout[0]).toMatchObject({ t, duration_ms: 34, error: log.msg });
  expect(evidence.changes).toEqual([
    { t, type: 'restart', actor: 'developer', detail },
    { t, type: 'config', actor: 'developer', detail: { key: setting, value: '011-2345 6789' } },
  ]);
  expect(JSON.parse(evidence.config.split('Current masked config\n')[1])).toEqual(config);
  expect(evidence.errors).toBe(`first_seen=${t} count=2 ${route} "Checkout timed out"`);
});

const historicalMessage = 'Contact ali.r+demo@example.test, mobile +60 (12) 345 6789, MyKad 900101-14-1231, card 4111-1111-1111-1111';
const maskedHistoricalMessage = 'Contact [EMAIL], mobile [PHONE], MyKad [MYKAD], card [CARD]';
const historicalTime = '2026-12-05T05:00:04.000Z';
const historicalPrefix = `first_seen=${historicalTime} count=2 ${checkout}/4222222222222 `;

function promptFrames(prompt: string) {
  return JSON.parse(prompt.slice(prompt.indexOf('\n\n['), prompt.lastIndexOf('\n\n'))) as
    { name: string; contents: string }[];
}

it('masks previously stored messages in the investigator digest and frames while preserving structured values', async () => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'jaga-redaction-prompt-')));
  try {
    const sample = { t: historicalTime, env: 'prod', journey: 'checkout', ok: false, duration_ms: 34, error: historicalMessage };
    const errorLine = historicalPrefix + JSON.stringify(`Legacy said "${historicalMessage}"`);
    const quotedRoutePrefix = `first_seen=${historicalTime} count=1 checkout "old route" `;
    const anotherError = quotedRoutePrefix + JSON.stringify(`Stored message\u2028${historicalMessage} `);
    const config = { version: 7, values: { PAYMENT_URL: 'http://127.0.0.1:4200', RAW_LABEL: errorLine } };
    writeFileSync(join(directory, 'journeys.json'), JSON.stringify({ menu: [], cart: [], checkout: [sample] }));
    writeFileSync(join(directory, 'errors.txt'), `${errorLine}\n${anotherError}`);
    writeFileSync(join(directory, 'config_diff.txt'), `Recorded config changes\n[]\nCurrent masked config\n${JSON.stringify(config)}`);

    const prompt = await makePrompt(directory);
    const digest = prompt.split('\n\n')[0];
    expect(digest).toContain(JSON.stringify(maskedHistoricalMessage));
    expect(digest).not.toContain(historicalMessage);
    const frames = promptFrames(prompt);
    const journeys = frames.find(({ name }) => name === 'journeys.json')!.contents;
    expect(journeys).toContain(JSON.stringify({ ...sample, error: maskedHistoricalMessage }));
    expect(journeys).not.toContain(historicalMessage);
    expect(frames.find(({ name }) => name === 'errors.txt')!.contents).toBe([
      historicalPrefix + JSON.stringify(`Legacy said "${maskedHistoricalMessage}"`),
      quotedRoutePrefix + JSON.stringify(`Stored message\u2028${maskedHistoricalMessage} `),
    ].join('\n'));
    expect(frames.find(({ name }) => name === 'config_diff.txt')!.contents).toContain(JSON.stringify(config));
    expect(readFileSync(join(directory, 'errors.txt'), 'utf8')).toBe(`${errorLine}\n${anotherError}`);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

it('masks an errors file supplied on the investigator retry', async () => {
  const ops = realpathSync(mkdtempSync(join(tmpdir(), 'jaga-redaction-retry-')));
  try {
    const directory = join(ops, 'incidents', 'test-shop', EVIDENCE_DIR);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(ops, 'test-responses.json'), JSON.stringify([
      { answer: { ...recordedAnswer, need_more_evidence: ['errors.txt'] } }, { answer: recordedAnswer },
    ]));
    const fakeCodex = fileURLToPath(new URL('../../brain/workers/investigator/fake-codex.mjs', import.meta.url));
    const result = await investigate(directory, {
      command: { file: process.execPath, args: [fakeCodex] },
      addEvidence: async (files) => {
        expect(files).toEqual(['errors.txt']);
        writeFileSync(join(directory, 'errors.txt'), historicalPrefix + JSON.stringify(historicalMessage));
      },
    });
    expect(result).toEqual({ ok: true, answer: recordedAnswer });
    const prompts = readFileSync(join(ops, 'test-invocations.jsonl'), 'utf8').trim().split('\n')
      .map((line) => JSON.parse(line).at(-1) as string);
    expect(prompts).toHaveLength(2);
    expect(promptFrames(prompts[0]).find(({ name }) => name === 'errors.txt')).toBeUndefined();
    expect(promptFrames(prompts[1]).find(({ name }) => name === 'errors.txt')!.contents)
      .toBe(historicalPrefix + JSON.stringify(maskedHistoricalMessage));
    expect(prompts[1]).not.toContain(historicalMessage);
  } finally {
    rmSync(ops, { recursive: true, force: true });
  }
});
