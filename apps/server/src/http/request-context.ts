/**
 * HTTP API adaptations required by EdgeFlow (AD-26; techstack.md §5, "Requirements
 * on the HTTP API from EdgeFlow"):
 *  - the client address is read from a FIXED position of X-Forwarded-For;
 *  - security decisions never use Host or X-Forwarded-Proto; the configured
 *    public origins are used instead;
 *  - X-Request-Id is logged and propagated.
 */
import { isIP } from 'node:net';

/**
 * Client address from X-Forwarded-For at `positionFromRight` (0 = last entry).
 * When the header is absent (a direct call with no proxy) the socket peer is
 * used. When the header is present but too short or malformed, the address is
 * unknown (null): the chain is never searched for a plausible entry.
 */
export function clientAddress(
  forwardedFor: string | string[] | undefined,
  socketAddress: string | undefined,
  positionFromRight: number,
): string | null {
  if (forwardedFor === undefined) return socketAddress ?? null;
  const joined = Array.isArray(forwardedFor) ? forwardedFor.join(',') : forwardedFor;
  const entries = joined.split(',').map((e) => e.trim());
  const candidate = entries[entries.length - 1 - positionFromRight];
  if (candidate === undefined) return null;
  const unwrapped = candidate.replace(/^\[(.*)\]$/, '$1');
  return isIP(unwrapped) ? unwrapped : null;
}

/**
 * True only when the Origin header exactly equals a configured public origin.
 * Host and X-Forwarded-Proto are never consulted.
 */
export function isAllowedOrigin(origin: string | undefined, publicOrigins: readonly string[]): boolean {
  if (origin === undefined || origin === '' || origin === 'null') return false;
  return publicOrigins.includes(origin);
}
