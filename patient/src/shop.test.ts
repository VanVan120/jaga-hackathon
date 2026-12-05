import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ENVIRONMENTS, HOST, NO_SPACE_LEFT, SHOP_LOG_PATH, SHOP_PATHS } from '../../shared/src/contracts.ts';
import type { CartResponse, CheckoutResponse, MenuItem } from '../../shared/src/contracts.ts';
import { handlePayment } from '../../world/src/payment-mock/index.ts';
import { createShopResponder } from './shop.ts';

let directory: string;
let settings: NodeJS.ProcessEnv;
let provider: Server | undefined;
let respond: ReturnType<typeof createShopResponder>;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'jaga-a1-shop-'));
  provider = createServer(handlePayment);
  await new Promise<void>((resolve) => provider!.listen(0, HOST, resolve));
  const address = provider.address();
  if (!address || typeof address === 'string') throw new Error('Payment mock did not start.');
  settings = {
    DATA_DIR: join(directory, 'data'),
    DB_PATH: join(directory, 'data', 'orders.sqlite'),
    PAYMENT_URL: `http://${HOST}:${address.port}`,
  };
  respond = createShopResponder('prod', settings);
});

async function stopPayment(): Promise<void> {
  if (!provider) return;
  const server = provider;
  provider = undefined;
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

afterEach(async () => {
  await stopPayment();
  rmSync(directory, { recursive: true, force: true });
});

async function addToCart(item_id: string): Promise<string> {
  const response = await respond('POST', SHOP_PATHS.cart, { item_id, qty: 1 });
  expect(response.status).toBe(200);
  const { cart_id } = await response.json() as CartResponse;
  expect(cart_id).toEqual(expect.any(String));
  return cart_id;
}

async function placeOrder(itemId: string): Promise<CheckoutResponse> {
  const cart_id = await addToCart(itemId);
  const response = await respond('POST', SHOP_PATHS.checkout, { cart_id, customer: 'Test customer' });
  expect(response.status).toBe(200);
  return await response.json() as CheckoutResponse;
}

it.each(ENVIRONMENTS)('answers the health check in %s', async (env) => {
  const response = await createShopResponder(env, settings)('GET', SHOP_PATHS.health);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ release: 1, uptime_s: expect.any(Number) });
});

it('places a card order through the shop routes and persists it in SQLite', async () => {
  const menuResponse = await respond('GET', SHOP_PATHS.menu);
  expect(menuResponse.status).toBe(200);
  const menu = await menuResponse.json() as MenuItem[];
  expect(menu).toHaveLength(6);
  for (const item of menu) {
    expect(item).toEqual({ id: expect.any(String), name: expect.any(String), price: expect.any(Number) });
    expect(item.price).toBeGreaterThan(0);
  }
  const order = await placeOrder(menu[0].id);
  expect(order).toEqual({ order_id: expect.any(String), payment: 'card' });
  const recent = await createShopResponder('prod', settings)('GET', SHOP_PATHS.orders);
  expect(recent.status).toBe(200);
  expect(await recent.json()).toContainEqual(expect.objectContaining(order));
  const database = new DatabaseSync(settings.DB_PATH!, { readOnly: true });
  try {
    expect(database.prepare('SELECT order_id, payment FROM orders WHERE order_id = ?').get(order.order_id))
      .toEqual(order);
  } finally {
    database.close();
  }
});

it('fails checkout when the provider stops and accepts pay at pickup without the provider', async () => {
  const menu = await (await respond('GET', SHOP_PATHS.menu)).json() as MenuItem[];
  const cart_id = await addToCart(menu[0].id);
  await stopPayment();
  const failure = await respond('POST', SHOP_PATHS.checkout, { cart_id, customer: 'Test customer' });
  expect(failure.status).toBeGreaterThanOrEqual(500);
  expect(await (await respond('GET', SHOP_PATHS.orders)).json()).toEqual([]);

  respond = createShopResponder('prod', { ...settings, pay_at_pickup: 'true' });
  const order = await placeOrder(menu[0].id);
  expect(order.payment).toBe('pay_at_pickup');
  expect(await (await respond('GET', SHOP_PATHS.orders)).json()).toContainEqual(expect.objectContaining(order));
});

it('rejects checkout and logs no space left when data and tmp together exceed the quota', async () => {
  respond = createShopResponder('prod', { ...settings, QUOTA_MB: '1', pay_at_pickup: 'true' });
  const menu = await (await respond('GET', SHOP_PATHS.menu)).json() as MenuItem[];
  const cart_id = await addToCart(menu[0].id);
  mkdirSync(settings.DATA_DIR!, { recursive: true });
  mkdirSync(join(directory, 'tmp'), { recursive: true });
  writeFileSync(join(settings.DATA_DIR!, 'existing-data'), Buffer.alloc(700_000));
  writeFileSync(join(directory, 'tmp', 'scratch'), Buffer.alloc(400_000));
  const failure = await respond('POST', SHOP_PATHS.checkout, { cart_id, customer: 'Test customer' });
  expect(failure.status).toBeGreaterThanOrEqual(500);
  expect(await failure.json()).toEqual(expect.objectContaining({ error: expect.stringContaining(NO_SPACE_LEFT) }));
  const entries = readFileSync(join(directory, ...SHOP_LOG_PATH), 'utf8').trim().split(/\r?\n/)
    .map((line) => JSON.parse(line));
  expect(entries).toContainEqual(expect.objectContaining({
    t: expect.any(String),
    level: 'error',
    msg: expect.any(String),
    route: SHOP_PATHS.checkout,
    status: failure.status,
    err: expect.stringContaining(NO_SPACE_LEFT),
    stack: expect.any(String),
  }));
});

it('shows the menu and exactly the latest five orders on the shop page', async () => {
  const menu = await (await respond('GET', SHOP_PATHS.menu)).json() as MenuItem[];
  const orders: CheckoutResponse[] = [];
  for (let index = 0; index < 6; index++) {
    orders.push(await placeOrder(menu[0].id));
  }
  expect(new Set(orders.map(({ order_id }) => order_id)).size).toBe(6);
  const response = await respond('GET', SHOP_PATHS.page);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/html');
  const page = await response.text();
  for (const item of menu) expect(page).toContain(item.name);
  for (const order of orders.slice(-5)) expect(page).toContain(order.order_id);
  expect(page).not.toContain(orders[0].order_id);
});

it('does not route a GET request to checkout', async () => {
  expect((await respond('GET', SHOP_PATHS.checkout)).status).toBe(404);
});
