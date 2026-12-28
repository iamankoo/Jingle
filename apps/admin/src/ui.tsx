import {
  useId,
  useState,
  type ButtonHTMLAttributes,
  type FormEvent,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import { messageOf, useSession, type Loaded } from './context';

const TONES = {
  primary: 'bg-brand-gradient text-on-brand shadow-card hover:brightness-110',
  secondary: 'border border-brand-500 bg-transparent text-brand-800 hover:bg-brand-100',
  danger: 'bg-danger text-on-danger hover:brightness-110',
};

export function Button({
  tone = 'secondary',
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { tone?: keyof typeof TONES }) {
  return (
    <button
      type="button"
      className={`inline-flex min-h-11 items-center justify-center rounded-full px-4 text-sm font-semibold disabled:opacity-50 ${TONES[tone]} ${className}`}
      {...rest}
    />
  );
}

const CONTROL = 'min-h-11 w-full rounded-control border border-edge bg-surface-alt px-3 text-base text-ink';

export function Input({ label, ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold text-ink">
        {label}
      </label>
      <input id={id} className={CONTROL} autoComplete="off" {...rest} />
    </div>
  );
}

export function Select({
  label,
  options,
  ...rest
}: SelectHTMLAttributes<HTMLSelectElement> & { label: string; options: readonly (readonly [string, string])[] }) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-semibold text-ink">
        {label}
      </label>
      <select id={id} className={CONTROL} {...rest}>
        {options.map(([value, text]) => (
          <option key={value} value={value}>
            {text}
          </option>
        ))}
      </select>
    </div>
  );
}

export function Page({ title, description, children }: { title: string; description: string; children: ReactNode }) {
  return (
    <section aria-labelledby="module-title" className="mx-auto max-w-6xl p-4 md:p-8">
      <h1 id="module-title" className="text-3xl font-extrabold text-ink md:text-4xl">
        {title}
      </h1>
      <p className="mt-2 text-ink-soft">{description}</p>
      <div className="mt-6 flex flex-col gap-6">{children}</div>
    </section>
  );
}

export function Card({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <div className="rounded-card border border-line bg-surface p-4 shadow-card md:p-5">
      {title ? <h2 className="mb-3 text-lg font-bold text-ink">{title}</h2> : null}
      {children}
    </div>
  );
}

/** Loading and error states of a loaded value; renders the children once it is there. */
export function Data<T>({
  state,
  reload,
  children,
}: {
  state: Loaded<T>;
  reload: () => void;
  children: (data: T) => ReactNode;
}) {
  if (state.status === 'loading') {
    return (
      <p role="status" className="text-ink-soft">
        Loading…
      </p>
    );
  }
  if (state.status === 'error') {
    return (
      <div role="alert" className="rounded-card border border-danger/40 bg-danger/10 p-4 text-ink">
        <p>{state.message}</p>
        <Button className="mt-2" onClick={reload}>
          Try again
        </Button>
      </div>
    );
  }
  return <>{children(state.data)}</>;
}

export function Stats({ values }: { values: readonly (readonly [string, ReactNode])[] }) {
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
      {values.map(([label, value]) => (
        <div key={label} className="rounded-card border border-line bg-surface-alt p-3 md:p-4">
          <dt className="text-sm text-ink-soft">{label}</dt>
          <dd className="text-2xl font-extrabold text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Table({
  caption,
  head,
  rows,
  empty,
}: {
  caption: string;
  head: readonly string[];
  rows: readonly (readonly [string | number, readonly ReactNode[]])[];
  empty: string;
}) {
  if (rows.length === 0) return <p className="text-ink-soft">{empty}</p>;
  return (
    // Focusable and named, so the keyboard can scroll a wide table even when it holds no link or button.
    <div className="overflow-x-auto" role="region" aria-label={caption} tabIndex={0}>
      <table role="table" className="jm-table w-full text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead role="rowgroup">
          <tr role="row" className="border-b border-line">
            {head.map((h) => (
              <th key={h} role="columnheader" scope="col" className="px-2 py-2 font-semibold text-ink">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {rows.map(([key, cells]) => (
            <tr key={key} role="row" className="border-b border-line align-top">
              {cells.map((cell, i) => (
                <td key={head[i]} role="cell" data-label={head[i]} className="px-2 py-2 text-ink">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * A form that performs one protected action: it asks for confirmation through its own submit button, shows the
 * result, and keeps the entries when the action fails.
 */
export function ActionForm({
  label,
  submit,
  tone = 'primary',
  disabled = false,
  action,
  onDone,
  children,
}: {
  label: string;
  submit: string;
  tone?: keyof typeof TONES;
  disabled?: boolean;
  action: () => Promise<unknown>;
  onDone: () => void;
  children?: ReactNode;
}) {
  const { run } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState(false);
  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    setDone(false);
    run(action).then(
      () => {
        setBusy(false);
        setDone(true);
        onDone();
      },
      (e: unknown) => {
        setBusy(false);
        setError(messageOf(e));
      },
    );
  }
  return (
    <form aria-label={label} onSubmit={onSubmit} className="flex flex-col gap-3">
      {children}
      {error ? (
        <p role="alert" className="text-danger">
          {error}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="text-success">
          Done.
        </p>
      ) : null}
      <div>
        <Button type="submit" tone={tone} disabled={busy || disabled}>
          {busy ? 'Working…' : submit}
        </Button>
      </div>
    </form>
  );
}

export const when = (value: string | null | undefined): string =>
  value ? new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—';

export const words = (code: string): string => code.replaceAll('_', ' ').replaceAll('.', ': ');
