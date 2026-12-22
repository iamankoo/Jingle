/**
 * The staff API client. The session is an HttpOnly cookie this code never sees; the CSRF token lives in memory only.
 * Nothing is written to browser storage.
 */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  constructor(
    readonly code: string,
    readonly status: number,
  ) {
    super(MESSAGES[code] ?? 'The request could not be completed.');
  }
}

const MESSAGES: Record<string, string> = {
  unauthorized: 'Sign in again. Your session ended or the details were not correct.',
  forbidden: 'Your account does not have permission for this.',
  step_up_required: 'Confirm your password and a new code to do this.',
  invalid: 'Some of the details are not valid. Check them and try again.',
  not_found: 'That record does not exist.',
  conflict: 'This was changed by someone else or is no longer possible. Reload and try again.',
  throttled: 'Too many attempts. Wait a few minutes.',
  unavailable: 'The service is not reachable right now.',
};

export interface Me {
  readonly login: string;
  readonly displayName: string;
  readonly role: 'super_admin' | 'admin';
  readonly permissions: readonly string[];
  /** Department codes this person starts on; empty means the whole platform. A default focus, never a limit. */
  readonly departments?: readonly string[];
}

export interface Api {
  get<T>(path: string): Promise<T>;
  send<T>(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T>;
}

export function createApi(onSignedOut: () => void, fetchImpl: typeof fetch = (...a) => fetch(...a)): Api {
  let csrf: string | undefined;
  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf;
    let response: Response;
    try {
      response = await fetchImpl(`/admin/v1${path}`, {
        method,
        credentials: 'include',
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError('unavailable', 0);
    }
    const data = (await response.json().catch(() => undefined)) as { error?: string; csrfToken?: string } | undefined;
    if (!response.ok) {
      const error = new ApiError(data?.error ?? 'unavailable', response.status);
      // A refused sign-in is shown on the form; any other 401 means the session is over.
      if (response.status === 401 && !(method === 'POST' && path === '/session')) onSignedOut();
      throw error;
    }
    if (data?.csrfToken) csrf = data.csrfToken;
    return data as T;
  }
  return {
    get: (path) => request('GET', path),
    send: (method, path, body) => request(method, path, body),
  };
}
