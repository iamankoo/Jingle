import { useId } from 'react';
import { cn } from './ui/cn';

/**
 * Jingle Mingle logo mark: a "JM" monogram inside a chat bubble with a video-camera
 * on its right, in a purple-to-pink gradient (the owner's chosen logo).
 *
 * The owner pasted the artwork into the conversation, so the original file is not in the
 * repository. This redraws it as a clean vector (the pasted bitmap has transparency
 * artefacts). To use the original file instead, replace the body of LogoMark here: nothing
 * else draws the logo. The wordmark beside it is live text.
 */
export function LogoMark({ className, title }: { className?: string; title?: string }) {
  const uid = useId();
  const grad = `${uid}-grad`;
  const labelled = title !== undefined;
  return (
    <svg
      viewBox="0 0 64 64"
      className={cn('shrink-0', className)}
      role={labelled ? 'img' : undefined}
      aria-label={title}
      aria-hidden={labelled ? undefined : true}
      focusable="false"
    >
      <defs>
        <linearGradient id={grad} gradientUnits="userSpaceOnUse" x1="4" y1="0" x2="62" y2="0">
          <stop offset="0" stopColor="#7a2bd6" />
          <stop offset="0.55" stopColor="#c21f9e" />
          <stop offset="1" stopColor="#ff2d7a" />
        </linearGradient>
      </defs>
      {/* chat bubble */}
      <rect x="6.5" y="9.5" width="41" height="35" rx="11" fill="none" stroke={`url(#${grad})`} strokeWidth="5" />
      <path d="M12 42 L8 58 L25 45 Z" fill={`url(#${grad})`} />
      {/* video camera */}
      <path d="M50 29 L58 23.5 Q61.5 21 61.5 25.5 V40.5 Q61.5 45 58 42.5 L50 37 Z" fill={`url(#${grad})`} />
      {/* JM monogram */}
      <g fill="none" stroke={`url(#${grad})`} strokeWidth="4.6" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 17.5 V29 Q21 33 16.5 33" />
        <path d="M27 33 V17.5 L33 25.5 L39 17.5 V33" />
      </g>
      {/* typing dots */}
      <g fill={`url(#${grad})`}>
        <circle cx="20" cy="39.2" r="1.5" />
        <circle cx="26" cy="39.2" r="1.5" />
        <circle cx="32" cy="39.2" r="1.5" />
      </g>
    </svg>
  );
}

export function Logo({
  className,
  size = 'md',
  withTagline = false,
}: {
  className?: string;
  size?: 'sm' | 'md' | 'lg';
  withTagline?: boolean;
}) {
  const text = size === 'lg' ? 'text-4xl sm:text-5xl' : size === 'sm' ? 'text-lg max-[359px]:text-base' : 'text-2xl';
  const mark =
    size === 'lg'
      ? 'h-16 w-16 sm:h-20 sm:w-20'
      : size === 'sm'
        ? 'h-8 w-8 max-[359px]:h-7 max-[359px]:w-7'
        : 'h-10 w-10';
  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <LogoMark className={mark} />
      <span className="flex flex-col leading-none">
        <span className={cn('font-extrabold tracking-tight', text)}>
          <span className="text-brand-800">Jingle</span> <span className="text-accent-600">Mingle</span>
        </span>
        {withTagline && (
          <span className="mt-1 text-xs font-semibold tracking-wide text-ink-soft sm:text-sm">
            Meet Strangers. Make Connections.
          </span>
        )}
      </span>
    </span>
  );
}
