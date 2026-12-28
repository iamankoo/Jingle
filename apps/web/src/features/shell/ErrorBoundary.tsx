import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useLocation } from 'react-router';

/**
 * What is logged when a render fails. Only the error's class name and the route are recorded: an error message or a stack
 * can carry user input or identifiers, so neither is written. The component stack is reduced to its first component name.
 */
export function describeRenderError(error: unknown, info: ErrorInfo | undefined, pathname: string) {
  const name = error instanceof Error && /^[A-Za-z0-9_$]{1,40}$/.test(error.name) ? error.name : 'Error';
  const firstFrame = /^\s*at\s+([A-Za-z0-9_$]{1,60})/m.exec(info?.componentStack ?? '')?.[1] ?? 'unknown';
  return {
    event: 'ui_render_error',
    level: 'error',
    time: new Date().toISOString(),
    error: name,
    component: firstFrame,
    route: pathname,
  };
}

interface Props {
  children: ReactNode;
  /** When this value changes (the route), a failed screen is tried again. */
  resetKey: string;
  pathname: string;
}
interface State {
  failed: boolean;
  /** Retries since the last route change. One is offered; after that only a clean restart is. */
  retries: number;
}

/**
 * Keeps one failed screen from blanking the whole page (requirement: no unhandled render exception ends in an empty window).
 * The fallback is plain markup with no hooks, router, state or services, so it cannot fail in the way the screen did.
 */
class Boundary extends Component<Props, State> {
  override state: State = { failed: false, retries: 0 };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  override componentDidCatch(error: unknown, info: ErrorInfo) {
    try {
      console.error(JSON.stringify(describeRenderError(error, info, this.props.pathname)));
    } catch {
      /* logging must never throw out of the boundary */
    }
  }

  override componentDidUpdate(previous: Props) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false, retries: 0 });
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    const canRetry = this.state.retries < 1;
    return (
      <main className="mx-auto flex min-h-dvh max-w-xl flex-col items-center justify-center gap-4 px-4 py-10 text-center">
        <section
          role="alert"
          className="flex flex-col items-center gap-3 rounded-card border border-danger/40 bg-danger/10 p-8"
        >
          <h1 className="text-lg font-bold text-ink">Something went wrong</h1>
          <p className="max-w-prose text-ink-soft">
            This screen could not be shown. Nothing you typed has been sent. You can try again or start again from the
            home page.
          </p>
          <div className="flex flex-wrap justify-center gap-3">
            {canRetry ? (
              <button
                type="button"
                className="inline-flex min-h-11 items-center justify-center rounded-full border border-brand-500 bg-transparent px-4 font-semibold text-brand-800"
                onClick={() => this.setState((s) => ({ failed: false, retries: s.retries + 1 }))}
              >
                Try again
              </button>
            ) : null}
            <a
              href="/"
              className="inline-flex min-h-11 items-center justify-center rounded-full bg-brand-gradient px-4 font-semibold text-on-brand"
            >
              Go to the home page
            </a>
          </div>
        </section>
      </main>
    );
  }
}

/** Placed inside the router, around the whole application. */
export function AppErrorBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <Boundary resetKey={pathname} pathname={pathname}>
      {children}
    </Boundary>
  );
}
