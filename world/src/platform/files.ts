import { randomUUID } from 'node:crypto';
import { appendFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { SECRET_KEY_PARTS, SECRET_MASK } from '../../../shared/src/contracts.ts';

export const megabyte = 1024 ** 2;

export class PlatformError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function inside(parent: string, child: string): boolean {
  const remainder = relative(parent, child);
  return remainder === '' || (remainder !== '..' && !remainder.startsWith('..' + sep) && !isAbsolute(remainder));
}

export async function fileInfo(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function readText(path: string): Promise<string | undefined> {
  await ownFile(path);
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function ownDirectory(parent: string, path: string): Promise<void> {
  if (!inside(parent, path)) throw new PlatformError(400, 'The directory must stay inside the app.');
  if (relative(parent, path) !== '') await ownDirectory(parent, dirname(path));
  const info = await fileInfo(path);
  if (!info) await mkdir(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  else if (!info.isDirectory()) throw new PlatformError(400, 'Expected an app directory.');
  const resolved = await realpath(path);
  if (!inside(parent, resolved) || relative(path, resolved) !== '') {
    throw new PlatformError(400, 'Linked directories are not supported.');
  }
}

export async function ownFile(path: string): Promise<void> {
  const info = await fileInfo(path);
  if (info && (!info.isFile() || info.nlink !== 1 || relative(path, await realpath(path)) !== '')) {
    throw new PlatformError(400, 'Expected an ordinary app file.');
  }
}

export async function writeText(path: string, value: string): Promise<void> {
  await ownFile(path);
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, value, { flag: 'wx', mode: 0o600 });
  try {
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function readJson<T>(path: string): Promise<T | undefined> {
  const text = await readText(path);
  return text === undefined ? undefined : JSON.parse(text) as T;
}

export async function writeJson(path: string, value: unknown): Promise<void> {
  await writeText(path, JSON.stringify(value) + '\n');
}

export async function appendLine(path: string, value: object): Promise<void> {
  await ownFile(path);
  await appendFile(path, JSON.stringify(value) + '\n', { encoding: 'utf8', mode: 0o600 });
}

export async function readLines<T>(path: string): Promise<T[]> {
  const text = await readText(path);
  const result: T[] = [];
  for (const line of text?.split('\n') ?? []) {
    if (!line.trim()) continue;
    try {
      result.push(JSON.parse(line) as T);
    } catch {
      // The shop may be writing the last line as we read it.
    }
  }
  return result;
}

export async function sizeOf(path: string): Promise<number> {
  const info = await fileInfo(path);
  if (info?.isFile()) return info.size;
  if (!info?.isDirectory()) return 0;
  const children = await readdir(path);
  const sizes = await Promise.all(children.map((child) => sizeOf(join(path, child))));
  return sizes.reduce((sum, size) => sum + size, 0);
}

export async function removeOwnedSibling(parent: string, path: string): Promise<void> {
  const info = await fileInfo(path);
  if (!info || info.isSymbolicLink() || dirname(path) !== parent) return;
  const resolved = await realpath(path);
  if (dirname(resolved) !== parent || relative(path, resolved) !== '') return;
  await rm(resolved, { force: true, recursive: info.isDirectory() });
}

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_PARTS.some((part) => key.toUpperCase().includes(part));
}

export function redactText(text: string, secrets: readonly string[]): string {
  const patterns = [...new Set(secrets.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!patterns.length) return text;
  const escaped = patterns.map((secret) => secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return text.replace(new RegExp(escaped.join('|'), 'g'), SECRET_MASK);
}
