import { useCallback, useEffect, useState } from 'react';

export type ListState<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; rows: readonly T[] };

/** Loads a list with explicit loading, error and ready (possibly empty) states. */
export function useList<T>(load: () => Promise<readonly T[]>) {
  const [state, setState] = useState<ListState<T>>({ status: 'loading' });
  const reload = useCallback(() => {
    setState({ status: 'loading' });
    load().then(
      (rows) => setState({ status: 'ready', rows }),
      () => setState({ status: 'error' }),
    );
  }, [load]);
  useEffect(reload, [reload]);
  return { state, reload };
}
