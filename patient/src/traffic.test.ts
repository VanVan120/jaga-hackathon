import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';
import { SHOP_PATHS } from '../../shared/src/contracts.ts';
import { createShopResponder } from './shop.ts';
import { startTraffic } from './traffic.ts';

it('places at least twenty orders in sixty seconds and uses a promo on about a third', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'jaga-a1-traffic-'));
  const DATA_DIR = join(directory, 'data');
  const DB_PATH = join(DATA_DIR, 'orders.sqlite');
  const respond = createShopResponder('prod', { DATA_DIR, DB_PATH, pay_at_pickup: 'true' });
  vi.useFakeTimers();
  vi.stubGlobal('fetch', async (target: URL, init?: RequestInit) => {
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    return respond(init?.method ?? 'GET', new URL(target).pathname, body);
  });
  const stop = startTraffic('http://127.0.0.1');
  try {
    await vi.advanceTimersByTimeAsync(60_000);
    const response = await respond('GET', SHOP_PATHS.orders);
    const orders = await response.json() as unknown[];
    expect(orders.length).toBeGreaterThanOrEqual(20);
    const database = new DatabaseSync(DB_PATH, { readOnly: true });
    try {
      const counts = database.prepare('SELECT COUNT(*) AS total, COUNT(promo_code) AS with_promo FROM orders')
        .get() as { total: number, with_promo: number };
      expect(counts.total).toBe(orders.length);
      expect(counts.with_promo / counts.total).toBeGreaterThanOrEqual(0.30);
      expect(counts.with_promo / counts.total).toBeLessThanOrEqual(0.37);
    } finally {
      database.close();
    }
  } finally {
    stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    rmSync(directory, { recursive: true, force: true });
  }
});
