import { useEffect, useRef } from 'react';
import { cn } from '../../components/ui/cn';
import type { Placement } from '../../layout/layoutManager';
import type { StreamHandle } from '../../services/types';

const PLACEMENT: Record<Placement, string> = {
  half: 'relative min-h-0 flex-1',
  full: 'absolute inset-0 z-0',
  pip: 'absolute bottom-3 right-3 z-10 h-36 max-h-[45%] w-24 sm:h-44 sm:w-32 lg:h-48 lg:w-36 short:h-24 short:w-16',
  hidden: 'hidden',
};

/**
 * One <video>. The element stays mounted for the whole call; layout changes only change
 * its CSS placement, so the bound stream is never recreated or rebound.
 */
export function VideoTile({
  video,
  label,
  stream,
  placement,
  muted,
  cameraOff,
  micOff,
  paused,
}: {
  video: 'local' | 'remote';
  label: string;
  stream: StreamHandle | null;
  placement: Placement;
  muted?: boolean;
  cameraOff?: boolean;
  micOff?: boolean;
  paused?: boolean;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const native = stream?.native ?? null;
  useEffect(() => {
    const el = ref.current;
    if (!el || el.srcObject === native) return;
    try {
      el.srcObject = native;
    } catch {
      // A browser without MediaStream (some embedded engines) rejects the mock placeholder: leave the tile empty, not the page blank.
    }
  }, [native]);
  return (
    <div
      data-testid={`tile-${video}`}
      data-placement={placement}
      className={cn(
        'overflow-hidden rounded-card',
        video === 'local' ? 'bg-video-alt' : 'bg-video',
        placement === 'pip' && 'border-2 border-brand-300 shadow-pop',
        placement !== 'pip' && 'border border-line',
        PLACEMENT[placement],
      )}
    >
      <video
        ref={ref}
        autoPlay
        playsInline
        muted={muted ?? false}
        aria-label={label}
        data-testid={`video-${video}`}
        className={cn(
          'h-full w-full object-cover',
          (cameraOff || paused) && 'invisible',
          video === 'local' && 'scale-x-[-1]',
        )}
      />
      <span className="absolute left-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-xs font-semibold text-white">
        {label}
      </span>
      {micOff ? (
        <span className="absolute right-2 top-2 rounded-full bg-black/60 px-2 py-0.5 text-xs font-semibold text-white">
          Muted
        </span>
      ) : null}
      {paused && !cameraOff ? (
        <span role="status" className="absolute inset-0 flex items-center justify-center text-center text-white">
          Video paused
        </span>
      ) : null}
      {placement === 'pip' || (paused && !cameraOff) ? null : cameraOff ? (
        <span className="absolute inset-0 flex items-center justify-center text-white">Camera is off</span>
      ) : stream?.mock && video === 'remote' ? (
        <span className="absolute inset-0 flex items-center justify-center px-4 text-center text-sm text-white/80">
          Mock video: no real media in this prototype
        </span>
      ) : stream?.mock ? (
        <span className="absolute inset-0 flex items-center justify-center px-4 text-center text-sm text-white/80">
          Mock preview: your camera is not on
        </span>
      ) : null}
    </div>
  );
}
