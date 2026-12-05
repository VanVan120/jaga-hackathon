import { IncomingMessage, ServerResponse, type RequestListener } from 'node:http';
import type { Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import { expect, it } from 'vitest';
import { handleWorld } from './http.ts';
import { handlePayment } from './payment-mock/index.ts';

function request(handler: RequestListener, method: string, path: string) {
  const stream = new PassThrough();
  const incoming = new IncomingMessage(stream as unknown as Socket);
  incoming.method = method;
  incoming.url = path;
  const outgoing = new ServerResponse(incoming);
  const chunks: Buffer[] = [];
  stream.on('data', (chunk: Buffer) => chunks.push(chunk));
  outgoing.assignSocket(incoming.socket);

  handler(incoming, outgoing);

  const message = Buffer.concat(chunks).toString('utf8');
  const separator = message.indexOf('\r\n\r\n');
  const headers = message.slice(0, separator);
  const body = message.slice(separator + 4);
  return {
    status: Number(headers.split(' ', 2)[1]),
    contentType: headers.match(/^content-type: (.+)$/im)?.[1],
    body,
    json: () => JSON.parse(body) as unknown,
  };
}

it.each(['prod', 'staging'])('serves the platform read contracts for %s', (env) => {
  const read = (path: string) => {
    const response = request(handleWorld, 'GET', `/platform/${env}/${path}`);
    expect(response.status).toBe(200);
    expect(response.contentType).toMatch(/^application\/json\b/);
    return response.json();
  };

  expect(read('status')).toEqual({
    release: 1, pid: expect.any(Number), uptime_s: expect.any(Number),
    restarts: 0, healthy: true,
  });
  expect(read('releases')).toEqual([{
    n: 1, created_at: expect.any(String), summary: expect.any(String),
    files_changed: [], current: true,
  }]);
  expect(read('changes?minutes=30')).toEqual([]);
  expect(read('config')).toEqual({
    version: 1, values: expect.objectContaining({ QUOTA_MB: 20, PAYMENT_SECRET: '***' }),
  });
  expect(read('logs?since=2026-12-05T00:00:00Z&limit=2')).toEqual([]);
  expect(read('resources')).toEqual({
    disk_used_pct: 0, disk_used_mb: 0, quota_mb: 20, memory_mb: 0, uptime_s: 0,
    restarts_last_hour: 0,
  });
  expect(read('dependencies')).toEqual({
    payment_provider: { status: 'up', p95_ms: 0 },
    database: { status: 'up', p95_ms: 0 },
  });
});

it('serves the release diff placeholder as plain text', () => {
  const response = request(handleWorld, 'GET', '/platform/prod/release-diff?from=1&to=1');
  expect(response.status).toBe(200);
  expect(response.contentType).toMatch(/^text\/plain\b/);
  expect(response.body).toBe('');
});

it.each([
  '/platform/prod/deploy', '/platform/prod/rollback', '/platform/prod/config',
  '/platform/prod/config/restore', '/platform/prod/restart', '/platform/prod/flags',
  '/platform/staging/drill/fill-disk', '/platform/staging/drill/dependency',
  '/platform/staging/drill/reset', '/platform/reset',
  '/chaos/bad-release', '/chaos/bad-config', '/chaos/disk-full',
  '/chaos/provider-down', '/chaos/provider-up',
])('acknowledges the write route %s with a placeholder response', (path) => {
  const response = request(handleWorld, 'POST', path);
  expect(response.status).toBe(501);
  expect(response.json()).toEqual({ error: expect.stringMatching(/placeholder/i) });
});

it('reports zero megabytes freed for the unavailable free-disk operation', () => {
  const response = request(handleWorld, 'POST', '/platform/staging/free-disk');
  expect(response.status).toBe(501);
  expect(response.json()).toEqual({ freed_mb: 0, error: expect.stringMatching(/placeholder/i) });
});

it.each(['fill-disk', 'dependency', 'reset'])('restricts drill/%s to staging', (operation) => {
  const response = request(handleWorld, 'POST', `/platform/prod/drill/${operation}`);
  expect(response.status).toBe(403);
  expect(response.json()).toEqual({ error: expect.stringMatching(/staging/i) });
});

it.each([
  ['GET', '/platform/unknown/status'],
  ['GET', '/platform/reset'],
  ['POST', '/platform/staging/status'],
])('rejects %s %s', (method, path) => {
  expect(request(handleWorld, method, path).status).toBe(404);
});

it.each(['/', '/healthz'])('serves payment status at %s', (path) => {
  const response = request(handlePayment, 'GET', path);
  expect(response.status).toBe(200);
  expect(response.json()).toEqual({ status: 'up' });
});
