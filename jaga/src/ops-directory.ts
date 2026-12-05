import { mkdirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_OPS_DIR, OPS_DIR_VARIABLE } from '../../shared/src/contracts.ts';

const repository = realpathSync.native(fileURLToPath(new URL('../../', import.meta.url)));

// Resolve any existing parent before creating a directory that does not yet exist.
function resolveExistingParents(directory: string): string {
  try {
    return realpathSync.native(directory);
  } catch (error) {
    const parent = dirname(directory);
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT') || parent === directory) {
      throw error;
    }
    return join(resolveExistingParents(parent), basename(directory));
  }
}

export function prepareOpsDirectory(): string {
  const configured = process.env[OPS_DIR_VARIABLE] || join(...DEFAULT_OPS_DIR);
  const directory = resolveExistingParents(resolve(repository, configured));
  const fromRepository = relative(repository, directory);
  const outsideRepository = isAbsolute(fromRepository)
    || fromRepository === '..'
    || fromRepository.startsWith(`..${sep}`);

  if (!outsideRepository) {
    throw new Error(`${OPS_DIR_VARIABLE} must be outside the repository.`);
  }

  mkdirSync(directory, { recursive: true });
  return directory;
}
