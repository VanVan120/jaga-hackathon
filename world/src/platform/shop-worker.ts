import { pathToFileURL } from 'node:url';
import { HOST, type Environment } from '../../../shared/src/contracts.ts';
import type { createShopServer } from '../../../patient/src/server.ts';

const [source, environment, release, port] = process.argv.slice(2);
const shop = await import(pathToFileURL(source).href) as { createShopServer: typeof createShopServer };
const server = shop.createShopServer(environment as Environment, process.env, Number(release));
let stopping = false;

function stop(): void {
  if (stopping) return;
  stopping = true;
  server.close(() => {
    if (process.connected) process.disconnect();
  });
  server.closeAllConnections();
}

process.on('message', (message: unknown) => {
  if (message === 'stop') stop();
});
process.on('disconnect', stop);
process.on('SIGTERM', stop);
server.listen(Number(port), HOST, () => {
  const address = server.address();
  if (!address || typeof address === 'string') return;
  function sample(): void {
    if (process.connected && address && typeof address !== 'string') {
      process.send?.({ port: address.port, memory: process.memoryUsage().rss });
    }
  }
  sample();
  const timer = setInterval(sample, 1000);
  timer.unref();
  server.once('close', () => clearInterval(timer));
});
