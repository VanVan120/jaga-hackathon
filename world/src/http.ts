import type { RequestListener } from 'node:http';
import { BREAK_PATHS, PLATFORM_PATHS } from '../../shared/src/contracts.ts';
import { handleBreakPanel } from './chaos/index.ts';
import { notFound } from './http-response.ts';
import { handlePlatform } from './platform/index.ts';

const platformSegment = PLATFORM_PATHS.reset.split('/')[1];
const breakSegment = BREAK_PATHS.bad_release.split('/')[1];

export const handleWorld: RequestListener = (request, response) => {
  const segment = request.url?.split('/', 3)[1];
  if (segment === platformSegment) return handlePlatform(request, response);
  if (segment === breakSegment) return handleBreakPanel(request, response);
  notFound(response);
};
