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
  private ended: (() => void)[] = [];
  constructor(public kind: 'video' | 'audio') {}
  stop() {
    this.stopped = true;
  }
  addEventListener(type: string, fn: () => void) {
    if (type === 'ended') this.ended.push(fn);
  }
  end() {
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
  addTrack(t: unknown) {
    this.tracks.push(t);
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
  async getStats() {
    return new Map<string, unknown>();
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

describe('real chat (7.9)', () => {
  const start = () => {
    const f = fakeRealtime();
    const chat = createRealChat({ realtime: f.realtime, ackTimeoutMs: 1000 });
    f.emit('match.found', { callId: CALL });
    return { f, chat };
  };

  it('sends text to the server with a client id, shows sending then sent, and clears at call end', () => {
    const { f, chat } = start();
    chat.send('  hello  ');
    const out = f.sentOf('chat.send')[0]!.data!;
    expect(out).toMatchObject({ callId: CALL, text: 'hello' });
    expect(String(out['clientMsgId'])).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(chat.messages.get()[0]!.status).toBe('sending');
    f.emit('chat.ack', { clientMsgId: out['clientMsgId'], status: 'sent', messageId: '1' });
    expect(chat.messages.get()[0]!.status).toBe('sent');
    f.emit('call.ended', { callId: CALL, reason: 'peer_left' });
    expect(chat.messages.get()).toEqual([]);
  });

  it('a missing ack fails the message, and Retry reuses the same client id', () => {
    const { f, chat } = start();
    chat.send('hi');
    const id = f.sentOf('chat.send')[0]!.data!['clientMsgId'];
    vi.advanceTimersByTime(1100);
    expect(chat.messages.get()[0]!.status).toBe('failed');
    chat.retry(chat.messages.get()[0]!.id);
    expect(f.sentOf('chat.send')).toHaveLength(2);
    expect(f.sentOf('chat.send')[1]!.data!['clientMsgId']).toBe(id);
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
      setSettings: vi.fn(),
      onTier: vi.fn(),
      stop: vi.fn(),
    };
    const media = createRealMediaPipeline({
      devices: { getUserMedia } as never,
      createEnhancer: (() => enhancer) as never,
    });
    return { media, getUserMedia, tracks, enhancer };
  };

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

  it('passes the saved enhancement settings to the pipeline', async () => {
    const { media, enhancer } = make();
    await media.requestPermissions();
    media.setEnhancements({ enabled: false } as never);
    expect(enhancer.setSettings).toHaveBeenCalledWith({ enabled: false });
  });
});
