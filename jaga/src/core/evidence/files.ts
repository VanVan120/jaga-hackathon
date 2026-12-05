import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTION_NAMES, CHANGE_CORRELATIONS, DEPENDENCY_NAMES, DISK_FULL_FLAG, EVIDENCE_DIR, EVIDENCE_FILES,
} from '../../../../shared/src/contracts.ts';
import type { ActionName, PlatformChange, PlatformConfig, Runbook, Signature } from '../../../../shared/src/contracts.ts';
import type { evidenceRedactor } from './redaction.ts';

type EvidenceFile = typeof EVIDENCE_FILES[number];
type EvidenceFiles = Record<Exclude<EvidenceFile, 'release_diff.patch'>, string> & { 'release_diff.patch'?: string };
type Redactor = ReturnType<typeof evidenceRedactor>;

const descriptions: Record<EvidenceFile, string> = {
  'README.md': 'Guide to the evidence and names for additional requests.',
  'journeys.json': 'Recent menu, cart, and checkout samples for this environment.',
  'errors.txt': 'Platform log errors (or failing journeys when no errors were logged) grouped by route and message, with the first timestamp and count.',
  'changes.json': 'Platform change history for the last 30 minutes.',
  'release_diff.patch': 'Diff between the relevant release and its predecessor, when both are available.',
  'config_diff.txt': 'Recorded configuration changes and the current masked settings.',
  'resources.json': 'Disk, memory, uptime, and restart measurements.',
  'dependencies.json': 'Payment provider and database health and latency.',
  'actions.json': 'Allowed actions, their parameters, and how they can be undone.',
  'runbooks_index.md': 'Known runbooks, with their conditions and current trust levels.',
};

const readme = [
  '# Incident evidence', '',
  ...EVIDENCE_FILES.map((file) => `- \`${file}\` — ${descriptions[file]}`), '',
  '## Platform sources (request additional evidence by filename above)', '',
  '- `status` — Platform status for this environment.',
  '- `releases` — Release history and the current release.',
  '- `logs` — Additional platform log entries.', '',
].join('\n');

const signatureHeading = '\n## Saved incident signature\n\nJaga uses this record to finish publishing the incident after a restart.\n\n```json\n';
const signatureEnd = '\n```\n';

export function evidenceReadme(signature: Signature) {
  return `${readme}${signatureHeading}${JSON.stringify(signature)}${signatureEnd}`;
}

function parseSignature(contents: string): Signature {
  const parts = contents.split(signatureHeading);
  if (parts.length !== 2 || !parts[1].endsWith(signatureEnd)) throw new Error('Missing saved evidence signature');
  const signature = JSON.parse(parts[1].slice(0, -signatureEnd.length)) as Signature;
  if (!signature || typeof signature !== 'object' || Object.keys(signature).length !== 3
    || !CHANGE_CORRELATIONS.includes(signature.change_correlation)
    || !Array.isArray(signature.resource_flags) || signature.resource_flags.length > 1
    || signature.resource_flags.some((flag) => flag !== DISK_FULL_FLAG)
    || !Array.isArray(signature.dependency_down)
    || signature.dependency_down.some((name) => !DEPENDENCY_NAMES.includes(name))
    || new Set(signature.dependency_down).size !== signature.dependency_down.length) {
    throw new Error('Invalid saved evidence signature');
  }
  return signature;
}

const catalog: Record<ActionName, { parameters: string[]; undo: string }> = {
  rollback_release: { parameters: ['to_release'], undo: 'Return to the release that was live.' },
  restore_config: { parameters: ['version'], undo: 'Reapply the config version that was live.' },
  restart_service: { parameters: [], undo: 'None needed.' },
  free_disk_space: { parameters: [], undo: 'None needed. Removes only re-creatable temporary files and rotated logs.' },
  set_flag: { parameters: ['flag', 'value'], undo: 'Restore the previous flag value.' },
  escalate_to_human: { parameters: [], undo: 'None.' },
};

export function asJson(value: unknown) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export const actions = asJson(ACTION_NAMES.map((name) => ({ name, ...catalog[name] })));

export function configDiff(config: PlatformConfig, changes: PlatformChange[], mask: Redactor) {
  const recorded = changes.filter(({ type }) => type === 'config');
  return [
    'Recorded config changes', asJson(mask.value(recorded)),
    'Current masked config', asJson(mask.value(config)),
  ].join('\n');
}

export function runbooksIndex(runbooks: Runbook[], mask: Redactor) {
  const lines = runbooks.map(({ id, title, when, level }) =>
    `- ${mask.text(id)} — ${mask.text(title)} (${mask.text(level)}). When ${mask.text(when)}.`.replace(/[\r\n]+/g, ' '));
  return ['# Known runbooks', '', ...(lines.length ? lines : ['No runbooks recorded.']), ''].join('\n');
}

function directoryExists(directory: string) {
  const entry = lstatSync(directory, { throwIfNoEntry: false });
  if (!entry) return false;
  if (!entry.isDirectory()) throw new Error('Invalid evidence directory');
  return true;
}

function evidencePaths(opsDirectory: string, id: string) {
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw new Error('Invalid evidence incident ID');
  const repository = realpathSync.native(fileURLToPath(new URL('../../../../', import.meta.url)));
  const root = realpathSync.native(opsDirectory);
  const fromRepository = relative(repository, root);
  if (!(isAbsolute(fromRepository) || fromRepository === '..' || fromRepository.startsWith(`..${sep}`))) {
    throw new Error('Evidence directory must be outside the repository');
  }

  const incidents = join(root, 'incidents');
  const incidentDirectory = join(incidents, id);
  const evidenceDirectory = join(incidentDirectory, EVIDENCE_DIR);
  return { incidents, incidentDirectory, evidenceDirectory };
}

export function recoverEvidenceSignature(opsDirectory: string, id: string) {
  const { incidents, incidentDirectory, evidenceDirectory } = evidencePaths(opsDirectory, id);
  if (!directoryExists(incidents) || !directoryExists(incidentDirectory) || !directoryExists(evidenceDirectory)) return;
  for (const file of EVIDENCE_FILES) {
    const entry = lstatSync(join(evidenceDirectory, file), { throwIfNoEntry: false });
    if (!entry && file === 'release_diff.patch') continue;
    if (!entry?.isFile()) throw new Error('Incomplete saved evidence bundle');
  }
  return parseSignature(readFileSync(join(evidenceDirectory, 'README.md'), 'utf8'));
}

export function writeEvidence(opsDirectory: string, id: string, files: EvidenceFiles) {
  const { incidents, incidentDirectory, evidenceDirectory } = evidencePaths(opsDirectory, id);
  if (!directoryExists(incidents)) mkdirSync(incidents, { mode: 0o700 });
  if (!directoryExists(incidentDirectory)) mkdirSync(incidentDirectory, { mode: 0o700 });
  if (directoryExists(evidenceDirectory)) throw new Error('Evidence already exists');

  const temporary = mkdtempSync(join(incidentDirectory, '.evidence-'));
  try {
    for (const [file, contents] of Object.entries(files)) {
      writeFileSync(join(temporary, file), contents, { flag: 'wx', mode: 0o600 });
    }
    renameSync(temporary, evidenceDirectory);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
