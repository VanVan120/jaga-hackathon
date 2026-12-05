import { createServer, type IncomingMessage } from 'node:http';
import { Readable } from 'node:stream';
import { jagaResponse } from './responder.ts';
import type { JagaResponder } from './responder.ts';

async function readJson(request: IncomingMessage) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 1_024) {
      request.resume();
      return;
    }
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
}

export function createJagaServer(runtime?: { respond: JagaResponder }) {
  const respond: JagaResponder = runtime?.respond ?? jagaResponse;
  return createServer(async (request, response) => {
    try {
      const pending = respond(request.method, request.url, () => readJson(request));
      const result = await pending;
      request.resume();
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
