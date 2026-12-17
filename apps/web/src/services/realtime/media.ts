import { DEFAULT_ENHANCEMENTS, type EnhancementSettings } from '../../domain/types';
import { createObservable } from '../observable';
import type { CameraFacing, MediaPermission, MediaPipeline, StreamHandle } from '../types';
import { createEnhancer, type Enhancer } from '../enhance/enhancer';

/**
 * The real Media Pipeline (Phase 7, tasks 7.5 and 7.6).
 *
 * Camera and microphone are requested ONLY from `requestPermissions`, which the page calls from an explicit click, and
 * every track is stopped when the call screen is left. The outgoing video is the enhancer's single processed track, so the
 * preview and the peer connection use the same stream; switching the camera replaces the enhancer's SOURCE and never
 * changes that stream. Camera off and mute disable the tracks (no renegotiation).
 */
export interface RealMediaOptions {
  /** Defaults to the real `navigator.mediaDevices`. */
  readonly devices?: Pick<MediaDevices, 'getUserMedia'>;
  readonly initialEnhancements?: EnhancementSettings;
  /** Test seam: replaces the canvas pipeline (no canvas in a unit-test environment). */
  readonly createEnhancer?: typeof createEnhancer;
}

export function createRealMediaPipeline(options: RealMediaOptions = {}): MediaPipeline {
  const permission = createObservable<MediaPermission>('unknown');
  const localStream = createObservable<StreamHandle | null>(null);
  const cameraOn = createObservable(true);
  const micOn = createObservable(true);
  const facing = createObservable<CameraFacing>('front');
  const deviceLost = createObservable(false);
  const tier = createObservable<0 | 1 | 2 | 3 | null>(null);
  const makeEnhancer = options.createEnhancer ?? createEnhancer;
  let settings = options.initialEnhancements ?? DEFAULT_ENHANCEMENTS;
  let raw: MediaStream | null = null;
  let enhancer: Enhancer | null = null;
  let counter = 0;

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
      deviceLost.set(true);
      if (t.kind === 'video') cameraOn.set(false);
      else micOn.set(false);
    });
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
    async requestPermissions() {
      if (raw !== null) return 'granted';
      try {
        const stream = await devices().getUserMedia({ video: videoConstraint(facing.get()), audio: true });
        raw = stream;
        stream.getTracks().forEach(watch);
        const video = stream.getVideoTracks()[0];
        const audio = stream.getAudioTracks()[0];
        if (!video || !audio) throw new Error('missing track');
        enhancer = makeEnhancer(video, settings);
        enhancer.onTier((t) => tier.set(t));
        const out = new MediaStream([enhancer.track, audio]);
        counter += 1;
        deviceLost.set(false);
        cameraOn.set(true);
        micOn.set(true);
        localStream.set({ id: `local-${counter}`, native: out });
        permission.set('granted');
        return 'granted';
      } catch {
        // Denied, no device, or in use by another application: the same screen, with the way out.
        teardown();
        permission.set('denied');
        return 'denied';
      }
    },
    setCameraOn(on) {
      const out = localStream.get()?.native;
      out?.getVideoTracks().forEach((t) => (t.enabled = on));
      cameraOn.set(on);
    },
    setMicOn(on) {
      localStream
        .get()
        ?.native.getAudioTracks()
        .forEach((t) => (t.enabled = on));
      micOn.set(on);
    },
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
          watch(track);
          const old = raw.getVideoTracks()[0];
          raw.addTrack(track);
          if (old) {
            raw.removeTrack(old);
            old.stop();
          }
          enhancer.setSource(track); // the processed track, and so the sender, stays the same
          facing.set(next);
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
      teardown();
      localStream.set(null);
      tier.set(null);
      permission.set('unknown');
    },
  };
}
