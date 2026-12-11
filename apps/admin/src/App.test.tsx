import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { MODULES } from './modules';

const show = (path = '/') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );

describe('Admin Console shell (2.9)', () => {
  it('has exactly the 11 modules, each reachable and showing an empty state', async () => {
    expect(MODULES).toHaveLength(11);
    const u = userEvent.setup();
    show();
    const nav = within(screen.getByRole('navigation', { name: 'Administration' }));
    expect(nav.getAllByRole('link')).toHaveLength(11);
    for (const m of MODULES) {
      await u.click(nav.getByRole('link', { name: m.title }));
      expect(screen.getByRole('heading', { level: 1, name: m.title })).toBeInTheDocument();
      expect(screen.getByText('Nothing to show yet')).toBeInTheDocument();
    }
  });

  it('opens on the overview and says there is no staff sign-in or data yet', () => {
    show();
    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    expect(screen.getByText(/staff sign-in is not built yet/)).toBeInTheDocument();
  });

  it('writes nothing to browser storage', () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    show();
    expect(setItem).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  });

  it('shares no code with the Web Client (separate build, no shared session)', () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.(ts|tsx)$/.test(e.name) && !e.name.endsWith('.test.tsx')) files.push(full);
      }
    };
    walk(join(__dirname));
    expect(files.length).toBeGreaterThan(0);
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).not.toMatch(/@jingle\/web|apps\/web|\.\.\/\.\.\/web/);
    }
  });
});
