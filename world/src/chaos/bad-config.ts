import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { HOST, platformPath, type ConfigRequest, type PlatformConfig } from '../../../shared/src/contracts.ts';

export async function changeLiveConfig(port: number): Promise<void> {
  const url = `http://${HOST}:${port}${platformPath('config', 'prod')}`;
  const signal = AbortSignal.timeout(5000);
  const current = await fetch(url, { redirect: 'error', signal });
  if (!current.ok) {
    await current.body?.cancel();
    throw new Error('Could not read the live configuration.');
  }
  const { values } = await current.json() as PlatformConfig;

  const paymentUrl = typeof values.PAYMENT_URL === 'string' ? URL.parse(values.PAYMENT_URL) : null;
  // Pickup orders bypass payment, and the config API may mask the payment URL.
  const usePayment = values.pay_at_pickup !== true && paymentUrl?.hostname === HOST && Math.random() < 0.5;
  const setting: ConfigRequest = usePayment
    ? { key: 'PAYMENT_URL', value: new URL('/v2', paymentUrl).href }
    : { key: 'DB_PATH', value: join(randomUUID(), 'orders.sqlite') };

  const changed = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', actor: 'developer' },
    body: JSON.stringify(setting),
    redirect: 'error',
    signal,
  });
  await changed.body?.cancel();
  if (!changed.ok) throw new Error('Could not update the live configuration.');
}
