import { defineConfig } from 'vite';
import { HOST, PORTS } from '../shared/src/contracts.ts';

export default defineConfig({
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
