import {
  DEPENDENCY_NAMES, EVIDENCE_DIR, type Incident, type PlatformChange, type PlatformDependencies, type PlatformResources,
} from '../../../../shared/src/contracts.ts';
import { failureWindow, computeSignature, relatedChanges } from '../../core/evidence/symptoms.ts';
import { evidenceRedactor } from '../../core/evidence/redaction.ts';
import type { JourneySample } from '../../core/watcher/journeys.ts';
import { readConfigChange } from './config-diff.ts';
import { checkedDirectory, readEvidenceFile } from './files.ts';

export function readIncidentEvidence(root: string, incident: Incident) {
  if (!/^[a-zA-Z0-9_-]+$/.test(incident.id)) throw new Error('Invalid incident ID.');
  const incidents = checkedDirectory(root, 'incidents');
  const directory = checkedDirectory(checkedDirectory(incidents, incident.id), EVIDENCE_DIR);
  const read = (name: string) => readEvidenceFile(directory, name);
  const changes = JSON.parse(read('changes.json')) as PlatformChange[];
  const journeys = JSON.parse(read('journeys.json')) as Record<JourneySample['journey'], JourneySample[]>;
  const resources = JSON.parse(read('resources.json')) as PlatformResources;
  const dependencies = JSON.parse(read('dependencies.json')) as PlatformDependencies;
  if (!Number.isFinite(resources.disk_used_pct)
    || !DEPENDENCY_NAMES.every((name) => ['up', 'down'].includes(dependencies[name]?.status))) {
    throw new Error('Incomplete incident measurements.');
  }

  const { failedAt, since } = failureWindow(journeys, incident.env, Date.parse(incident.opened_at));
  let firstError = failedAt;
  for (const entry of read('errors.txt').matchAll(/^first_seen=(\S+)/gm)) {
    const time = Date.parse(entry[1]);
    if (time >= since && time < firstError) firstError = time;
  }
  const relevant = relatedChanges(changes, firstError);
  const change = relevant[0];
  if (change && (!change.detail || typeof change.detail !== 'object' || Array.isArray(change.detail))) {
    throw new Error('Incomplete incident change details.');
  }
  return {
    change,
    config: readConfigChange(directory, change),
    signature: computeSignature(relevant, resources, dependencies),
    mask: (...text: unknown[]) => evidenceRedactor({ version: 0, values: {} }, changes, ...text),
  };
}
