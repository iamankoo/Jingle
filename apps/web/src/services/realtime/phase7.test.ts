/* eslint-disable @typescript-eslint/no-non-null-assertion -- fakes the test just created */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCES } from '../../domain/types';
import { createObservable } from '../observable';
import type { CallSession, RealtimeConnectionManager, StreamHandle } from '../types';
import { createRealtimeCallController } from './call';
import { createRealChat } from './chat';
import { createRealMediaPipeline } from './media';
import { createPeerConnectionManager, qualityOf, toRtcConfiguration } from './peer';

const CALL = '11111111-2222-4333-8444-555555555555';
const ICE: CallSession['ice'] = {
  servers: [{ urls: ['stun:s'] }, { urls: ['turn:t'], username: 'u', credential: 'c' }],
  relayOnly: false,
  expiresAt: null,
};

/** A realtime manager whose server events the test emits, and whose sent events it records. */
function fakeRealtime() {
  const listeners = new Set<(e: string, d: Record<string, unknown>) => void>();
  const sent: { event: string; data?: Record<string, unknown> }[] = [];
  const realtime: RealtimeConnectionManager = {
    status: createObservable('connected' as never),
    onlineCount: { subscribe: () => () => undefined },
    connect: () => undefined,
    disconnect: () => undefined,
    reconnect: () => undefined,
    send: (event, data) => void sent.push(data === undefined ? { event } : { event, data }),
    subscribe: (l) => (listeners.add(l), () => void listeners.delete(l)),
  };
  return {
    realtime,
    sent,
    emit: (event: string, data: Record<string, unknown> = {}) => listeners.forEach((l) => l(event, data)),
    sentOf: (event: string) => sent.filter((s) => s.event === event),
  };
}

class FakeTrack {
  enabled = true;
  stopped = false;
  readyState: 'live' | 'ended' = 'live';
  private ended: (() => void)[] = [];
  constructor(public kind: 'video' | 'audio') {}
  stop() {
    this.stopped = true;
    this.readyState = 'ended'; // as a real track does, without firing `ended`
  }
  addEventListener(type: string, fn: () => void) {
    if (type === 'ended') this.ended.push(fn);
  }
  end() {
    this.readyState = 'ended';
    this.ended.forEach((f) => f());
  }
}
class FakeStream {
  constructor(public tracks: FakeTrack[] = []) {}
  getTracks() {
    return this.tracks;
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === 'video');
  }
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === 'audio');
  }
  addTrack(t: FakeTrack) {
    this.tracks.push(t);
  }
  removeTrack(t: FakeTrack) {
    this.tracks = this.tracks.filter((x) => x !== t);
  }
}

class FakePc {
  static last: FakePc;
  connectionState = 'new';
  localDescription: { type: string; sdp: string } | null = null;
  remote: { type: string; sdp: string } | null = null;
  candidates: unknown[] = [];
  tracks: unknown[] = [];
  closed = false;
  offers: { iceRestart?: boolean }[] = [];
  config: RTCConfiguration;
  onicecandidate: ((e: { candidate: unknown }) => void) | null = null;
  ontrack: ((e: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  constructor(config: RTCConfiguration) {
    this.config = config;
    FakePc.last = this;
  }
  senders: { track: FakeTrack; replaceTrack: (t: FakeTrack) => Promise<void> }[] = [];
  addTrack(t: unknown) {
    this.tracks.push(t);
    const sender = {
      track: t as FakeTrack,
      replaceTrack: async (next: FakeTrack) => {
        sender.track = next;
      },
    };
    this.senders.push(sender);
  }
  getSenders() {
    return this.senders;
  }
  async createOffer(o?: { iceRestart?: boolean }) {
    this.offers.push(o ?? {});
    return { type: 'offer', sdp: 'offer-sdp' };
  }
  async createAnswer() {
    return { type: 'answer', sdp: 'answer-sdp' };
  }
  async setLocalDescription(d: { type: string; sdp: string }) {
    this.localDescription = d;
  }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    this.remote = d;
  }
  async addIceCandidate(c: unknown) {
    this.candidates.push(c);
  }
  setConfiguration(c: RTCConfiguration) {
    this.config = c;
  }
  iceConnectionState = 'new';
  stats = new Map<string, unknown>();
  async getStats() {
    return this.stats;
  }
  close() {
    this.closed = true;
  }
  setState(s: string) {
    this.connectionState = s;
    this.onconnectionstatechange?.();
  }
}

const localMedia = () => {
  const stream: StreamHandle = {
    id: 'l',
    native: new FakeStream([new FakeTrack('video'), new FakeTrack('audio')]) as never,
  };
  return {
    localStream: createObservable<StreamHandle | null>(stream),
    cameraOn: createObservable(true),
    micOn: createObservable(true),
  };
};
const peerOf = (f: ReturnType<typeof fakeRealtime>, media = localMedia()) =>
  createPeerConnectionManager({
    realtime: f.realtime,
    media,
    createConnection: (c) => new FakePc(c) as never,
    statsIntervalMs: 100_000,
  });
const PEER = { ref: 'ref-1', username: 'Alex' };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('MediaStream', FakeStream);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('peer connection manager (7.3)', () => {
  it('the offerer creates and sends an offer; candidates and the answer flow by call id', async () => {
    const f = fakeRealtime();
    const peer = peerOf(f);
    peer.connect(PEER, { callId: CALL, role: 'offerer', ice: ICE });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.sentOf('signal.offer')[0]!.data).toEqual({ callId: CALL, sdp: 'offer-sdp' });
    expect(FakePc.last.tracks).toHaveLength(2); // the processed video and the microphone
    expect(FakePc.last.config.iceServers).toEqual([
      { urls: ['stun:s'] },
      { urls: ['turn:t'], username: 'u', credential: 'c' },
    ]);
    // A candidate before the answer is held, then applied.
    f.emit('signal.ice_candidate', { callId: CALL, candidate: { candidate: 'cand-1', sdpMid: '0', sdpMLineIndex: 0 } });
    expect(FakePc.last.candidates).toHaveLength(0);
    f.emit('signal.answer', { callId: CALL, sdp: 'remote-answer' });
    await vi.advanceTimersByTimeAsync(0);
    expect(FakePc.last.remote).toEqual({ type: 'answer', sdp: 'remote-answer' });
    expect(FakePc.last.candidates).toHaveLength(1);
    // Local candidates are sent, then the end-of-candidates marker.
    FakePc.last.onicecandidate!({
      candidate: { candidate: 'mine', sdpMid: '0', sdpMLineIndex: 0, usernameFragment: 'x' },
    });
    FakePc.last.onicecandidate!({ candidate: null });
    expect(f.sentOf('signal.ice_candidate').map((s) => (s.data!['candidate'] === null ? null : 'c'))).toEqual([
      'c',
      null,
    ]);
  });

  it('the answerer answers an offer and never offers by itself', async () => {
    const f = fakeRealtime();
    const peer = peerOf(f);
    peer.connect(PEER, { callId: CALL, role: 'answerer', ice: ICE });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.sentOf('signal.offer')).toHaveLength(0);
    f.emit('signal.offer', { callId: CALL, sdp: 'remote-offer' });
    await vi.advanceTimersByTimeAsync(0);
    expect(f.sentOf('signal.answer')[0]!.data).toEqual({ callId: CALL, sdp: 'answer-sdp' });
    // Even a failed connection is restarted by the offerer, not by the answerer.
    FakePc.last.setState('failed');
    await vi.advanceTimersByTimeAsync(5000);
    expect(f.sentOf('signal.offer')).toHaveLength(0);
  });

  it('ignores signaling for any other call', async () => {
    const f = fakeRealtime();
    const peer = peerOf(f);
    peer.connect(PEER, { callId: CALL, role: 'answerer', ice: ICE });
    f.emit('signal.offer', { callId: '99999999-2222-4333-8444-555555555555', sdp: 'x' });
    f.emit('signal.ice_candidate', { callId: 'other', candidate: { candidate: 'c' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(FakePc.last.remote).toBeNull();
    expect(f.sentOf('signal.answer')).toHaveLength(0);
  });

  it('reports call.connected once, and the offerer restarts ICE after a failure or a lasting disconnect', async () => {
    const f = fakeRealtime();
    const peer = peerOf(f);
    peer.connect(PEER, { callId: CALL, role: 'offerer', ice: ICE });
    await vi.advanceTimersByTimeAsync(0);
    FakePc.last.setState('connected');
    FakePc.last.setState('connected');
    expect(f.sentOf('call.connected')).toHaveLength(1);
    FakePc.last.setState('disconnected');
    expect(peer.quality.get()).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(3100);
    expect(FakePc.last.offers.at(-1)).toEqual({ iceRestart: true });
    expect(f.sentOf('signal.offer').at(-1)!.data).toMatchObject({ restart: true });
    FakePc.last.setState('connected');
    expect(peer.quality.get()).toBe('good');
  });

  it('a self-healing disconnect does not restart ICE', async () => {
    const f = fakeRealtime();
    const peer = peerOf(f);
    peer.connect(PEER, { callId: CALL, role: 'offerer', ice: ICE });
    await vi.advanceTimersByTimeAsync(0);
    FakePc.last.setState('connected');
    FakePc.last.setState('disconnected');
    await vi.advanceTimersByTimeAsync(1000);
    FakePc.last.setState('connected');
    await vi.advanceTimersByTimeAsync(5000);
    expect(FakePc.last.offers).toEqual([{}]);
  });

  it("announces camera and microphone changes and shows the peer's", async () => {
    const f = fakeRealtime();
    const media = localMedia();
    const peer = peerOf(f, media);
    peer.connect(PEER, { callId: CALL, role: 'answerer', ice: ICE });
    f.sent.length = 0;
    media.cameraOn.set(false);
    expect(f.sentOf('call.media_state').at(-1)!.data).toEqual({ callId: CALL, cameraOn: false, micOn: true });
    f.emit('call.peer_media_state', { callId: CALL, cameraOn: true, micOn: false });
    expect(peer.peerMedia.get()).toEqual({ cameraOn: true, micOn: false });
  });

  it('refreshes TURN credentials before they expire and applies the fresh ones', async () => {
    const f = fakeRealtime();
    const peer = peerOf(f);
    const ice = { ...ICE, expiresAt: Date.now() + 120_000 };
    peer.connect(PEER, { callId: CALL, role: 'answerer', ice });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(f.sentOf('call.ice_refresh')).toHaveLength(1);
    f.emit('call.ice', {
      callId: CALL,
      ice: { ...ICE, servers: [{ urls: ['turn:new'], username: 'n', credential: 'k' }] },
    });
    expect(FakePc.last.config.iceServers).toEqual([{ urls: ['turn:new'], username: 'n', credential: 'k' }]);
  });

  it('close tears everything down and ignores later signaling', async () => {
    const f = fakeRealtime();
    const peer = peerOf(f);
    peer.connect(PEER, { callId: CALL, role: 'offerer', ice: ICE });
    await vi.advanceTimersByTimeAsync(0);
    const pc = FakePc.last;
    peer.close();
    expect(pc.closed).toBe(true);
    expect(peer.remoteStream.get()).toBeNull();
    f.emit('signal.answer', { callId: CALL, sdp: 'late' });
    expect(pc.remote).toBeNull();
  });

  it('relay-only policy and quality labels', () => {
    expect(toRtcConfiguration({ ...ICE, relayOnly: true }).iceTransportPolicy).toBe('relay');
    expect(toRtcConfiguration(ICE).iceTransportPolicy).toBeUndefined();
    expect(qualityOf(40, 0)).toBe('good');
    expect(qualityOf(300, 0)).toBe('fair');
    expect(qualityOf(900, 0)).toBe('poor');
    expect(qualityOf(40, 0.2)).toBe('poor');
  });
});

describe('a connection state that lags behind the media (WebKit)', () => {
  it('reports the call connected once media has arrived, and only then', async () => {
    const f = fakeRealtime();
    const peer = createPeerConnectionManager({
      realtime: f.realtime,
      media: localMedia(),
      createConnection: (c) => new FakePc(c) as never,
      statsIntervalMs: 1_000,
    });
    peer.connect(PEER, { callId: CALL, role: 'answerer', ice: ICE });
    FakePc.last.connectionState = 'connecting';
    FakePc.last.iceConnectionState = 'connected';
    await vi.advanceTimersByTimeAsync(3_000);
    expect(f.sentOf('call.connected')).toHaveLength(0); // ICE alone is not media
    FakePc.last.stats.set('in', { type: 'inbound-rtp', bytesReceived: 1200 });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(f.sentOf('call.connected')).toHaveLength(1);
    FakePc.last.setState('connected');
    expect(f.sentOf('call.connected')).toHaveLength(1);
    peer.close();
  });
});

describe('video paused while the page is in the background (owner decision 2026-12-20)', () => {
  const fakePage = () => {
    const listeners = new Set<() => void>();
    const page = {
      visibilityState: 'visible' as DocumentVisibilityState,
      addEventListener: (_: string, fn: () => void) => void listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => void listeners.delete(fn),
    };
    const show = (state: DocumentVisibilityState) => {
      page.visibilityState = state;
      listeners.forEach((l) => l());
    };
    return { page: page as never, show, listeners };
  };
  const setup = () => {
    const f = fakeRealtime();
    const view = fakePage();
    const cameraOn = createObservable(true);
    const media = { localStream: createObservable(null), cameraOn, micOn: createObservable(true) };
    const peer = createPeerConnectionManager({
      realtime: f.realtime,
      media,
      page: view.page,
      createConnection: (c) => new FakePc(c) as never,
    });
    peer.connect(PEER, { callId: CALL, role: 'answerer', ice: ICE });
    const last = () => f.sentOf('call.media_state').at(-1)!.data;
    return { f, view, cameraOn, peer, last };
  };

  it('tells the partner when the page is hidden and again when it returns', () => {
    const { view, last } = setup();
    view.show('hidden');
    expect(last()).toEqual({ callId: CALL, cameraOn: true, micOn: true, videoPaused: true });
    view.show('visible');
    expect(last()).toEqual({ callId: CALL, cameraOn: true, micOn: true });
  });

  it('a camera that is off is off, not paused; closing the call stops listening', () => {
    const { view, cameraOn, peer, last } = setup();
    cameraOn.set(false);
    view.show('hidden');
    expect(last()).toEqual({ callId: CALL, cameraOn: false, micOn: true });
    peer.close();
    expect(view.listeners.size).toBe(0);
  });

  it('shows what the partner reports and clears it when video resumes', () => {
    const { f, peer } = setup();
    f.emit('call.peer_media_state', { callId: CALL, cameraOn: true, micOn: true, videoPaused: true });
    expect(peer.peerMedia.get().videoPaused).toBe(true);
    f.emit('call.peer_media_state', { callId: CALL, cameraOn: true, micOn: true });
    expect(peer.peerMedia.get().videoPaused).toBeUndefined();
  });
});

describe('media failure recovery (D5)', () => {
  const connected = async (role: 'offerer' | 'answerer') => {
    const f = fakeRealtime();
    const peer = peerOf(f);
    const failed = vi.fn();
    peer.onMediaFailed!(failed);
    peer.connect(PEER, { callId: CALL, role, ice: ICE });
    await vi.advanceTimersByTimeAsync(0);
    FakePc.last.setState('connected');
    return { f, peer, failed };
  };

  it('gives the call up after 30 seconds without media, restarting ICE while it waits', async () => {
    const { f, failed } = await connected('offerer');
    const before = f.sentOf('signal.offer').length;
    FakePc.last.setState('failed');
    await vi.advanceTimersByTimeAsync(29_000);
    expect(failed).not.toHaveBeenCalled();
    expect(f.sentOf('signal.offer').length).toBeGreaterThan(before + 1);
    FakePc.last.setState('connecting'); // a restart in progress does not extend the window
    FakePc.last.setState('failed');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failed).toHaveBeenCalledWith(CALL);
  });

  it('retries the ICE restart every 10 seconds while the media is down', async () => {
    const { f } = await connected('offerer');
    FakePc.last.setState('failed');
    await vi.advanceTimersByTimeAsync(0);
    const restarts = () => f.sentOf('signal.offer').length;
    const first = restarts();
    await vi.advanceTimersByTimeAsync(9_999);
    expect(restarts()).toBe(first);
    await vi.advanceTimersByTimeAsync(1);
    expect(restarts()).toBe(first + 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(restarts()).toBe(first + 2);
  });

  it('does not give up when the media returns, on either side of the call', async () => {
    const { failed } = await connected('answerer');
    FakePc.last.setState('disconnected');
    await vi.advanceTimersByTimeAsync(20_000);
    FakePc.last.setState('connected');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(failed).not.toHaveBeenCalled();
    FakePc.last.setState('disconnected'); // a new outage gets a new full window
    await vi.advanceTimersByTimeAsync(30_000);
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it('leaves a call that never connected to the server, and forgets the window when closed', async () => {
    const f = fakeRealtime();
    const peer = peerOf(f);
    const failed = vi.fn();
    peer.onMediaFailed!(failed);
    peer.connect(PEER, { callId: CALL, role: 'answerer', ice: ICE });
    FakePc.last.setState('failed');
    await vi.advanceTimersByTimeAsync(60_000);
    FakePc.last.setState('connected');
    FakePc.last.setState('disconnected');
    peer.close();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(failed).not.toHaveBeenCalled();
  });

  it('ends the call with a neutral reason, and repeats it after a reconnect that lost it', () => {
    const f = fakeRealtime();
    let fail: (callId: string) => void = () => undefined;
    const controller = createRealtimeCallController({
      realtime: f.realtime,
      peer: {
        connect: vi.fn(),
        close: vi.fn(),
        resume: vi.fn(),
        onMediaFailed: (l) => ((fail = l), () => undefined),
      },
      chat: { clear: vi.fn() },
      recent: { add: vi.fn() },
    });
    const match = { callId: CALL, role: 'offerer', peer: PEER, ice: ICE };
    f.emit('match.found', match);
    fail('another-call');
    expect(controller.state.get().status).toBe('active');
    fail(CALL);
    expect(controller.state.get()).toMatchObject({ status: 'ended', endedReason: 'connection-lost' });
    expect(f.sentOf('call.end').at(-1)?.data).toEqual({ callId: CALL, reason: 'media_failed' });
    f.emit('match.state', { state: 'in_call', match });
    expect(f.sentOf('call.end')).toHaveLength(2);
    expect(f.sentOf('call.end').at(-1)?.data).toEqual({ callId: CALL, reason: 'media_failed' });
  });
});

describe('real chat (7.9)', () => {
  const start = () => {
    const f = fakeRealtime();
    const chat = createRealChat({ realtime: f.realtime, deliveryWindowMs: 7000 });
    f.emit('match.found', { callId: CALL });
    return { f, chat };
  };

  it('sends text with a client id, shows sent only once the peer has it, and clears at call end', () => {
    const { f, chat } = start();
    chat.send('  hello  ');
    const out = f.sentOf('chat.send')[0]!.data!;
    expect(out).toMatchObject({ callId: CALL, text: 'hello' });
    expect(String(out['clientMsgId'])).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(chat.messages.get()[0]!.status).toBe('sending');
    f.emit('chat.ack', { clientMsgId: out['clientMsgId'], status: 'sent', messageId: '1' });
    expect(chat.messages.get()[0]!.status).toBe('sending'); // accepted by the server, not yet at the peer
    f.emit('chat.delivered', { callId: CALL, clientMsgId: out['clientMsgId'] });
    expect(chat.messages.get()[0]!.status).toBe('sent');
    vi.advanceTimersByTime(10_000);
    expect(f.sentOf('chat.send')).toHaveLength(1); // confirmed: not sent again
    f.emit('call.ended', { callId: CALL, reason: 'peer_left' });
    expect(chat.messages.get()).toEqual([]);
  });

  it('repeats an unconfirmed message, fails it after the window, and Retry reuses the same client id', () => {
    const { f, chat } = start();
    chat.send('hi');
    const id = f.sentOf('chat.send')[0]!.data!['clientMsgId'];
    vi.advanceTimersByTime(6500);
    expect(f.sentOf('chat.send')).toHaveLength(3);
    expect(chat.messages.get()[0]!.status).toBe('sending');
    vi.advanceTimersByTime(600);
    expect(chat.messages.get()[0]!.status).toBe('failed');
    vi.advanceTimersByTime(10_000);
    expect(f.sentOf('chat.send')).toHaveLength(3); // given up: nothing more is sent by itself
    chat.retry(chat.messages.get()[0]!.id);
    expect(f.sentOf('chat.send')).toHaveLength(4);
    expect(f.sentOf('chat.send').every((s) => s.data!['clientMsgId'] === id)).toBe(true);
  });

  it('sends unconfirmed messages again as soon as the connection is back, in order', () => {
    const { f, chat } = start();
    chat.send('one');
    chat.send('two');
    f.emit('session.ready', { kind: 'registered' });
    expect(f.sentOf('chat.send').map((s) => s.data!['text'])).toEqual(['one', 'two', 'one', 'two']);
  });

  it('confirms every copy it receives and shows it once', () => {
    const { f, chat } = start();
    const copy = { callId: CALL, messageId: '1', clientMsgId: 'peer-msg-0001', text: 'yo', serverTs: 1000 };
    f.emit('chat.message', copy);
    f.emit('chat.message', { ...copy, messageId: '2' });
    expect(chat.messages.get().map((m) => m.text)).toEqual(['yo']);
    expect(f.sentOf('chat.delivered')).toHaveLength(2);
  });

  it('works in a call that was recovered after a reconnect', () => {
    const f = fakeRealtime();
    const chat = createRealChat({ realtime: f.realtime });
    f.emit('match.state', { state: 'in_call', match: { callId: CALL } });
    chat.send('hello');
    expect(f.sentOf('chat.send')[0]!.data).toMatchObject({ callId: CALL });
    f.emit('match.state', { state: 'in_call', match: { callId: CALL } });
    expect(chat.messages.get()).toHaveLength(1); // the same call keeps its transcript
  });

  it('a rejected message is shown as failed', () => {
    const { f, chat } = start();
    chat.send('x');
    f.emit('chat.ack', {
      clientMsgId: f.sentOf('chat.send')[0]!.data!['clientMsgId'],
      status: 'rejected',
      reason: 'rate_limited',
    });
    expect(chat.messages.get()[0]!.status).toBe('failed');
  });

  it("shows the peer's messages and typing, and ignores another call", () => {
    const { f, chat } = start();
    f.emit('chat.message', { callId: CALL, messageId: '4', text: 'yo', serverTs: 1000 });
    f.emit('chat.message', { callId: 'other', messageId: '5', text: 'nope', serverTs: 1001 });
    expect(chat.messages.get().map((m) => m.text)).toEqual(['yo']);
    f.emit('chat.typing', { callId: CALL });
    expect(chat.peerTyping.get()).toBe(true);
    vi.advanceTimersByTime(3100);
    expect(chat.peerTyping.get()).toBe(false);
  });

  it('cannot send once the call ended', () => {
    const { f, chat } = start();
    f.emit('call.ended', { callId: CALL, reason: 'left' });
    chat.send('late');
    expect(f.sentOf('chat.send')).toHaveLength(0);
  });

  it('throttles typing notifications', () => {
    const { f, chat } = start();
    chat.notifyTyping();
    chat.notifyTyping();
    expect(f.sentOf('chat.typing')).toHaveLength(1);
  });
});

describe('call controller (7.4, 7.10)', () => {
  const make = () => {
    const f = fakeRealtime();
    const connect = vi.fn();
    const close = vi.fn();
    const add = vi.fn();
    const controller = createRealtimeCallController({
      realtime: f.realtime,
      peer: { connect, close },
      chat: { clear: vi.fn() },
      recent: { add },
    });
    return { f, controller, connect, close, add };
  };
  const found = (f: ReturnType<typeof fakeRealtime>) =>
    f.emit('match.found', { callId: CALL, role: 'offerer', peer: PEER, ice: ICE });

  it('match.found hands the call id, role and ICE servers to the peer connection', () => {
    const { f, controller, connect } = make();
    controller.beginFind(DEFAULT_PREFERENCES);
    found(f);
    expect(connect).toHaveBeenCalledWith(PEER, { callId: CALL, role: 'offerer', ice: ICE });
    expect(controller.state.get()).toMatchObject({ status: 'active', peer: PEER });
  });

  it('Next ends the call, and searches again only after the server confirms the end', () => {
    const { f, controller } = make();
    controller.beginFind(DEFAULT_PREFERENCES);
    found(f);
    f.sent.length = 0;
    controller.next();
    expect(f.sent.map((s) => s.event)).toEqual(['call.next']);
    expect(controller.state.get().status).toBe('searching');
    f.emit('call.ended', { callId: CALL, reason: 'next', recent: { ref: 'r-1', username: 'Alex' } });
    expect(f.sent.map((s) => s.event)).toEqual(['call.next', 'match.join']);
  });

  it("adds the server's recent entry, and only when the server sent one", () => {
    const { f, controller, add } = make();
    controller.beginFind(DEFAULT_PREFERENCES);
    found(f);
    f.emit('call.ended', { callId: CALL, reason: 'peer_left', recent: { ref: 'r-2', username: 'Alex' } });
    expect(add).toHaveBeenCalledWith({ ref: 'r-2', username: 'Alex' });
    expect(controller.state.get()).toMatchObject({ status: 'ended', endedReason: 'peer-left' });
    const second = make();
    second.controller.beginFind(DEFAULT_PREFERENCES);
    found(second.f);
    second.f.emit('call.ended', { callId: CALL, reason: 'connect_timeout' });
    expect(second.add).not.toHaveBeenCalled();
  });

  it("ending the call myself shows the ended screen at once and still records the server's entry", () => {
    const { f, controller, add } = make();
    controller.beginFind(DEFAULT_PREFERENCES);
    found(f);
    controller.endCall();
    expect(controller.state.get()).toMatchObject({ status: 'ended', endedReason: 'ended-by-me' });
    f.emit('call.ended', { callId: CALL, reason: 'left', recent: { ref: 'r-3', username: 'Alex' } });
    expect(add).toHaveBeenCalledWith({ ref: 'r-3', username: 'Alex' });
    expect(controller.state.get().endedReason).toBe('ended-by-me');
  });
});

describe('call state recovery after a reconnect', () => {
  const MATCH = { callId: CALL, role: 'offerer', peer: PEER, ice: ICE };
  const make = () => {
    const f = fakeRealtime();
    const peer = { connect: vi.fn(), close: vi.fn(), resume: vi.fn() };
    const add = vi.fn();
    const controller = createRealtimeCallController({
      realtime: f.realtime,
      peer,
      chat: { clear: vi.fn() },
      recent: { add },
    });
    const state = (data: Record<string, unknown>) => f.emit('match.state', data);
    return { f, controller, peer, add, state };
  };

  it('asks for the server state on every ready and resync, except without an identity', () => {
    const { f } = make();
    f.emit('session.ready', { kind: 'anonymous' });
    expect(f.sentOf('match.state')).toEqual([]);
    f.emit('session.ready', { kind: 'registered' });
    f.emit('session.resync');
    expect(f.sentOf('match.state')).toHaveLength(2);
  });

  it('applies a missed match.found', () => {
    const { controller, peer, state } = make();
    controller.beginFind(DEFAULT_PREFERENCES);
    state({ state: 'reserved', match: MATCH });
    expect(peer.connect).toHaveBeenCalledWith(PEER, { callId: CALL, role: 'offerer', ice: ICE });
    expect(controller.state.get().status).toBe('active');
  });

  it('keeps the running peer connection when the server holds the same call', () => {
    const { f, peer, state } = make();
    f.emit('match.found', MATCH);
    state({ state: 'in_call', match: MATCH });
    expect(peer.connect).toHaveBeenCalledTimes(1);
    expect(peer.resume).toHaveBeenCalledTimes(1);
  });

  it('applies a missed call.ended, with its Recent Users entry', () => {
    const { f, controller, peer, add, state } = make();
    f.emit('match.found', MATCH);
    f.emit('session.ready', { kind: 'registered' });
    expect(f.sentOf('match.state').at(-1)?.data).toEqual({ callId: CALL });
    state({ state: 'idle', ended: { callId: CALL, reason: 'peer_left', recent: { ref: 'r-1', username: 'Alex' } } });
    expect(peer.close).toHaveBeenCalled();
    expect(add).toHaveBeenCalledWith({ ref: 'r-1', username: 'Alex' });
    expect(controller.state.get()).toMatchObject({ status: 'ended', endedReason: 'peer-left' });
  });

  it('searches again when the join or the whole call was lost', () => {
    const { f, controller, state } = make();
    controller.beginFind(DEFAULT_PREFERENCES);
    state({ state: 'idle' });
    expect(f.sentOf('match.join')).toHaveLength(2);
    expect(controller.state.get().status).toBe('searching');
  });

  it('does not end a later call because of an earlier, confirmed cancel', () => {
    const { f, controller, peer, state } = make();
    controller.beginFind(DEFAULT_PREFERENCES);
    controller.cancelFind();
    f.emit('match.cancelled');
    state({ state: 'reserved', match: MATCH }); // an accepted request whose match.found was missed
    expect(f.sentOf('call.end')).toEqual([]);
    expect(peer.connect).toHaveBeenCalledTimes(1);
  });

  it('only says so in a tab that does not own the search or call, and starts nothing by itself', () => {
    const { f, controller, peer, state } = make();
    controller.beginFind(DEFAULT_PREFERENCES);
    f.emit('error', { code: 'other_tab' });
    expect(controller.state.get().status).toBe('elsewhere');
    f.emit('call.elsewhere', { active: false });
    expect(controller.state.get().status).toBe('idle');
    f.emit('call.elsewhere', { active: true });
    state({ state: 'other_tab' });
    expect(controller.state.get().status).toBe('elsewhere');
    expect(peer.connect).not.toHaveBeenCalled();
    expect(f.sentOf('match.join')).toHaveLength(1);
    expect(f.sentOf('match.cancel')).toEqual([]);
  });

  it('ignores an elsewhere notice while this tab is the one in the call', () => {
    const { f, controller } = make();
    f.emit('match.found', MATCH);
    f.emit('call.elsewhere', { active: true });
    expect(controller.state.get().status).toBe('active');
  });

  it('repeats an end or a cancel that the old connection lost', () => {
    const ended = make();
    ended.f.emit('match.found', MATCH);
    ended.controller.endCall();
    ended.state({ state: 'in_call', match: MATCH });
    expect(ended.f.sentOf('call.end')).toHaveLength(2);
    expect(ended.peer.connect).toHaveBeenCalledTimes(1);

    const cancelled = make();
    cancelled.controller.beginFind(DEFAULT_PREFERENCES);
    cancelled.controller.cancelFind();
    cancelled.state({ state: 'queued', stage: 'preferred' });
    expect(cancelled.f.sentOf('match.cancel')).toHaveLength(2);
  });
});

describe('real media pipeline (7.5, 7.6)', () => {
  const make = (fail?: string) => {
    const tracks: FakeTrack[] = [];
    const getUserMedia = vi.fn(async (c: MediaStreamConstraints) => {
      if (fail) throw Object.assign(new Error(fail), { name: fail });
      const out = new FakeStream();
      if (c.video) out.addTrack(new FakeTrack('video'));
      if (c.audio) out.addTrack(new FakeTrack('audio'));
      tracks.push(...out.tracks);
      return out as never;
    });
    const enhancer = {
      track: new FakeTrack('video'),
      setSource: vi.fn(),
      releaseSource: vi.fn(),
      setSettings: vi.fn(),
      onTier: vi.fn(),
      onContext: vi.fn(),
      stop: vi.fn(),
    };
    const media = createRealMediaPipeline({
      devices: { getUserMedia } as never,
      createEnhancer: (() => enhancer) as never,
    });
    return { media, getUserMedia, tracks, enhancer };
  };

  it('sends the raw camera while the canvas is lost and the processed track again afterwards (D7)', async () => {
    const { media, tracks, enhancer } = make();
    await media.requestPermissions();
    const context = enhancer.onContext.mock.calls[0]![0] as (lost: boolean) => void;
    const camera = tracks.find((t) => t.kind === 'video')!;
    const sent = () => media.localStream.get()!.native.getVideoTracks()[0] as unknown as FakeTrack;
    expect(sent()).toBe(enhancer.track);
    const f = fakeRealtime();
    peerOf(f, media as never).connect(PEER, { callId: CALL, role: 'answerer', ice: ICE });
    context(true);
    expect(sent()).toBe(camera);
    expect(FakePc.last.senders[0]!.track).toBe(camera); // swapped in the sender, no new connection
    context(false);
    expect(sent()).toBe(enhancer.track);
    expect(FakePc.last.senders[0]!.track).toBe(enhancer.track);
  });

  it('never sends the camera while it is off, in either mode', async () => {
    const { media, tracks, enhancer } = make();
    await media.requestPermissions();
    const context = enhancer.onContext.mock.calls[0]![0] as (lost: boolean) => void;
    const camera = tracks.find((t) => t.kind === 'video')!;
    const sent = () => media.localStream.get()!.native.getVideoTracks()[0] as unknown as FakeTrack;
    media.setCameraOn(false);
    context(true);
    expect(sent().enabled).toBe(false);
    context(false);
    expect(sent().enabled).toBe(false);
    expect(camera.enabled).toBe(true); // the enhancer's input is restored; nothing raw is being sent
    context(true);
    media.setCameraOn(true);
    await vi.advanceTimersByTimeAsync(0);
    const reopened = tracks.at(-1)!;
    expect(reopened).not.toBe(camera);
    expect(sent()).toBe(reopened);
    expect(reopened.enabled).toBe(true);
  });

  it('asks for the camera and microphone only when requestPermissions is called', async () => {
    const { media, getUserMedia } = make();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(await media.requestPermissions()).toBe('granted');
    expect(getUserMedia).toHaveBeenCalledTimes(1);
    expect(media.localStream.get()?.native.getTracks()).toHaveLength(2);
  });

  it('permission denied (or no device) leaves nothing running', async () => {
    const { media, tracks } = make('NotAllowedError');
    expect(await media.requestPermissions()).toBe('denied');
    expect(media.permission.get()).toBe('denied');
    expect(media.localStream.get()).toBeNull();
    expect(tracks).toHaveLength(0);
  });

  it('camera off and mute disable the tracks; stop releases every device', async () => {
    const { media, tracks, enhancer } = make();
    await media.requestPermissions();
    media.setCameraOn(false);
    media.setMicOn(false);
    const out = media.localStream.get()!.native as unknown as FakeStream;
    expect(out.getVideoTracks()[0]!.enabled).toBe(false);
    expect(out.getAudioTracks()[0]!.enabled).toBe(false);
    media.stop();
    expect(tracks.every((t) => t.stopped)).toBe(true);
    expect(enhancer.stop).toHaveBeenCalled();
    expect(media.permission.get()).toBe('unknown');
    expect(media.localStream.get()).toBeNull();
  });

  it('an unplugged device is reported and shown as off', async () => {
    const { media, tracks } = make();
    await media.requestPermissions();
    tracks.find((t) => t.kind === 'video')!.end();
    expect(media.deviceLost.get()).toBe(true);
    expect(media.cameraOn.get()).toBe(false);
  });

  it('switching camera replaces the source and keeps the outgoing stream', async () => {
    const { media, enhancer } = make();
    await media.requestPermissions();
    const before = media.localStream.get();
    media.switchCamera();
    await vi.advanceTimersByTimeAsync(0);
    expect(enhancer.setSource).toHaveBeenCalledTimes(1);
    expect(media.facing.get()).toBe('back');
    expect(media.localStream.get()).toBe(before);
  });

  describe('camera off releases the camera (owner decision 2026-12-20)', () => {
    const cameras = (tracks: FakeTrack[]) => tracks.filter((t) => t.kind === 'video');

    it('closes the camera when off and opens a new one into the same outgoing track when on', async () => {
      const { media, getUserMedia, tracks, enhancer } = make();
      await media.requestPermissions();
      const f = fakeRealtime();
      peerOf(f, media as never).connect(PEER, { callId: CALL, role: 'offerer', ice: ICE });
      await vi.advanceTimersByTimeAsync(0);
      const before = media.localStream.get()!.native.getVideoTracks()[0];
      media.setCameraOn(false);
      expect(cameras(tracks)[0]!.stopped).toBe(true);
      expect(enhancer.releaseSource).toHaveBeenCalledTimes(1);
      expect(tracks.find((t) => t.kind === 'audio')!.stopped).toBe(false);
      media.setCameraOn(true);
      expect(media.cameraOn.get()).toBe(false); // not on until the browser has delivered it
      await vi.advanceTimersByTimeAsync(0);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(media.cameraOn.get()).toBe(true);
      expect(media.deviceLost.get()).toBe(false);
      expect(enhancer.setSource).toHaveBeenCalledWith(cameras(tracks)[1]);
      expect(media.localStream.get()!.native.getVideoTracks()[0]).toBe(before);
      expect(f.sentOf('signal.offer')).toHaveLength(1); // no renegotiation
    });

    it('switching the camera while it is off opens nothing, and the chosen side is used later', async () => {
      const { media, getUserMedia } = make();
      await media.requestPermissions();
      media.setCameraOn(false);
      media.switchCamera();
      await vi.advanceTimersByTimeAsync(0);
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(media.facing.get()).toBe('back');
      media.setCameraOn(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(getUserMedia.mock.calls[1]![0]).toMatchObject({ video: { facingMode: 'environment' } });
    });

    it('closes a camera that arrives after it was switched off again', async () => {
      const { media, tracks } = make();
      await media.requestPermissions();
      media.setCameraOn(false);
      media.setCameraOn(true);
      media.setCameraOn(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(media.cameraOn.get()).toBe(false);
      expect(cameras(tracks).every((t) => t.stopped)).toBe(true);
    });

    it('a muted microphone does not make the closed camera look lost', async () => {
      const { media, tracks } = make();
      await media.requestPermissions();
      media.setCameraOn(false);
      tracks.find((t) => t.kind === 'audio')!.end();
      media.setMicOn(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(media.deviceLost.get()).toBe(false);
      expect(media.cameraOn.get()).toBe(false);
    });
  });

  describe('camera and microphone controls (OD-33)', () => {
    const connected = async () => {
      const made = make();
      await made.media.requestPermissions();
      const f = fakeRealtime();
      const peer = peerOf(f, made.media as never);
      const join = () => peer.connect(PEER, { callId: CALL, role: 'answerer', ice: ICE });
      const states = () => f.sentOf('call.media_state').map((s) => [s.data!['cameraOn'], s.data!['micOn']]);
      const sent = (kind: 'video' | 'audio') => FakePc.last.senders.find((s) => s.track.kind === kind)!.track;
      return { ...made, f, peer, join, states, sent };
    };

    it('starts with both on and carries a choice made while searching into the match', async () => {
      const { media, join, states, sent } = await connected();
      expect([media.cameraOn.get(), media.micOn.get()]).toEqual([true, true]);
      media.setCameraOn(false);
      join();
      expect(states().at(-1)).toEqual([false, true]);
      expect(sent('video').enabled).toBe(false);
      expect(sent('audio').enabled).toBe(true);
    });

    it('switches each track on its own during a call, on the same connection and capture', async () => {
      const { media, getUserMedia, join, states, sent } = await connected();
      join();
      const pc = FakePc.last;
      media.setMicOn(false);
      expect([sent('video').enabled, sent('audio').enabled]).toEqual([true, false]);
      media.setCameraOn(false);
      media.setMicOn(true);
      expect([sent('video').enabled, sent('audio').enabled]).toEqual([false, true]);
      expect(states().at(-1)).toEqual([false, true]);
      expect(FakePc.last).toBe(pc);
      expect(pc.offers).toHaveLength(0);
      expect(getUserMedia).toHaveBeenCalledTimes(1);
    });

    it('tells the partner the current choice again after a reconnect', async () => {
      const { media, peer, join, states } = await connected();
      join();
      media.setCameraOn(false);
      const before = states().length;
      peer.resume?.();
      expect(states().slice(before)).toEqual([[false, true]]);
    });

    it.each(['video', 'audio'] as const)('opens a lost %s device again when it is switched on', async (kind) => {
      const { media, getUserMedia, tracks, enhancer, join, sent } = await connected();
      join();
      const set = (on: boolean) => (kind === 'video' ? media.setCameraOn(on) : media.setMicOn(on));
      const state = kind === 'video' ? media.cameraOn : media.micOn;
      const lost = tracks.find((t) => t.kind === kind)!;
      lost.end();
      expect(state.get()).toBe(false);
      set(true);
      expect(state.get()).toBe(false); // not shown as on before the browser has delivered it
      await vi.advanceTimersByTimeAsync(0);
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(Object.keys(getUserMedia.mock.calls[1]![0])).toEqual([kind]);
      expect(state.get()).toBe(true);
      expect(media.deviceLost.get()).toBe(false);
      expect(lost.stopped).toBe(true);
      expect(sent(kind).enabled).toBe(true);
      expect(sent(kind)).toBe(kind === 'video' ? enhancer.track : tracks.at(-1));
    });

    it('stays off and says why when a lost device cannot be opened again', async () => {
      const { media, getUserMedia, tracks } = await connected();
      tracks.find((t) => t.kind === 'audio')!.end();
      getUserMedia.mockRejectedValueOnce(Object.assign(new Error('no'), { name: 'NotAllowedError' }));
      media.setMicOn(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(media.micOn.get()).toBe(false);
      expect(media.deviceLost.get()).toBe(true);
      expect(media.problem.get()).toBe('denied');
      expect(media.cameraOn.get()).toBe(true);
    });

    it.each([
      ['NotAllowedError', 'denied'],
      ['NotFoundError', 'missing'],
      ['NotReadableError', 'busy'],
      ['TypeError', 'failed'],
    ])('names the reason when %s stops the devices opening', async (error, reason) => {
      const { media } = make(error);
      await media.requestPermissions();
      expect(media.problem.get()).toBe(reason);
      expect(media.localStream.get()).toBeNull();
    });

    it.each([
      [['prompt', 'prompt'], 'dismissed'],
      [['granted', 'prompt'], 'dismissed'],
      [['denied', 'prompt'], 'denied'],
      [['granted', 'granted'], 'denied'], // refused by the operating system, not by the person just now
    ])('tells a prompt closed without an answer from a refusal (%j)', async (states, reason) => {
      const queue = [...states];
      const media = createRealMediaPipeline({
        devices: { getUserMedia: () => Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })) },
        permissions: { query: async () => ({ state: queue.shift() }) as PermissionStatus },
      });
      expect(await media.requestPermissions()).toBe('denied');
      expect(media.problem.get()).toBe(reason);
    });

    /** Like many phones: the second camera cannot be opened while the first is held. */
    const phone = async (broken: 'back' | 'both' | null = null) => {
      const h = make();
      await h.media.requestPermissions();
      const open = h.getUserMedia.getMockImplementation()!;
      h.getUserMedia.mockImplementation(async (c: MediaStreamConstraints) => {
        const side = (c.video as MediaTrackConstraints).facingMode === 'environment' ? 'back' : 'front';
        const held = h.tracks.some((t) => t.kind === 'video' && !t.stopped);
        if (held || broken === side || broken === 'both')
          throw Object.assign(new Error('in use'), { name: 'NotReadableError' });
        return open(c);
      });
      h.media.switchCamera();
      await vi.advanceTimersByTimeAsync(0);
      return h;
    };
    const held = (tracks: FakeTrack[]) => tracks.filter((t) => t.kind === 'video' && !t.stopped).length;

    it('releases the camera before opening the other one', async () => {
      const { media, tracks, enhancer } = await phone();
      expect(media.facing.get()).toBe('back');
      expect(held(tracks)).toBe(1);
      expect(enhancer.setSource).toHaveBeenCalledTimes(1);
      expect(media.cameraOn.get()).toBe(true);
    });

    it('takes the previous camera again when the other one cannot be opened', async () => {
      const { media, tracks } = await phone('back');
      expect(media.facing.get()).toBe('front');
      expect(held(tracks)).toBe(1);
      expect(media.cameraOn.get()).toBe(true);
      expect(media.deviceLost.get()).toBe(false);
    });

    it('shows the camera as off when neither camera opens', async () => {
      const { media, tracks } = await phone('both');
      expect(held(tracks)).toBe(0);
      expect(media.cameraOn.get()).toBe(false);
      expect(media.deviceLost.get()).toBe(true);
      expect(media.problem.get()).toBe('busy');
      expect(media.micOn.get()).toBe(true);
    });

    it('closes a device the browser delivers after the call screen was left', async () => {
      const { media, tracks } = make();
      const request = media.requestPermissions();
      media.stop();
      expect(await request).toBe('unknown');
      expect(tracks.every((t) => t.stopped)).toBe(true);
      expect(media.permission.get()).toBe('unknown');
      expect(media.localStream.get()).toBeNull();
    });

    it('opens the devices once however often permission is asked for', async () => {
      const { media, getUserMedia } = make();
      await Promise.all([media.requestPermissions(), media.requestPermissions()]);
      expect(getUserMedia).toHaveBeenCalledTimes(1);
    });
  });

  it('passes the saved enhancement settings to the pipeline', async () => {
    const { media, enhancer } = make();
    await media.requestPermissions();
    media.setEnhancements({ enabled: false } as never);
    expect(enhancer.setSettings).toHaveBeenCalledWith({ enabled: false });
  });
});
