/**
 * Composition of the Phase 3 to 5 services (gateway level: it sits above every module layer
 * and is the only place that wires one module's hooks into another's operations, AD-02).
 * Used by the HTTP API role and by the Background Workers role, so both build the same objects.
 *
 * Wiring decided here:
 *  - login gate:        Identity & Access asks Safety Policy (fail closed);
 *  - sanction effect:   a suspension or ban revokes every session in the sanction's transaction;
 *  - guest retirement:  Social Graph deletes the blocks against the retired guest identity;
 *  - account deletion:  hooks of Profile & Preferences and Social Graph (the purge deletes each
 *                       module's personal data; hiding while pending is computed by queries).
 */
import type { Tunables } from './tunables.js';
import { createRuntimeConfig } from './runtime-config.js';
import { createMetrics, createStats } from '../modules/admin/index.js';
import { anonymizeReporter, createModeration, DEFAULT_MODERATION_LIMITS } from '../modules/moderation/index.js';
import { createHash } from 'node:crypto';
import type { EventBus } from '../infra/bus/event-bus.js';
import type { DurableStore } from '../infra/durable/durable-store.js';
import type { EphemeralStore } from '../infra/ephemeral/ephemeral-store.js';
import type { Logger } from '../observability/logger.js';
import type { Metrics } from '../observability/metrics.js';
import { mergeParticipants, type MergedHooks } from '../modules/account-lifecycle/index.js';
import {
  createIdentityService,
  createReferenceService,
  retireGuest,
  revokeAllSessions,
  sessionCacheKey,
  type IdentityPolicy,
  type KeyedHash,
  type PasswordHasher,
} from '../modules/identity-access/index.js';
import {
  createCallOrchestrator,
  DEFAULT_CALL_SETTINGS,
  NO_ICE,
  purgeCallsOf,
  splitUrls,
  type IceSettings,
} from '../modules/call-orchestrator/index.js';
import { CHAT_LIMITS, createChat, type Chat } from '../modules/chat/index.js';
import {
  createConnectionRequests,
  DEFAULT_REQUEST_SETTINGS,
  purgeRequestsOf,
} from '../modules/connection-requests/index.js';
import { createMatchmaking, DEFAULT_MATCHMAKING_SETTINGS, purgeSearchOf } from '../modules/matchmaking/index.js';
import { createNotificationService } from '../modules/notifications/index.js';
import { createPresenceService } from '../modules/presence/index.js';
import { createProfileService, purgeUserData as purgeProfile } from '../modules/profile-preferences/index.js';
import { createSafetyService } from '../modules/safety-policy/index.js';
import {
  createSocialService,
  deleteBlocksAgainst,
  purgeUserData as purgeSocial,
} from '../modules/social-graph/index.js';

export interface ComposeDeps {
  readonly durable: DurableStore;
  readonly ephemeral: EphemeralStore;
  readonly bus: EventBus;
  readonly policy: IdentityPolicy;
  readonly hasher: PasswordHasher;
  readonly keyedHash: KeyedHash;
  readonly logger: Logger;
  readonly metrics?: Metrics;
  readonly wakeOutbox?: () => Promise<void>;
  /** STUN/TURN (Phase 7). Without it no ICE server is delivered. */
  readonly ice?: IceSettings;
  /** Configured provisional values (D8). Without them every module uses its default. */
  readonly tunables?: Tunables;
}

/** The ICE settings of a loaded configuration. */
export function iceSettingsOf(config: {
  readonly STUN_URLS: string;
  readonly TURN_URLS: string;
  readonly TURN_CREDENTIAL_TTL_S: number;
  readonly ICE_RELAY_ONLY: boolean;
  readonly secrets: { readonly TURN_SHARED_SECRET: string };
}): IceSettings {
  const turnUrls = splitUrls(config.TURN_URLS);
  if (config.ICE_RELAY_ONLY && (turnUrls.length === 0 || config.secrets.TURN_SHARED_SECRET === '')) {
    throw new Error('ICE_RELAY_ONLY needs TURN_URLS and TURN_SHARED_SECRET: without them no call could connect');
  }
  return {
    stunUrls: splitUrls(config.STUN_URLS),
    turnUrls,
    turnSecret: config.secrets.TURN_SHARED_SECRET,
    credentialTtlS: config.TURN_CREDENTIAL_TTL_S,
    relayOnly: config.ICE_RELAY_ONLY,
  };
}

export function composeServices(deps: ComposeDeps) {
  const { durable, ephemeral, logger } = deps;

  const evictRegistered = async (hashes: readonly Buffer[]): Promise<void> => {
    for (const hash of hashes) {
      await ephemeral.del(sessionCacheKey('registered', hash), sessionCacheKey('guest', hash));
    }
  };

  const safety = createSafetyService({
    durable,
    revokeSessions: async (tx, userId) => {
      const registered = (await revokeAllSessions(tx, userId, 'sanction')).map((r) => r.tokenHash);
      // A suspended or banned guest has no login to refuse: the identity is retired, which ends its session.
      const guest = await retireGuest(tx, userId, 'sanction', async (t, id) => void (await deleteBlocksAgainst(t, id)));
      return guest?.tokenHash ? [...registered, guest.tokenHash] : registered;
    },
    evictSessions: evictRegistered,
    ...(deps.wakeOutbox ? { wakeOutbox: deps.wakeOutbox } : {}),
  });

  const social = createSocialService({
    durable,
    ephemeral,
    logger,
    ...(deps.wakeOutbox ? { wakeOutbox: deps.wakeOutbox } : {}),
  });

  const profiles = createProfileService({
    ephemeral,
    ...(deps.tunables ? { defaultIntensity: deps.tunables.enhancementIntensity } : {}),
    durable,
    ...(deps.wakeOutbox ? { wakeOutbox: deps.wakeOutbox } : {}),
  });

  /** Users whose cached block set changed in a purge; refreshed after commit (best effort, the events repair the rest). */
  const lifecycleHooks: MergedHooks = mergeParticipants([
    { name: 'profile-preferences', onPurged: (tx, userId) => purgeProfile(tx, userId) },
    {
      name: 'moderation',
      onPurged: async (tx, userId) => {
        await anonymizeReporter(tx, userId);
      },
    },
    {
      name: 'matching',
      onPurged: async (tx, userId) => {
        await purgeSearchOf(tx, userId);
        await purgeCallsOf(tx, userId);
        await purgeRequestsOf(tx, userId);
      },
    },
    {
      name: 'social-graph',
      onPurged: async (tx, userId) => {
        await purgeSocial(tx, userId);
      },
    },
  ]);

  const identity = createIdentityService({
    durable,
    ephemeral,
    policy: deps.policy,
    hasher: deps.hasher,
    keyedHash: deps.keyedHash,
    logger,
    ...(deps.metrics ? { metrics: deps.metrics } : {}),
    ...(deps.wakeOutbox ? { wakeOutbox: deps.wakeOutbox } : {}),
    loginGate: (userId) => safety.loginVerdict(userId),
    onGuestRetired: async (tx, userId) => {
      await deleteBlocksAgainst(tx, userId);
    },
  });

  // Phase 5: presence and notifications. The gateway, the workers and the HTTP API share these objects.
  const presence = createPresenceService(ephemeral);
  const notifications = createNotificationService({
    durable,
    ephemeral,
    bus: deps.bus,
    presence,
    social,
    logger,
    ...(deps.metrics
      ? {
          onDelivered: () => deps.metrics?.notificationsDelivered.inc(),
          onSkipped: (reason) => deps.metrics?.notificationsSkipped.inc({ reason }),
        }
      : {}),
  });

  // Phase 6: the reservation primitive, the queue and the connection requests. Every role builds the same objects;
  // correctness never depends on which role runs which loop (AD-23).
  const m = deps.metrics;
  const references = createReferenceService(ephemeral);
  // eslint-disable-next-line prefer-const
  let chat: Chat;
  // Always this composition's own copies: the runtime configuration changes them in place.
  const tunables = {
    call: { ...(deps.tunables?.call ?? DEFAULT_CALL_SETTINGS) },
    matchmaking: { ...(deps.tunables?.matchmaking ?? DEFAULT_MATCHMAKING_SETTINGS) },
    chat: { ...(deps.tunables?.chat ?? CHAT_LIMITS) },
    requests: { ...(deps.tunables?.requests ?? DEFAULT_REQUEST_SETTINGS) },
  };
  const moderationLimits = { ...DEFAULT_MODERATION_LIMITS };
  const runtime = createRuntimeConfig({ durable, tunables, moderationLimits });
  const stats = createStats(ephemeral);
  const aggregateMetrics = createMetrics({ durable, stats });
  const moderation = createModeration({
    durable,
    ephemeral,
    safety,
    limits: moderationLimits,
    onReport: () => stats.count('reports_filed'),
    ...(deps.wakeOutbox ? { wakeOutbox: deps.wakeOutbox } : {}),
  });
  const orchestrator = createCallOrchestrator({
    durable,
    settings: tunables.call,
    ephemeral,
    bus: deps.bus,
    logger,
    ice: deps.ice ?? NO_ICE,
    references,
    onEnded: (matchId) => chat.destroy(matchId),
    metrics: {
      reservation: (outcome: string) => {
        if (outcome === 'ok') stats.count('calls_started');
        m?.matchReservations.inc({ outcome });
      },
      callEnded: (reason: string, connectedSeconds?: number) => {
        stats.count('calls_ended');
        if (connectedSeconds !== undefined) {
          stats.count('calls_completed');
          stats.add('call_seconds', connectedSeconds);
        } else {
          stats.count('calls_failed');
        }
        m?.callsEnded.inc({ reason });
      },
      signal: (kind: string, outcome: string) => m?.signals.inc({ kind, outcome }),
    },
  });
  chat = createChat({
    limits: tunables.chat,
    ephemeral,
    bus: deps.bus,
    logger,
    peerOf: async (userId, callId) => (await orchestrator.participantOf(userId, callId))?.peerUserId ?? null,
    peerPageOf: async (userId, callId) => (await orchestrator.participantOf(userId, callId))?.peerPage ?? null,
    ownPageOf: async (userId) => (await orchestrator.liveCallOf(deps.durable, userId))?.ownerPage ?? null,
    ...(m ? { metrics: { message: (outcome: string) => m.chatMessages.inc({ outcome }) } } : {}),
  });
  const matchmaking = createMatchmaking({
    settings: tunables.matchmaking,
    durable,
    ephemeral,
    bus: deps.bus,
    orchestrator,
    social,
    hash: (label, value) => createHash('sha256').update(`${label}:${value}`).digest('hex').slice(0, 24),
    logger,
    metrics: {
      joined: (kind: string) => {
        stats.count('matching_joined');
        m?.matchJoined.inc({ kind });
      },
      matched: (waitMs: number, stage: string) => {
        stats.count('matching_matched');
        m?.matchWait.observe({ stage }, waitMs / 1000);
      },
      relaxed: () => {
        stats.count('matching_relaxed');
        m?.matchRelaxed.inc();
      },
      conflict: () => undefined,
      queueDepth: () => undefined,
    },
  });
  const requests = createConnectionRequests({
    settings: tunables.requests,
    durable,
    bus: deps.bus,
    orchestrator,
    presence,
    social,
    claimSearches: (tx, ids) => matchmaking.claimSearches(tx, ids),
    releaseSearches: (ids) => matchmaking.releaseSearches(ids),
    logger,
    ...(m ? { metrics: { outcome: (outcome: string) => m.requestOutcomes.inc({ outcome }) } } : {}),
  });

  return {
    identity,
    presence,
    orchestrator,
    matchmaking,
    requests,
    notifications,
    profiles,
    social,
    safety,
    lifecycleHooks,
    references,
    chat,
    moderation,
    stats,
    aggregateMetrics,
    runtime,
  };
}

export type ComposedServices = ReturnType<typeof composeServices>;
