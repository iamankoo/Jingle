import type { ReactNode } from 'react';
import { cn } from './cn';

export type PanelKind = 'loading' | 'empty' | 'error' | 'denied';

const TONE: Record<PanelKind, string> = {
  loading: 'border-line bg-surface',
  empty: 'border-line bg-surface shadow-card',
  error: 'border-danger/40 bg-danger/10',
  denied: 'border-accent-300 bg-accent-50',
};

/**
 * One component for the four non-happy states every list and screen needs:
 * loading, empty, error and permission-denied.
 */
export function StatePanel({
  kind,
  title,
  children,
  action,
  className,
  heading = 'h2',
}: {
  kind: PanelKind;
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
  /** `h1` when the panel is the whole content of a page (a page needs one h1). */
  heading?: 'h1' | 'h2';
}) {
  const Heading = heading;
  return (
    <section
      className={cn('flex flex-col items-center gap-3 rounded-card border p-8 text-center', TONE[kind], className)}
      role={kind === 'error' ? 'alert' : 'status'}
      aria-live={kind === 'loading' ? 'polite' : undefined}
      aria-busy={kind === 'loading' ? true : undefined}
    >
      {kind === 'loading' ? (
        <span
          aria-hidden="true"
          className="h-8 w-8 animate-spin rounded-full border-4 border-brand-200 border-t-brand-600"
        />
      ) : null}
      <Heading className="text-lg font-bold text-ink">{title}</Heading>
      {children ? <div className="max-w-prose text-ink-soft">{children}</div> : null}
      {action}
    </section>
  );
}
