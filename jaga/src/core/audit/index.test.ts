import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { AUDIT_TAIL_LIMIT } from '../../../../shared/src/contracts.ts';
import { createAuditLog, verifyAuditChain } from './index.ts';

let directory: string;
let file: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'jaga-audit-test-'));
  file = join(directory, 'audit.jsonl');
});

afterEach(() => rmSync(directory, { recursive: true, force: true }));

function readLines() {
  return readFileSync(file, 'utf8').trimEnd().split('\n');
}

function sha256(line: string) {
  return 'sha256:' + createHash('sha256').update(line).digest('hex');
}

it('writes sequential JSONL records with SHA-256 of the exact previous record bytes', () => {
  const audit = createAuditLog(directory);
  audit.append('proposal', { detail: 'Pembayaran 支付', seq: 99, prev_hash: 'override' });
  audit.append('approval', { decision: 'approve' });
  audit.append('action', { ok: true });
  const [proposal, approval, action] = readLines();

  expect(JSON.parse(proposal)).toMatchObject({ type: 'proposal', seq: 1, prev_hash: null, detail: 'Pembayaran 支付' });
  expect(JSON.parse(approval)).toMatchObject({ type: 'approval', seq: 2, prev_hash: sha256(proposal), decision: 'approve' });
  expect(JSON.parse(action)).toMatchObject({ type: 'action', seq: 3, prev_hash: sha256(approval), ok: true });
  expect(verifyAuditChain(directory)).toBeUndefined();
});

it('reports the first broken link when any earlier record changes, including whitespace', () => {
  const audit = createAuditLog(directory);
  for (let i = 0; i < 4; i++) audit.append('action', { detail: 'before', index: i });
  const original = readLines();

  for (let i = 0; i < original.length - 1; i++) {
    const edited = original.slice();
    edited[i] = edited[i].replace('before', 'after') + ' ';
    writeFileSync(file, edited.join('\n') + '\n');
    expect(verifyAuditChain(directory)).toEqual({
      line: i + 2, reason: 'prev_hash', record: JSON.parse(original[i + 1]),
    });
  }
});

it('does not rehash an externally edited head before appending its successor', () => {
  const audit = createAuditLog(directory);
  audit.append('proposal', { ok: true });
  const [before] = readLines();
  writeFileSync(file, before.replace('"ok":true', '"ok":false') + '\n');
  audit.append('action');

  expect(verifyAuditChain(directory)).toMatchObject({ line: 2, reason: 'prev_hash' });
});

it.each([
  ['not valid JSON', 'record', null],
  ['null', 'record', null],
  ['{"type":"undo","seq":7,"prev_hash":null}', 'seq', { type: 'undo', seq: 7, prev_hash: null }],
  ['{"type":"undo"}', 'seq', { type: 'undo' }],
] as const)('shows where a malformed, out-of-sequence or unchained record starts (%s)', (bad, reason, record) => {
  createAuditLog(directory).append('action');
  writeFileSync(file, readFileSync(file, 'utf8') + bad + '\n');
  expect(verifyAuditChain(directory)).toEqual({ line: 2, reason, record });
});

it('keeps chained records through reset and reopen while exposing only the post-reset tail', () => {
  const first = createAuditLog(directory);
  first.append('proposal');
  first.append('reset');
  expect(first.tail()).toEqual([]);
  const beforeReopen = readFileSync(file, 'utf8');
  const reopened = createAuditLog(directory);
  expect(reopened.tail()).toEqual([]);
  for (let i = 0; i <= AUDIT_TAIL_LIMIT; i++) reopened.append('action', { incident_id: `test-${i}` });

  expect(readFileSync(file, 'utf8').startsWith(beforeReopen)).toBe(true);
  const [proposal, reset, firstAfterReset] = readLines();
  expect(JSON.parse(reset)).toMatchObject({ type: 'reset', seq: 2, prev_hash: sha256(proposal) });
  expect(JSON.parse(firstAfterReset)).toMatchObject({ type: 'action', seq: 3, prev_hash: sha256(reset) });
  expect(reopened.tail()).toHaveLength(AUDIT_TAIL_LIMIT);
  expect(reopened.tail()[0]).toMatchObject({ incident_id: 'test-1', seq: 4 });
  expect(createAuditLog(directory).tail()).toEqual(reopened.tail());
  expect(verifyAuditChain(directory)).toBeUndefined();
});

it('retains legacy rows and anchors new rows to the exact preceding legacy record', () => {
  expect(verifyAuditChain(directory)).toBeUndefined();
  const first = '{"t":"2026-12-05T02:00:00.000Z","type":"proposal"}';
  const second = ' { "t": "2026-12-05T02:00:01.000Z", "type": "approval" } ';
  writeFileSync(file, first + '\r\n' + second);
  expect(verifyAuditChain(directory)).toBeUndefined();

  const audit = createAuditLog(directory);
  expect(audit.tail()).toEqual([JSON.parse(first), JSON.parse(second)]);
  audit.append('action', { ok: true });
  const content = readFileSync(file, 'utf8');
  expect(content.startsWith(first + '\r\n' + second + '\n')).toBe(true);
  const appended = JSON.parse(content.split('\n')[2]);
  expect(appended).toMatchObject({ type: 'action', seq: 3, prev_hash: sha256(second), ok: true });
  expect(verifyAuditChain(directory)).toBeUndefined();
});

it('extends the same chain when two handles interleave appends and reset', () => {
  const first = createAuditLog(directory);
  const second = createAuditLog(directory);
  first.append('proposal');
  second.append('approval');
  first.append('reset');
  second.append('action');

  const bytes = readLines();
  const records = bytes.map((line) => JSON.parse(line));
  expect(records.map(({ seq, prev_hash }) => [seq, prev_hash])).toEqual([
    [1, null],
    [2, sha256(bytes[0])],
    [3, sha256(bytes[1])],
    [4, sha256(bytes[2])],
  ]);
  expect(second.tail()).toEqual([records[3]]);
  expect(verifyAuditChain(directory)).toBeUndefined();
});

it('ignores blank legacy lines for sequence and hash while reporting physical line numbers', () => {
  const first = '{"t":"2026-12-05T02:00:00.000Z","type":"proposal"}';
  const second = '{"t":"2026-12-05T02:00:01.000Z","type":"approval"}';
  writeFileSync(file, `${first}\n \t\r\n${second}\n\n`);
  const audit = createAuditLog(directory);
  expect(audit.tail()).toEqual([JSON.parse(first), JSON.parse(second)]);
  audit.append('action');
  expect(audit.tail()[2]).toMatchObject({ type: 'action', seq: 3, prev_hash: sha256(second) });
  expect(verifyAuditChain(directory)).toBeUndefined();

  const content = readFileSync(file, 'utf8');
  writeFileSync(file, content.replace(second, second.replace('approval', 'proposal')));
  expect(verifyAuditChain(directory)).toMatchObject({ line: 5, reason: 'prev_hash' });
});
