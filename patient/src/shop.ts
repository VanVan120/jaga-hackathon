import { SHOP_PATHS } from '../../shared/src/contracts.ts';
import type { CartResponse, CheckoutResponse, Environment, MenuItem, ShopHealth } from '../../shared/src/contracts.ts';

export function createShopResponder(env: Environment) {
  return (method: string, target: string): Response => {
    const path = target.split('?', 1)[0];

    switch (`${method} ${path}`) {
      case `GET ${SHOP_PATHS.health}`:
        return Response.json({ release: 1, uptime_s: Math.floor(process.uptime()) } satisfies ShopHealth);
      case `GET ${SHOP_PATHS.menu}`:
        return Response.json([{ id: 'stub-item', name: 'Sample item', price: 5 }] satisfies MenuItem[]);
      case `POST ${SHOP_PATHS.cart}`:
        return Response.json({ cart_id: `${env}-stub-cart` } satisfies CartResponse);
      case `POST ${SHOP_PATHS.checkout}`:
        return Response.json({ order_id: `${env}-stub-order`, payment: 'card' } satisfies CheckoutResponse);
      case `GET ${SHOP_PATHS.orders}`:
        return Response.json([]);
      case `GET ${SHOP_PATHS.page}`:
        return new Response(
          `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Jaga shop stub</title></head><body><h1>Shop stub (${env})</h1></body></html>`,
          { headers: { 'content-type': 'text/html; charset=utf-8' } },
        );
      default:
        return Response.json({ error: 'Not found' }, { status: 404 });
    }
  };
}
