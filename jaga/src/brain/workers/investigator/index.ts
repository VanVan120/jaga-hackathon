import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EVIDENCE_FILES, MAX_INVESTIGATOR_RUNS, investigatorArgs,
  type InvestigatorAnswer, type LiveEvent,
} from '../../../../../shared/src/contracts.ts';
import { parseAnswer } from './answer.ts';
import { evidenceLocation, makePrompt } from './evidence.ts';
import { findCodex, runCodex, type CodexCommand } from './process.ts';

const schemaFile = fileURLToPath(new URL('../../../../prompts/answer.schema.json', import.meta.url));

type EvidenceFile = typeof EVIDENCE_FILES[number];
type Investigation = { ok: true; answer: InvestigatorAnswer } | { ok: false; reason: string };
type Progress = LiveEvent<'investigator.progress'>;

interface InvestigatorOptions {
  emit?: (event: Progress) => void;
  addEvidence?: (files: readonly EvidenceFile[]) => Promise<void>;
  command?: CodexCommand;
}

export async function investigate(evidenceDir: string, options: InvestigatorOptions = {}): Promise<Investigation> {
  let workDir: string | undefined;
  try {
    const { directory, opsDir } = await evidenceLocation(evidenceDir);
    const incident_id = basename(dirname(directory));
    const command = options.command ?? findCodex();
    workDir = await mkdtemp(join(opsDir, 'investigator-'));
    let failure = 'Investigation did not finish.';

    for (let attempt = 1; attempt <= MAX_INVESTIGATOR_RUNS; attempt++) {
      const prompt = await makePrompt(directory);
      const answerFile = join(workDir, 'answer-' + attempt + '.json');
      const args = investigatorArgs(opsDir, schemaFile, answerFile, prompt);
      failure = await runCodex(command, args, opsDir, (detail) => {
        options.emit?.({
          type: 'investigator.progress',
          t: new Date().toISOString(),
          payload: { incident_id, attempt, detail },
        });
      }) ?? '';
      if (failure) continue;

      const answer = await readFile(answerFile, 'utf8').then(parseAnswer, () => null);
      if (!answer) {
        failure = 'Codex returned an invalid investigation answer.';
        continue;
      }

      const { need_more_evidence: requested } = answer;
      if (!requested.length) return { ok: true, answer };

      failure = 'Codex needs more evidence to make a safe recommendation.';
      if (attempt === MAX_INVESTIGATOR_RUNS || !options.addEvidence) break;
      const files = EVIDENCE_FILES.filter((file) => requested.includes(file));
      try {
        await options.addEvidence(files);
      } catch {
        return { ok: false, reason: 'Could not collect the requested investigation evidence.' };
      }
    }
    return { ok: false, reason: failure };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'Investigation failed.' };
  } finally {
    if (workDir) {
      await rm(workDir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {
        // A locked answer file can remain in this isolated ops directory.
      });
    }
  }
}
