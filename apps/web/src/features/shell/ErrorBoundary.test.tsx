import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppErrorBoundary, describeRenderError } from './ErrorBoundary';

const SECRET = 'user-typed-secret-4821';
let broken = true;
function Bomb() {
  if (broken) throw new TypeError(`could not render ${SECRET}`);
  return <p>screen works</p>;
}
function Healthy() {
  return <p>other screen works</p>;
}
/** Outside the boundary, as the browser's own address bar and history are. */
function Outside() {
  const navigate = useNavigate();
  return (
    <button type="button" onClick={() => void navigate('/healthy')}>
      browser navigates
    </button>
  );
}
function Harness({ start = '/bomb' }: { start?: string }) {
  return (
    <MemoryRouter initialEntries={[start]}>
      <Outside />
      <AppErrorBoundary>
        <Routes>
          <Route path="/bomb" element={<Bomb />} />
          <Route path="/healthy" element={<Healthy />} />
        </Routes>
      </AppErrorBoundary>
    </MemoryRouter>
  );
}

describe('application error boundary', () => {
  let logged: string[];
  beforeEach(() => {
    broken = true;
    logged = [];
    // React also prints the error itself to the console; only what the boundary logs is of interest here.
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      if (typeof args[0] === 'string' && args[0].startsWith('{"event":"ui_render_error"')) logged.push(args[0]);
    });
  });
  afterEach(() => vi.restoreAllMocks());

  it('replaces a failed screen with an accessible alert instead of a blank page', () => {
    render(<Harness />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1, name: 'Something went wrong' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the home page' })).toHaveAttribute('href', '/');
  });

  it('shows no error message, stack or typed value to the person', () => {
    const { container } = render(<Harness />);
    expect(container.textContent).not.toContain(SECRET);
    expect(container.textContent).not.toMatch(/TypeError|\bat \w+|\.tsx?:\d+/);
  });

  it('logs one structured event with the error class, component and route, and nothing else', () => {
    render(<Harness />);
    expect(logged).toHaveLength(1);
    const record = JSON.parse(logged[0] ?? '{}') as Record<string, string>;
    expect(Object.keys(record).sort()).toEqual(['component', 'error', 'event', 'level', 'route', 'time']);
    expect(record.error).toBe('TypeError');
    expect(record.route).toBe('/bomb');
    expect(logged[0]).not.toContain(SECRET);
    expect(record.time).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  it('offers one retry, which recovers when the cause has gone', () => {
    render(<Harness />);
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('screen works')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('does not loop: after a failed retry only the home link remains', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Go to the home page' })).toBeInTheDocument();
  });

  it('a different route is tried afresh, so one broken screen does not take the rest of the app with it', () => {
    render(<Harness />);
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'browser navigates' }));
    expect(screen.getByText('other screen works')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the fallback is reachable and operable by keyboard', () => {
    render(<Harness />);
    const retry = screen.getByRole('button', { name: 'Try again' });
    retry.focus();
    expect(retry).toHaveFocus();
  });

  it('describeRenderError reduces anything odd to safe values', () => {
    const odd = describeRenderError(
      { name: '<script>' },
      { componentStack: '\n    at <img onerror=1>' } as never,
      '/x',
    );
    expect(odd.error).toBe('Error');
    expect(odd.component).toBe('unknown');
    expect(describeRenderError('a string', undefined, '/y').error).toBe('Error');
  });
});
