import { ENVIRONMENTS, HOST, PORTS } from '../../shared/src/contracts.ts';
import type { Environment } from '../../shared/src/contracts.ts';
import { createShopServer } from './server.ts';
import { startTraffic } from './traffic.ts';

function startShop(env: Environment, release: number, port: number, generateTraffic: boolean): void {
  const server = createShopServer(env, process.env, release);
  server.listen(port, HOST, () => {
    const address = server.address();
    if (!address || typeof address === 'string') return;
    const url = `http://${HOST}:${address.port}`;
    console.log(`Shop (${env}) listening on ${url}`);
    if (generateTraffic) server.once('close', startTraffic(url));
  });
}

const [environment, release = '1', port] = process.argv.slice(2);
if (environment === 'prod' || environment === 'staging') {
  startShop(environment, Number(release), port === undefined ? PORTS.shop[environment] : Number(port), false);
} else if (environment === undefined) {
  for (const env of ENVIRONMENTS) startShop(env, 1, PORTS.shop[env], env === 'prod');
} else {
  throw new Error('Specify prod or staging when starting a single shop.');
}
