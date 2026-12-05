import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));

export function opsRoot(opsDirectory: string) {
  const root = realpathSync.native(opsDirectory);
  const fromRepo = relative(realpathSync.native(repo), root);
  if (fromRepo !== '..' && !fromRepo.startsWith(`..${sep}`) && !isAbsolute(fromRepo)) {
    throw new Error('Runbook ops directory must be outside the repository.');
  }
  return root;
}

export function checkedDirectory(parent: string, name: string, create = false) {
  const path = join(parent, name);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info && create) mkdirSync(path, { mode: 0o700 });
  else if (!info?.isDirectory()) throw new Error('Invalid runbook directory.');
  return path;
}

function separateFile(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.nlink > 1)) throw new Error('Invalid runbook file.');
  return info !== undefined;
}

export function readEvidenceFile(directory: string, name: string) {
  const path = join(directory, name);
  if (!separateFile(path)) throw new Error(`Missing incident evidence file ${name}.`);
  return readFileSync(path, 'utf8');
}

function replaceFile(directory: string, path: string, contents: string | Buffer) {
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, contents, { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function saveRunbookFiles(root: string, id: string, skill: string, index: string, save: () => void) {
  if (!/^runbook-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id)) throw new Error('Invalid runbook skill name.');
  const skills = checkedDirectory(checkedDirectory(root, '.agents', true), 'skills', true);
  const alreadyExisted = lstatSync(join(skills, id), { throwIfNoEntry: false }) !== undefined;
  const directory = checkedDirectory(skills, id, true);
  const files = [
    { directory, path: join(directory, 'SKILL.md'), contents: skill },
    { directory: root, path: join(root, 'runbooks_index.md'), contents: index },
  ];
  const restore: Array<() => void> = [];
  try {
    for (const { directory, path, contents } of files) {
      const previous = separateFile(path) ? readFileSync(path) : undefined;
      replaceFile(directory, path, contents);
      restore.push(() => previous ? replaceFile(directory, path, previous) : rmSync(path));
    }
    save();
  } catch (error) {
    for (const undo of restore.reverse()) undo();
    if (!alreadyExisted) rmdirSync(directory);
    throw error;
  }
}
