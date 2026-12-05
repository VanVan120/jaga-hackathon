import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdtemp, open, readdir, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_QUOTA_MB, FEATURE_FLAGS, HOST, SECRET_MASK, SHOP_LOG_PATH, SHOP_PATHS, SHOP_SETTINGS,
  type ChangeActor, type DependencyName, type Environment, type PlatformChange, type PlatformConfig, type PlatformDependencies,
  type PlatformResources, type PlatformStatus, type ShopLog,
} from '../../../shared/src/contracts.ts';
import { initialConfig, maskedConfig, ordersDatabasePath, stagingSetting, validateDataPath, validatedSetting } from './config.ts';
import {
  appendLine, fileInfo, isSecretKey, megabyte, ownDirectory, ownFile, PlatformError, readJson, readLines,
  readText, redactText, removeOwnedSibling, sizeOf, writeJson, writeText,
} from './files.ts';
import { launchShop, paymentMock, stopShop, type ShopProcess } from './processes.ts';
import {
  createRelease, liveReleaseSnapshot, numberedEntries, releaseDiff, releaseDirectory, releaseEntry, releaseMetadata,
} from './releases.ts';

interface EnvironmentSettings {
  env: Environment;
  runtime: string;
  shopPort: number;
  paymentPort: number;
  paymentSecret?: string;
  deploymentRoots: readonly string[];
  knownSecrets: Set<string>;
}

async function paymentHealthy(url: string): Promise<boolean> {
  try {
    const response = await fetch(url + SHOP_PATHS.health, { redirect: 'error', signal: AbortSignal.timeout(600) });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

async function databaseHealthy(data: string): Promise<boolean> {
  const path = ordersDatabasePath(data);
  let database: DatabaseSync | undefined;
  try {
    await validateDataPath(data, path);
    if (await fileInfo(path)) {
      database = new DatabaseSync(path, { readOnly: true });
      database.exec('PRAGMA busy_timeout = 250');
      database.prepare('SELECT name FROM sqlite_master LIMIT 1').get();
    } else {
      await access(dirname(path), constants.W_OK);
    }
    return true;
  } catch {
    return false;
  } finally {
    database?.close();
  }
}

export async function startEnvironment(settings: EnvironmentSettings) {
  const { env, runtime, paymentSecret, deploymentRoots, knownSecrets } = settings;
  const folder = join(runtime, env);
  const data = join(folder, 'data');
  const temporary = join(folder, 'tmp');
  const logs = join(folder, 'logs');
  const releases = join(folder, 'releases');
  const configs = join(folder, 'configs');
  const changeLog = join(folder, 'changes.jsonl');
  const currentRelease = join(folder, 'current-release');
  const currentConfig = join(folder, 'current-config');
  let payments: ReturnType<typeof paymentMock> | undefined;
  const restartTimes: number[] = [];
  const dependencyTimes: Record<DependencyName, number[]> = { payment_provider: [], database: [] };
  if (paymentSecret) knownSecrets.add(paymentSecret);
  let shopPort = settings.shopPort;
  let shop: ShopProcess | undefined;
  let release = 1;
  let config: PlatformConfig;

  const configPath = (version: number) => join(configs, String(version) + '.json');
  const shopUrl = () => `http://${HOST}:${shopPort}`;
  const paymentUrl = () => payments!.url();
  const secrets = () => [...knownSecrets];
  const redact = (value: string) => redactText(value, secrets());

  async function ensureDirectories(): Promise<void> {
    await ownDirectory(runtime, folder);
    await Promise.all([data, temporary, logs, releases, configs].map((directory) => ownDirectory(folder, directory)));
    await Promise.all([changeLog, currentRelease, currentConfig, join(folder, ...SHOP_LOG_PATH)].map(ownFile));
  }

  async function readConfig(version: number): Promise<PlatformConfig> {
    const stored = await readJson<PlatformConfig>(configPath(version));
    if (!stored) throw new PlatformError(404, 'Configuration version does not exist.');
    if (typeof stored.values.PAYMENT_SECRET === 'string') knownSecrets.add(stored.values.PAYMENT_SECRET);
    return stored;
  }

  async function launch(nextRelease: number, nextConfig: PlatformConfig): Promise<void> {
    const values: PlatformConfig['values'] = {};
    for (const key of [...SHOP_SETTINGS, ...FEATURE_FLAGS]) {
      values[key] = await validatedSetting(data, paymentUrl(), key, nextConfig.values[key]);
    }
    await ownFile(join(folder, ...SHOP_LOG_PATH));
    const source = await releaseEntry(releases, nextRelease);
    shop = await launchShop(env, nextRelease, shopPort, { ...nextConfig, values }, source);
    shopPort = shop.port;
  }

  async function closeShop(): Promise<void> {
    if (!shop) return;
    const stopping = shop;
    shop = undefined;
    await stopShop(stopping);
  }

  async function close(): Promise<void> {
    await Promise.all([closeShop(), payments?.set(false)]);
  }

  try {
    await ensureDirectories();
    const first = await readJson<PlatformConfig>(configPath(1));
    const paymentPort = !settings.paymentPort && first ? Number(new URL(String(first.values.PAYMENT_URL)).port) : settings.paymentPort;
    const originalSecret = typeof first?.values.PAYMENT_SECRET === 'string' ? first.values.PAYMENT_SECRET : undefined;
    payments = paymentMock(paymentPort, paymentSecret ?? originalSecret);
    await payments.set(true);
    if (!await fileInfo(releaseDirectory(releases, 1))) await createRelease(releases, 1, 'Initial shop release');
    if (!first) await writeJson(configPath(1), initialConfig(data, payments.port(), paymentSecret));
    for (const version of await numberedEntries(configs, '.json')) await readConfig(version);
    release = Number((await readText(currentRelease)) ?? 1);
    await releaseMetadata(releases, release);
    config = await readConfig(Number((await readText(currentConfig)) ?? 1));
    for (const { t, detail } of await readLines<PlatformChange>(changeLog)) {
      if (detail.restarted === true) restartTimes.push(Date.parse(t));
    }
    if (!await fileInfo(currentRelease)) await writeText(currentRelease, String(release));
    if (!await fileInfo(currentConfig)) await writeText(currentConfig, String(config.version));
    await launch(release, config);
  } catch (error) {
    await close();
    throw error;
  }

  async function record(type: PlatformChange['type'], actor: ChangeActor, detail: PlatformChange['detail']): Promise<void> {
    await appendLine(changeLog, { t: new Date().toISOString(), type, actor, detail });
  }

  async function resetChangeLog(): Promise<void> {
    await ownFile(changeLog);
    const archive = await fileInfo(changeLog) && join(folder, `changes-${Date.now()}-${randomUUID()}.jsonl`);
    if (archive) await rename(changeLog, archive);
    try {
      await writeText(changeLog, '');
    } catch (error) {
      if (archive) await rename(archive, changeLog);
      throw error;
    }
  }

  async function select(nextRelease: number, nextConfig: PlatformConfig, emptyData = false): Promise<void> {
    await closeShop();
    let archivedData: string | undefined;
    try {
      if (emptyData) {
        await ownDirectory(folder, data);
        // Preserve orders from the previous demo in an archive before starting a fresh database.
        const archive = join(folder, 'reset-archive');
        await ownDirectory(folder, archive);
        archivedData = join(await mkdtemp(join(archive, 'reset-')), 'data');
        await rename(data, archivedData);
        await ownDirectory(folder, data);
      }
      await launch(nextRelease, nextConfig);
      if (release !== nextRelease) await writeText(currentRelease, String(nextRelease));
      if (config.version !== nextConfig.version) await writeText(currentConfig, String(nextConfig.version));
      if (emptyData) await resetChangeLog();
    } catch (error) {
      await closeShop();
      if (archivedData && await fileInfo(archivedData)) {
        if (await fileInfo(data)) await rename(data, join(dirname(archivedData), 'new-data'));
        await rename(archivedData, data);
      }
      await Promise.all([writeText(currentRelease, String(release)), writeText(currentConfig, String(config.version))]);
      await launch(release, config);
      throw error;
    }
    release = nextRelease;
    config = nextConfig;
    restartTimes.push(Date.now());
  }

  async function settingsVersion(key: string, value: unknown, actor: ChangeActor, type: 'config' | 'flag') {
    const newValue = await validatedSetting(data, paymentUrl(), key, value);
    const version = ((await numberedEntries(configs, '.json')).at(-1) ?? 0) + 1;
    const previous = config;
    const next = { version, values: { ...previous.values, [key]: newValue } };
    await writeJson(configPath(version), next);
    await select(release, next);
    const secret = isSecretKey(key);
    if (secret && typeof newValue === 'string') knownSecrets.add(newValue);
    const publicValue = (value: unknown) => secret ? SECRET_MASK : typeof value === 'string' ? redactText(value, secrets()) : value;
    await record(type, actor, { key, value: publicValue(newValue),
      previous_value: publicValue(previous.values[key]), previous_version: previous.version, version, restarted: true });
    return maskedConfig(config, secrets());
  }

  async function cleanTmp(): Promise<number> {
    await ownDirectory(folder, temporary);
    const bytes = await sizeOf(temporary);
    for (const entry of await readdir(temporary)) await removeOwnedSibling(temporary, join(temporary, entry));
    return bytes - await sizeOf(temporary);
  }

  const quotaMb = () => Number(config.values.QUOTA_MB) || DEFAULT_QUOTA_MB;
  const diskBytes = async () => await sizeOf(data) + await sizeOf(temporary);
  const alive = () => !!shop?.child.pid && shop.child.exitCode === null && shop.child.signalCode === null;
  const uptime = () => alive() && shop ? Math.max(0, Math.floor((Date.now() - shop.started) / 1000)) : 0;

  async function probe(name: DependencyName, check: () => Promise<boolean>) {
    const started = performance.now();
    const up = await check();
    const times = dependencyTimes[name];
    times.push(performance.now() - started);
    if (times.length > 20) times.shift();
    const sorted = times.toSorted((a, b) => a - b);
    return { status: up ? 'up' as const : 'down' as const, p95_ms: sorted[Math.ceil(sorted.length * 0.95) - 1] };
  }

  return {
    close,
    ensureDirectories,
    shopUrl,
    paymentUrl,
    async status(): Promise<PlatformStatus> {
      let healthy = false;
      if (alive()) {
        try {
          const response = await fetch(shopUrl() + SHOP_PATHS.health, { signal: AbortSignal.timeout(700) });
          const check = await response.json() as { release?: number };
          healthy = response.ok && check.release === release;
        } catch {
          // The process may have just exited or may be restarting.
        }
      }
      return { release, pid: alive() ? shop?.child.pid ?? 0 : 0, uptime_s: uptime(), restarts: restartTimes.length, healthy };
    },
    async releases() {
      return Promise.all((await numberedEntries(releases)).map(async (number) => {
        const metadata = await releaseMetadata(releases, number);
        return { ...metadata, summary: redact(metadata.summary), files_changed: metadata.files_changed.map(redact), current: number === release };
      }));
    },
    async diff(from: number, to: number) {
      return redact(await releaseDiff(releases, from, to));
    },
    config: () => maskedConfig(config, secrets()),
    async changes(minutes: number) {
      const since = Date.now() - minutes * 60_000;
      return (await readLines<PlatformChange>(changeLog)).filter(({ t }) => Date.parse(t) >= since).map((change) => ({
        ...change,
        detail: Object.fromEntries(Object.entries(change.detail)
          .map(([key, value]) => [key, typeof value === 'string' ? redact(value) : value])),
      }));
    },
    async logs(since: number, limit: number) {
      const lines = await readLines<ShopLog>(join(folder, ...SHOP_LOG_PATH));
      return lines.filter(({ t }) => Date.parse(t) >= since).slice(-limit).map(({ t, level, msg, route, status, err, stack }) => ({
        t, level: redact(level), msg: redact(msg), route: redact(route), status,
        err: err === undefined ? undefined : redact(err), stack: stack === undefined ? undefined : redact(stack),
      }));
    },
    async resources(): Promise<PlatformResources> {
      const used = await diskBytes() / megabyte;
      const quota = quotaMb();
      return { disk_used_pct: 100 * used / quota, disk_used_mb: used, quota_mb: quota,
        memory_mb: alive() ? (shop?.memory ?? 0) / megabyte : 0, uptime_s: uptime(),
        restarts_last_hour: restartTimes.filter((time) => Date.now() - time <= 3600_000).length };
    },
    async dependencies(): Promise<PlatformDependencies> {
      const [payment_provider, database] = await Promise.all([
        probe('payment_provider', () => paymentHealthy(paymentUrl())),
        probe('database', () => databaseHealthy(data)),
      ]);
      return { payment_provider, database };
    },
    async deploy(source: string, summary: string, actor: ChangeActor) {
      const previous_release = release;
      const number = ((await numberedEntries(releases)).at(-1) ?? 0) + 1;
      const snapshot = env === 'staging' ? await liveReleaseSnapshot(runtime, source) : undefined;
      const deployment = snapshot ? { snapshot } : { source, roots: deploymentRoots };
      const metadata = await createRelease(releases, number, redact(summary), { ...deployment, previous: previous_release });
      await select(number, config);
      await record('release', actor, { previous_release, release, summary: metadata.summary, restarted: true });
      return { ...metadata, files_changed: metadata.files_changed.map(redact), current: true };
    },
    async rollback(to_release: number, actor: ChangeActor) {
      const previous_release = release;
      const metadata = await releaseMetadata(releases, to_release);
      await select(to_release, config);
      await record('release', actor, { previous_release, release, restarted: true });
      return { ...metadata, summary: redact(metadata.summary), files_changed: metadata.files_changed.map(redact), current: true };
    },
    setConfig(key: string, value: unknown, actor: ChangeActor, livePaymentUrl: string) {
      const setting = env === 'staging' ? stagingSetting(key, value, runtime, livePaymentUrl, paymentUrl()) : value;
      return settingsVersion(key, setting, actor, 'config');
    },
    setFlag: (flag: string, value: boolean, actor: ChangeActor) => settingsVersion(flag, value, actor, 'flag'),
    async restoreConfig(version: number, actor: ChangeActor) {
      const previous_version = config.version;
      const next = await readConfig(version);
      await select(release, next);
      await record('config', actor, { previous_version, version, restarted: true });
      return maskedConfig(config, secrets());
    },
    async restart(actor: ChangeActor) {
      await select(release, config);
      await record('restart', actor, { release, version: config.version, restarted: true });
      return { release };
    },
    async freeDisk(actor: ChangeActor) {
      let bytes = await cleanTmp();
      await ownDirectory(folder, logs);
      for (const entry of await readdir(logs, { withFileTypes: true })) {
        if (!entry.isFile() || !/^app\.log\.[a-z\d][a-z\d._-]*$/i.test(entry.name)) continue;
        const path = join(logs, entry.name);
        const size = await sizeOf(path);
        await removeOwnedSibling(logs, path);
        bytes += size - await sizeOf(path);
      }
      const freed_mb = bytes / megabyte;
      await record('restart', actor, { freed_mb });
      return { freed_mb };
    },
    async fillDisk(actor: ChangeActor) {
      await ownDirectory(folder, temporary);
      const target = Math.ceil(quotaMb() * megabyte - await diskBytes());
      if (target > 0) {
        const folder = await mkdtemp(join(temporary, 'allocation-'));
        const file = await open(join(folder, 'space.bin'), 'wx');
        try {
          await file.truncate(target);
        } finally {
          await file.close();
        }
      }
      await record('restart', actor, { disk_used_mb: await diskBytes() / megabyte });
      return {};
    },
    async setPayment(up: boolean, actor: ChangeActor) {
      await payments!.set(up);
      await record('restart', actor, { name: 'payment_provider', up });
      return { up };
    },
    async reset(_actor: ChangeActor) {
      const first = await readConfig(1);
      await cleanTmp();
      await payments!.set(true);
      await select(1, first, true);
      return { release };
    },
  };
}
