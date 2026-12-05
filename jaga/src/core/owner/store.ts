import { randomUUID } from 'node:crypto';
import { lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OWNER_LANGUAGES, type OwnerLanguage, type Settings, type JagaState } from '../../../../shared/src/contracts.ts';

interface OwnerData {
  settings: Settings;
  messages: JagaState['owner_messages'];
}

export function createOwnerStore(opsDirectory: string) {
  const directory = join(opsDirectory, 'state');
  const file = join(directory, 'owner.json');
  const saved = lstatSync(file, { throwIfNoEntry: false });
  if (saved && !saved.isFile()) throw new Error('Invalid owner settings file');
  let data: OwnerData = saved ? JSON.parse(readFileSync(file, 'utf8')) : {
    settings: { language: 'en', background_workers: true }, messages: [],
  };

  function save(next: OwnerData) {
    if (!lstatSync(directory).isDirectory()) throw new Error('Invalid state directory');
    const tmp = join(directory, randomUUID() + '.tmp');
    try {
      writeFileSync(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, file);
      data = next;
    } finally {
      rmSync(tmp, { force: true });
    }
  }

  function updateSettings(body: unknown): Settings | undefined {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return;
    const fields = Object.keys(body);
    if (!fields.length || fields.some(key => key !== 'language' && key !== 'background_workers')) return;
    const settings = { ...data.settings };
    if ('language' in body) {
      if (!OWNER_LANGUAGES.includes(body.language as OwnerLanguage)) return;
      settings.language = body.language as OwnerLanguage;
    }
    if ('background_workers' in body) {
      if (typeof body.background_workers !== 'boolean') return;
      settings.background_workers = body.background_workers;
    }
    save({ ...data, settings });
    return { ...settings };
  }

  return {
    settings: () => ({ ...data.settings }),
    messages: () => structuredClone(data.messages),
    append: (message: Record<string, unknown>) => save({ ...data, messages: [...data.messages, message] }),
    reset: () => save({ ...data, messages: [] }),
    updateSettings,
  };
}
