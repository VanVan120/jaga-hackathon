import { createServer } from 'node:http';
import { ENVIRONMENTS, HOST, PORTS } from '../../shared/src/contracts.ts';
import { startTraffic } from '../../patient/src/traffic.ts';
import { installBreakPanel } from './chaos/index.ts';
import { handleWorld } from './http.ts';
import { installPlatform, startPlatform } from './platform/index.ts';

const platform = await startPlatform();
installPlatform(platform.handle);
installBreakPanel(platform.liveControls);
const server = createServer(handleWorld);
try {
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(PORTS.world, HOST, resolve));
} catch (error) {
  await platform.close();
  throw error;
}

console.log(`World listening at http://${HOST}:${PORTS.world}`);
for (const env of ENVIRONMENTS) {
  console.log(`Shop (${env}) listening on ${platform.shopUrl(env)}`);
  console.log(`${env} payment mock listening at ${platform.paymentUrl(env)}`);
}

const stopTraffic = startTraffic(platform.shopUrl('prod'));
let stopping = false;

async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  stopTraffic();
  await Promise.all([
    platform.close(),
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    }),
  ]);
  if (process.connected) process.disconnect();
}

process.once('SIGINT', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });
process.once('disconnect', () => { void stop(); });
process.on('message', (message: unknown) => {
  if (message === 'stop') void stop();
});
