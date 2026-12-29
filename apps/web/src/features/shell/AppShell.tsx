import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { Logo } from '../../components/Logo';
import { Button } from '../../components/ui/Button';
import { cn } from '../../components/ui/cn';
import { useAppState } from '../../state/appState';
import { useProfileSync } from '../../state/useProfileSync';
import { useSessionActions } from '../../state/useSession';
import { FloatingThemeToggle } from '../../theme/FloatingThemeToggle';
import { ToastRegion } from './ToastRegion';
import { Notices } from '../safety/Notices';

const TITLES: Record<string, string> = {
  '/': 'Home',
  '/about': 'About',
  '/find': 'Find People',
  '/call': 'Call',
  '/register': 'Register',
  '/login': 'Log in',
  '/account': 'Account',
  '/saved': 'Saved users',
  '/blocked': 'Blocked users',
  '/requests': 'Connection requests',
  '/recent': 'Recent users',
  '/settings': 'Settings',
};

const MENU = [
  { to: '/', label: 'Home', end: true },
  { to: '/settings', label: 'Settings', end: false },
  { to: '/account', label: 'Account', end: false },
  { to: '/about', label: 'About', end: false },
] as const;

const menuLink = ({ isActive }: { isActive: boolean }) =>
  cn(
    'flex min-h-11 items-center rounded-xl px-4 text-base font-semibold transition-colors',
    isActive ? 'bg-brand-100 text-brand-900' : 'text-ink-soft hover:bg-brand-50 hover:text-ink',
  );

/** App shell: skip link, header, responsive navigation, main landmark, focus management on navigation. */
export function AppShell() {
  const identity = useAppState((s) => s.identity);
  const { logout } = useSessionActions();
  useProfileSync();
  const [menuOpen, setMenuOpen] = useState(false);
  const location = useLocation();
  const main = useRef<HTMLElement>(null);
  const menuBox = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const first = useRef(true);

  useEffect(() => {
    document.title = `${TITLES[location.pathname] ?? 'Not found'} · Jingle Mingle`;
    setMenuOpen(false);
    // Move focus to the new page (not on first load) so keyboard and screen-reader users land on the content.
    if (first.current) first.current = false;
    else main.current?.focus();
  }, [location.pathname]);

  // Closing: Escape (focus returns to the button), a click or tap outside, or Tab moving focus out of the menu. Arrow keys, Home and End move between items.
  useEffect(() => {
    if (!menuOpen) return;
    const outside = (e: PointerEvent) => {
      if (menuBox.current && !menuBox.current.contains(e.target as Node)) setMenuOpen(false);
    };
    // Escape works wherever focus is: Safari does not focus a button that was clicked, so a menu opened with the mouse has no focus inside it.
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setMenuOpen(false);
      menuButton.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [menuOpen]);
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    if (!menuOpen) {
      if (e.key === 'ArrowDown' && e.target === menuButton.current) {
        e.preventDefault();
        setMenuOpen(true);
        requestAnimationFrame(() => menuBox.current?.querySelector<HTMLElement>('#site-menu a')?.focus());
      }
      return;
    }
    const items = Array.from(menuBox.current?.querySelectorAll<HTMLElement>('#site-menu a') ?? []);
    if (items.length === 0) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? items.length - 1
          : e.key === 'ArrowDown'
            ? (at + 1) % items.length
            : (at <= 0 ? items.length : at) - 1;
    e.preventDefault();
    items[next]?.focus();
  };

  // The call screen gives the video all the height it can: a slim header, no footer, and no header at all on a phone held sideways.
  const inCall = location.pathname === '/call';
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <a
        href="#main"
        className="sr-only z-50 rounded-full bg-surface-raised px-4 py-2 font-semibold text-brand-800 focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to main content
      </a>
      <header
        className={cn(
          'sticky top-0 z-30 shrink-0 border-b border-line bg-page/85 pt-[env(safe-area-inset-top)] backdrop-blur-md',
          inCall && 'short:hidden',
        )}
      >
        <div className="flex min-h-14 w-full flex-wrap items-center justify-between gap-x-2 gap-y-1 py-1 pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] sm:gap-3 lg:px-6">
          <Link to="/" aria-label="Jingle Mingle home" className="shrink-0 rounded-xl">
            <Logo
              size="sm"
              // On the call screen at the narrowest widths only the mark is shown: the header stays one row whatever the font, so the video keeps its height.
              className={inCall ? 'max-[359px]:[&>span:last-child]:hidden' : ''}
            />
          </Link>

          <span className="ml-auto flex items-center gap-2">
            {identity.kind === 'registered' ? (
              <>
                <span className="hidden text-sm text-ink-soft md:inline">
                  Signed in as <bdi className="font-semibold text-ink">{identity.username}</bdi>
                </span>
                <Button size="sm" variant="secondary" onClick={() => void logout()}>
                  Log out
                </Button>
              </>
            ) : (
              <Link
                to="/login"
                className="inline-flex min-h-11 items-center justify-center whitespace-nowrap rounded-full bg-brand-gradient px-5 text-base font-bold max-[359px]:px-3.5 text-on-brand shadow-card transition hover:brightness-110"
              >
                Log in
              </Link>
            )}
            <div
              ref={menuBox}
              className="relative"
              onKeyDown={onMenuKey}
              onBlur={(e) => {
                const to = e.relatedTarget as Node | null;
                if (menuOpen && to && !e.currentTarget.contains(to)) setMenuOpen(false);
              }}
            >
              <button
                ref={menuButton}
                type="button"
                className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-full border border-line bg-surface-alt text-ink"
                aria-expanded={menuOpen}
                aria-controls="site-menu"
                aria-haspopup="true"
                aria-label={menuOpen ? 'Close menu' : 'Open menu'}
                onClick={() => setMenuOpen((o) => !o)}
              >
                <svg
                  viewBox="0 0 24 24"
                  className="h-6 w-6"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  aria-hidden="true"
                  focusable="false"
                >
                  <path d="M4 6.5h16M4 12h16M4 17.5h16" />
                </svg>
              </button>
              <nav
                id="site-menu"
                aria-label="Main"
                hidden={!menuOpen}
                className="absolute right-0 top-[calc(100%+0.5rem)] z-50 w-56 max-w-[calc(100vw-1.5rem)] flex-col gap-1 rounded-card border border-line bg-surface-raised p-2 shadow-pop"
                style={menuOpen ? { display: 'flex' } : undefined}
              >
                {MENU.map((item) => (
                  <NavLink key={item.to} to={item.to} end={item.end} className={menuLink}>
                    {item.label}
                  </NavLink>
                ))}
              </nav>
            </div>
          </span>
        </div>
      </header>
      <ToastRegion />
      <Notices />
      <main id="main" ref={main} tabIndex={-1} className={cn('flex-1 outline-none', inCall && 'flex min-h-0 flex-col')}>
        <Outlet />
      </main>
      {inCall ? null : (
        <footer className="border-t border-line bg-surface-alt/60 px-4 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] text-center text-sm text-muted">
          Jingle Mingle · For adults aged 18 and over
        </footer>
      )}
      <FloatingThemeToggle />
    </div>
  );
}
