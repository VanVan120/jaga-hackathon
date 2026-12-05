import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { HOST, JAGA_PATHS, PORTS } from '../../shared/src/contracts.ts';
import type { JagaState } from '../../shared/src/contracts.ts';
import { prepareOpsDirectory } from './ops-directory.ts';
import { SAMPLE_INCIDENT_ID, sampleEventStream, sampleIncident } from './sample-events.ts';

const initialState: JagaState = {
  journeys: { menu: [], cart: [], checkout: [] },
  incidents: [],
  runbooks: [],
  metrics: {},
  owner_messages: [],
  audit: [],
};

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

export function jagaResponse(method: string | undefined, url: string | undefined): Response {
  const path = (url || '/').split('?', 1)[0];
  const route = Object.entries(JAGA_PATHS).find(([, template]) => matchesRoute(path, template))?.[0];

  switch (route) {
    case 'state':
      return method === 'GET' ? Response.json(initialState) : methodNotAllowed('GET');
    case 'incident':
      if (method !== 'GET') return methodNotAllowed('GET');
      if (path === JAGA_PATHS.incident.replace(':id', SAMPLE_INCIDENT_ID)) {
        return Response.json(sampleIncident());
      }
      return Response.json({ error: 'Incident not found' }, { status: 404 });
    case 'stream':
      if (method !== 'GET') return methodNotAllowed('GET');
      return new Response(sampleEventStream(), {
        headers: {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
        },
      });
    case 'approval':
    case 'undo':
    case 'drills':
    case 'settings':
    case 'reset':
      if (method !== 'POST') return methodNotAllowed('POST');
      return Response.json({ ok: false, error: 'This operation is unavailable in the stub API' }, { status: 501 });
    default:
      return Response.json({ error: 'Path not found' }, { status: 404 });
  }
}

export function createJagaServer() {
  return createServer((request, response) => {
    request.resume();
    const result = jagaResponse(request.method, request.url);
    response.writeHead(result.status, Object.fromEntries(result.headers));

    if (!result.body) {
      response.end();
      return;
    }
    const body = Readable.fromWeb(result.body);
    response.once('close', () => body.destroy());
    body.pipe(response);
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  prepareOpsDirectory();
  createJagaServer().listen(PORTS.jaga, HOST, () => {
    console.log(`Jaga API listening on http://${HOST}:${PORTS.jaga} with sample events`);
  });
}
