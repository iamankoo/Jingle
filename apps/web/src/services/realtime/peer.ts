import { createObservable } from '../observable';
import type {
  CallSession,
  IceConfig,
  MediaPipeline,
  PeerConnectionManager,
  PeerMediaState,
  RealtimeConnectionManager,
  StreamHandle,
} from '../types';
import type { NetworkQuality } from '../../domain/types';

/**
 * The real Peer Connection Manager (Phase 7, task 7.3; webrtc-and-media.md).
 *
 * Native browser WebRTC: media flows peer to peer, or through the TURN relay when no direct path exists, and never through an
 * application server. Signaling (offer, answer, candidates) travels over the Realtime Gateway socket and is routed by the
 * server from the call record. The offerer role is assigned by the server in `match.found`; ICE restarts are started by the
 * offerer only, so the two sides can never produce simultaneous offers (no glare).
 *
 * Everything call-scoped is dropped by `close`: the connection, the remote stream, the timers and the credentials.
 */
export interface PeerOptions {
  readonly realtime: Pick<RealtimeConnectionManager, 'send' | 'subscribe'>;
  readonly media: Pick<MediaPipeline, 'localStream' | 'cameraOn' | 'micOn'> &
    Partial<Pick<MediaPipeline, 'enhancementTier'>>;
  /** Defaults to the page's `document`: a hidden page tells the partner that its video is paused. */
  readonly page?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
  /** Test seam. */
  readonly createConnection?: (config: RTCConfiguration) => RTCPeerConnection;
  /** How often connection statistics are sampled. */
  readonly statsIntervalMs?: number;
  /** How long media that was connected may stay down before the call is given up (D5). */
  readonly mediaFailureMs?: number;
}

export const toRtcConfiguration = (ice: IceConfig): RTCConfiguration => ({
  iceServers: ice.servers.map((s) => ({
    urls: [...s.urls],
    ...(s.username !== undefined ? { username: s.username } : {}),
    ...(s.credential !== undefined ? { credential: s.credential } : {}),
  })),
  ...(ice.relayOnly ? { iceTransportPolicy: 'relay' as const } : {}),
});

/** Round-trip time and loss to a quality label. Pure, for tests. */
export function qualityOf(rttMs: number | null, lossRatio: number): NetworkQuality {
  if (rttMs === null) return 'good';
  if (rttMs > 600 || lossRatio > 0.15) return 'poor';
  if (rttMs > 250 || lossRatio > 0.05) return 'fair';
  return 'good';
}

const OFFER_REPEAT_MS = 3_000;
const OFFER_REPEATS = 10;
/** A restart whose connectivity checks already failed is not retried by the browser: ask again while time remains. */
const RESTART_RETRY_MS = 10_000;
export const MEDIA_FAILURE_MS = 30_000;

export function createPeerConnectionManager(options: PeerOptions): PeerConnectionManager {
  const { realtime, media } = options;
  const remoteStream = createObservable<StreamHandle | null>(null);
  const quality = createObservable<NetworkQuality>('good');
  const peerMedia = createObservable<PeerMediaState>({ cameraOn: true, micOn: true });
  const statsMs = options.statsIntervalMs ?? 3000;
  const failureMs = options.mediaFailureMs ?? MEDIA_FAILURE_MS;
  const failureListeners = new Set<(callId: string) => void>();

  let pc: RTCPeerConnection | null = null;
  let session: CallSession | null = null;
  let unsubscribe: (() => void) | null = null;
  let unwatchMedia: (() => void)[] = [];
  let pending: RTCIceCandidateInit[] = [];
  let remoteSet = false;
  let reportedConnected = false;
  let statsTimer: ReturnType<typeof setInterval> | undefined;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let offerTimer: ReturnType<typeof setInterval> | undefined;
  let failureTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setInterval> | undefined;
  let connectStartedAt = 0;
  let connectedAt = 0;
  let qualitySent = false;
  let lastLost = 0;
  let lastReceived = 0;
  let generation = 0;

  const send = (event: string, data: Record<string, unknown>) => realtime.send(event, data);
  const page = options.page ?? (typeof document === 'undefined' ? undefined : document);

  function sendMediaState(): void {
    if (!session) return;
    const cameraOn = media.cameraOn.get();
    send('call.media_state', {
      callId: session.callId,
      cameraOn,
      micOn: media.micOn.get(),
      ...(cameraOn && page?.visibilityState === 'hidden' ? { videoPaused: true } : {}),
    });
  }

  function scheduleRefresh(ice: IceConfig): void {
    clearTimeout(refreshTimer);
    if (ice.expiresAt === null) return;
    // Ask for fresh TURN credentials a minute before these run out (long calls).
    const wait = Math.max(5_000, ice.expiresAt - Date.now() - 60_000);
    refreshTimer = setTimeout(() => {
      if (session) send('call.ice_refresh', { callId: session.callId });
    }, wait);
  }

  async function makeOffer(restart: boolean): Promise<void> {
    const conn = pc;
    const current = session;
    if (!conn || !current) return;
    const mine = generation;
    const offer = await conn.createOffer(restart ? { iceRestart: true } : undefined);
    if (mine !== generation) return;
    await conn.setLocalDescription(offer);
    const extra = restart ? { restart: true } : {};
    send('signal.offer', { callId: current.callId, sdp: offer.sdp ?? '', ...extra });
    // Either side may be reconnecting and miss the offer or the answer: repeat it until the answer arrives.
    clearInterval(offerTimer);
    let repeats = 0;
    offerTimer = setInterval(() => {
      if (mine !== generation || conn.signalingState !== 'have-local-offer' || ++repeats > OFFER_REPEATS) {
        clearInterval(offerTimer);
        return;
      }
      send('signal.offer', { callId: current.callId, sdp: conn.localDescription?.sdp ?? offer.sdp ?? '', ...extra });
    }, OFFER_REPEAT_MS);
  }

  async function onOffer(sdp: string): Promise<void> {
    const conn = pc;
    const current = session;
    if (!conn || !current) return;
    const mine = generation;
    await conn.setRemoteDescription({ type: 'offer', sdp });
    remoteSet = true;
    await flushCandidates(conn);
    const answer = await conn.createAnswer();
    if (mine !== generation) return;
    await conn.setLocalDescription(answer);
    send('signal.answer', { callId: current.callId, sdp: answer.sdp ?? '' });
  }

  async function flushCandidates(conn: RTCPeerConnection): Promise<void> {
    const queued = pending;
    pending = [];
    for (const c of queued) await conn.addIceCandidate(c).catch(() => undefined);
  }

  function reportConnected(): void {
    if (reportedConnected || !session) return;
    reportedConnected = true;
    connectedAt = Date.now();
    send('call.connected', {
      callId: session.callId,
      key: `c-${session.callId.slice(0, 8)}-${Date.now().toString(36)}`,
    });
  }

  /** The outgoing video track changed (raw camera fallback and back): swap it in the sender, without renegotiation. */
  function replaceTracks(): void {
    for (const track of media.localStream.get()?.native.getTracks() ?? []) {
      const sender = pc?.getSenders().find((s) => s.track?.kind === track.kind);
      if (sender && sender.track !== track) void sender.replaceTrack(track).catch(() => undefined);
    }
  }

  function stopFailureWindow(): void {
    clearTimeout(failureTimer);
    clearInterval(retryTimer);
    failureTimer = undefined;
  }

  /**
   * Media that was up has gone down: it gets `failureMs` to come back, restarts included, and then the call is given up.
   * A call that never connected is not covered here: the server ends it with its connection timeout.
   */
  function startFailureWindow(): void {
    if (failureTimer !== undefined || connectedAt === 0 || !session) return;
    const { callId, role } = session;
    const mine = generation;
    failureTimer = setTimeout(() => {
      stopFailureWindow();
      if (mine === generation) failureListeners.forEach((l) => l(callId));
    }, failureMs);
    if (role === 'offerer') {
      retryTimer = setInterval(() => void makeOffer(true).catch(() => undefined), RESTART_RETRY_MS);
    }
  }

  function onConnectionState(): void {
    const conn = pc;
    if (!conn) return;
    switch (conn.connectionState) {
      case 'connected':
        clearTimeout(restartTimer);
        stopFailureWindow();
        quality.set('good');
        reportConnected();
        break;
      case 'disconnected':
      case 'failed':
        quality.set('reconnecting');
        startFailureWindow();
        // Only the offerer restarts ICE (after a short wait: a "disconnected" often heals itself).
        if (session?.role === 'offerer') {
          clearTimeout(restartTimer);
          restartTimer = setTimeout(
            () => {
              if (pc?.connectionState !== 'connected') void makeOffer(true).catch(() => undefined);
            },
            conn.connectionState === 'failed' ? 0 : 3000,
          );
        }
        break;
      default:
        break;
    }
  }

  /**
   * WebKit can leave `connectionState` at "connecting" while media already plays, and the server would end that call at
   * its connect timeout. RTP that was received (so decrypted) proves the path is up.
   */
  async function reportIfMediaArrives(conn: RTCPeerConnection): Promise<void> {
    if (reportedConnected || (conn.iceConnectionState !== 'connected' && conn.iceConnectionState !== 'completed'))
      return;
    let bytes = 0;
    (await conn.getStats()).forEach((r) => {
      const report = r as Record<string, unknown>;
      if (report['type'] === 'inbound-rtp') bytes += Number(report['bytesReceived'] ?? 0);
    });
    if (bytes > 0 && pc === conn) reportConnected();
  }

  async function sampleStats(): Promise<void> {
    const conn = pc;
    if (!conn) return;
    if (conn.connectionState !== 'connected') return reportIfMediaArrives(conn);
    let rtt: number | null = null;
    let lost = 0;
    let received = 0;
    let localCandidateId = '';
    const candidateTypes = new Map<string, string>();
    (await conn.getStats()).forEach((r) => {
      const report = r as Record<string, unknown>;
      if (report['type'] === 'local-candidate')
        candidateTypes.set(String(report['id']), String(report['candidateType']));
      if (report['type'] === 'candidate-pair' && report['state'] === 'succeeded' && report['nominated']) {
        const v = report['currentRoundTripTime'];
        if (typeof v === 'number') rtt = v * 1000;
        localCandidateId = String(report['localCandidateId'] ?? '');
      }
      if (report['type'] === 'inbound-rtp') {
        lost += Number(report['packetsLost'] ?? 0);
        received += Number(report['packetsReceived'] ?? 0);
      }
    });
    const dLost = Math.max(0, lost - lastLost);
    const dRecv = Math.max(0, received - lastReceived);
    lastLost = lost;
    lastReceived = received;
    const ratio = dLost + dRecv === 0 ? 0 : dLost / (dLost + dRecv);
    quality.set(qualityOf(rtt, ratio));
    if (!qualitySent && session) {
      // One anonymous sample per call: which path the media took, how long it took to connect, and how it performed.
      qualitySent = true;
      send('call.quality', {
        callId: session.callId,
        path: candidateTypes.get(localCandidateId) === 'relay' ? 'relay' : 'direct',
        connectMs: Math.max(0, connectedAt - connectStartedAt),
        rttMs: rtt === null ? null : Math.round(rtt),
        lossRatio: dLost + dRecv === 0 ? null : Math.round(ratio * 1000) / 1000,
        tier: options.media.enhancementTier?.get() ?? null,
      });
    }
  }

  function handle(event: string, data: Record<string, unknown>): void {
    const current = session;
    if (!current || data['callId'] !== current.callId) return; // anything for another call is ignored
    switch (event) {
      case 'signal.offer':
        if (typeof data['sdp'] === 'string') void onOffer(data['sdp']).catch(() => undefined);
        break;
      case 'signal.answer':
        if (typeof data['sdp'] === 'string' && pc) {
          void pc
            .setRemoteDescription({ type: 'answer', sdp: data['sdp'] })
            .then(() => {
              remoteSet = true;
              return pc ? flushCandidates(pc) : undefined;
            })
            .catch(() => undefined);
        }
        break;
      case 'signal.ice_candidate': {
        const c = data['candidate'];
        if (c === null || typeof c !== 'object') break; // end of candidates
        const init = c as RTCIceCandidateInit;
        if (pc && remoteSet) void pc.addIceCandidate(init).catch(() => undefined);
        else pending.push(init);
        break;
      }
      case 'call.peer_media_state':
        peerMedia.set({
          cameraOn: data['cameraOn'] !== false,
          micOn: data['micOn'] !== false,
          ...(data['videoPaused'] === true ? { videoPaused: true } : {}),
        });
        break;
      case 'call.ice': {
        const ice = data['ice'] as IceConfig | undefined;
        if (ice && pc) {
          pc.setConfiguration(toRtcConfiguration(ice));
          scheduleRefresh(ice);
        }
        break;
      }
      default:
        break;
    }
  }

  function close(): void {
    generation += 1;
    clearInterval(statsTimer);
    clearTimeout(refreshTimer);
    clearTimeout(restartTimer);
    clearInterval(offerTimer);
    stopFailureWindow();
    connectedAt = 0;
    unsubscribe?.();
    unsubscribe = null;
    unwatchMedia.forEach((u) => u());
    unwatchMedia = [];
    if (pc) {
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.onicecandidate = null;
      pc.close();
    }
    pc = null;
    session = null;
    pending = [];
    remoteSet = false;
    reportedConnected = false;
    qualitySent = false;
    lastLost = lastReceived = 0;
    remoteStream.set(null);
    peerMedia.set({ cameraOn: true, micOn: true });
    quality.set('good');
  }

  return {
    remoteStream,
    quality,
    peerMedia,
    connect(peer, callSession) {
      close();
      if (!callSession) return;
      session = callSession;
      connectStartedAt = Date.now();
      const conn = (options.createConnection ?? ((c) => new RTCPeerConnection(c)))(toRtcConfiguration(callSession.ice));
      pc = conn;
      unsubscribe = realtime.subscribe(handle);
      conn.onicecandidate = (e) => {
        if (!session) return;
        send('signal.ice_candidate', {
          callId: session.callId,
          candidate: e.candidate
            ? {
                candidate: e.candidate.candidate,
                sdpMid: e.candidate.sdpMid,
                sdpMLineIndex: e.candidate.sdpMLineIndex,
                usernameFragment: e.candidate.usernameFragment,
              }
            : null,
        });
      };
      conn.ontrack = (e) => {
        const stream = e.streams[0] ?? new MediaStream([e.track]);
        remoteStream.set({ id: `remote-${peer.ref}`, native: stream });
      };
      conn.onconnectionstatechange = onConnectionState;
      // The local tracks are the enhancer's processed video and the microphone: the same ones the preview shows.
      const local = media.localStream.get()?.native;
      local?.getTracks().forEach((t) => conn.addTrack(t, local));
      // Camera and microphone switches are told to the peer, and the current state is announced once.
      unwatchMedia = [
        media.cameraOn.subscribe(sendMediaState),
        media.micOn.subscribe(sendMediaState),
        media.localStream.subscribe(replaceTracks),
      ];
      page?.addEventListener('visibilitychange', sendMediaState);
      unwatchMedia.push(() => page?.removeEventListener('visibilitychange', sendMediaState));
      sendMediaState();
      scheduleRefresh(callSession.ice);
      statsTimer = setInterval(() => void sampleStats().catch(() => undefined), statsMs);
      if (callSession.role === 'offerer') void makeOffer(false).catch(() => undefined);
    },
    close,
    onMediaFailed(listener) {
      failureListeners.add(listener);
      return () => failureListeners.delete(listener);
    },
    resume() {
      sendMediaState(); // a switch made while the socket was down never reached the partner
      if (pc?.connectionState !== 'connected') return;
      reportedConnected = false;
      reportConnected();
    },
  };
}
