/** Turns the configured provisional values (D8) into the settings of the modules that use them. */
import type { EnvValues } from '../config/config.js';
import { DEFAULT_CALL_SETTINGS } from '../modules/call-orchestrator/index.js';
import { CHAT_LIMITS } from '../modules/chat/index.js';
import { DEFAULT_REQUEST_SETTINGS } from '../modules/connection-requests/index.js';
import { DEFAULT_MATCHMAKING_SETTINGS } from '../modules/matchmaking/index.js';

export function tunablesOf(c: EnvValues) {
  return {
    call: { ...DEFAULT_CALL_SETTINGS, connectTimeoutMs: c.CALL_CONNECT_TIMEOUT_S * 1000 },
    matchmaking: {
      ...DEFAULT_MATCHMAKING_SETTINGS,
      rematchCooldownMs: c.MATCH_REMATCH_COOLDOWN_S * 1000,
      scoring: {
        keywordWeight: c.MATCH_WEIGHT_KEYWORD,
        genderMax: c.MATCH_MAX_GENDER,
        languageMax: c.MATCH_MAX_LANGUAGE,
        geographyMax: c.MATCH_MAX_GEOGRAPHY,
        waitMax: c.MATCH_MAX_WAIT,
        waitSaturationMs: c.MATCH_WAIT_SATURATION_S * 1000,
        relaxAfterMs: c.MATCH_RELAX_AFTER_S * 1000,
        relaxedFactor: c.MATCH_RELAXED_FACTOR,
        genderWindow: c.MATCH_GENDER_WINDOW,
        genderMajorShare: 0.6,
      },
    },
    chat: {
      ...CHAT_LIMITS,
      maxChars: c.CHAT_MAX_CHARS,
      messagesPerWindow: c.CHAT_MESSAGES_PER_WINDOW,
      windowMs: c.CHAT_WINDOW_S * 1000,
    },
    requests: {
      ...DEFAULT_REQUEST_SETTINGS,
      ttlMs: c.REQUEST_TTL_S * 1000,
      perRequesterMax: c.REQUEST_MAX_PER_SENDER_PER_HOUR,
      perPairMax: c.REQUEST_MAX_PER_PAIR_PER_HOUR,
      declineCooldownMs: c.REQUEST_DECLINE_COOLDOWN_S * 1000,
    },
    enhancementIntensity: c.ENHANCEMENT_DEFAULT_INTENSITY,
  };
}
export type Tunables = ReturnType<typeof tunablesOf>;
