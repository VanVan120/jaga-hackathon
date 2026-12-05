import { randomUUID } from 'node:crypto';
import { SHOP_PATHS } from '../../shared/src/contracts.ts';
import type { CheckoutRequest, CheckoutResponse, MenuItem } from '../../shared/src/contracts.ts';
import { saveOrder } from './orders.ts';
import { applyPromo } from './promo.ts';
import { checkQuota, ShopError, type ShopSettings } from './runtime.ts';

export async function checkout(
  settings: ShopSettings,
  cart: { item: MenuItem; qty: number },
  customer: CheckoutRequest['customer'],
  promoCode?: string,
): Promise<CheckoutResponse> {
  checkQuota(settings);
  const totalInCents = applyPromo(Math.round(cart.item.price * 100) * cart.qty, promoCode);
  const order: CheckoutResponse = { order_id: randomUUID(), payment: 'pay_at_pickup' };
  if (!settings.payAtPickup) {
    try {
      const url = new URL(settings.paymentUrl);
      url.pathname = url.pathname.replace(/\/$/, '') + SHOP_PATHS.checkout;
      const response = await fetch(url, {
        method: 'POST',
        headers: settings.paymentSecret ? { Authorization: `Bearer ${settings.paymentSecret}` } : {},
        signal: AbortSignal.timeout(2000),
        redirect: 'error',
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error();
    } catch {
      throw new ShopError(502, 'payment provider unavailable');
    }
    order.payment = 'card';
    checkQuota(settings);
  }
  saveOrder(settings, { ...order, itemId: cart.item.id, qty: cart.qty, customer, promoCode, totalInCents });
  return order;
}
