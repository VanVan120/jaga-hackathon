import { spawn, type ChildProcess } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { HOST, type Environment, type PlatformConfig } from '../../../shared/src/contracts.ts';
import { createPaymentHandler } from '../payment-mock/index.ts';
import { configEnv } from './config.ts';
import { PlatformError } from './files.ts';

const worker = fileURLToPath(new URL('./shop-worker.ts', import.meta.url));

export interface ShopProcess {
  child: ChildProcess;
  port: number;
  started: number;
  memory: number;
}

export async function stopShop(shop: ShopProcess): Promise<void> {
  const child = shop.child;
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => child.kill('SIGKILL'), 350);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    if (child.connected) child.send('stop', () => {});
    else child.kill('SIGKILL');
  });
}

export async function launchShop(
  env: Environment, release: number, port: number, config: PlatformConfig, source: string,
): Promise<ShopProcess> {
  const child = spawn(process.execPath, [
    '--disable-warning=ExperimentalWarning', '--experimental-strip-types', worker, source, env, String(release), String(port),
  ], {
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    windowsHide: true,
    env: {
      SystemRoot: process.env.SystemRoot,
      TEMP: process.env.TEMP,
      TMP: process.env.TMP,
      TMPDIR: process.env.TMPDIR,
      ...configEnv(config),
    },
  });
  const shop: ShopProcess = { child, port, started: Date.now(), memory: 0 };
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new PlatformError(502, 'The shop did not start.')), 1700);
      const stopped = () => {
        clearTimeout(timeout);
        reject(new PlatformError(502, 'The shop process stopped during startup.'));
      };
      child.once('exit', stopped);
      child.on('error', stopped);
      child.on('message', (sample: unknown) => {
        if (!sample || typeof sample !== 'object' || !('port' in sample) || !('memory' in sample)
          || typeof sample.port !== 'number' || typeof sample.memory !== 'number') return;
        shop.port = sample.port;
        shop.memory = sample.memory;
        clearTimeout(timeout);
        resolve();
      });
    });
    return shop;
  } catch (error) {
    await stopShop(shop);
    throw error;
  }
}

export function paymentMock(port: number, secret?: string) {
  let running: Server | undefined;
  return {
    url: () => `http://${HOST}:${port}`,
    port: () => port,
    async set(up: boolean): Promise<void> {
      if (up && !running) {
        const server = createServer(createPaymentHandler(secret));
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(port, HOST, () => {
            const address = server.address();
            if (!address || typeof address === 'string') {
              reject(new PlatformError(502, 'The payment mock did not start.'));
              return;
            }
            port = address.port;
            running = server;
            resolve();
          });
        });
      } else if (!up && running) {
        const server = running;
        running = undefined;
        await new Promise<void>((resolve, reject) => {
          server.close((error) => error ? reject(error) : resolve());
          server.closeAllConnections();
        });
      }
    },
  };
}
