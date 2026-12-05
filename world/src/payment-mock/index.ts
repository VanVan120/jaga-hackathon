import type { RequestListener } from 'node:http';
import { SHOP_PATHS } from '../../../shared/src/contracts.ts';
import { json, notFound, requestPath } from '../http-response.ts';

export function createPaymentHandler(secret = process.env.PAYMENT_SECRET): RequestListener {
  return (request, response) => {
    const path = requestPath(request);
    if (request.method === 'GET' && (path === SHOP_PATHS.page || path === SHOP_PATHS.health)) {
      return json(response, 200, { status: 'up' });
    }
    if (request.method === 'POST' && path === SHOP_PATHS.checkout) {
      if (secret && request.headers.authorization !== `Bearer ${secret}`) {
        return json(response, 401, { error: 'Payment credentials rejected.' });
      }
      return json(response, 200, { status: 'up' });
    }
    notFound(response);
  };
}

export const handlePayment = createPaymentHandler();
