import { randomUUID } from 'node:crypto';
import { SHOP_PATHS } from '../../shared/src/contracts.ts';
import type { CartResponse, Environment, MenuItem, ShopHealth } from '../../shared/src/contracts.ts';
import { checkout } from './checkout.ts';
import { readMenu as readBaseMenu } from './menu.ts';
import { recentOrders } from './orders.ts';
import { renderShopPage } from './page.ts';
import { checkQuota, logRequest, ShopError, shopSettings } from './runtime.ts';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readMenu(): readonly MenuItem[] {
  return [...readBaseMenu(), { id: 'teh-o', name: 'Teh O' }].map((item) => {
    if (!('price' in item)) throw new Error(`Invalid price for ${item.id}.`);
    return item;
  });
}

export function createShopResponder(env: Environment, config: NodeJS.ProcessEnv = process.env, release = 1) {
  const settings = shopSettings(env, config);
  const carts = new Map<string, { item: MenuItem; qty: number; checkingOut: boolean }>();
  const started = performance.now();

  async function route(method: string, path: string, body: unknown): Promise<Response> {
    switch (`${method} ${path}`) {
      case `GET ${SHOP_PATHS.health}`:
        return Response.json({ release, uptime_s: Math.floor((performance.now() - started) / 1000) } satisfies ShopHealth);
      case `GET ${SHOP_PATHS.menu}`:
        return Response.json(readMenu());
      case `POST ${SHOP_PATHS.cart}`: {
        if (!isObject(body) || typeof body.qty !== 'number' || !Number.isSafeInteger(body.qty) || body.qty < 1) {
          throw new ShopError(400, 'Choose an item and a positive whole-number quantity.');
        }
        const item = readMenu().find(({ id }) => id === body.item_id);
        if (!item) throw new ShopError(400, 'Choose an item from the menu.');
        checkQuota(settings);
        const cart_id = randomUUID();
        carts.set(cart_id, { item, qty: body.qty, checkingOut: false });
        return Response.json({ cart_id } satisfies CartResponse);
      }
      case `POST ${SHOP_PATHS.checkout}`: {
        if (!isObject(body) || typeof body.cart_id !== 'string') throw new ShopError(400, 'A cart is required.');
        const { cart_id, customer, promo_code } = body;
        if (!isObject(customer) && (typeof customer !== 'string' || !customer.trim())) {
          throw new ShopError(400, 'A customer is required.');
        }
        if (promo_code !== undefined && typeof promo_code !== 'string') {
          throw new ShopError(400, 'A promo code must be text.');
        }
        const cart = carts.get(cart_id);
        if (!cart) throw new ShopError(404, 'Cart not found.');
        if (cart.checkingOut) throw new ShopError(409, 'This cart is already checking out.');
        cart.checkingOut = true;
        try {
          const order = await checkout(settings, cart, customer, promo_code);
          carts.delete(cart_id);
          return Response.json(order);
        } finally {
          cart.checkingOut = false;
        }
      }
      case `GET ${SHOP_PATHS.orders}`:
        return Response.json(recentOrders(settings, 50));
      case `GET ${SHOP_PATHS.page}`:
        return new Response(renderShopPage(readMenu(), recentOrders(settings, 5)), {
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      default:
        return Response.json({ error: 'Not found' }, { status: 404 });
    }
  }

  return async (method: string, target: string, body?: unknown): Promise<Response> => {
    const path = target.split('?', 1)[0];
    try {
      const reply = await route(method, path, body);
      logRequest(settings, path, reply.status);
      return reply;
    } catch (error) {
      const status = error instanceof ShopError ? error.status : 500;
      const message = error instanceof ShopError ? error.message : 'Shop request failed.';
      logRequest(settings, path, status, error instanceof Error ? error : new Error(message));
      return Response.json({ error: message }, { status });
    }
  };
}
