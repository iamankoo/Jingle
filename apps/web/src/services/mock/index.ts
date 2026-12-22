/**
 * Mock implementations of the client services (Phase 2, task 2.8).
 *
 * These exist so every screen can be built, tested and reviewed before the
 * backend exists. They do NOT pretend to be real: nothing is saved anywhere,
 * no account is created, no match, call or message leaves the browser, and the
 * UI says so. State lives in memory only; no browser storage is used.
 */
import { DEV_ONLINE_COUNT_PLACEHOLDER, isProductionBuild } from '../../config';
import {
  DEFAULT_ENHANCEMENTS,
  DEFAULT_PREFERENCES,
  type ChatMessage,
  type Identity,
  type NetworkQuality,
  type SessionInfo,
  type RecentUser,
  type UserRef,
  type Visibility,
} from '../../domain/types';
import { normalizeUsername } from '../../domain/validation';
import { createObservable } from '../observable';
import {
  ApiError,
  type ApiClient,
  type AppNotification,
  type CallState,
  type CameraFacing,
  type ConnectionRequest,
  type MediaPermission,
  type MockScenario,
  type OnlineCountSource,
  type SavedUser,
  type Services,
  type StoredProfile,
  type StreamHandle,
  type MediaProblem,
} from '../types';

export interface MockOptions {
  /** Defaults to the build mode. A production build never shows the development online-count placeholder (AD-22). */
  readonly production?: boolean;
  readonly scenario?: Partial<MockScenario>;
}

const PEERS = ['Alex', 'Sam', 'Jordan', 'Riley', 'Noor', 'Kai'];
const RECOVERY_MS = 30 * 24 * 60 * 60 * 1000;

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function newStream(id: string): StreamHandle {
  // An empty MediaStream: valid for <video>.srcObject, no camera or microphone involved.
  const native = typeof MediaStream === 'undefined' ? ({} as MediaStream) : new MediaStream();
  return { id, native, mock: true };
}

export function createMockServices(options: MockOptions = {}): Services {
  const production = options.production ?? isProductionBuild();
  const scenario = createObservable<MockScenario>({
    list: 'normal',
    media: 'grant',
    latencyMs: 250,
    ...options.scenario,
  });
  const latency = () => wait(scenario.get().latencyMs);
  let counter = 0;
  const nextId = (prefix: string) => `${prefix}-${++counter}`;

  // ------------------------------------------------------------ api
  let session: SessionInfo = { ageConfirmed: false, identity: { kind: 'anonymous' } };
  let saved: SavedUser[] = [
    { ref: 'u-saved-1', username: 'Maya', notifyOnline: false },
    { ref: 'u-saved-2', username: 'Dev', notifyOnline: false },
    { ref: 'u-saved-3', username: 'Lena', notifyOnline: false },
  ];
  // What the server would store for the registered user. The default visibility is Invisible (OD-14).
  let profile: StoredProfile = {
    visibility: 'invisible',
    notifyOnSavedOnline: false,
    enhancements: DEFAULT_ENHANCEMENTS,
    preferences: DEFAULT_PREFERENCES,
  };
  let blocked: UserRef[] = [{ ref: 'u-blocked-1', username: 'Spammer42' }];
  let requests: ConnectionRequest[] = [
    { ref: 'u-req-1', username: 'Taylor', direction: 'incoming' },
    { ref: 'u-req-2', username: 'Morgan', direction: 'outgoing' },
  ];

  const guardList = async <T>(rows: readonly T[]): Promise<readonly T[]> => {
    await latency();
    const mode = scenario.get().list;
    if (mode === 'error') throw new ApiError('unavailable', 'The service is not reachable right now.');
    return mode === 'empty' ? [] : rows;
  };
  const setIdentity = (identity: Identity): SessionInfo => (session = { ...session, identity });
  const requireRegistered = (): Extract<Identity, { kind: 'registered' }> => {
    if (session.identity.kind !== 'registered') throw new ApiError('forbidden', 'Sign in to use this feature.');
    return session.identity;
  };

  const api: ApiClient = {
    async getSession() {
      await latency();
      return session;
    },
    async confirmAge() {
      await latency();
      session = { ...session, ageConfirmed: true };
      return session;
    },
    async declareUnderage() {
      await latency();
      return { ...session, ageBlocked: true };
    },
    async createGuestIdentity(username) {
      await latency();
      return setIdentity({ kind: 'guest', username: normalizeUsername(username) });
    },
    async register(input) {
      await latency();
      return setIdentity({ kind: 'registered', username: normalizeUsername(input.username), deletion: null });
    },
    async login(input) {
      await latency();
      const username = input.email.split('@')[0] ?? 'member';
      return setIdentity({ kind: 'registered', username, deletion: null });
    },
    async logout() {
      await latency();
      return setIdentity({ kind: 'anonymous' });
    },
    async getProfile() {
      await latency();
      requireRegistered();
      return profile;
    },
    async saveProfile(patch) {
      await latency();
      requireRegistered();
      profile = {
        ...profile,
        ...(patch.enhancements ? { enhancements: patch.enhancements } : {}),
        ...(patch.preferences ? { preferences: patch.preferences } : {}),
      };
      return profile;
    },
    async setVisibility(visibility: Visibility) {
      await latency();
      requireRegistered();
      profile = { ...profile, visibility };
    },
    async setSavedUserNotifications(on) {
      await latency();
      requireRegistered();
      profile = { ...profile, notifyOnSavedOnline: on };
    },
    // The prototype sends nothing and has no staff.
    submitReport: async () => latency(),
    listWarnings: async () => [],
    acknowledgeWarnings: async () => undefined,
    getAnnouncement: async () => null,
    listSavedUsers: () => guardList(saved),
    async saveUser(ref) {
      await latency();
      requireRegistered();
      if (!saved.some((u) => u.ref === ref)) saved = [...saved, { ref, username: `Saved ${ref}`, notifyOnline: false }];
    },
    async removeSavedUser(ref) {
      await latency();
      saved = saved.filter((u) => u.ref !== ref);
    },
    async setSavedUserNotify(ref, on) {
      await latency();
      saved = saved.map((u) => (u.ref === ref ? { ...u, notifyOnline: on } : u));
    },
    listBlockedUsers: () => guardList(blocked),
    async blockUser(ref) {
      await latency();
      requireRegistered();
      if (!blocked.some((u) => u.ref === ref)) blocked = [...blocked, { ref, username: `Blocked ${ref}` }];
    },
    async unblockUser(ref) {
      await latency();
      blocked = blocked.filter((u) => u.ref !== ref);
    },
    listConnectionRequests: () => guardList(requests),
    sendConnectionRequest: async () => 'sent',
    async respondToRequest(ref) {
      await latency();
      requests = requests.filter((r) => r.ref !== ref);
    },
    async requestAccountDeletion(currentPassword) {
      await latency();
      const who = requireRegistered();
      if (currentPassword === '' || currentPassword === 'wrong') {
        throw new ApiError('wrong_password', 'That password is not correct.');
      }
      // The prototype keeps the user signed in with the pending state shown; the real server revokes every session instead.
      const recoverUntil = new Date(Date.now() + RECOVERY_MS).toISOString();
      const identity: Identity = { ...who, deletion: { recoverUntil } };
      setIdentity(identity);
      return { identity, recoverUntil };
    },
    async restoreAccount(currentPassword) {
      await latency();
      const who = requireRegistered();
      if (currentPassword === '' || currentPassword === 'wrong') {
        throw new ApiError('wrong_password', 'That password is not correct.');
      }
      const identity: Identity = { ...who, deletion: null };
      setIdentity(identity);
      return identity;
    },
  };

  // ------------------------------------------------------------ realtime
  const realtimeStatus = createObservable<'connected' | 'reconnecting' | 'disconnected'>('disconnected');
  const onlineCount: OnlineCountSource = {
    subscribe(listener) {
      // AD-22: the placeholder exists only outside production; production shows "unavailable" until Phase 5.
      listener(production ? null : DEV_ONLINE_COUNT_PLACEHOLDER);
      return () => undefined;
    },
  };

  // ------------------------------------------------------------ media
  const permission = createObservable<MediaPermission>('unknown');
  const localStream = createObservable<StreamHandle | null>(null);
  const cameraOn = createObservable(true);
  const micOn = createObservable(true);
  const facing = createObservable<CameraFacing>('front');
  const deviceLost = createObservable(false);
  const enhancementTier = createObservable<0 | 1 | 2 | 3 | null>(null);
  const problem = createObservable<MediaProblem | null>(null);
  let localStreamsCreated = 0;
  const media: Services['media'] = {
    permission,
    localStream,
    cameraOn,
    micOn,
    facing,
    deviceLost,
    enhancementTier,
    problem,
    async requestPermissions() {
      await latency();
      if (scenario.get().media === 'deny') {
        problem.set('denied');
        permission.set('denied');
        return 'denied';
      }
      problem.set(null);
      permission.set('granted');
      if (!localStream.get()) {
        cameraOn.set(true);
        micOn.set(true);
        localStreamsCreated += 1;
        localStream.set(newStream(`local-${localStreamsCreated}`));
      }
      return 'granted';
    },
    setCameraOn: (on) => cameraOn.set(on),
    setMicOn: (on) => micOn.set(on),
    switchCamera: () => facing.update((f) => (f === 'front' ? 'back' : 'front')),
    setEnhancements: () => undefined,
    stop() {
      localStream.set(null);
      permission.set('unknown');
    },
  };

  // ------------------------------------------------------------ peer, chat, recent, notifications
  const remoteStream = createObservable<StreamHandle | null>(null);
  const quality = createObservable<NetworkQuality>('good');
  const peerMedia = createObservable<{ cameraOn: boolean; micOn: boolean }>({ cameraOn: true, micOn: true });
  const peer: Services['peer'] = {
    remoteStream,
    quality,
    peerMedia,
    connect(who) {
      quality.set('good');
      remoteStream.set(newStream(`remote-${who.ref}`));
    },
    close() {
      remoteStream.set(null);
    },
  };

  const messages = createObservable<readonly ChatMessage[]>([]);
  const peerTyping = createObservable(false);
  let failNext = false;
  let typingTimer: ReturnType<typeof setTimeout> | undefined;
  const setStatus = (id: string, status: ChatMessage['status']) =>
    messages.update((all) => all.map((m) => (m.id === id ? { ...m, status } : m)));
  const deliver = async (id: string) => {
    await latency();
    if (failNext) {
      failNext = false;
      setStatus(id, 'failed');
    } else setStatus(id, 'sent');
  };
  const chat: Services['chat'] = {
    messages,
    peerTyping,
    send(text) {
      if (text.trim() === '') return;
      const id = nextId('m');
      messages.update((all) => [...all, { id, from: 'me', text, at: Date.now(), status: 'sending' }]);
      void deliver(id);
    },
    retry(id) {
      setStatus(id, 'sending');
      void deliver(id);
    },
    notifyTyping: () => undefined,
    clear() {
      messages.set([]);
      peerTyping.set(false);
    },
  };

  const recentUsers = createObservable<readonly RecentUser[]>([]);
  const recent: Services['recent'] = {
    users: recentUsers,
    add: (user) => recentUsers.update((all) => [user, ...all.filter((u) => u.ref !== user.ref)]),
    clear: () => recentUsers.set([]),
  };

  const items = createObservable<readonly AppNotification[]>([]);
  const notifications: Services['notifications'] = {
    items,
    dismiss: (id) => items.update((all) => all.filter((n) => n.id !== id)),
    push: (n) => items.update((all) => (all.some((x) => x.id === n.id) ? all : [...all, n])),
  };

  // ------------------------------------------------------------ call
  const callState = createObservable<CallState>({ status: 'idle', peer: null, endedReason: null });
  const call: Services['call'] = {
    state: callState,
    beginFind() {
      callState.set({ status: 'searching', peer: null, endedReason: null });
    },
    cancelFind() {
      callState.set({ status: 'idle', peer: null, endedReason: null });
    },
    next() {
      peer.close();
      chat.clear();
      callState.set({ status: 'searching', peer: null, endedReason: null });
    },
    endCall() {
      const who = callState.get().peer;
      if (who) recent.add({ ...who, saveable: true }); // a completed call joins the page-session Recent Users
      peer.close();
      chat.clear();
      callState.set({ status: 'ended', peer: who, endedReason: 'ended-by-me' });
    },
    reset() {
      peer.close();
      chat.clear();
      callState.set({ status: 'idle', peer: null, endedReason: null });
    },
  };

  // ------------------------------------------------------------ mock controls
  let peerCounter = 0;
  const mock: Services['mock'] = {
    scenario,
    simulateMatch() {
      if (callState.get().status !== 'searching') return;
      const username = PEERS[peerCounter % PEERS.length] ?? 'Alex';
      const who: UserRef = { ref: `mock-peer-${++peerCounter}`, username };
      peer.connect(who);
      callState.set({ status: 'active', peer: who, endedReason: null });
    },
    simulatePeerLeft() {
      const who = callState.get().peer;
      if (callState.get().status !== 'active' || !who) return;
      recent.add({ ...who, saveable: true });
      peer.close();
      chat.clear();
      callState.set({ status: 'ended', peer: who, endedReason: 'peer-left' });
    },
    simulatePeerMessage(text) {
      if (callState.get().status !== 'active') return;
      messages.update((all) => [...all, { id: nextId('m'), from: 'peer', text, at: Date.now(), status: 'sent' }]);
      peerTyping.set(false);
    },
    simulatePeerTyping() {
      if (callState.get().status !== 'active') return;
      peerTyping.set(true);
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => peerTyping.set(false), 3000);
    },
    simulateNetwork: (q) => quality.set(q),
    simulateNotification(kind) {
      const text = kind === 'saved-user-online' ? 'Maya is online.' : 'Taylor sent you a connection request.';
      items.update((all) => [...all, { id: nextId('n'), kind, text }]);
    },
    failNextMessage() {
      failNext = true;
    },
    localStreamsCreated: () => localStreamsCreated,
  };

  return {
    api,
    realtime: {
      status: realtimeStatus,
      onlineCount,
      connect: () => realtimeStatus.set('connected'),
      disconnect: () => realtimeStatus.set('disconnected'),
      reconnect: () => undefined,
      send: () => undefined,
      subscribe: () => () => undefined,
    },
    media,
    peer,
    call,
    chat,
    recent,
    notifications,
    mock,
  };
}
