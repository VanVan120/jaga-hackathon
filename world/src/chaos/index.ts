import type { RequestListener } from 'node:http';
import { BREAK_PATHS } from '../../../shared/src/contracts.ts';
import { json, notFound, requestPath, unavailable } from '../http-response.ts';

const breakPaths = new Set<string>(Object.values(BREAK_PATHS));

export const handleBreakPanel: RequestListener = (request, response) => {
  if (request.method === 'POST' && breakPaths.has(requestPath(request))) {
    return json(response, 501, unavailable);
  }
  notFound(response);
};
