import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { ApiError, type Api, type Me } from './api';

export interface Session {
  readonly api: Api;
  readonly me: Me;
  /** Runs a protected action; when the server asks for the password and a code again, asks and retries once. */
  readonly run: (action: () => Promise<unknown>) => Promise<void>;
}

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error('no staff session');
  return session;
}

export const can = (me: Me, permission: string): boolean => me.permissions.includes(permission);

export type Loaded<T> =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | { readonly status: 'ready'; readonly data: T };

export const messageOf = (error: unknown): string =>
  error instanceof ApiError ? error.message : 'Something went wrong.';

/** Loads a path; `reload` fetches again. A null path loads nothing. */
export function useLoad<T>(path: string | null): { state: Loaded<T>; reload: () => void } {
  const { api } = useSession();
  const [state, setState] = useState<Loaded<T>>({ status: 'loading' });
  const [turn, setTurn] = useState(0);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (path === null) return;
    let current = true;
    // A reload keeps what is on screen until the answer arrives; a new path starts from empty.
    if (shown.current !== path) setState({ status: 'loading' });
    shown.current = path;
    api.get<T>(path).then(
      (data) => current && setState({ status: 'ready', data }),
      (error: unknown) => current && setState({ status: 'error', message: messageOf(error) }),
    );
    return () => {
      current = false;
    };
  }, [api, path, turn]);
  return { state, reload: useCallback(() => setTurn((t) => t + 1), []) };
}
