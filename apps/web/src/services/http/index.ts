/**
 * HttpApiClient: the real implementation of the session and account operations (Phase 3) and of
 * profiles, preferences, saved users, blocked users and account deletion (Phase 4). Connection
 * requests still come from the fallback client until their phase. Cookies are HttpOnly and managed by the browser; this code never
 * sees or stores a session token. The CSRF token lives in memory only (AD-15).
 */
import type { SessionInfo } from '../../domain/types';
import { DEFAULT_ENHANCEMENTS, DEFAULT_PREFERENCES } from '../../domain/types';
import { fromWireMatchmaking, toWireMatchmaking, type WireMatchmaking } from '../../domain/wire';
import { ApiError, type ApiClient, type SavedUser, type StoredProfile } from '../types';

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
  registered_only: 'registered_only',
  deletion_pending: 'deletion_pending',
  not_available: 'not_available',
  not_saveable: 'not_saveable',
  account_restricted: 'forbidden',
  identity_required: 'forbidden',
} as const;

const MESSAGES: Record<string, string> = {
  username_taken: 'That username is taken. Choose another.',
  email_unavailable: 'That email address cannot be used.',
  invalid_credentials: 'The email or password is not correct.',
  throttled: 'Too many attempts. Wait a moment and try again.',
  age_blocked: 'You cannot use Jingle Mingle.',
  unavailable: 'The service is not reachable right now.',
  not_available: 'That is not available right now.',
  not_saveable: 'Guests cannot be saved.',
  account_restricted: 'This account cannot be used right now.',
};

export interface HttpApiOptions {
  readonly fallback: ApiClient;
  readonly baseUrl?: string;
  readonly fetchImpl?: typeof fetch;
  /** The tab's page-session id, so that the server can tie a request or a reference to this tab. */
  readonly pageSession?: string | undefined;
  /** Called when the signed-in identity changed (login, register, logout) so in-memory Recent Users can be cleared. */
  readonly onAccountSwitched?: () => void;
  /** Called after any change of the session cookie's identity (login, register, logout, a guest name), to reconnect the socket. */
  readonly onSessionChanged?: () => void;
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

  type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

  /** One request: returns the parsed JSON body (or undefined for an empty one). Errors become ApiError with a fixed code. */
  async function send<T>(method: Method, path: string, body?: unknown): Promise<T | undefined> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (csrf && method !== 'GET') headers['x-csrf-token'] = csrf;
    if (options.pageSession && method !== 'GET') headers['x-page-session'] = options.pageSession;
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
    let data: (T & { error?: string; fields?: Record<string, string>; csrfToken?: string }) | undefined;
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
    if (data?.csrfToken) csrf = data.csrfToken;
    return data;
  }

  async function call(method: Method, path: string, body?: unknown): Promise<SessionInfo> {
    const data = await send<WireSession>(method, path, body);
    if (!data?.identity) throw new ApiError('unavailable', MESSAGES['unavailable'] as string);
    if (data.accountSwitched) options.onAccountSwitched?.();
    if (data.accountSwitched || path === '/session/guest') options.onSessionChanged?.();
    return {
      ageConfirmed: data.ageConfirmed === true,
      ageBlocked: data.ageBlocked === true,
      identity: data.identity,
    };
  }

  interface WireProfile {
    visibility: 'online' | 'invisible';
    notifications: { savedUserOnline: boolean };
    enhancements: StoredProfile['enhancements'];
    matchmaking: WireMatchmaking;
    keywords: string[];
  }
  const fromWireProfile = (w: WireProfile | undefined): StoredProfile => {
    if (!w) throw new ApiError('unavailable', MESSAGES['unavailable'] as string);
    return {
      visibility: w.visibility,
      notifyOnSavedOnline: w.notifications.savedUserOnline,
      enhancements: { ...DEFAULT_ENHANCEMENTS, ...w.enhancements },
      preferences: w.matchmaking ? fromWireMatchmaking(w.matchmaking, w.keywords ?? []) : DEFAULT_PREFERENCES,
    };
  };
  const enc = encodeURIComponent;

  return {
    ...options.fallback,
    async submitReport(ref, category, description) {
      await send('POST', '/reports', { ref, category, ...(description === undefined ? {} : { description }) });
    },
    async listWarnings() {
      const data = await send<{ warnings: { reason: string }[] }>('GET', '/warnings');
      return (data?.warnings ?? []).map((w) => w.reason);
    },
    async acknowledgeWarnings() {
      await send('POST', '/warnings/acknowledge', {});
    },
    async getAnnouncement() {
      return (await send<{ message: string | null }>('GET', '/announcement'))?.message ?? null;
    },
    getProfile: async () => fromWireProfile(await send<WireProfile>('GET', '/profile')),
    saveProfile: async (patch) =>
      fromWireProfile(
        await send<WireProfile>('PATCH', '/profile', {
          ...(patch.enhancements ? { enhancements: patch.enhancements } : {}),
          ...(patch.preferences
            ? { matchmaking: toWireMatchmaking(patch.preferences), keywords: patch.preferences.keywords }
            : {}),
        }),
      ),
    async setVisibility(visibility) {
      await send('PUT', '/profile/visibility', { mode: visibility });
    },
    async setSavedUserNotifications(on) {
      await send('PUT', '/profile/notifications', { savedUserOnline: on });
    },
    async listSavedUsers() {
      const data = await send<{ users: SavedUser[] }>('GET', '/saved');
      return (data?.users ?? []).map((u) => ({ ref: u.ref, username: u.username, notifyOnline: u.notifyOnline }));
    },
    async saveUser(ref) {
      await send('POST', '/saved', { ref });
    },
    async removeSavedUser(ref) {
      await send('DELETE', `/saved/${enc(ref)}`);
    },
    async setSavedUserNotify(ref, on) {
      await send('PUT', `/saved/${enc(ref)}/notify`, { on });
    },
    async listBlockedUsers() {
      const data = await send<{ users: { ref: string; username: string }[] }>('GET', '/blocked');
      return (data?.users ?? []).map((u) => ({ ref: u.ref, username: u.username }));
    },
    async blockUser(ref) {
      await send('POST', '/blocked', { ref });
    },
    async unblockUser(ref) {
      await send('DELETE', `/blocked/${enc(ref)}`);
    },
    async listConnectionRequests() {
      const data = await send<{
        incoming: { ref: string; username: string }[];
        outgoing: { ref: string; username: string }[];
      }>('GET', '/requests');
      return [
        ...(data?.incoming ?? []).map((r) => ({ ref: r.ref, username: r.username, direction: 'incoming' as const })),
        ...(data?.outgoing ?? []).map((r) => ({ ref: r.ref, username: r.username, direction: 'outgoing' as const })),
      ];
    },
    async respondToRequest(ref, accept) {
      await send('POST', `/requests/${enc(ref)}/respond`, { accept });
    },
    async sendConnectionRequest(savedRef) {
      const data = await send<{ status?: string }>('POST', '/requests', { ref: savedRef });
      return data?.status === 'sent' ? 'sent' : 'unavailable';
    },
    async requestAccountDeletion(currentPassword) {
      const data = await send<WireSession & { deletion?: { recoverUntil: string } }>('POST', '/account/delete', {
        password: currentPassword,
      });
      if (!data?.identity || !data.deletion) throw new ApiError('unavailable', MESSAGES['unavailable'] as string);
      options.onAccountSwitched?.(); // the identity changed: Recent Users are cleared (AD-15)
      return { identity: data.identity, recoverUntil: data.deletion.recoverUntil };
    },
    async restoreAccount(currentPassword) {
      return (await call('POST', '/account/restore', { password: currentPassword })).identity;
    },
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
