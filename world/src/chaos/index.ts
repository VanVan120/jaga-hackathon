import type { RequestListener } from 'node:http';
import { BREAK_PATHS } from '../../../shared/src/contracts.ts';
import { json, notFound, requestPath, unavailable } from '../http-response.ts';
import { changeLiveConfig } from './bad-config.ts';

const breakPaths = new Set<string>(Object.values(BREAK_PATHS));

export const handleBreakPanel: RequestListener = async (request, response) => {
  const path = requestPath(request);
  if (request.method !== 'POST' || !breakPaths.has(path)) return notFound(response);
  if (path !== BREAK_PATHS.bad_config) return json(response, 501, unavailable);

  request.resume();
  try {
    const port = request.socket.localPort;
    if (port === undefined) throw new Error('World is not listening on a TCP port.');
    await changeLiveConfig(port);
    json(response, 200, {});
  } catch {
    json(response, 502, { error: 'Could not change the live configuration.' });
  }
};
