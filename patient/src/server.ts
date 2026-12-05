import { createServer, type IncomingMessage } from 'node:http';
import type { Environment } from '../../shared/src/contracts.ts';
import { createShopResponder } from './shop.ts';

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 64 * 1024) {
      request.resume();
      return;
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

export function createShopServer(env: Environment, config: NodeJS.ProcessEnv = process.env, release = 1) {
  const respond = createShopResponder(env, config, release);
  return createServer(async (request, response) => {
    if (!request.method || !request.url) {
      response.writeHead(400).end();
      return;
    }
    try {
      const body: unknown = request.method === 'POST' ? await readBody(request) : undefined;
      const reply = await respond(request.method, request.url, body);
      const content = await reply.text();
      response.statusCode = reply.status;
      reply.headers.forEach((value, name) => response.setHeader(name, value));
      response.end(content);
    } catch {
      response.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
      response.end(JSON.stringify({ error: 'Shop request failed.' }));
    }
  });
}
