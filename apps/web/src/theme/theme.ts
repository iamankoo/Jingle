import { useSyncExternalStore } from 'react';

export type Theme = 'dark' | 'light';
export const THEME_KEY = 'jm-theme';
const META_COLOUR: Record<Theme, string> = { dark: '#180f1b', light: '#fbf4f6' };

const listeners = new Set<() => void>();

export function currentTheme(): Theme {
  return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
}

/**
 * Applies a theme at once (no reload) and remembers it. This is the only thing the web client keeps
 * in browser storage, and only after the person chooses a theme: one key holding "dark" or "light",
 * nothing about the person (owner decision OD-UI-02, an exception to AD-15 that needs the owner's confirmation).
 */
export function setTheme(theme: Theme): void {
  document.documentElement.setAttribute('data-theme', theme);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', META_COLOUR[theme]);
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch {
    // Storage blocked: the theme still applies for this visit.
  }
  listeners.forEach((l) => l());
}

export function useTheme(): readonly [Theme, (theme: Theme) => void] {
  const theme = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    currentTheme,
    () => 'dark' as Theme,
  );
  return [theme, setTheme];
}
