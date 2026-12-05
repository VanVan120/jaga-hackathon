import type { RequestListener } from 'node:http';
import { SHOP_PATHS } from '../../../shared/src/contracts.ts';
import { json, notFound, requestPath } from '../http-response.ts';

export const handlePayment: RequestListener = (request, response) => {
  const path = requestPath(request);
  if (request.method === 'GET' && (path === SHOP_PATHS.page || path === SHOP_PATHS.health)) {
    return json(response, 200, { status: 'up' });
  }
  notFound(response);
};
