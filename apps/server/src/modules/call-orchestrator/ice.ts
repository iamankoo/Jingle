/**
 * ICE configuration and TURN credentials (Phase 7, task 7.2; AD-11; webrtc-and-media.md section 8).
 *
 * Credentials are the standard time-limited shared-secret form that coturn's `use-auth-secret` accepts:
 *   username   = `<expiry unix seconds>:<callId>.<participant reference>`  (expiry and a call-scoped nonce)
 *   credential = base64( HMAC-SHA1( sharedSecret, username ) )
 * They are issued per call and per participant, expire on their own, are never stored and never logged.
 * Without a shared secret no TURN credential exists (STUN-only ICE), which is a development setting.
 */
import { createHmac } from 'node:crypto';

export interface IceSettings {
  readonly stunUrls: readonly string[];
  readonly turnUrls: readonly string[];
  /** Shared only with the TURN service. Empty = no TURN credentials are issued. */
  readonly turnSecret: string;
  readonly credentialTtlS: number;
  /** The per-call relay-only capability (OD-08, undecided): when true the client is told to use relay candidates only. */
  readonly relayOnly: boolean;
}

export const NO_ICE: IceSettings = {
  stunUrls: [],
  turnUrls: [],
  turnSecret: '',
  credentialTtlS: 3600,
  relayOnly: false,
};

export interface IceServer {
  readonly urls: readonly string[];
  readonly username?: string;
  readonly credential?: string;
}
export interface IceConfig {
  readonly servers: readonly IceServer[];
  readonly relayOnly: boolean;
  /** When the TURN credentials stop working (ms since the epoch); null without TURN. */
  readonly expiresAt: number | null;
}

export const splitUrls = (value: string): string[] =>
  value
    .split(',')
    .map((u) => u.trim())
    .filter(Boolean);

export function turnCredential(secret: string, username: string): string {
  return createHmac('sha1', secret).update(username).digest('base64');
}

/** The ICE configuration of one participant of one call. */
export function iceConfigFor(
  settings: IceSettings,
  input: { readonly callId: string; readonly participantRef: string; readonly now: number },
): IceConfig {
  const servers: IceServer[] = [];
  if (settings.stunUrls.length > 0) servers.push({ urls: settings.stunUrls });
  let expiresAt: number | null = null;
  if (settings.turnSecret !== '' && settings.turnUrls.length > 0) {
    expiresAt = input.now + settings.credentialTtlS * 1000;
    const username = `${Math.floor(expiresAt / 1000)}:${input.callId}.${input.participantRef}`;
    servers.push({ urls: settings.turnUrls, username, credential: turnCredential(settings.turnSecret, username) });
  }
  return { servers, relayOnly: settings.relayOnly, expiresAt };
}

/** What the TURN service does with a credential: the check is exported so the derivation can be tested end to end. */
export function verifyTurnCredential(secret: string, username: string, credential: string, nowMs: number): boolean {
  const expiry = Number(username.split(':', 1)[0]);
  if (!Number.isFinite(expiry) || expiry * 1000 <= nowMs) return false;
  return turnCredential(secret, username) === credential;
}
