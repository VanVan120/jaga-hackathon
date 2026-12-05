import { existsSync, mkdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { CheckoutRequest, CheckoutResponse } from '../../shared/src/contracts.ts';
import type { ShopSettings } from './runtime.ts';

type NewOrder = CheckoutResponse & {
  itemId: string;
  qty: number;
  customer: CheckoutRequest['customer'];
  promoCode?: string;
  totalInCents: number;
};

export function saveOrder(settings: ShopSettings, order: NewOrder): void {
  mkdirSync(settings.dataDirectory, { recursive: true });
  const database = new DatabaseSync(settings.dbPath);
  try {
    database.exec(`CREATE TABLE IF NOT EXISTS orders (
      order_id TEXT PRIMARY KEY, item_id TEXT NOT NULL, qty INTEGER NOT NULL,
      customer TEXT NOT NULL, promo_code TEXT, price_cents INTEGER NOT NULL, payment TEXT NOT NULL
    )`);
    database.prepare(`INSERT INTO orders
      (order_id, item_id, qty, customer, promo_code, price_cents, payment) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(order.order_id, order.itemId, order.qty, JSON.stringify(order.customer),
        order.promoCode ?? null, order.totalInCents, order.payment);
  } finally {
    database.close();
  }
}

export function recentOrders(settings: ShopSettings, limit: number): CheckoutResponse[] {
  if (!existsSync(settings.dbPath)) return [];
  const database = new DatabaseSync(settings.dbPath, { readOnly: true });
  try {
    return database.prepare('SELECT order_id, payment FROM orders ORDER BY rowid DESC LIMIT ?')
      .all(limit) as CheckoutResponse[];
  } finally {
    database.close();
  }
}
