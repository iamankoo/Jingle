/**
 * HttpApiClient (Phase 3, task 3.8): the real implementation of the session and account
 * operations. Everything else on ApiClient (lists, deletion) still comes from the fallback
 * client until its phase. Cookies are HttpOnly and managed by the browser; this code never
 * sees or stores a session token. The CSRF token lives in memory only (AD-15).
 */
import type { SessionInfo } from '../../domain/types';
import { ApiError, type ApiClient } from '../types';

const ERROR_CODES = {
  invalid: 'invalid',
  username_taken: 'username_taken',
  email_unavailable: 'email_unavailable',
  invalid_credentials: 'invalid_credentials',
  throttled: 'throttled',
  age_blocked: 'age_blocked',
  age_required: 'forbidden',
  csrf: 'forbidden',
  forbidden_origin: 'forbidden',
  conflict: 'invalid',
  unavailable: 'unavailable',
} as const;

const MESSAGES: Record<string, string> = {
  username_taken: 'That username is taken. Choose another.',
  email_unavailable: 'That email address cannot be used.',
  invalid_credentials: 'The email or password is not correct.',
  throttled: 'Too many attempts. Wait a moment and try again.',
  age_blocked: 'You cannot use Jingle Mingle.',
  unavailable: 'The service is not reachable right now.',
};

export interface HttpApiOptions {
  readonly fallback: ApiClient;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  /** Called when the signed-in identity changed (login, register, logout) so in-memory Recent Users can be cleared. */
  readonly onAccountSwitched?: () => void;
}

interface WireSession {
  ageConfirmed?: boolean;
  ageBlocked?: boolean;
  identity?: SessionInfo['identity'];
  csrfToken?: string;
  accountSwitched?: boolean;
}

export function createHttpApiClient(options: HttpApiOptions): ApiClient {
  const base = options.baseUrl ?? '/v1';
  const doFetch = options.fetchImpl ?? ((...args) => fetch(...args));
  let csrf: string | undefined;

  async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<SessionInfo> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf;
    let response: Response;
    try {
      response = await doFetch(`${base}${path}`, {
        method,
        credentials: 'include',
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch {
      throw new ApiError('unavailable', MESSAGES['unavailable'] as string);
    }
    let data: (WireSession & { error?: string; fields?: Record<string, string> }) | undefined;
    try {
      data = (await response.json()) as typeof data;
    } catch {
      data = undefined;
    }
    if (!response.ok) {
      const key = data?.error ?? 'unavailable';
      const code = ERROR_CODES[key as keyof typeof ERROR_CODES] ?? 'unavailable';
      throw new ApiError(code, MESSAGES[key] ?? 'The request could not be completed.', data?.fields);
    }
    if (!data?.identity) throw new ApiError('unavailable', MESSAGES['unavailable'] as string);
    if (data.csrfToken) csrf = data.csrfToken;
    if (data.accountSwitched) options.onAccountSwitched?.();
    return {
      ageConfirmed: data.ageConfirmed === true,
      ageBlocked: data.ageBlocked === true,
      identity: data.identity,
    };
  }

  return {
    ...options.fallback,
    getSession: () => call('GET', '/session'),
    confirmAge: () => call('POST', '/session/age', { adult: true }),
    declareUnderage: () => call('POST', '/session/age', { adult: false }),
    createGuestIdentity: (username) => call('POST', '/session/guest', { username }),
    register: (input) =>
      call('POST', '/account/register', {
        username: input.username,
        email: input.email,
        password: input.password,
        confirmPassword: input.confirmPassword,
      }),
    login: (input) => call('POST', '/account/login', { email: input.email, password: input.password }),
    logout: () => call('POST', '/account/logout', {}),
  };
}
