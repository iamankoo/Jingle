import { useEffect, useState } from 'react';
import { API_MODE, isProductionBuild } from '../../config';
import { useServices } from '../../services/context';

/**
 * The live online-user counter. It reads from an `OnlineCountSource`; Phase 5 swaps the
 * mock for `presence.count`. The development placeholder (100) is labelled as such and
 * is never shown by a production build (AD-22): production shows "unavailable".
 */
export function OnlineCounter() {
  const { realtime } = useServices();
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => realtime.onlineCount.subscribe(setCount), [realtime]);
  const placeholder = !isProductionBuild() && API_MODE !== 'real' && count !== null;
  return (
    <p
      className="inline-flex items-center gap-2 rounded-full border border-brand-200 bg-brand-50 px-4 py-2 text-base font-semibold text-brand-800"
      aria-live="polite"
    >
      <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-success" />
      {count === null ? (
        <span>Online count unavailable</span>
      ) : (
        <span>
          <span data-testid="online-count">{count}</span> {count === 1 ? 'person' : 'people'} online
        </span>
      )}
      {placeholder ? <span className="text-sm font-normal text-ink-soft">(development placeholder)</span> : null}
    </p>
  );
}
