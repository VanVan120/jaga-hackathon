import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { DEFAULT_OPS_DIR, HOST, OPS_DIR_VARIABLE, PORTS } from '../shared/src/contracts.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const opsDirectory = resolve(repoRoot, process.env[OPS_DIR_VARIABLE] || join(...DEFAULT_OPS_DIR));
const evidenceFiles = new Set(['release_diff.patch', 'config_diff.txt']);
const evidencePath = /^\/([0-9a-f-]{36})\/([a-z_]+\.[a-z]+)$/;

// Read-only view of two saved evidence files, so the developer dashboard can show
// the change that broke the shop. Local development server only.
function evidenceView(): Plugin {
  return {
    name: 'baiki-evidence-view',
    configureServer(server) {
      server.middlewares.use('/evidence', (request, response) => {
        const match = evidencePath.exec((request.url ?? '').split('?')[0]);
        if (request.method !== 'GET' || !match || !evidenceFiles.has(match[2])) {
          response.statusCode = 404;
          response.end();
          return;
        }
        readFile(join(opsDirectory, 'incidents', match[1], 'evidence', match[2]), 'utf8').then((text) => {
          response.setHeader('content-type', 'text/plain; charset=utf-8');
          response.end(text);
        }, () => {
          response.statusCode = 404;
          response.end();
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [evidenceView()],
  esbuild: { jsx: 'automatic' },
  server: {
    host: HOST,
    port: PORTS.dashboard,
    strictPort: true,
    proxy: {
      '/api': `http://${HOST}:${PORTS.jaga}`,
      '/chaos': `http://${HOST}:${PORTS.world}`,
    },
  },
});
