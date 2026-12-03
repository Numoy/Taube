export const preferencesKey = 'birdsql-preferences';
export interface Preferences {
  theme: 'dark' | 'light';
  editorFontSize: number;
  density: 'compact' | 'comfortable';
  defaultPageSize: 100 | 500 | 1000 | 5000;
  executionBehavior: 'ask' | 'statement' | 'script';
}
export const defaultPreferences: Preferences = {
  theme: 'dark',
  editorFontSize: 13,
  density: 'compact',
  defaultPageSize: 500,
  executionBehavior: 'ask',
};
export function normalizePreferences(
  value: unknown,
  fallback: Preferences = defaultPreferences,
): Preferences {
  const input =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Partial<Preferences>)
      : {};
  return {
    theme: input.theme === 'dark' || input.theme === 'light' ? input.theme : fallback.theme,
    editorFontSize:
      Number.isInteger(input.editorFontSize) &&
      input.editorFontSize! >= 10 &&
      input.editorFontSize! <= 24
        ? input.editorFontSize!
        : fallback.editorFontSize,
    density:
      input.density === 'compact' || input.density === 'comfortable'
        ? input.density
        : fallback.density,
    defaultPageSize: [100, 500, 1000, 5000].includes(input.defaultPageSize!)
      ? input.defaultPageSize!
      : fallback.defaultPageSize,
    executionBehavior: ['ask', 'statement', 'script'].includes(input.executionBehavior!)
      ? input.executionBehavior!
      : fallback.executionBehavior,
  };
}
export function readPreferences(storage: Pick<Storage, 'getItem'>): Preferences {
  try {
    const legacyTheme = storage.getItem('fieldwork-theme');
    const fallback = {
      ...defaultPreferences,
      theme: legacyTheme === 'light' ? ('light' as const) : ('dark' as const),
    };
    const saved = storage.getItem(preferencesKey);
    if (!saved) return fallback;
    try {
      return normalizePreferences(JSON.parse(saved), fallback);
    } catch {
      return fallback;
    }
  } catch {
    return { ...defaultPreferences };
  }
}
