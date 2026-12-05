import {
  SECRET_KEY_PARTS, SECRET_MASK, type PlatformChange, type PlatformConfig,
} from '../../../../shared/src/contracts.ts';

const assignments = new RegExp(
  String.raw`\b((?=[\w.-]*(?:${SECRET_KEY_PARTS.join('|')}))[A-Za-z_][\w.-]*)(["']?[ \t]*[:=][ \t]*)(?<value>"(?:[^"\\\r\n]|\\.)*"|'(?:[^'\\\r\n]|\\.)*'|[^\s,;]+)`,
  'gi',
);

const emailLocalPartChars = "\\p{L}\\p{N}.!#$%&*+/=?^_`{|}~-";
const emails = new RegExp(
  String.raw`(?<![${emailLocalPartChars}])[${emailLocalPartChars}]['${emailLocalPartChars}]*@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+`,
  'gu',
);
const myKadNumbers = /(?<!\d)\d{6}-\d{2}-\d{4}(?!\d)/g;
const malaysianPhones = /(?<![\d+])(?:\+60[ \t-]*(?:\([1-9]\d?\)[ \t-]*\d(?:[ \t-]?\d){5,7}|[1-9](?:[ \t-]?\d){7,9})|01\d(?:[ \t-]?\d){7,8})(?!\d)/g;
const plainOrHyphenatedNumbers = /\d+(?:[ \t]*-[ \t]*\d+)*/g;
const fourDigitGroups = /(?<![\d-])\d{4}(?:[ \t]+\d{4}){3,}(?![\d-])/g;
const fourGroups = /\d{4}(?:[ \t]+\d{4}){3}/g;
const spacedAmexFormat = /(?<![\d-])\d{4}[ \t]+\d{6}[ \t]+\d{5}(?![\d-])/g;
const otherSpacedNumbers = /(?<![\d-])\d+(?:[ \t]+\d+)+(?![\d-])/g;

function maskCard(candidate: string) {
  const digits = candidate.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return candidate;
  let sum = 0;
  for (let offset = 0; offset < digits.length; offset++) {
    let digit = Number(digits[digits.length - 1 - offset]);
    if (offset % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0 ? '[CARD]' : candidate;
}

function maskCards(input: string) {
  return input.replace(plainOrHyphenatedNumbers, maskCard)
    .replace(fourDigitGroups, (groups) => {
      // Only split a run into 16-digit cards when every group belongs to a complete candidate.
      if (groups.replace(/\D/g, '').length % 16 !== 0) return groups;
      return groups.replace(fourGroups, maskCard);
    })
    .replace(spacedAmexFormat, maskCard)
    .replace(otherSpacedNumbers, maskCard);
}

export function maskPersonalText(input: string) {
  return maskCards(input
    .replace(emails, '[EMAIL]')
    .replace(myKadNumbers, '[MYKAD]')
    .replace(malaysianPhones, '[PHONE]'));
}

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

  function freeText(input: string) {
    return maskPersonalText(text(input));
  }

  function value(input: unknown, freeTextField?: string): unknown {
    if (typeof input === 'string') return text(input);
    if (typeof input === 'number' && secrets.has(String(input))) return SECRET_MASK;
    if (Array.isArray(input)) return input.map((entry) => value(entry, freeTextField));
    if (!input || typeof input !== 'object') return input;
    const object = input as Record<string, unknown>;
    return Object.fromEntries(Object.entries(object).map(([key, entry]) => {
      if (key === 'key' && describedSetting(object) !== undefined) return [key, entry];
      if (isSecretEntry(object, key)) return [text(key), SECRET_MASK];
      if (key === freeTextField && typeof entry === 'string') return [text(key), freeText(entry)];
      return [text(key), value(entry, freeTextField)];
    }));
  }

  return { text, freeText, value };
}
