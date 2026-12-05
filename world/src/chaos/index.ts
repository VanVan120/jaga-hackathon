import type { RequestListener } from 'node:http';
import { BREAK_PATHS } from '../../../shared/src/contracts.ts';
import { json, notFound, requestPath, unavailable } from '../http-response.ts';
import type { LiveShopControls } from '../platform/index.ts';
import { changeLiveConfig } from './bad-config.ts';
import { deployLiveVariant } from './bad-release.ts';

const breakPaths = new Set<string>(Object.values(BREAK_PATHS));

function createBreakPanel(controls?: LiveShopControls): RequestListener {
  const operations = new Map<string, { run: (port: number) => Promise<void>; error: string }>([
    [BREAK_PATHS.bad_config, { run: changeLiveConfig, error: 'Could not change the live configuration.' }],
  ]);
  if (controls) {
    operations.set(BREAK_PATHS.bad_release, { run: deployLiveVariant, error: 'Could not deploy the shop release.' });
    operations.set(BREAK_PATHS.disk_full, { run: () => controls.fillDisk(), error: 'Could not allocate temporary space.' });
    operations.set(BREAK_PATHS.provider_down, { run: () => controls.setPayment(false), error: 'Could not stop the payment mock.' });
    operations.set(BREAK_PATHS.provider_up, { run: () => controls.setPayment(true), error: 'Could not start the payment mock.' });
  }

  return async (request, response) => {
    const path = requestPath(request);
    if (request.method !== 'POST' || !breakPaths.has(path)) return notFound(response);
    request.resume();
    const operation = operations.get(path);
    if (!operation) return json(response, 501, unavailable);

    try {
      const port = request.socket.localPort;
      if (port === undefined) throw new Error('World is not listening on a TCP port.');
      await operation.run(port);
      json(response, 200, {});
    } catch {
      json(response, 502, { error: operation.error });
    }
  };
}

let installedPanel = createBreakPanel();

export function installBreakPanel(controls?: LiveShopControls): void {
  installedPanel = createBreakPanel(controls);
}

export const handleBreakPanel: RequestListener = (request, response) => installedPanel(request, response);
