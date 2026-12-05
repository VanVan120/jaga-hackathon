import React, { useEffect, useState } from 'react';
import { ACTION_NAMES, OWNER_LANGUAGES, TRUST_LEVELS, type TrustLevel } from '../../shared/src/contracts.ts';
import { ACTION_COPY } from '../../shared/src/copy.ts';
import counts from '../build-counts.json';
import { fixedAloneShare, type DashboardModel, type DashboardSession } from './dashboard-state.ts';
import { subscribeToLiveEvents } from './live-events.ts';
import { record, textField, timestamp } from './record-fields.ts';

const levels: Record<TrustLevel, string> = { shadow: 'Shadow', ask: 'L2 Ask permission', auto: 'L1 Automatic' };
const languages = { en: 'EN', ms: 'BM', zh: '中文' };
const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
const seconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });

interface PanelProps {
  model: DashboardModel;
  commands?: DashboardSession;
}

const drillStatuses = {
  started: 'Started', passed: 'Passed', failed: 'Failed', unknown: 'Result unavailable',
} as const;

interface DrillRow {
  sequence: number;
  t: string;
  runbookId: string;
  title?: string;
  status: keyof typeof drillStatuses;
}

function DrillLane({ runbooks }: { runbooks: DashboardModel['details']['runbooks'] }) {
  const [rows, setRows] = useState<DrillRow[]>([]);

  useEffect(() => {
    let lastSequence = 0;
    return subscribeToLiveEvents(({ events: [latest] }) => {
      if (!latest || latest.sequence <= lastSequence) return;
      lastSequence = latest.sequence;
      const { type, t, payload } = latest.event;
      if (payload.sample === true) return;
      if (type === 'state.reset') {
        setRows([]);
        return;
      }
      if (type !== 'drill.started' && type !== 'drill.finished') return;

      const runbook = record(payload.runbook);
      const runbookId = textField(payload.runbook_id) ?? textField(runbook?.id);
      if (!runbookId || !timestamp(t)) return;

      const title = textField(runbook?.title) ?? textField(payload.title);
      const status = type === 'drill.started' ? 'started'
        : payload.passed === true ? 'passed' : payload.passed === false ? 'failed' : 'unknown';
      setRows((previous) => [{ sequence: latest.sequence, t, runbookId, title, status }, ...previous]);
    });
  }, []);

  return (
    <div className="drill-lane" role="region" aria-labelledby="drill-lane-title">
      <h3 id="drill-lane-title">Fire drills</h3>
      <div aria-live="polite" aria-relevant="additions">
        {rows.length ? (
          <ol className="drill-lane-list">
            {rows.map(({ sequence, t, runbookId, title, status }) => (
              <li key={sequence}>
                <strong>{runbooks.find(({ id }) => id === runbookId)?.title ?? title ?? `Runbook ${runbookId}`}</strong>
                <span className="drill-status" data-status={status}>{drillStatuses[status]}</span>
                <time dateTime={t}>{time.format(new Date(t))}</time>
              </li>
            ))}
          </ol>
        ) : <p>No drills yet</p>}
      </div>
    </div>
  );
}

export function TrustLadder({ model, commands }: PanelProps) {
  return (
    <>
      <h2 className="pane-title">Trust ladder</h2>
      {model.details.runbooks.length === 0 && <p>No runbooks yet</p>}
      <ol className="trust-track" aria-label="Trust levels">
        {TRUST_LEVELS.map((level) => {
          const runbooks = model.details.runbooks.filter((runbook) => runbook.level === level);
          return (
            <li className="trust-stage" data-level={level} data-occupied={runbooks.length > 0} key={level}>
              <p className="trust-stage-name">{levels[level]}</p>
              <ul className="trust-stage-markers">
                {runbooks.map((runbook) => (
                  <li className="trust-marker" key={runbook.id}>
                    <strong>{runbook.title ?? `Runbook ${runbook.id}`}</strong>
                    <dl className="trust-marker-counts">
                      <div><dt>Successes in a row</dt><dd>{runbook.successes_in_a_row ?? '—'}</dd></div>
                      <div><dt>Drills passed</dt><dd>{runbook.drills_passed ?? '—'}</dd></div>
                    </dl>
                  </li>
                ))}
              </ul>
            </li>
          );
        })}
      </ol>
      <DrillLane runbooks={model.details.runbooks} />
      <div className="tab-cards">
        {model.details.runbooks.map((runbook) => {
          const status = model.drillRequests[runbook.id];
          const error = status === 'unavailable' || status === 'failed';
          return (
            <article className="tab-card" key={runbook.id}>
              <h3>{runbook.title ?? `Runbook ${runbook.id}`}</h3>
              <p className="trust-level">{runbook.level ? levels[runbook.level] : 'Trust level unavailable'}</p>
              <dl className="tab-counts">
                <div><dt>Verified in a row</dt><dd>{runbook.successes_in_a_row ?? '—'}</dd></div>
                <div><dt>Real successes</dt><dd>{runbook.real_successes ?? '—'}</dd></div>
                <div><dt>Drills passed</dt><dd>{runbook.drills_passed ?? '—'}</dd></div>
              </dl>
              {runbook.history.length ? (
                <ol className="tab-history">
                  {runbook.history.map(({ from, to, t }) => {
                    const direction = TRUST_LEVELS.indexOf(to) > TRUST_LEVELS.indexOf(from) ? 'Promoted' : 'Demoted';
                    return <li key={`${t}-${from}-${to}`}><time dateTime={t}>{time.format(new Date(t))}</time> {`${direction} from ${levels[from]} to ${levels[to]}`}</li>;
                  })}
                </ol>
              ) : <p>No trust changes yet</p>}
              <button type="button" disabled={!commands || status === 'pending'} onClick={() => void commands?.runDrill(runbook.id)}>
                {status === 'pending' ? 'Starting drill…' : 'Run drill'}
              </button>
              {status === 'requested' && <p role="status">Drill requested.</p>}
              {error && (
                <p className="command-error" role="alert">
                  Could not start the drill. Try again.{status === 'unavailable' && ' Drills are unavailable on this server right now.'}
                </p>
              )}
            </article>
          );
        })}
        <article className="tab-card">
          <h3>L3 Restricted: never, even with approval</h3>
          <ul>
            <li>Customer data</li>
            <li>Secrets</li>
            <li>Files outside the app</li>
            <li>Messages to customers</li>
            <li>A third action in one incident</li>
          </ul>
        </article>
      </div>
    </>
  );
}

export function Learning({ model }: PanelProps) {
  const repairs = model.incidents.flatMap((incident) => incident.status === 'resolved' && incident.time_to_repair_s !== undefined
    ? [{ ...incident, repair: incident.time_to_repair_s }] : []);
  repairs.sort((a, b) => Date.parse(a.opened_at) - Date.parse(b.opened_at));
  const longest = Math.max(0, ...repairs.map(({ repair }) => repair)) || 1;
  return (
    <>
      <h2 className="pane-title">Learning</h2>
      <p className="fixed-alone"><strong>{fixedAloneShare(model)}</strong> of incidents fixed alone</p>
      <h3>Repair time per incident</h3>
      {repairs.length > 0 ? (
        <ol className="repair-chart">
          {repairs.map(({ id, repair, human_needed }) => (
            <li key={id}>
              <span title={`Incident ${id}`}>{`Incident ${id.length > 24 ? id.slice(0, 8) : id}`}</span>
              <div className="repair-track">
                <span className="repair-fill" aria-hidden="true" style={{ width: `${repair / longest * 100}%` }} />
                <strong>{`${seconds.format(repair)} s`}</strong>
              </div>
              <span>{human_needed === undefined ? 'Approval status unavailable' : human_needed ? 'asked the owner' : 'fixed alone'}</span>
            </li>
          ))}
        </ol>
      ) : <p>No completed repairs yet</p>}
    </>
  );
}

function auditLabel({ type, action, ok, decision }: Record<string, unknown>): string {
  const catalogAction = ACTION_NAMES.find((name) => name === action);
  const repair = catalogAction && (catalogAction === 'escalate_to_human' ? 'ask for help' : ACTION_COPY[catalogAction].en);
  switch (type) {
    case 'proposal':
      if (ok === false) return 'Repair proposal could not proceed';
      return repair ? `Proposed to ${repair}` : 'Proposed a repair';
    case 'approval':
      if (decision === 'approve') return 'Owner approved the repair';
      if (decision === 'deny') return 'Owner declined the repair';
      return 'Owner answered';
    case 'action':
      if (ok === false) return repair ? `Could not ${repair}` : 'Repair attempt failed';
      return repair ? `Took action to ${repair}` : 'Repair attempted';
    case 'undo':
      if (ok === true) return 'Undid the repair';
      return ok === false ? 'Could not undo the repair' : 'Undo attempt recorded';
    case 'verification':
      if (ok === true) return 'Shop checks passed';
      return ok === false ? 'Shop checks failed' : 'Shop checks recorded';
    case 'reset': return 'Demo reset';
    default: return 'Shop activity recorded';
  }
}

export function AuditLog({ model }: PanelProps) {
  return (
    <>
      <h2 className="pane-title">Audit log</h2>
      {model.details.audit.length > 0 ? (
        <ol className="tab-history">
          {model.details.audit.map((entry, index) => (
            <li key={`${entry.t}-${index}`}><time dateTime={entry.t}>{time.format(new Date(entry.t))}</time> {auditLabel(entry)}</li>
          ))}
        </ol>
      ) : <p>No audit entries yet</p>}
    </>
  );
}

export function Reports({ model, commands }: PanelProps) {
  const { reportLanguage, details } = model;
  return (
    <>
      <h2 className="pane-title">Reports</h2>
      <div className="language-buttons" role="group" aria-label="Report language">
        {OWNER_LANGUAGES.map((language) => (
          <button key={language} type="button" aria-pressed={reportLanguage === language} disabled={!commands}
            onClick={() => commands?.selectReportLanguage(language)}>{languages[language]}</button>
        ))}
      </div>
      {details.reports.length > 0 ? (
        <div className="tab-cards">
          {details.reports.map(({ id, incidentId, text }) => (
            <article className="tab-card" key={id}>
              <h3>{incidentId ? `Incident ${incidentId}` : `Report ${id}`}</h3>
              {text[reportLanguage] ? <p className="report-text" lang={reportLanguage}>{text[reportLanguage]}</p>
                : <p>Report text is unavailable in this language.</p>}
            </article>
          ))}
        </div>
      ) : <p>No reports yet</p>}
    </>
  );
}

export function HowWeBuilt() {
  return (
    <>
      <h2 className="pane-title">How we built</h2>
      <dl className="tab-counts">
        <div><dt>Tasks logged</dt><dd>{counts.tasks}</dd></div>
        <div><dt>Git commits</dt><dd>{counts.commits}</dd></div>
      </dl>
      <h3>Codex workers</h3>
      <dl className="tab-cards worker-cards">
        <div className="tab-card"><dt>Investigator</dt><dd>Recommends a repair from the evidence. It cannot change anything, cannot reach the network.</dd></div>
        <div className="tab-card"><dt>Runbook writer</dt><dd>Improves the runbook wording. May write only to a drafts folder.</dd></div>
        <div className="tab-card"><dt>Report writer</dt><dd>Writes incident reports in three languages. May write only to a reports folder.</dd></div>
        <div className="tab-card"><dt>Patch engineer (Stretch)</dt><dd>Reproduces a bug, repairs it and runs tests after a rollback. May write only inside a separate working copy of the app.</dd></div>
      </dl>
    </>
  );
}
