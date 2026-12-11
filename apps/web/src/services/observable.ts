import { useSyncExternalStore } from 'react';

/** A tiny in-memory observable. Nothing here ever touches browser storage. */
export interface Observable<T> {
  get(): T;
  set(next: T): void;
  update(fn: (current: T) => T): void;
  subscribe(listener: () => void): () => void;
}

export function createObservable<T>(initial: T): Observable<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  const set = (next: T) => {
    if (Object.is(next, value)) return;
    value = next;
    listeners.forEach((l) => l());
  };
  return {
    get: () => value,
    set,
    update: (fn) => set(fn(value)),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export const useObservable = <T>(source: Pick<Observable<T>, 'get' | 'subscribe'>): T =>
  useSyncExternalStore(source.subscribe, source.get, source.get);
