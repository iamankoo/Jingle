import { useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type FormEvent } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router';
import { ApiError, createApi, type Me } from './api';
import { can, messageOf, SessionContext, useLoad, useSession, type Session } from './context';
import { MODULES } from './modules';
import { AnalyticsPage, CallsPage, LivePage, MatchmakingPage, OverviewPage } from './pages/monitoring';
import { ReportsPage, UsersPage } from './pages/moderation';
import { AuditPage, ConfigurationPage, NotificationsPage, SafetyPage } from './pages/settings';
import { Button, Input, Page } from './ui';
import { ThemeToggle } from './ThemeToggle';

/**
 * Admin Console (Phase 8, tasks 8.5 and 8.9). A separate build and origin from the Web Client, sharing no session,
 * storage or code with it (AD-20). The server decides what each account may do; the navigation only hides what would
 * be refused.
 */
const PAGES: Record<string, ComponentType> = {
  overview: OverviewPage,
  users: UsersPage,
  live: LivePage,
  matchmaking: MatchmakingPage,
  calls: CallsPage,
  reports: ReportsPage,
  safety: SafetyPage,
  analytics: AnalyticsPage,
  notifications: NotificationsPage,
  configuration: ConfigurationPage,
  audit: AuditPage,
};

/** Password and one-time code: at sign-in, and again before a destructive action. */
function Credentials({
  title,
  withLogin,
  submit,
  onSubmit,
  onCancel,
}: {
  title: string;
  withLogin: boolean;
  submit: string;
  onSubmit: (values: { login: string; password: string; code: string }) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [values, setValues] = useState({ login: '', password: '', code: '' });
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  function send(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    onSubmit(values).then(
      () => setBusy(false),
      (e: unknown) => {
        setBusy(false);
        setValues((v) => ({ ...v, code: '' }));
        setError(e instanceof ApiError && e.status === 400 ? 'The password or code is not correct.' : messageOf(e));
      },
    );
  }
  return (
    <form aria-label={title} onSubmit={send} className="mx-auto flex w-full max-w-sm flex-col gap-3 p-6">
      <h1 className="text-2xl font-extrabold text-ink">{title}</h1>
      {withLogin ? (
        <Input
          label="Sign-in name"
          value={values.login}
          autoComplete="username"
          onChange={(e) => setValues({ ...values, login: e.target.value })}
        />
      ) : null}
      <Input
        label="Password"
        type="password"
        autoComplete="current-password"
        value={values.password}
        onChange={(e) => setValues({ ...values, password: e.target.value })}
      />
      <Input
        label="6-digit code from your authenticator"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        value={values.code}
        onChange={(e) => setValues({ ...values, code: e.target.value })}
      />
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
      <Button
        type="submit"
        tone="primary"
        disabled={busy || !values.password || values.code.length !== 6 || (withLogin && !values.login)}
      >
        {submit}
      </Button>
      {onCancel ? <Button onClick={onCancel}>Cancel</Button> : null}
    </form>
  );
}

/**
 * The department switcher (OD-18, 2026-12-22). Everyone starts on their own default focus (the Super Admin on the
 * whole platform) and can switch to any department. It is a focus, not a permission: nothing here, or on the server,
 * is limited by it.
 */
function DepartmentFocus({ me }: { me: Me }) {
  const { state } = useLoad<{ departments: { code: string; name: string }[] }>('/departments');
  const [choice, setChoice] = useState('default');
  const departments = state.status === 'ready' ? (state.data.departments ?? []) : [];
  const nameOf = (code: string) => departments.find((d) => d.code === code)?.name ?? code;
  const mine = me.departments ?? [];
  const defaultLabel = mine.length > 0 ? mine.map(nameOf).join(', ') : 'Whole platform';
  const focus = choice === 'default' ? defaultLabel : choice === 'all' ? 'Whole platform' : nameOf(choice);
  return (
    <div className="border-t border-line px-4 py-3 text-sm">
      <label htmlFor="department-focus" className="block font-semibold text-ink">
        Department focus
      </label>
      <select
        id="department-focus"
        value={choice}
        onChange={(e) => setChoice(e.target.value)}
        className="mt-1 min-h-11 w-full rounded-control border border-edge bg-surface-alt px-2 py-2 text-ink"
      >
        <option value="default">My default: {defaultLabel}</option>
        <option value="all">Whole platform</option>
        {departments.map((d) => (
          <option key={d.code} value={d.code}>
            {d.name}
          </option>
        ))}
      </select>
      <p role="status" className="mt-1 text-ink-soft">
        Focus: <bdi>{focus}</bdi>. This sets what you see first; it never limits what you may open.
      </p>
    </div>
  );
}

/** True from the tablet width up (the sidebar layout). Where the browser cannot say, the wide layout is used. */
function useWide(): boolean {
  const query = '(min-width: 768px)';
  const [wide, setWide] = useState(() => window.matchMedia?.(query).matches ?? true);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

function Console({ me, onSignOut }: { me: Me; onSignOut: () => void }) {
  const allowed = MODULES.filter((m) => can(me, m.permission));
  const { me: signedIn } = useSession();
  const wide = useWide();
  const list = useRef<HTMLUListElement>(null);
  const { pathname } = useLocation();
  // On a phone the module list scrolls sideways: keep the open module in view.
  useEffect(() => {
    list.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ inline: 'center', block: 'nearest' });
  }, [pathname]);
  // The department focus and the sign-out row sit under the modules in the sidebar, and under the page on a phone,
  // so the content starts near the top of a small screen.
  const account = (
    <>
      {can(signedIn, 'overview.view') ? <DepartmentFocus me={signedIn} /> : null}
      <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-3 text-sm">
        <span className="text-ink-soft">
          <bdi className="font-semibold text-ink">{me.displayName}</bdi> (
          {me.role === 'super_admin' ? 'Super Admin' : 'Admin'})
        </span>
        <Button onClick={onSignOut}>Sign out</Button>
      </div>
    </>
  );
  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <nav
        aria-label="Administration"
        className="border-b border-line bg-surface pt-[env(safe-area-inset-top)] md:sticky md:top-0 md:flex md:h-dvh md:w-64 md:shrink-0 md:flex-col md:border-b-0 md:border-r xl:w-72"
      >
        <div className="flex items-center justify-between gap-2 px-4 py-3">
          <p className="text-lg font-extrabold">
            <span className="text-brand-800">Jingle</span> <span className="text-accent-600">Mingle</span>{' '}
            <span className="text-sm font-semibold text-ink-soft">Admin</span>
          </p>
          <ThemeToggle />
        </div>
        <ul
          ref={list}
          className="flex flex-row gap-1 overflow-x-auto px-2 pb-2 md:min-h-0 md:flex-1 md:flex-col md:overflow-y-auto md:overflow-x-visible"
        >
          {allowed.map((m) => (
            <li key={m.path} className="shrink-0">
              <NavLink
                to={`/${m.path}`}
                className={({ isActive }) =>
                  `flex min-h-11 items-center whitespace-nowrap rounded-full px-3 font-semibold md:min-h-10 md:rounded-xl ${isActive ? 'bg-brand-100 text-brand-900' : 'text-ink-soft hover:bg-brand-50 hover:text-ink'}`
                }
              >
                {m.title}
              </NavLink>
            </li>
          ))}
        </ul>
        {wide ? <div className="shrink-0">{account}</div> : null}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col">
        <main id="main" className="min-w-0 flex-1">
          <Routes>
            <Route index element={<Navigate to={`/${allowed[0]?.path ?? 'none'}`} replace />} />
            {allowed.map((m) => {
              const Component = PAGES[m.path] as ComponentType;
              return <Route key={m.path} path={m.path} element={<Component />} />;
            })}
            <Route
              path="*"
              element={
                <Page
                  title="Page not available"
                  description="That module does not exist or your account may not open it."
                >
                  {null}
                </Page>
              }
            />
          </Routes>
        </main>
        {wide ? null : (
          <aside aria-label="Your account" className="border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]">
            {account}
          </aside>
        )}
      </div>
    </div>
  );
}

type State = { status: 'checking' } | { status: 'signed-out' } | { status: 'signed-in'; me: Me };

export function App({ fetchImpl }: { fetchImpl?: typeof fetch }) {
  const [state, setState] = useState<State>({ status: 'checking' });
  const signedOut = useCallback(() => setState({ status: 'signed-out' }), []);
  const api = useMemo(() => createApi(signedOut, fetchImpl), [signedOut, fetchImpl]);
  const [confirming, setConfirming] = useState(false);
  const waiting = useRef<{ resolve: () => void; reject: (e: unknown) => void } | null>(null);

  useEffect(() => {
    api.get<Me>('/session').then(
      (me) => setState({ status: 'signed-in', me }),
      () => setState({ status: 'signed-out' }),
    );
  }, [api]);

  const run = useCallback(async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== 'step_up_required') throw error;
      await new Promise<void>((resolve, reject) => {
        waiting.current = { resolve, reject };
        setConfirming(true);
      });
      await action();
    }
  }, []);

  if (state.status === 'checking') {
    return (
      <p role="status" className="p-6 text-ink-soft">
        Loading…
      </p>
    );
  }
  if (state.status === 'signed-out') {
    return (
      <div className="relative grid min-h-dvh place-items-center p-4">
        <div className="absolute right-4 top-[max(1rem,env(safe-area-inset-top))]">
          <ThemeToggle />
        </div>
        <div className="w-full max-w-sm rounded-card border border-line bg-surface shadow-card">
          <Credentials
            title="Staff sign-in"
            withLogin
            submit="Sign in"
            onSubmit={async (values) => {
              const me = await api.send<Me>('POST', '/session', values);
              setState({ status: 'signed-in', me });
            }}
          />
        </div>
      </div>
    );
  }
  const session: Session = { api, me: state.me, run };
  return (
    <SessionContext.Provider value={session}>
      <Console
        me={state.me}
        onSignOut={() => {
          void api.send('DELETE', '/session').then(signedOut, signedOut);
        }}
      />
      {confirming ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm it is you"
          className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4 backdrop-blur-sm"
        >
          <div className="max-h-full w-full max-w-sm overflow-y-auto rounded-card border border-line bg-surface-raised shadow-pop">
            <Credentials
              title="Confirm it is you"
              withLogin={false}
              submit="Confirm"
              onSubmit={async ({ password, code }) => {
                await api.send('POST', '/session/step-up', { password, code });
                setConfirming(false);
                waiting.current?.resolve();
              }}
              onCancel={() => {
                setConfirming(false);
                waiting.current?.reject(new ApiError('step_up_required', 403));
              }}
            />
          </div>
        </div>
      ) : null}
    </SessionContext.Provider>
  );
}
