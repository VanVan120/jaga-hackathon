import { HOST, PORTS, SHOP_PATHS, platformPath, type Incident, type PlatformDependencies, type ShopLog } from '../../../../shared/src/contracts.ts';

export function ownerPlatform(transport: typeof fetch) {
  async function read<T>(url: URL): Promise<T> {
    const response = await transport(url, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(2_500) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('The shop observations were unavailable.');
    }
    return response.json();
  }

  const origin = 'http://' + HOST + ':' + PORTS.world;
  async function failedCheckouts(incident: Incident, until: string) {
    const url = new URL(platformPath('logs', incident.env), origin);
    url.searchParams.set('since', incident.opened_at);
    url.searchParams.set('limit', '1000');
    const logs = await read<ShopLog[]>(url);
    if (!Array.isArray(logs) || logs.length >= 1000) throw new Error('Incomplete shop log window');
    const first = Date.parse(incident.opened_at);
    const last = Date.parse(until);
    return logs.filter(line => line.route === SHOP_PATHS.checkout && line.status >= 400
      && Date.parse(line.t) >= first && Date.parse(line.t) <= last).length;
  }

  async function providerHealthy() {
    const url = new URL(platformPath('dependencies', 'prod'), origin);
    const dependencies = await read<PlatformDependencies>(url);
    return dependencies.payment_provider?.status === 'up';
  }

  return { failedCheckouts, providerHealthy };
}
