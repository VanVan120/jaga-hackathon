import type { IncomingMessage, ServerResponse } from 'node:http';

export const unavailable = { error: 'K2 placeholder. This operation is unavailable.' };

export function requestPath(request: IncomingMessage): string {
  return request.url?.split('?', 1)[0] ?? '';
}

export function json(response: ServerResponse, status: number, body: object): void {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

export function notFound(response: ServerResponse): void {
  json(response, 404, { error: 'Not found.' });
}
