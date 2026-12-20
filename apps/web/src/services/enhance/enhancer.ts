/* eslint-disable @typescript-eslint/no-non-null-assertion -- typed-array indices are in range by construction */
/**
 * The Camera Enhancement Pipeline (Phase 7, task 7.8): frame source, analysis, lighting, optional skin smoothing, output.
 *
 * Everything runs on this device. The only output is ONE processed video track (a canvas capture stream) that the page
 * previews and the peer connection sends, so what you see is what they get. Switching the camera swaps the SOURCE; the
 * processed track, and therefore the sender, never changes. The Adaptive Controller steps the tier down when frames cost too
 * much, down to passthrough. If the browser reports a lost canvas context, nothing can be drawn: the listener is told at
 * once, so that the raw camera is sent instead (D7), and told again when the restored canvas has drawn a frame.
 */
import { AdaptiveController, TIER_SETTINGS, frameSize, type Tier } from './adaptive';
import { analyse, enhanceFrame, type EnhanceParams } from './pixels';
import type { EnhancementSettings } from '../../domain/types';

export interface Enhancer {
  /** The one processed track (canvas capture), valid until `stop`. */
  readonly track: MediaStreamTrack;
  setSource(track: MediaStreamTrack): void;
  /** The camera was switched off: let go of it and send a blank picture until `setSource` gives a new one. */
  releaseSource(): void;
  setSettings(settings: EnhancementSettings): void;
  onTier(listener: (tier: Tier) => void): void;
  /** True while the canvas cannot draw and the processed track must not be used; false once it draws again. */
  onContext(listener: (lost: boolean) => void): void;
  stop(): void;
}

export const paramsOf = (s: EnhancementSettings, smoothRadius: number): EnhanceParams => ({
  strength: Math.max(0, Math.min(1, s.intensity / 100)),
  smoothSkin: s.smoothSkin,
  autoLighting: s.autoLighting,
  exposureCorrection: s.exposureCorrection,
  beautyMode: s.beautyMode,
  smoothRadius,
});

const BLANK_FRAME_MS = 200;

export function createEnhancer(source: MediaStreamTrack, initial: EnhancementSettings, fps = 30): Enhancer {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  const canvas = document.createElement('canvas');
  let ctx = canvas.getContext('2d', { willReadFrequently: true });
  const controller = new AdaptiveController(3);
  let settings = initial;
  let stopped = false;
  let tierListener: ((tier: Tier) => void) | null = null;
  let lastTier: Tier | null = null;
  let scratch = new Float32Array(0);
  let lost = false;
  let recovering = false;
  let contextListener: ((lost: boolean) => void) | null = null;
  const stream = canvas.captureStream(fps);
  const track = stream.getVideoTracks()[0]!;

  /** The camera is switched off: there is no source, and blank frames are drawn instead. */
  let released = false;
  const attach = (t: MediaStreamTrack) => {
    released = false;
    video.srcObject = new MediaStream([t]);
    void video.play().catch(() => undefined);
  };
  attach(source);

  const forceFor = () => {
    controller.force(!settings.enabled || lost ? 0 : null);
  };
  forceFor();

  // Context-loss recovery: while the context is lost nothing can be drawn, so the raw camera takes over (D7); the context
  // is recreated when the browser restores it.
  const onLost = (e: Event) => {
    e.preventDefault?.();
    lost = true;
    recovering = false;
    forceFor();
    contextListener?.(true);
  };
  const onRestored = () => {
    ctx = canvas.getContext('2d', { willReadFrequently: true });
    lost = false;
    recovering = true;
    forceFor();
  };
  canvas.addEventListener('contextlost', onLost);
  canvas.addEventListener('contextrestored', onRestored);

  function frame(): void {
    if (stopped) return;
    if (released) {
      // A canvas stream sends a frame only when the canvas is drawn on. Without frames a partner who joins now gets no
      // video at all, and their player may hold the audio back too.
      if (ctx && !lost) ctx.fillRect(0, 0, canvas.width, canvas.height);
      schedule(BLANK_FRAME_MS);
      return;
    }
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (vw > 0 && vh > 0 && ctx && !lost) {
      const started = performance.now();
      const tier = controller.tier;
      const { w, h } = frameSize(vw, vh, TIER_SETTINGS[tier].longEdge);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        scratch = new Float32Array(w * h);
      }
      ctx.drawImage(video, 0, 0, w, h);
      if (recovering) {
        recovering = false;
        contextListener?.(false);
      }
      if (tier > 0) {
        const image = ctx.getImageData(0, 0, w, h);
        enhanceFrame(
          image.data,
          w,
          h,
          paramsOf(settings, TIER_SETTINGS[tier].smoothRadius),
          analyse(image.data, 8),
          scratch,
        );
        ctx.putImageData(image, 0, 0);
        controller.observe(performance.now() - started);
      }
      if (controller.tier !== lastTier) {
        lastTier = controller.tier;
        tierListener?.(lastTier);
      }
    }
    schedule();
  }

  function schedule(delayMs = 1000 / fps): void {
    if (stopped) return;
    // Not requestAnimationFrame: it stops in a background tab, which would freeze what the peer sees.
    setTimeout(frame, delayMs);
  }
  schedule();

  return {
    track,
    setSource(t) {
      attach(t);
    },
    releaseSource() {
      released = true;
      video.srcObject = null;
      // The last picture must not reappear when the track is switched on again.
      ctx?.fillRect(0, 0, canvas.width, canvas.height);
    },
    setSettings(s) {
      settings = s;
      forceFor();
    },
    onTier(listener) {
      tierListener = listener;
      if (lastTier !== null) listener(lastTier);
    },
    onContext(listener) {
      contextListener = listener;
      if (lost || !ctx) listener(true);
    },
    stop() {
      stopped = true;
      canvas.removeEventListener('contextlost', onLost);
      canvas.removeEventListener('contextrestored', onRestored);
      track.stop();
      video.srcObject = null;
    },
  };
}
