/**
 * Applies the staff-managed runtime configuration (task 8.8) to the running services. Every role reloads the active
 * versions on a short interval and when told to; the modules read their settings at each use, so no restart is needed.
 * A key without a stored version keeps the value the process was started with. If the reload fails, the values in
 * effect stay (an emergency pause already applied is not lifted by an outage).
 */
import { CHANNELS, type EventBus } from '../infra/bus/event-bus.js';
import type { DurableStore } from '../infra/durable/durable-store.js';
import { readActiveConfig, type ConfigValues } from '../modules/admin/index.js';
import type { ChatDeps } from '../modules/chat/index.js';
import type { RequestSettings } from '../modules/connection-requests/index.js';
import type { MatchmakingSettings } from '../modules/matchmaking/index.js';
import type { ModerationLimits } from '../modules/moderation/index.js';

/** How often each process reloads; the longest a change takes to apply if the bus hint is lost. */
export const CONFIG_RELOAD_MS = 2_000;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

export function createRuntimeConfig(deps: {
  readonly durable: DurableStore;
  readonly tunables: {
    readonly matchmaking: MatchmakingSettings;
    readonly chat: NonNullable<ChatDeps['limits']>;
    readonly requests: RequestSettings;
  };
  readonly moderationLimits: ModerationLimits;
}) {
  const matching = deps.tunables.matchmaking as Mutable<MatchmakingSettings>;
  const chat = deps.tunables.chat as Mutable<NonNullable<ChatDeps['limits']>>;
  const requests = deps.tunables.requests as Mutable<RequestSettings>;
  const reports = deps.moderationLimits as Mutable<ModerationLimits>;

  const defaults: ConfigValues = {
    matching: {
      keywordWeight: matching.scoring.keywordWeight,
      genderMax: matching.scoring.genderMax,
      languageMax: matching.scoring.languageMax,
      geographyMax: matching.scoring.geographyMax,
      waitMax: matching.scoring.waitMax,
      rematchCooldownSeconds: Math.round(matching.rematchCooldownMs / 1000),
    },
    product: {
      relaxAfterSeconds: Math.round(matching.scoring.relaxAfterMs / 1000),
      genderMajorShare: matching.scoring.genderMajorShare ?? 0.6,
    },
    limits: {
      chatMessagesPerWindow: chat.messagesPerWindow,
      requestsPerSenderPerHour: requests.perRequesterMax,
      requestsPerPairPerHour: requests.perPairMax,
      reportsPer10Min: reports.reportsPer10Min,
      reportsPerDay: reports.reportsPerDay,
    },
    features: { connectionRequests: true },
    safety: { matchmakingPaused: false },
    keywords: { blocked: [] },
    announcement: { active: false, message: '' },
  };
  let values: ConfigValues = defaults;
  let version = 0;
  let blocked = new Set<string>();

  matching.isKeywordBlocked = (key) => blocked.has(key);
  matching.isPaused = () => values.safety.matchmakingPaused;
  requests.isEnabled = () => values.features.connectionRequests;

  function apply(next: ConfigValues): void {
    values = next;
    blocked = new Set(next.keywords.blocked);
    matching.scoring = {
      ...matching.scoring,
      keywordWeight: next.matching.keywordWeight,
      genderMax: next.matching.genderMax,
      languageMax: next.matching.languageMax,
      geographyMax: next.matching.geographyMax,
      waitMax: next.matching.waitMax,
      relaxAfterMs: next.product.relaxAfterSeconds * 1000,
      genderMajorShare: next.product.genderMajorShare,
    };
    matching.rematchCooldownMs = next.matching.rematchCooldownSeconds * 1000;
    chat.messagesPerWindow = next.limits.chatMessagesPerWindow;
    requests.perRequesterMax = next.limits.requestsPerSenderPerHour;
    requests.perPairMax = next.limits.requestsPerPairPerHour;
    reports.reportsPer10Min = next.limits.reportsPer10Min;
    reports.reportsPerDay = next.limits.reportsPerDay;
  }

  return {
    defaults,
    current: (): ConfigValues => values,
    async reload(): Promise<void> {
      const ticket = ++version;
      const active = await readActiveConfig(deps.durable);
      if (ticket !== version) return; // a newer reload has started: its result wins
      apply({ ...defaults, ...active.values });
    },
  };
}

export type RuntimeConfig = ReturnType<typeof createRuntimeConfig>;

/** Loads now, then keeps reloading. The first load is awaited so a role never serves with a lifted pause. */
export async function startConfigSync(
  runtime: RuntimeConfig,
  onError: (error: unknown) => void,
  bus?: EventBus,
  intervalMs = CONFIG_RELOAD_MS,
): Promise<{ stop(): Promise<void> }> {
  const reload = (): void => void runtime.reload().catch(onError);
  await runtime.reload().catch(onError);
  const timer = setInterval(reload, intervalMs);
  timer.unref();
  // The hint only shortens the delay; polling is what guarantees the change arrives.
  const unsubscribe = await bus?.subscribe(CHANNELS.broadcastConfig, reload).catch((error: unknown) => {
    onError(error);
    return undefined;
  });
  return {
    async stop() {
      clearInterval(timer);
      await unsubscribe?.().catch(() => undefined);
    },
  };
}
