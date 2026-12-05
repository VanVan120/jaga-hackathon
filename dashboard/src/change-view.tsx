import React, { useEffect, useState } from 'react';

// The change view on the developer dashboard. It shows the real change that broke the
// shop, read from the evidence Baiki saved for the incident, and, once the incident is
// solved, the same change taken back. Baiki does not edit code: its repair is a rollback
// or a settings restore, so "the fix" is the bad change in reverse.

export interface ChangeLine {
  file: string;
  sign: '+' | '-';
  text: string;
}

const evidenceFile = { release: 'release_diff.patch', config: 'config_diff.txt' } as const;
const lineLimit = 10;

// A release replaces whole files, so its patch repeats most lines as removed and added.
// Keep only the lines that really differ.
export function releaseChanges(patch: string, limit = lineLimit): ChangeLine[] {
  const files: { file: string; removed: string[]; added: string[] }[] = [];
  for (const line of patch.split('\n')) {
    if (line.startsWith('+++ ')) {
      files.push({ file: line.slice(4).replace(/^b\//, ''), removed: [], added: [] });
    } else if (line.startsWith('--- ') || line.startsWith('@@') || !files.length) {
      continue;
    } else if (line.startsWith('+')) {
      files[files.length - 1].added.push(line.slice(1));
    } else if (line.startsWith('-')) {
      files[files.length - 1].removed.push(line.slice(1));
    }
  }

  const changes: ChangeLine[] = [];
  for (const { file, removed, added } of files) {
    const unmatched = (from: string[], against: string[]) => {
      const left = new Map<string, number>();
      for (const text of against) left.set(text.trim(), (left.get(text.trim()) ?? 0) + 1);
      return from.filter((text) => {
        const key = text.trim();
        if (!key) return false;
        const count = left.get(key) ?? 0;
        if (count > 0) left.set(key, count - 1);
        return count === 0;
      });
    };
    for (const text of unmatched(removed, added)) changes.push({ file, sign: '-', text });
    for (const text of unmatched(added, removed)) changes.push({ file, sign: '+', text });
  }
  return changes.slice(0, limit);
}

// The newest settings change a developer made is the one recorded just before the incident.
export function configChanges(text: string): ChangeLine[] {
  // The file holds the recorded changes as a JSON list, then the current settings.
  const start = text.indexOf('[');
  const end = text.indexOf('\n]', start);
  if (start < 0 || end < 0) return [];
  let rows: unknown;
  try {
    rows = JSON.parse(text.slice(start, end + 2));
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const last = rows.findLast((row) => row?.actor === 'developer' && typeof row?.detail?.key === 'string');
  if (!last) return [];
  const { key, value, previous_value: previous } = last.detail;
  const show = (item: unknown) => `${key} = ${typeof item === 'string' ? item : JSON.stringify(item)}`;
  return [
    ...(previous === undefined ? [] : [{ file: 'shop settings', sign: '-' as const, text: show(previous) }]),
    { file: 'shop settings', sign: '+' as const, text: show(value) },
  ];
}

export function ChangeView({ id, change, stage, fixed }: {
  id: string; change: 'release' | 'config'; stage: string; fixed: boolean;
}) {
  const [lines, setLines] = useState<ChangeLine[]>([]);

  useEffect(() => {
    if (lines.length || typeof fetch !== 'function') return;
    let current = true;
    Promise.resolve()
      .then(() => fetch(`/evidence/${encodeURIComponent(id)}/${evidenceFile[change]}`))
      .then((response) => (response.ok ? response.text() : ''))
      .then((text) => {
        if (current) setLines(change === 'release' ? releaseChanges(text) : configChanges(text));
      })
      .catch(() => undefined);
    return () => { current = false; };
  }, [id, change, stage, lines.length]);

  if (!lines.length) return null;
  // Once solved, show the repair: the bad change in reverse.
  const shown = fixed
    ? lines.map((line) => ({ ...line, sign: line.sign === '+' ? '-' as const : '+' as const }))
    : lines;
  const files = [...new Set(shown.map((line) => line.file))];

  return (
    <div className="change-view" data-fixed={fixed || undefined}>
      <p className="change-view-title">
        {fixed ? 'The repair: Baiki took this change back' : 'The change that broke the shop'}
      </p>
      {files.map((file) => (
        <div className="change-view-file" key={file}>
          <p className="change-view-name">{file}</p>
          <pre className="change-view-code">
            {shown.filter((line) => line.file === file).map(({ sign, text }, index) => (
              <code className="change-view-line" data-sign={sign} key={`${sign}${index}`}
                style={{ animationDelay: `${index * 70}ms` }}>
                <span aria-hidden="true">{sign}</span>
                <span className="change-view-text">{text}</span>
              </code>
            ))}
          </pre>
        </div>
      ))}
    </div>
  );
}
