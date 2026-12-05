import { setTimeout as delay } from 'node:timers/promises';
import type { Incident } from '../../../../shared/src/contracts.ts';
import type { createJagaRuntime } from '../api/runtime.ts';
import { actions, asJson, configDiff, evidenceReadme, recoverEvidenceSignature, runbooksIndex, writeEvidence } from './files.ts';
import { maskSecretLine } from './prompt-views.ts';
import { platformEvidence } from './platform.ts';
import { evidenceRedactor } from './redaction.ts';
import {
  computeSignature, failureWindow, groupedErrors, hasReleaseChange, isError, journeyErrors, observedJourneys, relatedChanges,
} from './symptoms.ts';

const PLATFORM_TIMEOUT_MS = 2_500;
const RESET_RECOVERY_TIMEOUT_MS = 5_500;

export function attachEvidenceCollector(
  runtime: Pick<ReturnType<typeof createJagaRuntime>, 'state' | 'subscribe'>,
  opsDirectory: string,
  transport: typeof fetch = fetch,
) {
  const active = new Map<string, AbortController>();

  function isOpen(incident: Incident) {
    const current = runtime.state.getIncident(incident.id);
    return current?.status === 'open' && current.opened_at === incident.opened_at;
  }

  async function waitForReset(id: string, signal: AbortSignal) {
    // B1 clears state before asking the platform to reset, then restores it if that request fails.
    const deadline = performance.now() + RESET_RECOVERY_TIMEOUT_MS;
    while (!signal.aborted && !runtime.state.getIncident(id) && performance.now() < deadline) {
      await delay(25, undefined, { signal, ref: false }).catch(() => {});
    }
  }

  async function collect(incident: Incident, lifetime: AbortSignal) {
    const { id, env, opened_at } = incident;
    const openedAt = Date.parse(opened_at);
    const state = runtime.state.snapshot();
    const journeys = observedJourneys(state, env, openedAt);
    const { failedAt, since } = failureWindow(journeys, env, openedAt);
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(PLATFORM_TIMEOUT_MS)]);
    let stage = 'checking for previously saved evidence';

    try {
      const savedSignature = recoverEvidenceSignature(opsDirectory, id);
      if (savedSignature) {
        stage = 'restoring the saved incident signature';
        if (!lifetime.aborted && isOpen(incident)) {
          runtime.state.transition(id, 'investigating', { signature: savedSignature });
        }
        return;
      }

      stage = 'reading the platform';
      const platform = platformEvidence(env, transport, signal);
      const { changes, config, logs, resources, dependencies } = await platform.snapshot(new Date(since).toISOString());
      const earliestError = logs.filter(isError).reduce((first, log) => {
        const t = Date.parse(log.t);
        return t >= since && t < first ? t : first;
      }, failedAt);
      const related = relatedChanges(changes, earliestError);
      const releaseDiff = hasReleaseChange(changes, openedAt)
        ? await platform.releaseDiff(openedAt)
        : undefined;
      signal.throwIfAborted();
      if (!runtime.state.getIncident(id)) await waitForReset(id, lifetime);
      if (lifetime.aborted || !isOpen(incident)) return;

      stage = 'preparing and writing the evidence files';
      const signature = computeSignature(related, resources, dependencies);
      const mask = evidenceRedactor(config, changes, journeys, logs, resources, dependencies, state.runbooks, releaseDiff);
      const redactLine = (line: string) => mask.text(maskSecretLine(line));
      const redactMessage = (message: string) => mask.freeText(maskSecretLine(message));
      writeEvidence(opsDirectory, id, {
        'README.md': evidenceReadme(signature),
        'journeys.json': asJson(mask.value(journeys, 'error')),
        'errors.txt': groupedErrors(logs, redactLine, redactMessage) || journeyErrors(journeys, failedAt, redactLine, redactMessage),
        'changes.json': asJson(mask.value(changes)),
        ...(releaseDiff === undefined ? {} : { 'release_diff.patch': releaseDiff.split('\n').map(redactLine).join('\n') }),
        'config_diff.txt': configDiff(config, changes, mask),
        'resources.json': asJson(mask.value(resources)),
        'dependencies.json': asJson(mask.value(dependencies)),
        'actions.json': actions,
        'runbooks_index.md': runbooksIndex(state.runbooks, mask),
      });
      stage = 'saving the incident signature';
      runtime.state.transition(id, 'investigating', { signature });
    } catch {
      if (!runtime.state.getIncident(id)) await waitForReset(id, lifetime);
      if (lifetime.aborted || !isOpen(incident)) return;
      console.error(`Evidence collection failed for incident ${id} while ${stage}.`);
      try {
        runtime.state.transition(id, 'escalated');
      } catch {
        console.error(`Could not record evidence escalation for incident ${id}.`);
      }
    }
  }

  function start(incident: Incident) {
    if (incident.status !== 'open' || active.has(incident.id)) return;
    const controller = new AbortController();
    active.set(incident.id, controller);
    void collect(incident, controller.signal).finally(() => active.delete(incident.id));
  }

  function stopActive() {
    for (const controller of active.values()) controller.abort();
  }

  const unsubscribe = runtime.subscribe((event) => {
    if (event.type === 'state.reset') stopActive();
    if (event.type !== 'incident.opened' || typeof event.payload.incident_id !== 'string') return;
    const incident = runtime.state.getIncident(event.payload.incident_id);
    if (incident) start(incident);
  });
  for (const incident of runtime.state.snapshot().incidents) start(incident);
  return () => {
    unsubscribe();
    stopActive();
  };
}
