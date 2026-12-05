import { appendFileSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { AUDIT_TAIL_LIMIT } from '../../../../shared/src/contracts.ts';

type AuditType = 'proposal' | 'approval' | 'action' | 'undo' | 'verification' | 'reset';
type AuditLine = Record<string, unknown> & { t: string; type: AuditType };

export function createAuditLog(opsDirectory: string) {
  const file = join(opsDirectory, 'audit.jsonl');

  function checkFile() {
    const entry = lstatSync(file, { throwIfNoEntry: false });
    if (entry && !entry.isFile()) throw new Error('Invalid audit file');
    return !!entry;
  }

  let lines: AuditLine[] = [];
  if (checkFile()) {
    for (const line of readFileSync(file, 'utf8').trim().split('\n').filter(Boolean)) {
      const entry = JSON.parse(line) as AuditLine;
      if (entry.type === 'reset') lines = [];
      else lines.push(entry);
    }
    lines = lines.slice(-AUDIT_TAIL_LIMIT);
  }

  function append(type: AuditType, fields: Record<string, unknown> = {}) {
    checkFile();
    const line: AuditLine = { ...fields, type, t: new Date().toISOString() };
    appendFileSync(file, `${JSON.stringify(line)}\n`, { mode: 0o600 });
    if (type === 'reset') lines = [];
    else lines = [...lines, line].slice(-AUDIT_TAIL_LIMIT);
  }

  return { append, tail: () => structuredClone(lines) };
}
