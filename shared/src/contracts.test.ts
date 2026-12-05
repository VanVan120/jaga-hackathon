import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ACTION_NAMES,
  AUDIT_TAIL_LIMIT,
  EVENT_TYPES,
  JAGA_PATHS,
  PORTS,
  TIMINGS,
} from './contracts.ts';
import { ACTION_COPY, BUTTON_COPY, OWNER_COPY, SAFETY_COPY } from './copy.ts';

describe('section 4 contracts', () => {
  it('keeps the reserved ports and timing windows', () => {
    expect(PORTS).toEqual({
      shop: { prod: 4000, staging: 4100 },
      payment: { prod: 4200, staging: 4210 },
      jaga: 4300,
      world: 4500,
      dashboard: 5173,
    });
    expect(TIMINGS).toEqual({
      prod: { journey_interval_ms: 2000, failures_to_open: 3, verify_hold_ms: 15000, verify_timeout_ms: 45000 },
      staging: { journey_interval_ms: 1000, failures_to_open: 2, verify_hold_ms: 5000, verify_timeout_ms: 20000 },
    });
    expect(AUDIT_TAIL_LIMIT).toBe(50);
  });

  it('lists every event and action from the plan', () => {
    expect(JAGA_PATHS.stream).toBe('/api/stream');
    expect(EVENT_TYPES).toEqual([
      'journey.sample',
      'incident.opened',
      'incident.step',
      'investigator.progress',
      'approval.requested',
      'approval.decided',
      'action.started',
      'action.finished',
      'verify.passed',
      'verify.failed',
      'incident.resolved',
      'incident.escalated',
      'runbook.created',
      'drill.started',
      'drill.finished',
      'ladder.changed',
      'owner.message',
      'report.ready',
      'state.reset',
    ]);
    expect(ACTION_NAMES).toEqual([
      'rollback_release',
      'restore_config',
      'restart_service',
      'free_disk_space',
      'set_flag',
      'escalate_to_human',
    ]);
  });

  it('matches each translated owner message, action, safety line, and button', () => {
    const plan = readFileSync(new URL('../../docs/plan.md', import.meta.url), 'utf8');
    const section = plan.split('### 4.6 Owner copy. Use exactly')[1]?.split('## 5.')[0] ?? '';
    const rows = section.split('\n').filter((row) => row.startsWith('|'));
    function textFor(key: string) {
      const row = rows.find((candidate) => candidate.startsWith(`| ${key} |`));
      if (!row) throw new Error(`Missing copy table entry for ${key}`);
      const [en, ms, zh] = row.split('|').slice(2, 5).map((cell) => cell.trim());
      return { en, ms, zh };
    }

    const ownerKeys = ['detected', 'ask', 'fixed', 'auto_fixed', 'not_ours', 'back_to_normal', 'escalate', 'reminder', 'promoted'];
    expect(Object.keys(OWNER_COPY)).toEqual(ownerKeys);
    for (const key of ownerKeys as Array<keyof typeof OWNER_COPY>) {
      expect(OWNER_COPY[key]).toEqual(textFor(`\`${key}\``));
    }
    const actionKeys = ['rollback_release', 'restore_config', 'restart_service', 'free_disk_space', 'set_flag'];
    expect(Object.keys(ACTION_COPY)).toEqual(actionKeys);
    expect(Object.keys(SAFETY_COPY)).toEqual(actionKeys);
    const reversible = textFor('`rollback_release`, `restore_config`, `set_flag`');
    for (const key of actionKeys as Array<keyof typeof ACTION_COPY>) {
      expect(ACTION_COPY[key]).toEqual(textFor(key === 'set_flag' ? '`set_flag` for `pay_at_pickup`' : `\`${key}\``));
      const safety = key === 'restart_service' || key === 'free_disk_space'
        ? rows.filter((row) => row.startsWith(`| \`${key}\` |`))[1]
        : undefined;
      if (key === 'restart_service' || key === 'free_disk_space') {
        if (!safety) throw new Error(`Missing safety table entry for ${key}`);
        const [en, ms, zh] = safety.split('|').slice(2, 5).map((cell) => cell.trim());
        expect(SAFETY_COPY[key]).toEqual({ en, ms, zh });
      } else {
        expect(SAFETY_COPY[key]).toEqual(reversible);
      }
    }
    expect(BUTTON_COPY).toEqual({
      approve: { en: 'Approve', ms: 'Luluskan', zh: '批准' },
      deny: { en: 'No', ms: 'Tidak', zh: '不同意' },
      undo: { en: 'Undo', ms: 'Batalkan', zh: '撤销' },
    });
  });
});
