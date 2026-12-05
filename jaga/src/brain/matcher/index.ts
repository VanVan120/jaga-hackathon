import type { Incident, Runbook } from '../../../../shared/src/contracts.ts';
import { readIncidentEvidence } from '../runbooks/evidence.ts';
import { opsRoot } from '../runbooks/files.ts';
import type { createRunbookStore } from '../runbooks/index.ts';
import { confirmedAction, type VerifiedAction } from './actions.ts';
import { confirmationChecks, sameSignature } from './signature.ts';

interface IncidentPaths {
  slowPath: (incident: Incident) => void | Promise<void>;
  propose: (incident: Incident, repair: VerifiedAction, runbook: Runbook) => void | Promise<void>;
}

export function createMatcher(opsDirectory: string, runbooks: Pick<ReturnType<typeof createRunbookStore>, 'match'>, paths: IncidentPaths) {
  const root = opsRoot(opsDirectory);

  function confirm(incident: Incident, runbook: Runbook) {
    let evidence: ReturnType<typeof readIncidentEvidence>;
    try {
      evidence = readIncidentEvidence(root, incident);
    } catch {
      return;
    }
    const observed = confirmationChecks(evidence.signature);
    if (!runbook.confirm.every((check) => observed.includes(check)) || !sameSignature(runbook.signature, evidence.signature)) return;
    return confirmedAction(runbook, evidence.change, evidence.config);
  }

  async function route(incident: Incident) {
    const runbook = incident.signature && runbooks.match(incident.signature);
    const repair = runbook && confirm(incident, runbook);
    if (runbook && repair) {
      return paths.propose({ ...incident, path: 'fast', runbook_id: runbook.id }, repair, runbook);
    }
    return paths.slowPath({ ...incident, path: 'slow', runbook_id: null });
  }

  return { route };
}
