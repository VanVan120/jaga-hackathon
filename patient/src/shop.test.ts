import { describe, expect, it } from 'vitest';
import { ENVIRONMENTS, SHOP_PATHS } from '../../shared/src/contracts.ts';
import { createShopResponder } from './shop.ts';

describe.each(ENVIRONMENTS)('shop stub in %s', (env) => {
  const respond = createShopResponder(env);

  it('answers the health check with release and uptime', async () => {
    const response = respond('GET', SHOP_PATHS.health);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ release: 1, uptime_s: expect.any(Number) });
  });

  it('returns menu items with the shop contract fields', async () => {
    const response = respond('GET', SHOP_PATHS.menu);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([
      { id: expect.any(String), name: expect.any(String), price: expect.any(Number) },
    ]);
  });

  it('returns a placeholder cart ID', async () => {
    const response = respond('POST', SHOP_PATHS.cart);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cart_id: expect.stringContaining('stub') });
  });

  it('returns a placeholder order ID and contract payment method', async () => {
    const response = respond('POST', SHOP_PATHS.checkout);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ order_id: expect.stringContaining('stub'), payment: 'card' });
  });

  it('returns an empty recent orders list after a stub checkout', async () => {
    respond('POST', SHOP_PATHS.checkout);
    const response = respond('GET', SHOP_PATHS.orders);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual([]);
  });

  it('serves a shop placeholder page for the environment', async () => {
    const response = respond('GET', SHOP_PATHS.page);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/html');
    expect(await response.text()).toContain(`Shop stub (${env})`);
  });

  it('does not route a GET request to the checkout stub', () => {
    expect(respond('GET', SHOP_PATHS.checkout).status).toBe(404);
  });
});
