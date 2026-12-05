import { SHOP_PATHS } from '../../shared/src/contracts.ts';
import type { CartResponse, MenuItem } from '../../shared/src/contracts.ts';
import { PROMO_CODE } from './promo.ts';

const intervalMs = 2500;

export function startTraffic(baseUrl: string): () => void {
  const controller = new AbortController();
  let turn = 0;
  let sending = false;

  async function placeOrder(sequence: number): Promise<void> {
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(4000)]);
    async function request(path: string, body?: object): Promise<Response> {
      const init: RequestInit = body
        ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal }
        : { signal };
      const response = await fetch(new URL(path, baseUrl), init);
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Order traffic received HTTP ${response.status} from ${path}.`);
      }
      return response;
    }

    const menu = await (await request(SHOP_PATHS.menu)).json() as MenuItem[];
    if (!menu.length) return;
    const cart = await request(SHOP_PATHS.cart, { item_id: menu[sequence % menu.length].id, qty: 1 });
    const { cart_id } = await cart.json() as CartResponse;
    const order = await request(SHOP_PATHS.checkout, {
      cart_id,
      customer: 'Demo customer',
      promo_code: (sequence + 1) % 3 === 0 ? PROMO_CODE : undefined,
    });
    await order.body?.cancel();
  }

  const interval = setInterval(() => {
    if (sending) return;
    sending = true;
    void placeOrder(turn++).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        console.error(error instanceof Error ? error.message : 'Order traffic failed.');
      }
    }).finally(() => {
      sending = false;
    });
  }, intervalMs);
  interval.unref();

  return () => {
    clearInterval(interval);
    controller.abort();
  };
}
