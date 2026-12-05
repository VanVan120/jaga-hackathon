import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST, platformPath, type DeployRequest } from '../../../shared/src/contracts.ts';

const sourceRoot = fileURLToPath(new URL('./variants/', import.meta.url));
const menuRefresh = { directory: 'menu-refresh', summary: 'Refresh the menu' } as const;
// Each overlay replaces the same module so a later deploy supersedes the previous change.
export const releases = [
  { directory: 'promo-validation', summary: 'Add promo codes' },
  menuRefresh,
  { directory: 'checkout-review', summary: 'Update the checkout review' },
] as const;

export async function deployLiveVariant(port: number, release: typeof releases[number] = menuRefresh): Promise<void> {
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
