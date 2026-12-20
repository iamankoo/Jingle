/**
 * Presence service (Phase 5, task 5.4; presence-and-notifications.md; valkey-design.md §4.1, §4.3).
 *
 * Presence is ephemeral and keyed by an internal subject: the user id of a guest or registered
 * identity, or a hash of an anonymous session. A lease per identity is refreshed by the heartbeats of
 * any of its connections, so several tabs or devices count once. The module returns facts; it never
 * decides what to tell whom (the Visibility Filter below only answers "may this be announced").
 */
import type { EphemeralStore } from '../../infra/ephemeral/ephemeral-store.js';
import {
  CONNECT_SCRIPT,
  COUNT_SCRIPT,
  DISCONNECT_SCRIPT,
  PAGE_LIVE_SCRIPT,
  SET_VISIBILITY_SCRIPT,
  SWEEP_SCRIPT,
  WITHDRAW_SCRIPT,
} from './scripts.js';

export type Visibility = 'online' | 'invisible';

export type Subject =
  { readonly kind: 'user'; readonly userId: number } | { readonly kind: 'anon'; readonly hash: string };

/** All provisional (presence-and-notifications.md §12, valkey-design.md §4.1). */
export interface PresenceSettings {
  /** Lease length, refreshed by heartbeats. */
  readonly leaseTtlMs: number;
  /** Connection record length, refreshed by heartbeats. */
  readonly connectionTtlMs: number;
  /** After the last connection drops the lease lasts this long unless someone reconnects. */
  readonly graceMs: number;
  /** A lease that returns within this window after expiry is a flap: no online event. */
  readonly debounceMs: number;
  readonly epochTtlMs: number;
  /** TTL of the cached counter. */
  readonly countTtlMs: number;
}

export const DEFAULT_PRESENCE_SETTINGS: PresenceSettings = {
  leaseTtlMs: 45_000,
  connectionTtlMs: 60_000,
  graceMs: 10_000,
  debounceMs: 5_000,
  epochTtlMs: 24 * 60 * 60 * 1000,
  countTtlMs: 30_000,
};

export interface ConnectInfo {
  readonly subject: Subject;
  readonly connectionId: string;
  readonly gatewayInstance: string;
  readonly sessionKind: 'anonymous' | 'guest' | 'registered';
  readonly pageSessionId: string;
  /** Guests and anonymous sessions are always `invisible` (saved users are registered only). */
  readonly visibility: Visibility;
}

export interface ConnectResult {
  /** A new lease: a new online epoch started. */
  readonly created: boolean;
  readonly epoch: number;
  /** The lease returned right after expiring (debounce window). */
  readonly flap: boolean;
  /** The identity had a disconnect grace running: this is a resumption. */
  readonly resumed: boolean;
  readonly visibility: Visibility;
  /** The Transition Detector's verdict: announce "online" to watchers (Online, a new epoch, not a flap). */
  readonly announce: boolean;
}

export interface Lease {
  readonly epoch: number;
  readonly visibility: Visibility;
  readonly since: number;
}

export const subjectId = (s: Subject): string => (s.kind === 'user' ? String(s.userId) : `a${s.hash}`);
const liveKey = (s: Subject): string => (s.kind === 'user' ? 'presence:live' : 'presence:anon');

export const PRESENCE_COUNT_KEY = 'presence:count';
export const leaseKey = (id: string): string => `presence:lease:${id}`;
export const connectionKey = (connectionId: string): string => `connection:${connectionId}`;
export const connectionsByUserKey = (id: string): string => `connection:by-user:${id}`;

export interface PresenceService {
  /** Registers the connection and acquires or refreshes the identity's lease. Also the heartbeat. */
  connect(info: ConnectInfo): Promise<ConnectResult>;
  /** Removes a connection; the last one starts the grace period. Returns true when none is left. */
  disconnect(subject: Subject, connectionId: string): Promise<boolean>;
  /** True while the identity has a live connection opened by that page session (a reload is a new page session). */
  pageIsLive(userId: number, pageSessionId: string): Promise<boolean>;
  /** Visibility Filter: applies a visibility change to a live lease. */
  setVisibility(userId: number, visibility: Visibility): Promise<{ exists: boolean; changed: boolean; epoch: number }>;
  /** Presence withdrawal with no notification (account deletion). */
  withdraw(userId: number): Promise<void>;
  readLease(userId: number): Promise<Lease | null>;
  /** True only for an Online-visibility identity with a live lease. Invisible and offline are the same `false`. */
  isOnline(userId: number): Promise<boolean>;
  /** Phase 6 interface (task 5.4): a uniform boolean, whatever the reason for "no". */
  isAvailableForRequest(userId: number): Promise<boolean>;
  /** Counter Aggregator: prunes expired leases and returns the distinct count. */
  recount(): Promise<number>;
  /** The cached counter, or null when none is cached. */
  cachedCount(): Promise<number | null>;
  /** The presence cleanup job. Returns the subjects removed. */
  sweep(batch?: number): Promise<readonly string[]>;
  readonly settings: PresenceSettings;
}

function parseLease(raw: string | null): Lease | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as Partial<Lease>;
    if ((v.visibility === 'online' || v.visibility === 'invisible') && typeof v.epoch === 'number') {
      return { epoch: v.epoch, visibility: v.visibility, since: Number(v.since ?? 0) };
    }
  } catch {
    // a corrupt lease is treated as no lease
  }
  return null;
}

export function createPresenceService(
  ephemeral: EphemeralStore,
  settings: PresenceSettings = DEFAULT_PRESENCE_SETTINGS,
  now: () => number = () => Date.now(),
): PresenceService {
  const service: PresenceService = {
    settings,
    async connect(info) {
      const id = subjectId(info.subject);
      const anon = info.subject.kind === 'anon';
      const record = JSON.stringify({
        subject: id,
        kind: info.sessionKind,
        gateway: info.gatewayInstance,
        page: info.pageSessionId,
        openedAt: now(),
      });
      const [created, epoch, flap, resumed, visibility] = (await ephemeral.runScript(
        CONNECT_SCRIPT,
        [
          connectionKey(info.connectionId),
          connectionsByUserKey(id),
          leaseKey(id),
          `presence:epoch:${id}`,
          liveKey(info.subject),
          `connection:grace:${id}`,
          `presence:flap:${id}`,
        ],
        [
          record,
          settings.connectionTtlMs,
          settings.leaseTtlMs,
          anon ? 'invisible' : info.visibility,
          now(),
          id,
          settings.epochTtlMs,
          info.connectionId,
          anon ? '1' : '0',
          info.sessionKind === 'guest' ? '1' : '0',
        ],
      )) as [number, number, number, number, string];
      const effective: Visibility = visibility === 'online' ? 'online' : 'invisible';
      return {
        created: created === 1,
        epoch,
        flap: flap === 1,
        resumed: resumed === 1,
        visibility: effective,
        announce: created === 1 && flap !== 1 && !anon && effective === 'online',
      };
    },
    async disconnect(subject, connectionId) {
      const id = subjectId(subject);
      const result = await ephemeral.runScript(
        DISCONNECT_SCRIPT,
        [
          connectionKey(connectionId),
          connectionsByUserKey(id),
          leaseKey(id),
          liveKey(subject),
          `connection:grace:${id}`,
        ],
        [connectionId, settings.graceMs, id, now()],
      );
      return result === 1;
    },
    async pageIsLive(userId, pageSessionId) {
      return (
        (await ephemeral.runScript(PAGE_LIVE_SCRIPT, [connectionsByUserKey(String(userId))], [pageSessionId])) === 1
      );
    },
    async setVisibility(userId, visibility) {
      const id = String(userId);
      const [exists, changed, epoch] = (await ephemeral.runScript(
        SET_VISIBILITY_SCRIPT,
        [leaseKey(id), `presence:epoch:${id}`],
        [visibility, settings.epochTtlMs],
      )) as [number, number, number];
      return { exists: exists === 1, changed: changed === 1, epoch };
    },
    async withdraw(userId) {
      const id = String(userId);
      await ephemeral.runScript(WITHDRAW_SCRIPT, [leaseKey(id), 'presence:live'], [id]);
    },
    async readLease(userId) {
      return parseLease(await ephemeral.get(leaseKey(String(userId))));
    },
    async isOnline(userId) {
      return (await service.readLease(userId))?.visibility === 'online';
    },
    isAvailableForRequest: (userId) => service.isOnline(userId),
    async recount() {
      return Number(
        await ephemeral.runScript(
          COUNT_SCRIPT,
          ['presence:live', 'presence:anon', PRESENCE_COUNT_KEY],
          [now(), settings.countTtlMs],
        ),
      );
    },
    async cachedCount() {
      const raw = await ephemeral.get(PRESENCE_COUNT_KEY);
      if (raw === null) return null;
      const n = Number(raw);
      return Number.isInteger(n) && n >= 0 ? n : null;
    },
    async sweep(batch = 200) {
      const removed: string[] = [];
      for (const key of ['presence:live', 'presence:anon']) {
        const part = (await ephemeral.runScript(SWEEP_SCRIPT, [key], [now(), batch, settings.debounceMs])) as string[];
        removed.push(...part);
      }
      return removed;
    },
  };
  return service;
}
