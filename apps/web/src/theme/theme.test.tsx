import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { THEME_KEY, currentTheme, setTheme } from './theme';
import { ThemeToggle } from './ThemeToggle';

afterEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
});

describe('theme', () => {
  it('is dark when nothing was chosen, and stores nothing until a choice is made', () => {
    expect(currentTheme()).toBe('dark');
    render(<ThemeToggle />);
    expect(localStorage.length).toBe(0);
  });

  it('the switch changes the theme at once and stores only the one key with the one value', async () => {
    const u = userEvent.setup();
    render(<ThemeToggle />);
    await u.click(screen.getByRole('button', { name: 'Switch to bright theme' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(Object.keys(localStorage)).toEqual([THEME_KEY]);
    expect(localStorage.getItem(THEME_KEY)).toBe('light');
    await u.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
  });

  it('still applies the theme when storage is blocked', () => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error('blocked');
    };
    try {
      act(() => setTheme('light'));
      expect(currentTheme()).toBe('light');
    } finally {
      Storage.prototype.setItem = original;
    }
  });
});
