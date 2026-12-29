import { useEffect, useRef, useState } from 'react';
import {
  pickImage,
  PREVIEW_COUNT,
  PREVIEW_FADE_MS,
  PREVIEW_INTERVAL_MS,
  previewSrc,
  type PreviewKind,
} from './previewRotation';

/**
 * The home page illustration: two image cards (one boy, one girl) in the owner's reference frame. Each card shows a random
 * one of five illustrative images and changes to another one, independently, every 15 seconds, with a soft cross-fade.
 * The images are illustrative profile previews, not real people and not people who are online. The rotation stops while the
 * page is hidden or scrolled out of view, so nothing runs in the background. The card pictures carry no text alternative
 * because the caption below says what they are; the whole frame has no controls, so nothing pretends to be a button.
 */
function useRotatingImage(kind: PreviewKind, running: boolean) {
  const [state, setState] = useState(() => ({
    current: pickImage(PREVIEW_COUNT, null),
    previous: null as number | null,
  }));
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => {
      setState((s) => ({ current: pickImage(PREVIEW_COUNT, s.current), previous: s.current }));
    }, PREVIEW_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [running]);
  useEffect(() => {
    if (state.previous === null) return;
    const done = window.setTimeout(() => setState((s) => ({ ...s, previous: null })), PREVIEW_FADE_MS + 100);
    return () => window.clearTimeout(done);
  }, [state.previous]);
  return { ...state, kind };
}

function Card({ kind, running }: { kind: PreviewKind; running: boolean }) {
  const { current, previous } = useRotatingImage(kind, running);
  const image = 'absolute inset-0 h-full w-full object-cover object-[50%_20%]';
  return (
    <div
      data-testid={`preview-card-${kind}`}
      data-image={current + 1}
      className="relative aspect-[3/4] overflow-hidden rounded-2xl bg-video"
    >
      {previous !== null ? <img src={previewSrc(kind, previous)} alt="" className={image} draggable={false} /> : null}
      <img
        key={current}
        src={previewSrc(kind, current)}
        alt=""
        className={`${image} ${previous !== null ? 'preview-fade-in' : ''}`}
        draggable={false}
      />
    </div>
  );
}

export function ConnectionPreview() {
  const frame = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', onVisibility);
    const el = frame.current;
    const observer =
      el && typeof IntersectionObserver !== 'undefined'
        ? new IntersectionObserver(([entry]) => setInView(entry?.isIntersecting ?? true))
        : null;
    if (el) observer?.observe(el);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      observer?.disconnect();
    };
  }, []);
  // Preload the ten small images once, so a change never shows a blank card.
  useEffect(() => {
    for (const kind of ['boy', 'girl'] as const)
      for (let i = 0; i < PREVIEW_COUNT; i++) new Image().src = previewSrc(kind, i);
  }, []);
  const running = visible && inView;
  return (
    <div
      ref={frame}
      data-testid="connection-preview"
      data-rotating={running}
      className="relative mx-auto w-full max-w-xl rounded-[1.75rem] border border-brand-300/60 bg-surface p-3 shadow-card sm:p-4"
    >
      <div className="grid grid-cols-2 gap-3">
        <Card kind="boy" running={running} />
        <Card kind="girl" running={running} />
      </div>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-[42%] -translate-x-1/2 -translate-y-1/2"
      >
        <span className="relative flex h-12 w-12 items-center justify-center rounded-full bg-brand-gradient text-on-brand shadow-card">
          <span className="absolute inset-0 animate-ping rounded-full bg-brand-600/40" />
          <svg
            viewBox="0 0 24 24"
            className="relative h-6 w-6"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M3 12h4l2-5 4 10 2-5h6" />
          </svg>
        </span>
      </div>
      <p className="mt-3 text-center text-xs text-muted">
        Illustrative profile previews. They are not real people, and not people who are online.
      </p>
      <div
        aria-hidden="true"
        className="mt-2 flex items-center justify-between gap-3 rounded-2xl bg-surface-alt px-4 py-3 text-sm font-semibold text-ink-soft"
      >
        <span>Say hello</span>
        <span className="h-1.5 flex-1 rounded-full bg-brand-200">
          <span className="block h-full w-2/3 rounded-full bg-brand-gradient" />
        </span>
        <span className="text-brand-700">Next person</span>
      </div>
    </div>
  );
}
