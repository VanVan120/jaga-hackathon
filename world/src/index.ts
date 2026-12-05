import { createServer } from 'node:http';
import { ENVIRONMENTS, HOST, PORTS } from '../../shared/src/contracts.ts';
import { handleWorld } from './http.ts';
import { handlePayment } from './payment-mock/index.ts';

createServer(handleWorld).listen(PORTS.world, HOST, () => {
  console.log(`World listening at http://${HOST}:${PORTS.world}`);
});

for (const env of ENVIRONMENTS) {
  const port = PORTS.payment[env];
  createServer(handlePayment).listen(port, HOST, () => {
    console.log(`${env} payment mock listening at http://${HOST}:${port}`);
  });
}
