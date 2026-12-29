import { cn } from '../components/ui/cn';
import { useTheme } from './theme';

function Moon() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
    </svg>
  );
}
function Sun() {
  return (
    <svg
      viewBox="0 0 24 24"
      className="h-5 w-5"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
    </svg>
  );
}

/** Switches between the dark (default) and bright theme at once, with no reload. */
export function ThemeToggle({ className, testId = 'theme-toggle' }: { className?: string; testId?: string }) {
  const [theme, setTheme] = useTheme();
  const toLight = theme === 'dark';
  return (
    <button
      type="button"
      onClick={() => setTheme(toLight ? 'light' : 'dark')}
      aria-label={toLight ? 'Switch to bright theme' : 'Switch to dark theme'}
      title={toLight ? 'Switch to bright theme' : 'Switch to dark theme'}
      data-testid={testId}
      className={cn(
        'inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-line bg-surface-alt text-ink transition hover:border-brand-300 hover:bg-brand-100',
        className,
      )}
    >
      {toLight ? <Moon /> : <Sun />}
    </button>
  );
}
