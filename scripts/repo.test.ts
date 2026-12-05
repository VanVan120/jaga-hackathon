import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../', import.meta.url));

function repositoryFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isFile()) return [path];
    if (entry.isDirectory() && !['node_modules', 'dist'].includes(entry.name)) {
      return repositoryFiles(path);
    }
    return [];
  });
}

it('keeps the break panel out of every Jaga file', () => {
  const jaga = join(root, 'jaga');
  const files = repositoryFiles(jaga);
  expect(files.length).toBeGreaterThan(0);

  const violations = files
    .filter((file) => /\bchaos\b/i.test(readFileSync(file, 'utf8')))
    .map((file) => relative(root, file));
  expect(violations).toEqual([]);
});

it('sets LF for text, binary for PNGs, and union merge for the Codex log', () => {
  const attributes = readFileSync(join(root, '.gitattributes'), 'utf8').split(/\r?\n/);
  expect(attributes).toContain('* text=auto eol=lf');
  expect(attributes).toContain('*.png binary');
  expect(attributes).toContain('docs/codex-log.md merge=union');
});
