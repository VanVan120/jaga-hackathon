import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE_DIR, EVIDENCE_FILES, SECRET_KEY_PARTS, SECRET_MASK,
} from '../../../../../shared/src/contracts.ts';

const repo = fileURLToPath(new URL('../../../../../', import.meta.url));
const promptFile = fileURLToPath(new URL('../../../../prompts/investigator.md', import.meta.url));
const bytesPerFile = 2400;
const promptCharsPerFile = 1100;
const secretAssignment = new RegExp('["\\w.-]*(?:' + SECRET_KEY_PARTS.join('|') + ')["\\w.-]*\\s*[:=]', 'i');

export async function evidenceLocation(evidenceDir: string) {
  const info = await lstat(evidenceDir);
  const directory = await realpath(evidenceDir);
  const incidents = dirname(dirname(directory));
  if (!info.isDirectory() || basename(directory) !== EVIDENCE_DIR || basename(incidents) !== 'incidents') {
    throw new Error('Investigation evidence must be in the incident evidence folder.');
  }

  const opsDir = dirname(incidents);
  const fromRepo = relative(await realpath(repo), opsDir);
  if (fromRepo !== '..' && !fromRepo.startsWith('..' + sep) && !isAbsolute(fromRepo)) {
    throw new Error('Investigation ops directory must be outside the repository.');
  }
  return { directory, opsDir };
}

async function evidenceFrame(directory: string, name: typeof EVIDENCE_FILES[number]) {
  const path = join(directory, name);
  const info = await lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  });
  if (!info?.isFile() || await realpath(path) !== path) return null;

  const file = await open(path, 'r');
  const buffer = Buffer.alloc(bytesPerFile + 1);
  let bytesRead: number;
  try {
    ({ bytesRead } = await file.read(buffer));
  } finally {
    await file.close();
  }

  let contents = buffer.toString('utf8', 0, Math.min(bytesRead, bytesPerFile))
    .split(/\r?\n/).map((line) => secretAssignment.test(line) ? SECRET_MASK : line).join('\n');
  let truncated = info.size > Math.min(bytesRead, bytesPerFile);
  let frame = JSON.stringify({ name, contents, truncated });
  while (frame.length > promptCharsPerFile) {
    truncated = true;
    contents = contents.slice(0, Math.floor(contents.length * promptCharsPerFile / frame.length));
    frame = JSON.stringify({ name, contents, truncated });
  }
  return frame;
}

export async function makePrompt(directory: string): Promise<string> {
  const prompt = (await readFile(promptFile, 'utf8')).trim();
  const frames = await Promise.all(EVIDENCE_FILES.map((name) => evidenceFrame(directory, name)));
  return prompt + '\n\n[' + frames.filter((frame) => frame !== null).join(',\n') + ']\n\n' + directory;
}
