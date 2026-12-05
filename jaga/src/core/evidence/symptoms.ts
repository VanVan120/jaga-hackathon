import {
  CHANGE_LOOKBACK_MINUTES, DEPENDENCY_NAMES, DISK_FULL_FLAG, DISK_FULL_PCT, JOURNEY_NAMES,
  SIGNATURE_CHANGE_MINUTES, TIMINGS,
  type Environment, type JagaState, type PlatformChange, type PlatformDependencies,
  type PlatformResources, type ShopLog, type Signature,
} from '../../../../shared/src/contracts.ts';
import type { JourneySample } from '../watcher/journeys.ts';

export function observedJourneys(state: JagaState, env: Environment, openedAt: number) {
  const samples = (journey: keyof JagaState['journeys']) => (state.journeys[journey] as JourneySample[])
    .filter((sample) => sample.env === env && Date.parse(sample.t) <= openedAt);
  return { menu: samples('menu'), cart: samples('cart'), checkout: samples('checkout') };
}

export function failureWindow(journeys: ReturnType<typeof observedJourneys>, env: Environment, openedAt: number) {
  let first: JourneySample | undefined;
  let lastSuccess: JourneySample | undefined;
  for (const journey of JOURNEY_NAMES) {
    const samples = journeys[journey];
    const lastSuccessIndex = samples.findLastIndex(({ ok }) => ok);
    const streak = samples.slice(lastSuccessIndex + 1);
    if (streak.length < TIMINGS[env].failures_to_open) continue;
    if (!first || Date.parse(streak[0].t) < Date.parse(first.t)) {
      first = streak[0];
      lastSuccess = samples[lastSuccessIndex];
    }
  }
  const failedAt = first ? Date.parse(first.t) : openedAt;
  const since = lastSuccess ? Date.parse(lastSuccess.t)
    : failedAt - Math.max(TIMINGS[env].journey_interval_ms, first?.duration_ms ?? 0);
  return { failedAt, since };
}

export function isError(log: ShopLog) {
  return log.level.toLowerCase() === 'error' || log.status >= 500;
}

export function relatedChanges(changes: PlatformChange[], firstError: number) {
  const windowStart = firstError - SIGNATURE_CHANGE_MINUTES * 60_000;
  return changes.filter(({ t, type }) => {
    const millis = Date.parse(t);
    return (type === 'release' || type === 'config') && millis >= windowStart && millis < firstError;
  }).sort((left, right) => Date.parse(right.t) - Date.parse(left.t) || left.type.localeCompare(right.type));
}

export function hasReleaseChange(changes: PlatformChange[], openedAt: number) {
  const windowStart = openedAt - CHANGE_LOOKBACK_MINUTES * 60_000;
  return changes.some(({ t, type }) => {
    const millis = Date.parse(t);
    return type === 'release' && millis >= windowStart && millis <= openedAt;
  });
}

export function computeSignature(
  related: PlatformChange[], resources: PlatformResources, dependencies: PlatformDependencies,
): Signature {
  const latestType = related[0]?.type;
  return {
    change_correlation: latestType === 'release' || latestType === 'config' ? latestType : 'none',
    resource_flags: resources.disk_used_pct >= DISK_FULL_PCT ? [DISK_FULL_FLAG] : [],
    dependency_down: DEPENDENCY_NAMES.filter((name) => dependencies[name].status === 'down'),
  };
}

export function groupedErrors(logs: ShopLog[], redact: (text: string) => string, redactMessage = redact) {
  return groupMessages(logs.filter(isError).map((log) => ({
    t: log.t, route: log.route, message: log.err || log.msg,
  })), redact, redactMessage);
}

export function journeyErrors(
  journeys: ReturnType<typeof observedJourneys>, failedAt: number, redact: (s: string) => string, redactMessage = redact,
) {
  const failures = Object.values(journeys).flat().filter((sample) => !sample.ok && Date.parse(sample.t) >= failedAt);
  return groupMessages(failures.map((sample) => ({
    t: sample.t, route: sample.journey + ' journey', message: sample.error ?? 'Journey failed',
  })), redact, redactMessage);
}

function groupMessages(
  entries: {t: string; route: string; message: string}[], redact: (s: string) => string, redactMessage: (s: string) => string,
) {
  const groups = new Map<string, { first: string; latest: string; count: number }>();
  for (const log of entries) {
    const route = redact(log.route).replace(/[\r\n]+/g, ' ');
    const key = `${route} ${JSON.stringify(redactMessage(log.message))}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count++;
      if (Date.parse(log.t) > Date.parse(existing.latest)) existing.latest = log.t;
      if (Date.parse(log.t) < Date.parse(existing.first)) existing.first = log.t;
    } else {
      groups.set(key, { first: log.t, latest: log.t, count: 1 });
    }
  }
  return [...groups].sort(([, left], [, right]) => Date.parse(right.latest) - Date.parse(left.latest))
    .map(([message, { first, count }]) => `first_seen=${redact(first)} count=${count} ${message}`).join('\n');
}
