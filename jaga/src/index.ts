import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST, PORTS } from '../../shared/src/contracts.ts';
import { createJagaRuntime } from './core/api/runtime.ts';
import { createJagaServer } from './core/api/server.ts';
import { attachEvidenceCollector } from './core/evidence/index.ts';
import { prepareOpsDirectory } from './ops-directory.ts';

export { jagaResponse } from './core/api/responder.ts';
export { createJagaServer };

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opsDirectory = prepareOpsDirectory();
  const runtime = createJagaRuntime(opsDirectory);
  const server = createJagaServer(runtime);
  server.once('close', attachEvidenceCollector(runtime, opsDirectory));
  server.listen(PORTS.jaga, HOST, () => {
    server.once('close', runtime.startWatching());
    console.log(`Jaga API listening on http://${HOST}:${PORTS.jaga}`);
  });
}
