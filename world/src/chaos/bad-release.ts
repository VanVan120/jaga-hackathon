import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST, platformPath, type DeployRequest } from '../../../shared/src/contracts.ts';

const sourceRoot = fileURLToPath(new URL('./variants/', import.meta.url));
// Each overlay replaces the same module so a later deploy supersedes the previous change.
const releases = [
  { directory: 'promo-validation', summary: 'Add promo codes' },
  { directory: 'menu-refresh', summary: 'Refresh the menu' },
  { directory: 'checkout-review', summary: 'Update the checkout review' },
];

export async function deployLiveVariant(port: number): Promise<void> {
  const release = releases[Math.floor(Math.random() * releases.length)];
  const body: DeployRequest = { source: join(sourceRoot, release.directory), summary: release.summary };
  const response = await fetch(`http://${HOST}:${port}${platformPath('deploy', 'prod')}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', actor: 'developer' },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(5000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error('Could not deploy the shop release.');
}
