import { useEffect, useRef } from 'react';
import { DEFAULT_ENHANCEMENTS, DEFAULT_PREFERENCES } from '../domain/types';
import { useServices } from '../services/context';
import { useAppState, useAppStore } from './appState';

/** Delay before an enhancement change is written to the server (a slider produces many changes). */
const SAVE_DELAY_MS = 600;

/**
 * Keeps the in-memory settings and the server's stored profile in step (Phase 4, task 4.7).
 *
 *  - When a registered, active account is signed in, its stored profile is loaded ONCE per identity
 *    (visibility, notification opt-in, enhancement preferences, last-used Find People preferences).
 *  - When the signed-in account changes or ends, the previous account's settings are reset to the
 *    defaults, so they can never carry over to the next person on a shared device (AD-15).
 *  - Enhancement changes made afterwards are saved after a short pause. Find People preferences are
 *    saved when a search starts; visibility and notifications are saved by the Settings screen.
 * Guests keep everything in memory for the session only.
 */
export function useProfileSync(): void {
  const { api } = useServices();
  const store = useAppStore();
  const identity = useAppState((s) => s.identity);
  const active = identity.kind === 'registered' && identity.deletion === null;
  const key =
    identity.kind === 'registered' ? `r:${identity.username}:${identity.deletion ? 'p' : 'a'}` : identity.kind;
  const hydrated = useRef(false);
  const wasRegistered = useRef(false);

  useEffect(() => {
    hydrated.current = false;
    let cancelled = false;
    if (!active) {
      if (wasRegistered.current) {
        store.setState({
          visibility: 'invisible',
          notifyOnSavedOnline: false,
          enhancements: DEFAULT_ENHANCEMENTS,
          preferences: DEFAULT_PREFERENCES,
        });
      }
      wasRegistered.current = false;
      return undefined;
    }
    wasRegistered.current = true;
    api.getProfile().then(
      (profile) => {
        if (cancelled) return;
        store.setState({
          visibility: profile.visibility,
          notifyOnSavedOnline: profile.notifyOnSavedOnline,
          enhancements: profile.enhancements,
          preferences: profile.preferences,
        });
        hydrated.current = true;
      },
      () => undefined, // the defaults stay; Settings reports a failed save when the user changes something
    );
    return () => {
      cancelled = true;
    };
  }, [api, store, active, key]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = store.subscribe((state, previous) => {
      if (!hydrated.current || state.enhancements === previous.enhancements) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        api.saveProfile({ enhancements: state.enhancements }).catch(() => undefined);
      }, SAVE_DELAY_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [api, store]);
}
