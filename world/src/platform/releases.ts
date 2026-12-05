import { mkdir, mkdtemp, readFile, readdir, realpath, rename, writeFile } from 'node:fs/promises';
import { extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PlatformRelease } from '../../../shared/src/contracts.ts';
import { inside, fileInfo, ownFile, PlatformError, readJson, removeOwnedSibling, writeJson } from './files.ts';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const patient = join(repo, 'patient');
const sources = new Set(['.ts', '.js', '.mjs', '.json', '.html', '.css']);

type Release = Omit<PlatformRelease, 'current'>;

async function sourceFiles(directory: string, prefix = ''): Promise<Map<string, string>> {
  if (!(await fileInfo(directory))?.isDirectory() || relative(directory, await realpath(directory)) !== '') {
    throw new PlatformError(400, 'Expected an ordinary shop source directory.');
  }
  const result = new Map<string, string>();
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist') continue;
    const path = join(directory, entry.name);
    const name = prefix + entry.name;
    if (entry.isSymbolicLink()) throw new PlatformError(400, 'Release sources cannot contain linked files.');
    if (entry.isDirectory()) {
      for (const [key, value] of await sourceFiles(path, name + '/')) result.set(key, value);
    } else if (entry.isFile() && sources.has(extname(entry.name)) && !/\.(test|spec)\./.test(entry.name)) {
      await ownFile(path);
      result.set(name, await readFile(path, 'utf8'));
    }
  }
  return result;
}

async function prepareSource(source: string, deploymentRoots: readonly string[]): Promise<string> {
  const absolute = resolve(repo, source);
  if (!deploymentRoots.some((root) => inside(root, absolute))) {
    throw new PlatformError(400, 'Release sources must be in an allowed shop source folder.');
  }
  const directory = await realpath(absolute).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') throw new PlatformError(404, 'Release source does not exist.');
    throw error;
  });
  if (relative(absolute, directory) !== '' || !(await fileInfo(directory))?.isDirectory()) {
    throw new PlatformError(400, 'Release sources must be in an allowed shop source folder.');
  }
  const nestedSource = join(directory, 'src');
  const nested = await fileInfo(nestedSource);
  if (nested?.isSymbolicLink()) throw new PlatformError(400, 'Release sources cannot contain linked files.');
  return nested?.isDirectory() ? nestedSource : directory;
}

async function writeSources(target: string, files: Map<string, string>): Promise<void> {
  for (const [key, contents] of files) {
    const names = key.split('/');
    const filename = names.pop()!;
    const directory = join(target, ...names);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, filename), contents, 'utf8');
  }
}

function changedFiles(from: Map<string, string>, to: Map<string, string>): string[] {
  const names = new Set([...from.keys(), ...to.keys()]);
  return [...names].filter((name) => from.get(name) !== to.get(name)).sort();
}

export function releaseDirectory(releases: string, release: number): string {
  return join(releases, String(release));
}

export async function releaseEntry(releases: string, number: number): Promise<string> {
  const directory = releaseDirectory(releases, number);
  await releaseMetadata(releases, number);
  const patientSource = join(directory, 'patient', 'src');
  const files = await sourceFiles(patientSource);
  await sourceFiles(join(directory, 'shared', 'src'));
  await ownFile(join(directory, 'patient', 'package.json'));
  if (!files.has('server.ts')) throw new PlatformError(400, 'The release has no shop server.');
  return join(patientSource, 'server.ts');
}

export async function releaseMetadata(releases: string, number: number): Promise<Release> {
  const directory = releaseDirectory(releases, number);
  const info = await fileInfo(directory);
  if (info && (!info.isDirectory() || relative(directory, await realpath(directory)) !== '')) {
    throw new PlatformError(400, 'Expected a numbered app release directory.');
  }
  const metadata = await readJson<Release>(join(directory, 'release.json'));
  if (!metadata) throw new PlatformError(404, 'Release does not exist.');
  return metadata;
}

export async function numberedEntries(directory: string, extension = ''): Promise<number[]> {
  const entries = await readdir(directory);
  return entries.filter((entry) => entry.endsWith(extension))
    .map((entry) => entry.slice(0, entry.length - extension.length))
    .filter((entry) => /^[1-9]\d*$/.test(entry)).map(Number).filter(Number.isSafeInteger).sort((a, b) => a - b);
}

export async function createRelease(
  releases: string,
  number: number,
  summary: string,
  overlay?: { source: string; roots: readonly string[]; previous: number },
): Promise<Release> {
  const previousSource = overlay ? join(releaseDirectory(releases, overlay.previous), 'patient', 'src') : join(patient, 'src');
  const previous = await sourceFiles(previousSource);
  const additions = overlay ? await sourceFiles(await prepareSource(overlay.source, overlay.roots)) : new Map<string, string>();
  if (overlay && additions.size === 0) throw new PlatformError(400, 'Release source has no shop files.');
  const next = additions.has('server.ts') ? additions : new Map([...previous, ...additions]);
  const sharedSource = overlay ? join(releaseDirectory(releases, overlay.previous), 'shared', 'src') : join(repo, 'shared', 'src');
  const shared = await sourceFiles(sharedSource);
  const metadata = { n: number, created_at: new Date().toISOString(), summary,
    files_changed: changedFiles(previous, next).map((file) => 'patient/src/' + file) };
  const temporary = await mkdtemp(join(releases, '.pending-'));
  try {
    await writeSources(join(temporary, 'patient', 'src'), next);
    await writeSources(join(temporary, 'shared', 'src'), shared);
    const packageFile = join(overlay ? releaseDirectory(releases, overlay.previous) : repo, 'patient', 'package.json');
    await ownFile(packageFile);
    await writeFile(join(temporary, 'patient', 'package.json'), await readFile(packageFile));
    await writeJson(join(temporary, 'release.json'), metadata);
    await rename(temporary, releaseDirectory(releases, number));
    return metadata;
  } finally {
    await removeOwnedSibling(releases, temporary);
  }
}

function lines(contents: string | undefined): string[] {
  if (contents === undefined || contents === '') return [];
  return contents.replace(/\r?\n$/, '').split(/\r?\n/);
}

export async function releaseDiff(releases: string, from: number, to: number): Promise<string> {
  await Promise.all([releaseMetadata(releases, from), releaseMetadata(releases, to)]);
  const old = await sourceFiles(join(releaseDirectory(releases, from), 'patient', 'src'));
  const newFiles = await sourceFiles(join(releaseDirectory(releases, to), 'patient', 'src'));
  return changedFiles(old, newFiles).map((name) => {
    const before = lines(old.get(name));
    const after = lines(newFiles.get(name));
    return [
      `--- ${old.has(name) ? 'a/patient/src/' + name : '/dev/null'}`,
      `+++ ${newFiles.has(name) ? 'b/patient/src/' + name : '/dev/null'}`,
      `@@ -${before.length ? 1 : 0},${before.length} +${after.length ? 1 : 0},${after.length} @@`,
      ...before.map((line) => '-' + line),
      ...after.map((line) => '+' + line),
      '',
    ].join('\n');
  }).join('');
}

export const defaultDeploymentRoots = [patient, join(repo, 'world', 'src', 'chaos', 'variants')];
export const defaultRuntime = join(repo, 'runtime');
