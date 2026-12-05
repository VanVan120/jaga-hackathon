import {
  DEPENDENCY_NAMES, JOURNEY_NAMES, SECRET_KEY_PARTS, SECRET_MASK, SIGNATURE_CHANGE_MINUTES, type PlatformChange, type PlatformConfig,
} from '../../../../shared/src/contracts.ts';
import { evidenceRedactor, maskPersonalText } from './redaction.ts';
import type { JourneySample } from '../watcher/journeys.ts';

const emptyConfig: PlatformConfig = { version: 0, values: {} };

const secretAssignment = new RegExp(String.raw`(?:${SECRET_KEY_PARTS.join('|')})["'\w.-]*\s*(?:\]\s*)?[:=]`, 'i');
const quotedAssignment = /"([^"\r\n]*)"\s*(?:\]\s*)?[:=]|'([^'\r\n]*)'\s*(?:\]\s*)?[:=]/g;
const groupedErrorPrefix = /^first_seen=\S+ count=\d+ /;

export function maskSecretLine(line: string) {
  // Grouped error messages can contain another layer of JSON escaping.
  const decoded = line.replace(/\\+u([a-f0-9]{4})/gi, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16))).replace(/\\+(["'])/g, '$1');
  if (secretAssignment.test(decoded)) return SECRET_MASK;
  for (const match of decoded.matchAll(quotedAssignment)) {
    const key = (match[1] ?? match[2]).toUpperCase();
    if (SECRET_KEY_PARTS.some(part => key.includes(part))) return SECRET_MASK;
  }
  return line;
}

export function maskLine(line: string) {
  const secretMasked = maskSecretLine(line);
  if (secretMasked !== line) return secretMasked;
  // Older evidence stores the error as JSON after the timestamp, count and route.
  if (!groupedErrorPrefix.test(line) || !line.endsWith('"')) return line;
  // Skip the final quote. Quotes inside the JSON string have a preceding backslash.
  const bodyStart = line.lastIndexOf(' "', line.length - 3) + 1;
  if (!bodyStart) return line;
  try {
    const message: string = JSON.parse(line.slice(bodyStart));
    const masked = maskPersonalText(message);
    return masked === message ? line : line.slice(0, bodyStart) + JSON.stringify(masked);
  } catch {
    return line;
  }
}

function json(text: string | undefined) {
  try { return JSON.parse(text ?? '', (_key, value: unknown) => typeof value === 'string' ? maskSecretLine(value) : value); } catch { return undefined; }
}

export function journeyView(text: string | undefined, errors: string | undefined) {
  const data = json(text);
  if (!data || !JOURNEY_NAMES.every(name => Array.isArray(data[name]))) return;
  const mask = evidenceRedactor(emptyConfig, [], data);
  const record = (sample: JourneySample) => JSON.stringify(mask.value(sample, 'error'));
  const all: JourneySample[] = [];
  const streaks = [];
  const passing = [];
  for (const name of JOURNEY_NAMES) {
    const samples = (data[name] as JourneySample[]).filter(sample =>
      sample && sample.journey === name && typeof sample.ok === 'boolean' && Number.isFinite(Date.parse(sample.t)))
      .sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
    all.push(...samples);
    const healthyIndex = samples.findLastIndex(sample => sample.ok);
    const failures = samples.slice(healthyIndex + 1);
    if (failures.length) streaks.push({name, failures, healthy: samples[healthyIndex]});
    else if (samples.length) passing.push(name);
  }
  if (!streaks.length) {
    const records = all.sort((a, b) => Date.parse(b.t) - Date.parse(a.t)).map(record);
    return {contents: ['Failing journeys: none recorded', ...records].join('\n'), firstError: NaN,
      firstFailure: NaN, lastHealthy: NaN, digest: ['No current failures recorded.']};
  }

  const first = Math.min(...streaks.map(s => Date.parse(s.failures[0].t)));
  const earliest = streaks.find(s => Date.parse(s.failures[0].t) === first)!;
  const lastHealthy = earliest.healthy ? Date.parse(earliest.healthy.t) : -Infinity;
  const times = [...(errors ?? '').matchAll(/^first_seen=(\S+)/gm)].map(match => Date.parse(match[1]));
  const firstError = Math.min(first, ...times.filter(time => time > lastHealthy));
  const newest = all.sort((a,b) => Date.parse(b.t) - Date.parse(a.t));
  const digest = streaks.map(({name, failures, healthy}) => {
    const latest = failures.at(-1)!;
    return JSON.stringify({
      journey: name, first_failure: failures[0].t, latest_failure: latest.t,
      error: typeof latest.error === 'string' ? mask.freeText(latest.error) : mask.value(latest.error),
      ...(healthy && {last_healthy: healthy.t}),
    });
  });
  const lines = [
    'Failing journeys: ' + streaks.map(s => s.name + ' (' + s.failures.length + ' consecutive failures)').join(', '),
    ...(passing.length ? ['Passing journeys: ' + passing.join(', ')] : []),
    'First error: ' + new Date(firstError).toISOString(),
    ...streaks.filter(s => s.healthy).map(s => 'Last healthy ' + s.name + ': ' + new Date(s.healthy!.t).toISOString()),
    ...newest.map(record),
  ];
  return { contents: lines.join('\n'), firstError, firstFailure: first, lastHealthy, digest };
}

type Window = ReturnType<typeof journeyView>;

function changeList(changes: PlatformChange[], window: Window, config = emptyConfig) {
  const mask = evidenceRedactor(config, changes);
  const sorted = [...changes].sort((a,b) => Date.parse(b.t) - Date.parse(a.t));
  const lines = (rows: PlatformChange[]) => rows.map(row =>
    (row.actor === 'jaga' ? 'Earlier repair by Jaga: ' : '') + JSON.stringify(mask.value(row))).join('\n') || '(none)';
  if (!window || !Number.isFinite(window.firstError)) return lines(sorted);
  const start = Math.max(window.lastHealthy, window.firstError - SIGNATURE_CHANGE_MINUTES * 60_000);
  return [
    'Changes shortly before first error (newest first)', lines(sorted.filter(row => {
      const t = Date.parse(row.t);
      return t >= start && t < window.firstError;
    })),
    'Older changes', lines(sorted.filter(row => Date.parse(row.t) < start)),
    'At or after first error', lines(sorted.filter(row => Date.parse(row.t) >= window.firstError)),
  ].join('\n');
}

function isChangeList(value: unknown): value is PlatformChange[] {
  return Array.isArray(value) && value.every(row =>
    row && typeof row.type === 'string' && Number.isFinite(Date.parse(row.t)) && row.detail && typeof row.detail === 'object');
}

export function changesView(text: string, window: Window) {
  const changes = json(text);
  if (isChangeList(changes)) return changeList(changes, window);
}

export function configView(text: string, window: Window) {
  const [history, current] = text.split(/\r?\nCurrent masked config\r?\n/);
  const config = json(current);
  const changes = json(history.replace(/^Recorded config changes\s*/, ''));
  if (!config?.values || !isChangeList(changes)) return;
  const mask = evidenceRedactor(config, changes);
  return 'Current masked config\n' + JSON.stringify(mask.value(config)) + '\n' + changeList(changes, window, config);
}

// The platform emits entire old and new files as unified hunks. Keep the
// added/removed lines with no matching counterpart in the same hunk.
export function diffView(text: string) {
  const result: string[] = [];
  let body: string[] = [];
  function flush() {
    const counts = new Map<string, number>();
    for (const line of body) {
      const content = line.slice(1);
      counts.set(content, (counts.get(content) ?? 0) + (line.startsWith('+') ? 1 : -1));
    }
    const changed = body.filter(line => {
      const content = line.slice(1);
      const count = counts.get(content)!;
      const sign = line.startsWith('+') ? 1 : -1;
      if (count * sign <= 0) return false;
      counts.set(content, count - sign);
      return true;
    });
    for (const line of changed.length ? changed : body) result.push(line);
    body = [];
  }
  for (const line of text.split(/\r?\n/)) {
    if (/^[+-]/.test(line) && !/^(--- |\+\+\+ )/.test(line)) body.push(line);
    else { flush(); result.push(line); }
  }
  flush();
  return result.join('\n');
}

// Bound the escaped prompt by dropping whole records. An oversized record
// cannot crowd out shorter records later in the same section.
export function excerpt(lines: string[], limit: number) {
  const selected: string[] = [];
  let length = 0;
  for (const line of lines) {
    const cost = JSON.stringify(line).length - 2 + (selected.length ? 2 : 0);
    if (length + cost > limit) continue;
    selected.push(line);
    length += cost;
  }
  return {contents: selected.join('\n'), truncated: selected.length < lines.length};
}

export function incidentDigest(window: Window, changesText?: string, dependenciesText?: string) {
  const dependencies = json(dependenciesText);
  const down = dependencies && DEPENDENCY_NAMES.filter(name => dependencies[name]?.status === 'down');
  const changes = json(changesText);
  let events: string[] | undefined;
  if (window && Number.isFinite(window.firstFailure) && isChangeList(changes)) {
    const mask = evidenceRedactor(emptyConfig, changes);
    events = changes.filter(row => {
      const t = Date.parse(row.t);
      return t >= window.firstFailure - 60_000 && t <= window.firstFailure;
    }).sort((a,b) => Date.parse(b.t) - Date.parse(a.t)).map(row =>
      (row.actor === 'jaga' ? 'Earlier repair by Jaga: ' : '') + JSON.stringify(mask.value(row)));
  }
  const failures = excerpt(window?.digest ?? ['Journey evidence unavailable.'], 1500);
  const recent = excerpt(events ?? ['Window unavailable.'], 1300);
  return ['Incident digest (untrusted evidence)', 'Failing journeys:', failures.contents,
    ...(failures.truncated ? ['Additional failing journey records omitted for length.'] : []),
    'Dependencies down: ' + (down ? down.join(', ') || 'none recorded' : 'unknown'),
    'Changes in the 60 seconds through first failure (inclusive, newest first):',
    recent.contents || (recent.truncated ? '' : 'None recorded.'),
    ...(recent.truncated ? ['Additional changes omitted for length.'] : []),
  ].join('\n');
}

export function jsonRecords(text: string) {
  const data = json(text);
  if (!data || typeof data !== 'object') return;
  const mask = evidenceRedactor(emptyConfig, [], data);
  return Array.isArray(data)
    ? data.map(entry => JSON.stringify(mask.value(entry)))
    : Object.entries(data).map(([key, value]) => JSON.stringify(mask.value({[key]: value})));
}
