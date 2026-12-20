/**
 * Client configuration and UI limits (Phase 2).
 *
 * The continent limit is a product requirement (3.4). Every other limit is a
 * PROVISIONAL UI limit, configurable here, because the owner has not decided it:
 * usernames (OD-03), keywords (OD-32) and chat messages (OD-09). The server is the
 * authority and enforces its own limits in later phases.
 */
import { parseTunables } from './tunables';

export const MAX_CONTINENTS = 3;

export const TUNABLES = parseTunables(import.meta.env);

export const LIMITS = {
  /** Provisional, OD-03. */
  usernameMin: 3,
  usernameMax: 20,
  passwordMin: 10,
  passwordMax: 128,
  /** Provisional, OD-32. */
  keywordMax: 10,
  /** Provisional, OD-32. */
  keywordLength: 30,
  /** Provisional, OD-09. */
  chatMessageMax: TUNABLES.chatMaxChars,
} as const;

/**
 * The development online-count placeholder (AD-22). It is shown only in a
 * non-production build; a production build never shows it (frontend-architecture.md §9).
 */
export const DEV_ONLINE_COUNT_PLACEHOLDER = 100;

export const isProductionBuild = (): boolean => import.meta.env.PROD;

/** Mock panel and prototype wording are shown while the services are mocks (all of Phase 2). */
/** `JINGLE_PUBLIC_API_MODE=real` selects the real session and account services (Phase 3); tests use the mocks. */
export const API_MODE: 'mock' | 'real' = import.meta.env['JINGLE_PUBLIC_API_MODE'] === 'real' ? 'real' : 'mock';
export const USES_MOCK_SERVICES = API_MODE === 'mock';
export const USES_REAL_ACCOUNTS = API_MODE === 'real';

export const showMockPanel = (): boolean =>
  USES_MOCK_SERVICES && (import.meta.env.DEV || import.meta.env['JINGLE_PUBLIC_MOCK_PANEL'] === 'true');
