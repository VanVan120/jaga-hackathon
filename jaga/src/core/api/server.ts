import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { jagaResponse } from './responder.ts';
import type { JagaResponder } from './responder.ts';

export function createJagaServer(runtime?: { respond: JagaResponder }) {
  const respond = runtime?.respond ?? jagaResponse;
  return createServer(async (request, response) => {
    request.resume();
    try {
      const result = await respond(request.method, request.url);
      response.writeHead(result.status, Object.fromEntries(result.headers));

      if (!result.body || response.destroyed) {
        await result.body?.cancel();
        response.end();
        return;
      }
      const body = Readable.fromWeb(result.body);
      response.once('close', () => body.destroy());
      body.once('error', () => response.destroy());
      body.pipe(response);
    } catch {
      if (response.headersSent) {
        response.destroy();
      } else {
        response.writeHead(500, { 'content-type': 'application/json' });
        response.end(JSON.stringify({ error: 'Jaga could not handle the request' }));
      }
    }
  });
}
