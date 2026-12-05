export type Theme = 'light' | 'dark';
const themeKey = 'baiki-theme';

export function readTheme(storage: Pick<Storage, 'getItem'>, prefersDark: boolean): Theme {
  try {
    const saved = storage.getItem(themeKey);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // The system preference still works when storage is unavailable.
  }
  return prefersDark ? 'dark' : 'light';
}

export function saveTheme(storage: Pick<Storage, 'setItem'>, theme: Theme): void {
  try {
    storage.setItem(themeKey, theme);
  } catch {
    // The current page can still change appearance.
  }
}
