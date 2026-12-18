import { DEFAULT_ENHANCEMENTS, type EnhancementSettings } from '../../domain/types';
import { createObservable } from '../observable';
import type { CameraFacing, MediaPermission, MediaPipeline, MediaProblem, StreamHandle } from '../types';
import { createEnhancer, type Enhancer } from '../enhance/enhancer';

/**
 * The real Media Pipeline (Phase 7, tasks 7.5 and 7.6).
 *
 * Camera and microphone are requested ONLY from `requestPermissions`, which the page calls from an explicit click, and
 * every track is stopped when the call screen is left. The outgoing video is the enhancer's single processed track, so the
 * preview and the peer connection use the same stream; switching the camera replaces the enhancer's SOURCE and never
 * changes that stream. Camera off and mute disable the tracks (no renegotiation).
 *
 * Camera and microphone are switched independently, while searching and during a call, and the choice carries into the
 * match (OD-33). A device that was unplugged or revoked shows as off; switching it on asks the browser for it again.
 *
 * The one exception (D7): while the canvas context is lost the outgoing video is the raw camera track, published as a new
 * local stream that the preview shows and the sender takes over. The camera switch applies to it exactly as before.
 */
export interface RealMediaOptions {
  /** Defaults to the real `navigator.mediaDevices`. */
  readonly devices?: Pick<MediaDevices, 'getUserMedia'>;
  readonly initialEnhancements?: EnhancementSettings;
  /** Test seam: replaces the canvas pipeline (no canvas in a unit-test environment). */
  readonly createEnhancer?: typeof createEnhancer;
}

type Kind = 'video' | 'audio';

function problemOf(error: unknown): MediaProblem {
  const name = (error as { name?: string } | null)?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'missing';
  if (name === 'NotReadableError' || name === 'AbortError') return 'busy';
  return 'failed';
}

export function createRealMediaPipeline(options: RealMediaOptions = {}): MediaPipeline {
  const permission = createObservable<MediaPermission>('unknown');
  const localStream = createObservable<StreamHandle | null>(null);
  const cameraOn = createObservable(true);
  const micOn = createObservable(true);
  const facing = createObservable<CameraFacing>('front');
  const deviceLost = createObservable(false);
  const tier = createObservable<0 | 1 | 2 | 3 | null>(null);
  const problem = createObservable<MediaProblem | null>(null);
  const makeEnhancer = options.createEnhancer ?? createEnhancer;
  let settings = options.initialEnhancements ?? DEFAULT_ENHANCEMENTS;
  let raw: MediaStream | null = null;
  let enhancer: Enhancer | null = null;
  let counter = 0;
  let canvasLost = false;
  /** Raised by stop(): a device that the browser hands over afterwards is closed again at once. */
  let generation = 0;
  let requesting: Promise<MediaPermission> | null = null;
  const restoring = new Set<Kind>();

  /** The outgoing stream: the processed video, or the raw camera while the canvas cannot draw. */
  function publish(): void {
    const camera = raw?.getVideoTracks()[0];
    const audio = raw?.getAudioTracks()[0];
    if (!enhancer || !camera || !audio) return;
    const video = canvasLost ? camera : enhancer.track;
    // The raw track also feeds the enhancer, so it is only ever switched off while it is the one being sent.
    camera.enabled = canvasLost ? cameraOn.get() : true;
    if (!canvasLost) video.enabled = cameraOn.get();
    audio.enabled = micOn.get();
    counter += 1;
    localStream.set({ id: `local-${counter}`, native: new MediaStream([video, audio]) });
  }

  const devices = () => options.devices ?? navigator.mediaDevices;
  const videoConstraint = (f: CameraFacing): MediaTrackConstraints => ({
    facingMode: f === 'front' ? 'user' : 'environment',
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 30 },
  });

  function watch(t: MediaStreamTrack): void {
    // An unplugged or revoked device ends its track: say so, and show the camera as off rather than a frozen frame.
    t.addEventListener('ended', () => {
      if (raw === null) return; // we stopped it ourselves
      if (!raw.getTracks().includes(t)) return; // already replaced
      deviceLost.set(true);
      if (t.kind === 'video') switchTo('video', false);
      else switchTo('audio', false);
    });
  }

  /** Records the choice and applies it to the outgoing track (no renegotiation). */
  function switchTo(kind: Kind, on: boolean): void {
    const out = localStream.get()?.native;
    (kind === 'video' ? out?.getVideoTracks() : out?.getAudioTracks())?.forEach((t) => (t.enabled = on));
    (kind === 'video' ? cameraOn : micOn).set(on);
  }

  /** Makes a freshly opened device the captured one of its kind. */
  function adopt(track: MediaStreamTrack): void {
    if (!raw) return;
    watch(track);
    const old = (track.kind === 'video' ? raw.getVideoTracks() : raw.getAudioTracks())[0];
    raw.addTrack(track);
    if (old) {
      raw.removeTrack(old);
      old.stop();
    }
    if (track.kind === 'video') enhancer?.setSource(track); // the processed track, and so the sender, stays the same
    const lost = raw.getTracks().some((t) => t.readyState === 'ended');
    deviceLost.set(lost);
    if (!lost) problem.set(null);
  }

  /** Opens a lost device again; it shows as on only once the browser has actually delivered it. */
  async function restore(kind: Kind): Promise<void> {
    if (restoring.has(kind)) return;
    restoring.add(kind);
    const mine = generation;
    try {
      const constraints = kind === 'video' ? { video: videoConstraint(facing.get()) } : { audio: true };
      const fresh = await devices().getUserMedia(constraints);
      const track = fresh.getTracks().find((t) => t.kind === kind);
      if (mine !== generation || !raw || !track) {
        fresh.getTracks().forEach((t) => t.stop());
        return;
      }
      adopt(track);
      (kind === 'video' ? cameraOn : micOn).set(true);
      publish();
    } catch (error) {
      if (mine === generation) problem.set(problemOf(error));
    } finally {
      restoring.delete(kind);
    }
  }

  /** Switching a lost device on means opening it again. */
  function choose(kind: Kind, on: boolean): void {
    const captured = (kind === 'video' ? raw?.getVideoTracks() : raw?.getAudioTracks())?.[0];
    if (on && captured?.readyState === 'ended') void restore(kind);
    else switchTo(kind, on);
  }

  async function acquire(): Promise<MediaPermission> {
    const mine = generation;
    try {
      const stream = await devices().getUserMedia({ video: videoConstraint(facing.get()), audio: true });
      if (mine !== generation) {
        stream.getTracks().forEach((t) => t.stop()); // the call screen was left while the browser was asking
        return 'unknown';
      }
      raw = stream;
      stream.getTracks().forEach(watch);
      const video = stream.getVideoTracks()[0];
      const audio = stream.getAudioTracks()[0];
      if (!video || !audio) throw Object.assign(new Error('missing track'), { name: 'NotFoundError' });
      enhancer = makeEnhancer(video, settings);
      enhancer.onTier((t) => tier.set(t));
      deviceLost.set(false);
      problem.set(null);
      cameraOn.set(true);
      micOn.set(true);
      canvasLost = false;
      publish();
      enhancer.onContext((lost) => {
        if (lost === canvasLost) return;
        canvasLost = lost;
        publish();
      });
      permission.set('granted');
      return 'granted';
    } catch (error) {
      if (mine !== generation) return 'unknown';
      // Denied, no device, or in use by another application: the same screen, with the way out.
      teardown();
      problem.set(problemOf(error));
      permission.set('denied');
      return 'denied';
    }
  }

  function teardown(): void {
    enhancer?.stop();
    enhancer = null;
    raw?.getTracks().forEach((t) => t.stop());
    raw = null;
  }

  return {
    permission,
    localStream,
    cameraOn,
    micOn,
    facing,
    deviceLost,
    enhancementTier: tier,
    problem,
    requestPermissions() {
      if (raw !== null) return Promise.resolve('granted' as const);
      if (requesting === null) {
        const request: Promise<MediaPermission> = acquire().finally(() => {
          if (requesting === request) requesting = null;
        });
        requesting = request;
      }
      return requesting;
    },
    setCameraOn: (on) => choose('video', on),
    setMicOn: (on) => choose('audio', on),
    switchCamera() {
      const next: CameraFacing = facing.get() === 'front' ? 'back' : 'front';
      void (async () => {
        try {
          const fresh = await devices().getUserMedia({ video: videoConstraint(next) });
          const track = fresh.getVideoTracks()[0];
          if (!track || !enhancer || !raw) {
            fresh.getTracks().forEach((t) => t.stop());
            return;
          }
          adopt(track);
          facing.set(next);
          if (canvasLost) publish();
        } catch {
          /* no second camera: the current one stays */
        }
      })();
    },
    setEnhancements(next) {
      settings = next;
      enhancer?.setSettings(next);
    },
    stop() {
      generation += 1;
      requesting = null;
      teardown();
      localStream.set(null);
      tier.set(null);
      deviceLost.set(false);
      problem.set(null);
      permission.set('unknown');
    },
  };
}
