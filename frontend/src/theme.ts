/* Light or dark: read once here before the first paint, so the page never flashes the wrong one. */

export type ThemeMode = 'light' | 'dark' | 'system';

export function savedTheme(): ThemeMode {
  try {
    const saved = localStorage.getItem('instaflow_theme');
    return saved === 'light' || saved === 'dark' || saved === 'system' ? saved : 'dark';
  } catch {
    return 'dark';
  }
}

export function saveTheme(theme: ThemeMode) {
  try {
    localStorage.setItem('instaflow_theme', theme);
  } catch {
    /* ignore */
  }
}

export function resolveTheme(theme: ThemeMode): 'light' | 'dark' {
  if (theme !== 'system') return theme;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
