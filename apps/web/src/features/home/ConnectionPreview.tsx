/**
 * An illustration for the home page: two video tiles ("You" and "Stranger") and the connection between them,
 * after the owner's reference design. It is a picture only (hidden from assistive technology, no controls),
 * so nothing here pretends to be a button. The pulse stops under reduced motion (see the design tokens).
 */
function Person({ tone }: { tone: 'you' | 'them' }) {
  return (
    <svg
      viewBox="0 0 120 160"
      className="h-full w-full"
      aria-hidden="true"
      focusable="false"
      preserveAspectRatio="xMidYMax slice"
    >
      <circle cx="60" cy="62" r="24" className={tone === 'you' ? 'fill-brand-300' : 'fill-brand-500'} opacity="0.9" />
      <path
        d="M12 160c4-38 24-58 48-58s44 20 48 58Z"
        className={tone === 'you' ? 'fill-brand-300' : 'fill-brand-500'}
        opacity="0.75"
      />
    </svg>
  );
}

function Tile({ label, tone }: { label: string; tone: 'you' | 'them' }) {
  return (
    <div className="relative aspect-[3/4] overflow-hidden rounded-2xl bg-video">
      <div className="absolute inset-x-0 bottom-0 top-6">
        <Person tone={tone} />
      </div>
      <span className="absolute bottom-2 left-2 rounded-full bg-black/60 px-2.5 py-1 text-xs font-semibold text-white">
        {label}
      </span>
      {tone === 'them' ? (
        <span
          className="absolute right-2 top-2 flex items-end gap-0.5 rounded-full bg-black/60 px-2 py-1.5"
          aria-hidden="true"
        >
          {[6, 9, 12].map((h) => (
            <span key={h} className="w-1 rounded-sm bg-success" style={{ height: h }} />
          ))}
        </span>
      ) : null}
    </div>
  );
}

export function ConnectionPreview() {
  return (
    <div
      aria-hidden="true"
      className="relative mx-auto w-full max-w-xl rounded-[1.75rem] border border-brand-300/60 bg-surface p-3 shadow-card sm:p-4"
    >
      <div className="grid grid-cols-2 gap-3">
        <Tile label="You" tone="you" />
        <Tile label="Stranger" tone="them" />
      </div>
      <div className="pointer-events-none absolute left-1/2 top-[42%] -translate-x-1/2 -translate-y-1/2">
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
      <div className="mt-3 flex items-center justify-between gap-3 rounded-2xl bg-surface-alt px-4 py-3 text-sm font-semibold text-ink-soft">
        <span>Say hello</span>
        <span className="h-1.5 flex-1 rounded-full bg-brand-200">
          <span className="block h-full w-2/3 rounded-full bg-brand-gradient" />
        </span>
        <span className="text-brand-700">Next person</span>
      </div>
    </div>
  );
}
