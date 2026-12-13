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
  UserRef,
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
      | 'age_blocked',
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

export interface ApiClient {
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
  listSavedUsers(): Promise<readonly UserRef[]>;
  removeSavedUser(ref: string): Promise<void>;
  listBlockedUsers(): Promise<readonly UserRef[]>;
  unblockUser(ref: string): Promise<void>;
  listConnectionRequests(): Promise<readonly ConnectionRequest[]>;
  respondToRequest(ref: string, accept: boolean): Promise<void>;
  /** Account deletion: requires the current password; starts the 30-day recovery period. */
  requestAccountDeletion(currentPassword: string): Promise<Identity>;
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
  readonly onlineCount: OnlineCountSource;
  connect(): void;
  disconnect(): void;
}

// ---------------------------------------------------------------- media

export interface StreamHandle {
  readonly id: string;
  /** The browser MediaStream (an empty one for mocks). Bound to <video> elements, never recreated by layout changes. */
  readonly native: MediaStream;
}

export type MediaPermission = 'unknown' | 'granted' | 'denied';
export type CameraFacing = 'front' | 'back';

export interface MediaPipeline {
  readonly permission: Observable<MediaPermission>;
  readonly localStream: Observable<StreamHandle | null>;
  readonly cameraOn: Observable<boolean>;
  readonly micOn: Observable<boolean>;
  readonly facing: Observable<CameraFacing>;
  /** Asks for camera and microphone permission. Called only after an explicit user action. */
  requestPermissions(): Promise<MediaPermission>;
  setCameraOn(on: boolean): void;
  setMicOn(on: boolean): void;
  switchCamera(): void;
  setEnhancements(settings: EnhancementSettings): void;
  /** Stops capture (leaving the call screen). */
  stop(): void;
}

export interface PeerConnectionManager {
  readonly remoteStream: Observable<StreamHandle | null>;
  readonly quality: Observable<NetworkQuality>;
  connect(peer: UserRef): void;
  close(): void;
}

// ---------------------------------------------------------------- call lifecycle

export type CallStatus = 'idle' | 'searching' | 'active' | 'ended';

export interface CallState {
  readonly status: CallStatus;
  readonly peer: UserRef | null;
  /** Why the call ended, for the ended screen. */
  readonly endedReason: 'ended-by-me' | 'peer-left' | null;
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
  readonly users: Observable<readonly UserRef[]>;
  add(user: UserRef): void;
  /** Clearing recent users never touches saved users. */
  clear(): void;
}

export interface AppNotification {
  readonly id: string;
  readonly kind: 'saved-user-online' | 'connection-request';
  readonly text: string;
}

export interface NotificationService {
  readonly items: Observable<readonly AppNotification[]>;
  dismiss(id: string): void;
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
