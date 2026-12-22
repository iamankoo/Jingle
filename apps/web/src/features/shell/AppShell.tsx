import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { Logo } from '../../components/Logo';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { usernameOf, useAppState } from '../../state/appState';
import { useProfileSync } from '../../state/useProfileSync';
import { useSessionActions } from '../../state/useSession';
import { ToastRegion } from './ToastRegion';
import { Notices } from '../safety/Notices';

const TITLES: Record<string, string> = {
  '/': 'Home',
  '/about': 'About',
  '/find': 'Find People',
  '/call': 'Call',
  '/register': 'Register',
  '/login': 'Log in',
  '/saved': 'Saved users',
  '/blocked': 'Blocked users',
  '/requests': 'Connection requests',
  '/recent': 'Recent users',
  '/settings': 'Settings',
};

const linkClass = ({ isActive }: { isActive: boolean }) =>
  cn(
    'whitespace-nowrap rounded-full px-3 py-2 text-base font-semibold',
    isActive ? 'bg-brand-100 text-brand-900' : 'text-ink-soft hover:bg-brand-50',
  );

/** App shell: skip link, header, responsive navigation, main landmark, focus management on navigation. */
export function AppShell() {
  const identity = useAppState((s) => s.identity);
  const username = usernameOf(identity);
  const { logout } = useSessionActions();
  useProfileSync();
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);

  useEffect(() => {
    document.title = `${TITLES[location.pathname] ?? 'Not found'} · Jingle Mingle`;
    setMenuOpen(false);
    // Move focus to the new page (not on first load) so keyboard and screen-reader users land on the content.
    if (first.current) first.current = false;
    else main.current?.focus();
  }, [location.pathname]);

  return (
    <div className="flex flex-1 flex-col">
      <a
        href="#main"
        className="sr-only z-50 rounded-full bg-white px-4 py-2 font-semibold text-brand-800 focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to main content
      </a>
      <header className="sticky top-0 z-20 border-b border-line bg-white/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2">
          <Link to="/" aria-label="Jingle Mingle home" className="rounded-xl">
            <Logo size="sm" />
          </Link>
          <button
            type="button"
            className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-line text-xl lg:hidden"
            aria-expanded={menuOpen}
            aria-controls="primary-nav"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            onClick={() => setMenuOpen((o) => !o)}
          >
            <span aria-hidden="true">{menuOpen ? '✕' : '☰'}</span>
          </button>
          <nav
            id="primary-nav"
            aria-label="Main"
            className={cn(
              'absolute left-0 top-full w-full flex-col gap-1 border-b border-line bg-white p-3 lg:static lg:flex lg:w-auto lg:flex-row lg:items-center lg:border-0 lg:bg-transparent lg:p-0',
              menuOpen ? 'flex' : 'hidden',
            )}
          >
            <NavLink to="/" end className={linkClass}>
              Home
            </NavLink>
            <NavLink to="/about" className={linkClass}>
              About
            </NavLink>
            <NavLink to="/find" className={linkClass}>
              Find People
            </NavLink>
            {identity.kind === 'registered' ? (
              <>
                <NavLink to="/saved" className={linkClass}>
                  Saved
                </NavLink>
                <NavLink to="/blocked" className={linkClass}>
                  Blocked
                </NavLink>
                <NavLink to="/requests" className={linkClass}>
                  Requests
                </NavLink>
              </>
            ) : null}
            {username ? (
              <NavLink to="/recent" className={linkClass}>
                Recent
              </NavLink>
            ) : null}
            <NavLink to="/settings" className={linkClass}>
              Settings
            </NavLink>
            <span className="hidden h-6 w-px bg-line lg:block" aria-hidden="true" />
            {identity.kind === 'registered' ? (
              <span className="flex items-center gap-2">
                <span className="text-sm text-ink-soft">
                  Signed in as <bdi className="font-semibold text-ink">{identity.username}</bdi>
                </span>
                <Button size="sm" variant="secondary" onClick={() => void logout()}>
                  Log out
                </Button>
              </span>
            ) : (
              <span className="flex items-center gap-2">
                {identity.kind === 'guest' ? (
                  <span className="text-sm text-ink-soft">
                    Guest: <bdi className="font-semibold text-ink">{identity.username}</bdi>
                  </span>
                ) : null}
                <NavLink to="/login" className={linkClass}>
                  Log in
                </NavLink>
                <Link
                  to="/register"
                  className="inline-flex min-h-9 items-center rounded-full bg-brand-gradient px-4 text-sm font-semibold text-white"
                >
                  Register
                </Link>
              </span>
            )}
          </nav>
        </div>
      </header>
      <ToastRegion />
      <Notices />
      <main id="main" ref={main} tabIndex={-1} className="flex-1 outline-none">
        <Outlet />
      </main>
      <footer className="border-t border-line px-4 py-4 text-center text-sm text-muted">
        Jingle Mingle · For adults aged 18 and over
      </footer>
    </div>
  );
}
