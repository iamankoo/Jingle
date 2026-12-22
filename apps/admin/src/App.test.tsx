import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { MODULES } from './modules';

const ALL = [...new Set(MODULES.map((m) => m.permission)), 'safety.emergency', 'safety.keywords', 'config.update'];

const EMPTY: Record<string, unknown> = {
  '/overview': {
    accounts: { registered: 0, guests: 0, pendingDeletion: 0 },
    queue: { waiting: 0, relaxed: 0, oldestWaitS: 0 },
    calls: { connecting: 0, active: 0, longestActiveS: 0 },
    reports: { open: 0, underage: 0, oldestOpenS: 0 },
    activeSanctions: 0,
    matchmakingPaused: false,
  },
  '/monitoring': {
    online: 0,
    queue: { waiting: 0, relaxed: 0, oldestWaitS: 0 },
    calls: { connecting: 0, active: 0, longestActiveS: 0 },
    hourly: [],
    services: { database: true, ephemeralStore: true },
  },
  '/analytics': {
    period: 'day',
    accounts: { registered: 0 },
    activeSanctions: 0,
    minimumGroup: 5,
    totals: {
      searches: 0,
      peopleMatched: 0,
      callsStarted: 0,
      callsCompleted: 0,
      callsEndedBeforeConnecting: 0,
      averageCallSeconds: null,
      registrations: 0,
      reports: 3,
      moderationActions: null,
      sanctionsIssued: 0,
    },
    rates: { searchMatched: null, callConnected: null },
    series: [],
    reportsByCategory: {},
  },
  '/reports': { backlog: { open: 0, underage: 0 }, reports: [] },
  '/sanctions': { sanctions: [] },
  '/config': {
    entries: [
      { key: 'safety', value: { matchmakingPaused: false }, version: 0, permission: 'safety.emergency' },
      { key: 'keywords', value: { blocked: [] }, version: 0, permission: 'safety.keywords' },
      { key: 'announcement', value: { active: false, message: '' }, version: 0, permission: 'announcements.send' },
      { key: 'features', value: { connectionRequests: true }, version: 0, permission: 'config.update' },
    ],
  },
  '/audit': { entries: [] },
  '/staff': { staff: [] },
  '/departments': {
    departments: [
      { code: 'backend', name: 'Backend Engineering', members: 1 },
      { code: 'ai', name: 'AI', members: 0 },
      { code: 'support', name: 'Support', members: 2 },
    ],
  },
};

interface Call {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
  readonly csrf: string | undefined;
}

/** A stand-in for the staff API. `answer` may return [status, body] for a call; otherwise the empty data. */
function server(
  options: {
    permissions?: readonly string[];
    signedIn?: boolean;
    departments?: readonly string[];
    answer?: (c: Call) => [number, unknown] | undefined;
  } = {},
) {
  const calls: Call[] = [];
  let signedIn = options.signedIn ?? true;
  const me = {
    login: 'boss',
    displayName: 'Boss',
    role: 'admin',
    permissions: options.permissions ?? ALL,
    departments: options.departments ?? [],
    csrfToken: 'token-1',
  };
  const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const call: Call = {
      method: init?.method ?? 'GET',
      path: url.pathname.replace('/admin/v1', ''),
      body: init?.body ? JSON.parse(String(init.body)) : undefined,
      csrf: (init?.headers as Record<string, string> | undefined)?.['x-csrf-token'],
    };
    calls.push(call);
    const reply = (status: number, body: unknown) =>
      new Response(status === 204 ? null : JSON.stringify(body), { status });
    const custom = options.answer?.(call);
    if (custom) return reply(...custom);
    if (call.path === '/session' && call.method === 'POST') {
      signedIn = true;
      return reply(200, me);
    }
    if (!signedIn) return reply(401, { error: 'unauthorized' });
    if (call.path === '/session') return call.method === 'GET' ? reply(200, me) : reply(204, null);
    return call.method === 'GET' ? reply(200, EMPTY[call.path] ?? {}) : reply(204, null);
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

const show = (fetchImpl: typeof fetch, path = '/') =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App fetchImpl={fetchImpl} />
    </MemoryRouter>,
  );

describe('Admin Console', () => {
  it('has exactly the 11 modules, each reachable, loading real data with no placeholder', async () => {
    expect(MODULES).toHaveLength(11);
    const u = userEvent.setup();
    const api = server();
    show(api.fetchImpl);
    const nav = within(await screen.findByRole('navigation', { name: 'Administration' }));
    expect(nav.getAllByRole('link')).toHaveLength(11);
    for (const m of MODULES) {
      await u.click(nav.getByRole('link', { name: m.title }));
      expect(screen.getByRole('heading', { level: 1, name: m.title })).toBeInTheDocument();
      await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(screen.queryByText(/later phase|not built/i)).not.toBeInTheDocument();
    }
    expect(api.calls.every((c) => c.method === 'GET')).toBe(true);
  }, 20_000);

  it('starts a co-founder on their default departments, lets them switch to any other, and hides nothing', async () => {
    const u = userEvent.setup();
    const api = server({ departments: ['backend'] });
    show(api.fetchImpl);
    const nav = within(await screen.findByRole('navigation', { name: 'Administration' }));
    expect(await nav.findByText(/Focus:/)).toHaveTextContent('Focus: Backend Engineering');
    const select = nav.getByLabelText('Department focus');
    await u.selectOptions(select, 'support');
    expect(nav.getByText(/Focus:/)).toHaveTextContent('Focus: Support');
    await u.selectOptions(select, 'all');
    expect(nav.getByText(/Focus:/)).toHaveTextContent('Focus: Whole platform');
    // a switch changes no module: all 11 stay available
    expect(nav.getAllByRole('link')).toHaveLength(11);
  });

  it('opens a report whose reporter deleted their account, without naming or crashing (OD-19)', async () => {
    const u = userEvent.setup();
    const reported = { userId: 7, name: 'Someone' };
    const api = server({
      answer: (c) => {
        if (c.method !== 'GET') return undefined;
        if (c.path === '/reports') {
          return [
            200,
            {
              backlog: { open: 1, underage: 0 },
              reports: [
                {
                  reportId: 5,
                  category: 'scam',
                  status: 'open',
                  priority: 1,
                  createdAt: '2026-12-22T10:00:00Z',
                  version: 1,
                  reported,
                },
              ],
            },
          ];
        }
        if (c.path === '/reports/5') {
          return [
            200,
            {
              report: {
                reportId: 5,
                category: 'scam',
                status: 'open',
                priority: 1,
                createdAt: '2026-12-22T10:00:00Z',
                version: 1,
                reported,
                reporter: null,
                description: 'they asked for money',
              },
              reportsAgainstReported: 1,
              reportsFiledByReporter: 0,
              reviews: [],
              timeline: [],
              sanctions: [],
            },
          ];
        }
        return undefined;
      },
    });
    show(api.fetchImpl, '/reports');
    await u.click(await screen.findByRole('button', { name: 'Open report 5' }));
    expect(await screen.findByText(/the reporter deleted their account/)).toBeInTheDocument();
    expect(screen.getByText('they asked for money')).toBeInTheDocument();
  });

  it('starts the Super Admin on the whole platform', async () => {
    show(server().fetchImpl);
    const nav = within(await screen.findByRole('navigation', { name: 'Administration' }));
    expect(await nav.findByText(/Focus:/)).toHaveTextContent('Focus: Whole platform');
  });

  it('asks for the password and a code first, and sends no data request before that', async () => {
    const u = userEvent.setup();
    const api = server({ signedIn: false });
    show(api.fetchImpl);
    expect(await screen.findByRole('heading', { name: 'Staff sign-in' })).toBeInTheDocument();
    expect(api.calls.map((c) => c.path)).toEqual(['/session']);
    await u.type(screen.getByLabelText('Sign-in name'), 'boss');
    await u.type(screen.getByLabelText('Password'), 'violet-harbour-quartz-84');
    await u.type(screen.getByLabelText(/6-digit code/), '123456');
    await u.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
  });

  it('shows only the modules the account may open', async () => {
    const api = server({ permissions: ['overview.view', 'reports.view'] });
    show(api.fetchImpl, '/audit');
    const nav = within(await screen.findByRole('navigation', { name: 'Administration' }));
    expect(nav.getAllByRole('link').map((l) => l.textContent)).toEqual(['Overview', 'Reports and moderation']);
    expect(screen.getByRole('heading', { level: 1, name: 'Page not available' })).toBeInTheDocument();
    expect(api.calls.some((c) => c.path === '/audit')).toBe(false);
  });

  it('confirms identity again when the server asks, then repeats the action with the CSRF token', async () => {
    const u = userEvent.setup();
    let confirmed = false;
    const api = server({
      answer: (c) => {
        if (c.path === '/session/step-up') {
          confirmed = true;
          return [204, null];
        }
        if (c.method === 'PUT' && !confirmed) return [403, { error: 'step_up_required' }];
        return undefined;
      },
    });
    show(api.fetchImpl, '/safety');
    const pause = within(await screen.findByRole('form', { name: 'Emergency matchmaking pause' }));
    await u.selectOptions(pause.getByLabelText('Matchmaking is paused'), 'true');
    await u.type(pause.getByLabelText('Reason for the change'), 'Incident');
    await u.click(pause.getByRole('button', { name: 'Save Emergency matchmaking pause' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Confirm it is you' }));
    await u.type(dialog.getByLabelText('Password'), 'violet-harbour-quartz-84');
    await u.type(dialog.getByLabelText(/6-digit code/), '654321');
    await u.click(dialog.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(api.calls.filter((c) => c.method === 'PUT')).toHaveLength(2));
    const put = api.calls.filter((c) => c.method === 'PUT')[1];
    expect(put?.csrf).toBe('token-1');
    expect(put?.body).toEqual({ expectedVersion: 0, value: { matchmakingPaused: true }, reason: 'Incident' });
  });

  it('returns to sign-in when the session has ended', async () => {
    const u = userEvent.setup();
    let ended = false;
    const api = server({
      answer: (c) => (ended && c.path !== '/session' ? [401, { error: 'unauthorized' }] : undefined),
    });
    show(api.fetchImpl);
    const nav = within(await screen.findByRole('navigation', { name: 'Administration' }));
    ended = true;
    await u.click(nav.getByRole('link', { name: 'Audit logs' }));
    expect(await screen.findByRole('heading', { name: 'Staff sign-in' })).toBeInTheDocument();
  });

  it('has no detectable accessibility violations on the form and list pages', async () => {
    for (const path of ['/reports', '/users', '/safety', '/audit']) {
      const view = show(server().fetchImpl, path);
      await screen.findByRole('navigation', { name: 'Administration' });
      await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());
      const result = await axe.run(view.container, { rules: { 'color-contrast': { enabled: false } } });
      expect(result.violations.map((v) => `${path}: ${v.id}`)).toEqual([]);
      view.unmount();
    }
  }, 30_000);

  it('writes nothing to browser storage', async () => {
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    show(server().fetchImpl);
    await screen.findByRole('navigation', { name: 'Administration' });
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
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).not.toMatch(/@jingle\/web|apps\/web|\.\.\/\.\.\/web/);
    }
  });
});
