import { APPROVAL_DECISIONS, JAGA_PATHS } from '../../../../shared/src/contracts.ts';
import type { ApprovalDecision, Incident, JagaState, Settings } from '../../../../shared/src/contracts.ts';
import { SAMPLE_INCIDENT_ID, sampleEventStream, sampleIncident } from '../../sample-events.ts';

interface Runtime {
  state: {
    snapshot: () => JagaState;
    getIncident: (id: string) => Incident | undefined;
  };
  undo: (id: string) => Promise<boolean>;
  updateSettings: (body: unknown) => Settings | undefined;
  stream: () => ReadableStream<Uint8Array>;
  reset: () => Promise<Response>;
  decideApproval: (id: string, decision: ApprovalDecision) => boolean;
}

export type JagaResponder = (
  method: string | undefined, url: string | undefined, readBody?: () => Promise<unknown>,
) => Response | Promise<Response>;

function emptySnapshot(): JagaState {
  return {
    journeys: { menu: [], cart: [], checkout: [] },
    incidents: [],
    runbooks: [],
    metrics: {},
    owner_messages: [],
    audit: [],
  };
}

function matchesRoute(path: string, template: string): boolean {
  const [prefix, parameter] = template.split('/:');
  if (!parameter) return path === prefix;
  if (!path.startsWith(`${prefix}/`)) return false;

  const value = path.slice(prefix.length + 1);
  return value.length > 0 && !value.includes('/');
}

function methodNotAllowed(allow: string): Response {
  return Response.json({ error: 'Method not allowed' }, { status: 405, headers: { allow } });
}

function unavailable(): Response {
  return Response.json({ ok: false, error: 'This operation is unavailable in the stub API' }, { status: 501 });
}

async function decideApproval(runtime: Runtime, id: string, readBody?: () => Promise<unknown>) {
  const body = await readBody?.().catch(() => undefined);
  const decision = body && typeof body === 'object' && 'decision' in body ? body.decision : undefined;
  if (!APPROVAL_DECISIONS.some((value) => value === decision)) {
    return Response.json({ ok: false, error: 'Invalid approval decision' }, { status: 400 });
  }
  return runtime.decideApproval(id, decision as ApprovalDecision)
    ? Response.json({ ok: true })
    : Response.json({ ok: false, error: 'Approval is unavailable' }, { status: 404 });
}

export function createResponder(): (method: string | undefined, url: string | undefined) => Response;
export function createResponder(runtime: Runtime): JagaResponder;
export function createResponder(runtime?: Runtime): JagaResponder {
  return (method, url, readBody) => {
    const path = (url || '/').split('?', 1)[0];
    const route = Object.entries(JAGA_PATHS).find(([, template]) => matchesRoute(path, template))?.[0];

    switch (route) {
      case 'state':
        return method === 'GET' ? Response.json(runtime?.state.snapshot() ?? emptySnapshot()) : methodNotAllowed('GET');
      case 'incident': {
        if (method !== 'GET') return methodNotAllowed('GET');
        const id = path.slice(JAGA_PATHS.incident.indexOf(':id'));
        const incident = runtime ? runtime.state.getIncident(id) : id === SAMPLE_INCIDENT_ID ? sampleIncident() : undefined;
        return incident ? Response.json(incident) : Response.json({ error: 'Incident not found' }, { status: 404 });
      }
      case 'stream':
        if (method !== 'GET') return methodNotAllowed('GET');
        return new Response(runtime?.stream() ?? sampleEventStream(), {
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache',
          },
        });
      case 'reset':
        if (method !== 'POST') return methodNotAllowed('POST');
        return runtime?.reset() ?? unavailable();
      case 'approval':
        if (method !== 'POST') return methodNotAllowed('POST');
        return runtime ? decideApproval(runtime, path.slice(JAGA_PATHS.approval.indexOf(':id')), readBody) : unavailable();
      case 'undo':
        if (method !== 'POST') return methodNotAllowed('POST');
        return runtime ? runtime.undo(path.slice(JAGA_PATHS.undo.indexOf(':incident_id'))).then(ok =>
          Response.json({ ok }, { status: ok ? 200 : 409 })) : unavailable();
      case 'settings':
        if (method !== 'POST') return methodNotAllowed('POST');
        if (!runtime) return unavailable();
        return (async () => {
          const settings = runtime.updateSettings(await readBody?.().catch(() => undefined));
          return settings ? Response.json(settings) : Response.json({ ok: false, error: 'Invalid settings' }, { status: 400 });
        })();
      case 'drills':
        return method === 'POST' ? unavailable() : methodNotAllowed('POST');
      default:
        return Response.json({ error: 'Path not found' }, { status: 404 });
    }
  };
}

export const jagaResponse = createResponder();
