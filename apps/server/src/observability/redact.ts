/**
 * Redaction layer (Phase 1, task 1.7; X-3; techstack.md §11.1).
 *
 * Applied to every structured log record before it is written. It removes, at
 * any depth: chat text, passwords, tokens and cookies, reset links, SDP and ICE
 * payloads, TURN credentials and email addresses. Redaction is by key name and
 * by recognisable value shape, so a sensitive value under an unexpected key is
 * still caught when its shape is known (SDP, ICE candidate, bearer token, link
 * with a token parameter, email address).
 */
export const REDACTED = '[REDACTED]';

const SENSITIVE_KEYS = new Set(
  [
    'password',
    'passwordHash',
    'newPassword',
    'confirmPassword',
    'token',
    'accessToken',
    'refreshToken',
    'sessionToken',
    'tokenHash',
    'resetToken',
    'resetLink',
    'resetUrl',
    'authorization',
    'proxyAuthorization',
    'cookie',
    'setCookie',
    'secret',
    'apiKey',
    'adminToken',
    'credential',
    'credentials',
    'turnCredential',
    'turnPassword',
    'chat',
    'chatText',
    'text',
    'content',
    'body',
    'sdp',
    'offer',
    'answer',
    'ice',
    'iceCandidate',
    'candidate',
    'candidates',
    'email',
  ].map((k) => normalizeKey(k)),
);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_\-\s]/g, '');
}

export const isSensitiveKey = (key: string): boolean => SENSITIVE_KEYS.has(normalizeKey(key));

const VALUE_PATTERNS: readonly RegExp[] = [
  /(^|\r?\n)v=0\r?\no=/, // SDP session description
  /(^|\s)a?=?candidate:\S+ \d+ (udp|tcp)/i, // ICE candidate line
  /\bbearer\s+[A-Za-z0-9._~+/-]+=*/i, // bearer token
  /[?&](token|reset|reset_token|code|sig|signature)=[^&\s]+/i, // link carrying a token
  /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, // email address
];

export const isSensitiveValue = (value: string): boolean => VALUE_PATTERNS.some((re) => re.test(value));

const MAX_DEPTH = 8;

/** Returns a redacted deep copy. Never mutates its input. Cycles become "[Circular]". */
export function redact(value: unknown, depth = 0, seen: WeakSet<object> = new WeakSet()): unknown {
  if (typeof value === 'string') return isSensitiveValue(value) ? REDACTED : value;
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Truncated]';
  seen.add(value);
  if (value instanceof Error) {
    // Error class and code only: messages may embed user data.
    const code = (value as { code?: unknown }).code;
    return { type: value.name, ...(typeof code === 'string' ? { code } : {}) };
  }
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    out[key] = isSensitiveKey(key) ? REDACTED : redact(inner, depth + 1, seen);
  }
  return out;
}
