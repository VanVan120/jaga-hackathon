import { createServer } from 'node:http';
import { ENVIRONMENTS, HOST, PORTS } from '../../shared/src/contracts.ts';
import { createShopResponder } from './shop.ts';

for (const env of ENVIRONMENTS) {
  const respond = createShopResponder(env);
  const port = PORTS.shop[env];

  createServer(async (request, response) => {
    const reply = respond(request.method ?? '', request.url ?? '');
    response.statusCode = reply.status;
    reply.headers.forEach((value, name) => response.setHeader(name, value));
    response.end(await reply.text());
  }).listen(port, HOST, () => {
    console.log(`Shop stub (${env}) listening on http://${HOST}:${port}`);
  });
}
