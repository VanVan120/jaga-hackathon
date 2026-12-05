import { createHash } from 'node:crypto';
import { appendFileSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUDIT_TAIL_LIMIT } from '../../../../shared/src/contracts.ts';

type AuditType = 'proposal' | 'approval' | 'action' | 'undo' | 'verification' | 'reset';
type AuditLine = Record<string, unknown> & { t: string; type: AuditType };
type AuditChainBreak = {
  line: number;
  reason: 'record' | 'seq' | 'prev_hash';
  record: Record<string, unknown> | null;
};

const auditFileName = 'audit.jsonl';
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function auditFileInfo(file: string) {
  const entry = lstatSync(file, { throwIfNoEntry: false });
  if (entry && !entry.isFile()) throw new Error('Invalid audit file');
  return entry;
}

function readAuditFile(file: string) {
  return auditFileInfo(file) ? readFileSync(file) : Buffer.alloc(0);
}

function* recordBytes(contents: Buffer) {
  let start = 0;
  while (start < contents.length) {
    const newline = contents.indexOf(0x0a, start);
    const end = newline === -1 ? contents.length : newline;
    const carriageReturn = end > start && contents[end - 1] === 0x0d;
    yield contents.subarray(start, carriageReturn ? end - 1 : end);
    start = end + 1;
  }
}

function blankLine(bytes: Buffer) {
  return bytes.every((byte) => byte === 0x20 || byte === 0x09 || byte === 0x0d);
}

function readRecord(bytes: Buffer): Record<string, unknown> {
  const record: unknown = JSON.parse(utf8.decode(bytes));
  if (!record || typeof record !== 'object' || Array.isArray(record)) throw new Error('Invalid audit record');
  return record as Record<string, unknown>;
}

function hashRecord(record: Buffer | string) {
  return 'sha256:' + createHash('sha256').update(record).digest('hex');
}

// Legacy records may precede the chain. The first hashed link covers their final record.
export function verifyAuditChain(opsDirectory: string): AuditChainBreak | undefined {
  const contents = readAuditFile(join(opsDirectory, auditFileName));
  let line = 0;
  let seq = 0;
  let prevHash: string | null = null;
  let chained = false;
  for (const bytes of recordBytes(contents)) {
    line++;
    if (blankLine(bytes)) continue;
    seq++;
    let record: Record<string, unknown>;
    try {
      record = readRecord(bytes);
    } catch {
      return { line, reason: 'record', record: null };
    }

    chained ||= Object.hasOwn(record, 'seq') || Object.hasOwn(record, 'prev_hash');
    if (chained) {
      if (record.seq !== seq) return { line, reason: 'seq', record };
      if (record.prev_hash !== prevHash) return { line, reason: 'prev_hash', record };
    }
    prevHash = hashRecord(bytes);
  }
}

export function createAuditLog(opsDirectory: string) {
  const file = join(opsDirectory, auditFileName);
  let fileBytes = 0;
  let needsNewline = false;
  let lines: AuditLine[] = [];
  let seq = 0;
  let prevHash: string | null = null;

  function syncAppendedRecords(contents: Buffer) {
    const records = [...recordBytes(contents)].filter((bytes) => !blankLine(bytes));
    // Retain the known predecessor on edits or truncations with no new record.
    if (records.length > seq) {
      const entries = records.map((bytes) => readRecord(bytes) as AuditLine);
      const lastReset = entries.findLastIndex((entry) => entry.type === 'reset');
      lines = entries.slice(Math.max(lastReset + 1, entries.length - AUDIT_TAIL_LIMIT));
      seq = records.length;
      prevHash = hashRecord(records[records.length - 1]);
    }
    fileBytes = contents.length;
    needsNewline = fileBytes > 0 && contents[fileBytes - 1] !== 0x0a;
  }

  syncAppendedRecords(readAuditFile(file));

  function append(type: AuditType, fields: Record<string, unknown> = {}) {
    if ((auditFileInfo(file)?.size ?? 0) !== fileBytes) syncAppendedRecords(readAuditFile(file));
    const line: AuditLine = { ...fields, type, t: new Date().toISOString(), seq: seq + 1, prev_hash: prevHash };
    const serialized = JSON.stringify(line);
    const entry = `${needsNewline ? '\n' : ''}${serialized}\n`;
    appendFileSync(file, entry, { mode: 0o600 });
    fileBytes += Buffer.byteLength(entry);
    seq++;
    prevHash = hashRecord(serialized);
    needsNewline = false;
    if (type === 'reset') lines = [];
    else lines = [...lines, line].slice(-AUDIT_TAIL_LIMIT);
  }

  return { append, tail: () => structuredClone(lines) };
}
