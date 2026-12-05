import {
  SECRET_KEY_PARTS, SECRET_MASK, type PlatformChange, type PlatformConfig,
} from '../../../../shared/src/contracts.ts';

const assignments = new RegExp(
  String.raw`\b((?=[\w.-]*(?:${SECRET_KEY_PARTS.join('|')}))[A-Za-z_][\w.-]*)(["']?[ \t]*[:=][ \t]*)(?<value>"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|[^\s,;]+)`,
  'gi',
);

function isSecretKey(key: string) {
  const upper = key.toUpperCase();
  return SECRET_KEY_PARTS.some((part) => upper.includes(part));
}

export function evidenceRedactor(config: PlatformConfig, changes: PlatformChange[], ...inputs: unknown[]) {
  const secrets = new Set<string>();
  const configChanges = new Set(changes.filter(({ type }) => type === 'config').map(({ detail }) => detail));

  function describedSetting(object: Record<string, unknown>) {
    if (configChanges.has(object) && typeof object.key === 'string') {
      return object.key;
    }
  }

  function isSecretEntry(object: Record<string, unknown>, name: string) {
    const setting = describedSetting(object);
    if (setting !== undefined && name === 'key') return false;
    if (isSecretKey(name)) return true;
    if (name === 'version' && Number.isInteger(object[name])) return false;
    return setting !== undefined && isSecretKey(setting);
  }

  function remember(secret: string) {
    if (secret && secret !== SECRET_MASK) secrets.add(secret);
  }

  function collect(input: unknown, sensitive = false) {
    if (Array.isArray(input)) {
      for (const item of input) collect(item, sensitive);
    } else if (input && typeof input === 'object') {
      const object = input as Record<string, unknown>;
      for (const [key, value] of Object.entries(object)) {
        const setting = key === 'key' ? describedSetting(object) : undefined;
        if (setting !== undefined) continue;
        collect(value, sensitive || isSecretEntry(object, key));
      }
    } else if (typeof input === 'number' && sensitive) {
      remember(String(input));
    } else if (typeof input === 'string') {
      if (sensitive) remember(input);
      for (const match of input.matchAll(assignments)) {
        const assigned = match.groups!.value;
        const quote = assigned[0];
        remember((quote === '"' || quote === "'") && assigned.endsWith(quote) ? assigned.slice(1, -1) : assigned);
      }
    }
  }

  collect(config);
  collect(changes);
  for (const input of inputs) collect(input);
  const alternatives = [...secrets].sort((a, b) => b.length - a.length)
    .map((secret) => secret.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = alternatives.length ? new RegExp(alternatives.join('|'), 'g') : undefined;

  function text(input: string) {
    // Diffs and log messages can contain unstructured setting assignments.
    const masked = input.replace(assignments, `$1$2${SECRET_MASK}`);
    return pattern ? masked.replace(pattern, SECRET_MASK) : masked;
  }

  function value(input: unknown): unknown {
    if (typeof input === 'string') return text(input);
    if (typeof input === 'number' && secrets.has(String(input))) return SECRET_MASK;
    if (Array.isArray(input)) return input.map(value);
    if (!input || typeof input !== 'object') return input;
    const object = input as Record<string, unknown>;
    return Object.fromEntries(Object.entries(object).map(([key, entry]) => {
      if (key === 'key' && describedSetting(object) !== undefined) return [key, entry];
      return [text(key), isSecretEntry(object, key) ? SECRET_MASK : value(entry)];
    }));
  }

  return { text, value };
}
