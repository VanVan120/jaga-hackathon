import { HOST, PAYMENT_METHODS, PORTS, SHOP_PATHS } from '../../../../shared/src/contracts.ts';
import type {
  CartRequest, CheckoutRequest, Environment, JourneyName, MenuItem,
} from '../../../../shared/src/contracts.ts';

export interface JourneySample {
  t: string;
  env: Environment;
  journey: JourneyName;
  ok: boolean;
  duration_ms: number;
  error?: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isMenuItem(value: unknown): value is MenuItem {
  return isObject(value)
    && typeof value.id === 'string' && value.id.length > 0
    && typeof value.name === 'string'
    && typeof value.price === 'number' && Number.isFinite(value.price);
}

function stringField(value: unknown, field: string): string | undefined {
  if (!isObject(value)) return;
  const entry = value[field];
  return typeof entry === 'string' && entry.length > 0 ? entry : undefined;
}

export async function checkJourneys(env: Environment, transport: typeof fetch, signal: AbortSignal) {
  const origin = `http://${HOST}:${PORTS.shop[env]}`;
  const started = Date.now();
  const samples: JourneySample[] = [];
  let error: string | undefined;

  // Menu, cart and checkout are successively longer prefixes of a customer visit.
  async function visit<T>(
    journey: JourneyName,
    path: string,
    parse: (value: unknown) => T | undefined,
    body?: CartRequest | CheckoutRequest,
  ): Promise<T | undefined> {
    let result: T | undefined;
    if (!error) {
      try {
        const response = await transport(`${origin}${path}`, {
          method: body ? 'POST' : 'GET',
          headers: body ? { 'content-type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
          redirect: 'error',
          signal,
        });
        if (response.ok) {
          result = parse(await response.json());
          if (result === undefined) error = `Invalid response from ${path}`;
        } else {
          error = `HTTP ${response.status} from ${path}`;
          await response.body?.cancel();
        }
      } catch {
        error ??= signal.aborted ? `Request timed out at ${path}` : `Request failed at ${path}`;
      }
    }

    const now = Date.now();
    samples.push({
      t: new Date(now).toISOString(), env, journey, ok: error === undefined,
      duration_ms: now - started, ...(error && { error }),
    });
    return result;
  }

  const item = await visit('menu', SHOP_PATHS.menu, (menu): MenuItem | undefined =>
    Array.isArray(menu) && menu.every(isMenuItem) ? menu[0] : undefined,
  );
  const cartId = await visit('cart', SHOP_PATHS.cart, (cart) => stringField(cart, 'cart_id'),
    item && { item_id: item.id, qty: 1 },
  );
  await visit('checkout', SHOP_PATHS.checkout, (checkout) => {
    const payment = stringField(checkout, 'payment');
    if (stringField(checkout, 'order_id') && PAYMENT_METHODS.some((method) => method === payment)) return true;
  }, cartId ? { cart_id: cartId, customer: 'Jaga journey check' } : undefined);
  return samples;
}
