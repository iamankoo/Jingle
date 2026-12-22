/**
 * Client service interfaces (Phase 2, task 2.8; frontend-architecture.md §3).
 *
 * The UI depends only on these interfaces. Phase 2 supplies mock implementations
 * (./mock); Phases 3 to 7 replace them without changing the UI. Nothing here may
 * persist sensitive state (AD-15): Recent Users, the chat transcript, call state
 * and opaque references live in memory only.
 */
import type {
  ChatMessage,
  EnhancementSettings,
  Identity,
  NetworkQuality,
  Preferences,
  SessionInfo,
  RecentUser,
  UserRef,
  Visibility,
} from '../domain/types';
import type { RegistrationInput, LoginInput } from '../domain/validation';
import type { Observable } from './observable';

// ---------------------------------------------------------------- HTTP client (API operations)

export class ApiError extends Error {
  override readonly name = 'ApiError';
  constructor(
    readonly code:
      | 'unavailable'
      | 'forbidden'
      | 'invalid'
      | 'wrong_password'
      | 'username_taken'
      | 'email_unavailable'
      | 'invalid_credentials'
      | 'throttled'
      | 'age_blocked'
      | 'registered_only'
      | 'deletion_pending'
      | 'not_available'
      | 'not_saveable',
    message: string,
    /** Per-field reasons from the server (for example `{ username: 'taken' }`). */
    readonly fields?: Readonly<Record<string, string>>,
  ) {
    super(message);
  }
}

export interface ConnectionRequest extends UserRef {
  readonly direction: 'incoming' | 'outgoing';
}

/** A saved user: the public projection (username only, OD-22) plus the owner's per-entry notification choice. */
export interface SavedUser extends UserRef {
  readonly notifyOnline: boolean;
}

/** What the server stores for a registered user (Phase 4). Nothing here is about who the user IS (OD-04, OD-05). */
export interface StoredProfile {
  readonly visibility: Visibility;
  readonly notifyOnSavedOnline: boolean;
  readonly enhancements: EnhancementSettings;
  /** The last-used Find People preferences, to pre-fill the form. */
  readonly preferences: Preferences;
}

export interface ProfilePatch {
  readonly enhancements?: EnhancementSettings;
  readonly preferences?: Preferences;
}

export interface DeletionResult {
  /** The identity the server leaves the browser with: anonymous (the real server revokes every session). */
  readonly identity: Identity;
  /** ISO date until which the account can be restored with the current password. */
  readonly recoverUntil: string;
}

export const REPORT_CATEGORIES = [
  'nudity_sexual_content',
  'harassment_bullying',
  'threats_abuse',
  'suspected_underage',
  'spam_advertising',
  'impersonation',
  'scam',
  'other_inappropriate',
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];
export const REPORT_DESCRIPTION_MAX = 500;

export interface ApiClient {
  /** SubmitReport with a call-participant or recent-entry reference (guests and registered users). */
  submitReport(ref: string, category: ReportCategory, description?: string): Promise<void>;
  /** Reason codes of warnings not yet confirmed. */
  listWarnings(): Promise<readonly string[]>;
  acknowledgeWarnings(): Promise<void>;
  /** The current staff announcement, or null. */
  getAnnouncement(): Promise<string | null>;
  /** GetSession: is the age flag set, and who is this. */
  getSession(): Promise<SessionInfo>;
  /** ConfirmAge: the user's self-declaration of being 18 or older. It is never verification. */
  confirmAge(): Promise<SessionInfo>;
  /** The self-declaration of being under 18: the server sets a 24-hour retry deterrent and creates no session. */
  declareUnderage(): Promise<SessionInfo>;
  createGuestIdentity(username: string): Promise<SessionInfo>;
  register(input: RegistrationInput): Promise<SessionInfo>;
  login(input: LoginInput): Promise<SessionInfo>;
  logout(): Promise<SessionInfo>;
  /** GetProfile (registered only). */
  getProfile(): Promise<StoredProfile>;
  /** UpdateProfile: enhancement preferences and/or the last-used Find People preferences with their keywords. */
  saveProfile(patch: ProfilePatch): Promise<StoredProfile>;
  setVisibility(visibility: Visibility): Promise<void>;
  /** The global in-app opt-in for "a saved user comes online" (OD-15). Off by default. */
  setSavedUserNotifications(on: boolean): Promise<void>;
  listSavedUsers(): Promise<readonly SavedUser[]>;
  /** SaveUser from a recent-entry reference (registered users; the target must be registered). */
  saveUser(ref: string): Promise<void>;
  removeSavedUser(ref: string): Promise<void>;
  setSavedUserNotify(ref: string, on: boolean): Promise<void>;
  listBlockedUsers(): Promise<readonly UserRef[]>;
  /** BlockUser from a recent-entry or saved-entry reference. */
  blockUser(ref: string): Promise<void>;
  unblockUser(ref: string): Promise<void>;
  listConnectionRequests(): Promise<readonly ConnectionRequest[]>;
  respondToRequest(ref: string, accept: boolean): Promise<void>;
  /**
   * SendConnectionRequest to a SAVED user (registered senders only). `unavailable` is one uniform answer for every
   * reason the request could not be made, so the sender cannot learn whether the person is invisible, busy or offline.
   */
  sendConnectionRequest(savedRef: string): Promise<'sent' | 'unavailable'>;
  /** Account deletion: requires the current password; starts the 30-day recovery period. */
  requestAccountDeletion(currentPassword: string): Promise<DeletionResult>;
  /** Restoration within the recovery period: current password only (AD-21). */
  restoreAccount(currentPassword: string): Promise<Identity>;
}

// ---------------------------------------------------------------- real-time connection

export type ConnectionStatus = 'connected' | 'reconnecting' | 'disconnected';

/** The live online-count source. Phase 5 replaces the mock with `presence.count`. `null` = unavailable. */
export interface OnlineCountSource {
  subscribe(listener: (count: number | null) => void): () => void;
}

export interface RealtimeConnectionManager {
  readonly status: Observable<ConnectionStatus>;
  /** This tab's random id: the server gives a search, a call and Recent Users references to one tab. */
  readonly pageSessionId?: string;
  readonly onlineCount: OnlineCountSource;
  connect(): void;
  disconnect(): void;
  /**
   * Opens a fresh connection at once when one is wanted. Called when the session changed (login, registration, guest
   * name, logout): a socket opened under the old cookie stays that identity until the gateway's periodic re-validation
   * (up to 30 s), during which the person would have no presence, notifications or matching.
   */
  reconnect(): void;
  /** Sends a client event on the live socket (Phase 6: match.join, match.cancel, call.end). No-op while disconnected. */
  send(event: string, data?: Record<string, unknown>): void;
  /** Every server event, after the manager has handled its own (counts and notifications). */
  subscribe(listener: (event: string, data: Record<string, unknown>) => void): () => void;
}

// ---------------------------------------------------------------- media

export interface StreamHandle {
  readonly id: string;
  /** The browser MediaStream (an empty one for mocks). Bound to <video> elements, never recreated by layout changes. */
  readonly native: MediaStream;
  /** True for the placeholder streams of the prototype mocks (the page then labels them as such). */
  readonly mock?: boolean;
}

export type MediaPermission = 'unknown' | 'granted' | 'denied';
export type CameraFacing = 'front' | 'back';
/** Why the camera or microphone could not be opened: refused, not present, in use or broken, or something else. */
export type MediaProblem = 'denied' | 'dismissed' | 'missing' | 'busy' | 'failed';

export interface MediaPipeline {
  readonly permission: Observable<MediaPermission>;
  readonly localStream: Observable<StreamHandle | null>;
  readonly cameraOn: Observable<boolean>;
  readonly micOn: Observable<boolean>;
  readonly facing: Observable<CameraFacing>;
  /** True after the camera or microphone was unplugged or taken away mid-call. */
  readonly deviceLost: Observable<boolean>;
  /** Why the last attempt to open a device failed; null once the devices work. */
  readonly problem: Observable<MediaProblem | null>;
  /** The enhancement tier in use (3 full to 0 passthrough); null while the pipeline is not running. */
  readonly enhancementTier: Observable<0 | 1 | 2 | 3 | null>;
  /** Asks for camera and microphone permission. Called only after an explicit user action. */
  requestPermissions(): Promise<MediaPermission>;
  setCameraOn(on: boolean): void;
  setMicOn(on: boolean): void;
  switchCamera(): void;
  setEnhancements(settings: EnhancementSettings): void;
  /** Stops capture (leaving the call screen). */
  stop(): void;
}

/** What `match.found` tells a participant about its call: the call id, its role and the ICE servers (Phase 7). */
export interface CallSession {
  readonly callId: string;
  readonly role: 'offerer' | 'answerer';
  readonly ice: IceConfig;
}
export interface IceConfig {
  readonly servers: readonly { urls: readonly string[]; username?: string; credential?: string }[];
  /** OD-08: when true only relay candidates are used. Off unless the owner decides. */
  readonly relayOnly: boolean;
  readonly expiresAt: number | null;
}

export interface PeerMediaState {
  readonly cameraOn: boolean;
  readonly micOn: boolean;
  /** Their camera is on but their page is in the background, so no live picture arrives. */
  readonly videoPaused?: boolean;
}

export interface PeerConnectionManager {
  readonly remoteStream: Observable<StreamHandle | null>;
  readonly quality: Observable<NetworkQuality>;
  /** What the other person has switched off (told over signaling). */
  readonly peerMedia: Observable<PeerMediaState>;
  connect(peer: UserRef, session?: CallSession): void;
  close(): void;
  /** After a signaling reconnect: tells the server again that media is connected. */
  resume?(): void;
  /** Connected media stayed down past the recovery window: the call is to be ended (D5). */
  onMediaFailed?(listener: (callId: string) => void): () => void;
}

// ---------------------------------------------------------------- call lifecycle

/** `elsewhere`: another tab of this person holds the search or call (OD-17). */
export type CallStatus = 'idle' | 'searching' | 'active' | 'ended' | 'elsewhere';

export interface CallState {
  readonly status: CallStatus;
  readonly peer: UserRef | null;
  /** Why the call ended, for the ended screen. */
  readonly endedReason: 'ended-by-me' | 'peer-left' | 'connection-lost' | null;
}

export interface CallController {
  readonly state: Observable<CallState>;
  /** Joins the queue with the preferences. Real matching arrives in Phase 6. */
  beginFind(preferences: Preferences): void;
  cancelFind(): void;
  /** Next: leave this call and search again. Final semantics are open (OD-07). */
  next(): void;
  endCall(): void;
  /** Back to idle (after the ended screen, or when leaving the call screen). */
  reset(): void;
}

// ---------------------------------------------------------------- chat, recent users, notifications

export interface ChatService {
  readonly messages: Observable<readonly ChatMessage[]>;
  readonly peerTyping: Observable<boolean>;
  send(text: string): void;
  retry(id: string): void;
  notifyTyping(): void;
  /** Clears the transcript (call end). */
  clear(): void;
}

export interface RecentUsersStore {
  readonly users: Observable<readonly RecentUser[]>;
  add(user: RecentUser): void;
  /** Clearing recent users never touches saved users. */
  clear(): void;
}

export interface AppNotification {
  readonly id: string;
  readonly kind: 'saved-user-online' | 'connection-request';
  readonly text: string;
  /** The saved-entry reference of the person concerned (never an internal id). */
  readonly ref?: string;
}

export interface NotificationService {
  readonly items: Observable<readonly AppNotification[]>;
  dismiss(id: string): void;
  /** Adds a notification the server pushed (Phase 5). The same id is shown once. */
  push(notification: AppNotification): void;
}

// ---------------------------------------------------------------- mock-only controls

/** Scenario switches used by the mock panel, tests and screenshots. Never part of a real implementation. */
export interface MockScenario {
  readonly list: 'normal' | 'empty' | 'error';
  readonly media: 'grant' | 'deny';
  readonly latencyMs: number;
}

export interface MockControls {
  readonly scenario: Observable<MockScenario>;
  simulateMatch(): void;
  simulatePeerLeft(): void;
  simulatePeerMessage(text: string): void;
  simulatePeerTyping(): void;
  simulateNetwork(quality: NetworkQuality): void;
  simulateNotification(kind: AppNotification['kind']): void;
  failNextMessage(): void;
  /** Number of times a local stream was created: layout changes must not increase it. */
  readonly localStreamsCreated: () => number;
}

export interface Services {
  readonly api: ApiClient;
  readonly realtime: RealtimeConnectionManager;
  readonly media: MediaPipeline;
  readonly peer: PeerConnectionManager;
  readonly call: CallController;
  readonly chat: ChatService;
  readonly recent: RecentUsersStore;
  readonly notifications: NotificationService;
  readonly mock: MockControls;
}
