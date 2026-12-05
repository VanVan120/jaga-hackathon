import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE_DIR, EVIDENCE_FILES,
} from '../../../../../shared/src/contracts.ts';
import { changesView, configView, diffView, excerpt, incidentDigest, journeyView, jsonRecords, maskLine } from '../../../core/evidence/prompt-views.ts';

const repo = fileURLToPath(new URL('../../../../../', import.meta.url));
const promptFile = fileURLToPath(new URL('../../../../prompts/investigator.md', import.meta.url));
type EvidenceFile = typeof EVIDENCE_FILES[number];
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

  return {name, text: await readFile(path, 'utf8')};
}

type Source = NonNullable<Awaited<ReturnType<typeof evidenceFrame>>>;

function frame(source: Source, view: string | undefined) {
  const {name, text} = source;
  let rows: string[];
  let condensed = false;
  if (view !== undefined) {
    rows = view.split('\n');
  } else if (name === 'release_diff.patch') {
    const diff = diffView(text);
    condensed = diff !== text;
    rows = diff.split(/\r?\n/).map(maskLine);
  } else if (name === 'errors.txt') {
    // B2 orders by latest occurrence; first_seen is the start of each group.
    rows = text.split(/\r?\n/).filter(Boolean).map(maskLine);
  } else {
    rows = (name.endsWith('.json') ? jsonRecords(text) : undefined) ?? text.split(/\r?\n/).map(maskLine);
  }
  const result = excerpt(rows, name === 'journeys.json' ? 1600 : 900);
  return JSON.stringify({name, contents: result.contents, truncated: result.truncated || condensed});
}

export async function makePrompt(directory: string): Promise<string> {
  const prompt = (await readFile(promptFile, 'utf8')).trim();
  const sources = new Map<EvidenceFile, Source>();
  for (const entry of await Promise.all(EVIDENCE_FILES.map(name => evidenceFrame(directory, name)))) {
    if (entry) sources.set(entry.name, entry);
  }
  const journey = journeyView(sources.get('journeys.json')?.text, sources.get('errors.txt')?.text);
  const order = new Set<EvidenceFile>(['journeys.json', 'errors.txt', 'dependencies.json', 'resources.json',
    'changes.json', 'config_diff.txt', 'release_diff.patch', ...EVIDENCE_FILES]);
  const frames = [];
  for (const name of order) {
    const source = sources.get(name);
    if (!source) continue;
    let view: string | undefined;
    if (name === 'journeys.json') view = journey?.contents;
    if (name === 'changes.json') view = changesView(source.text, journey);
    if (name === 'config_diff.txt') view = configView(source.text, journey);
    frames.push(frame(source, view));
  }
  const digest = incidentDigest(journey, sources.get('changes.json')?.text, sources.get('dependencies.json')?.text);
  return digest + '\n\n' + prompt + '\n\n[' + frames.join(',\n') + ']\n\n' + directory;
}
