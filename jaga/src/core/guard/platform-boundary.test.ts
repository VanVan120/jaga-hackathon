import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { PLATFORM_PATHS } from '../../../../shared/src/contracts.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const writeOnly = [
  'deploy', 'rollback', 'config_restore', 'restart', 'free_disk', 'flags',
  'drill_fill_disk', 'drill_dependency', 'drill_reset', 'reset',
] as const;

function sources(directory: string, parts: string[] = []): { path: string; source: string }[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const location = [...parts, entry.name];
    const file = join(directory, entry.name);
    if (entry.isDirectory()) return sources(file, location);
    if (!entry.name.endsWith('.ts') || entry.name.endsWith('.test.ts')) return [];
    return [{ path: location.join('/'), source: readFileSync(file, 'utf8') }];
  });
}

it('keeps platform write paths inside the guard, except the API reset and staging drills', () => {
  const violations: string[] = [];
  for (const { path, source } of sources(root)) {
    if (path.startsWith('core/guard/')) continue;
    for (const endpoint of writeOnly) {
      if (endpoint === 'reset' && path === 'core/api/runtime.ts') continue;
      if (path.startsWith('brain/drills/') && /^drill_/.test(endpoint)
        && !/['"]prod['"]/.test(source)) continue;
      const suffix = PLATFORM_PATHS[endpoint].replace('/platform/:env', '');
      const named = new RegExp(`platformPath\\s*\\(\\s*['"]${endpoint}['"]|PLATFORM_PATHS(?:\\.${endpoint}\\b|\\[['"]${endpoint}['"]\\])`);
      if (named.test(source) || source.includes(PLATFORM_PATHS[endpoint])
        || (suffix !== PLATFORM_PATHS[endpoint] && new RegExp(`/platform/[^\\n]+?${suffix.replaceAll('/', '\\/')}(?=['"\x60])`).test(source))) {
        violations.push(`${path}: ${endpoint}`);
      }
    }
    if (/method:\s*['"]POST['"]/.test(source)
      && /(?:platformPath\s*\(\s*['"]config['"]|PLATFORM_PATHS\.config\b|\/platform\/[^\n]+?\/config['"`])/.test(source)) {
      violations.push(`${path}: config POST`);
    }
  }
  expect(violations).toEqual([]);
});
