/**
 * Shared in-memory UI state (Zustand). Nothing here is persisted: the store is
 * deliberately created without the `persist` middleware, and a test inspects
 * browser storage after use (AD-15, frontend-architecture.md §9).
 */
import { createContext, useContext, useState, type ReactNode } from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import {
  DEFAULT_ENHANCEMENTS,
  DEFAULT_PREFERENCES,
  type EnhancementSettings,
  type Identity,
  type Preferences,
  type Visibility,
} from '../domain/types';

/**
 * loading: asking GetSession. needs-age: the age gate. underage: the user declared
 * under 18; no platform content is shown. ready: age confirmed (self-declaration).
 */
export type SessionPhase = 'loading' | 'error' | 'needs-age' | 'underage' | 'ready';

export interface AppState {
  readonly phase: SessionPhase;
  readonly identity: Identity;
  readonly preferences: Preferences;
  readonly enhancements: EnhancementSettings;
  readonly visibility: Visibility;
  readonly notifyOnSavedOnline: boolean;
  readonly notifyOnRequests: boolean;
  setPhase(phase: SessionPhase): void;
  setIdentity(identity: Identity): void;
  setPreferences(preferences: Preferences): void;
  setEnhancements(settings: EnhancementSettings): void;
  setVisibility(visibility: Visibility): void;
  setNotificationOptions(options: { notifyOnSavedOnline?: boolean; notifyOnRequests?: boolean }): void;
}

export function createAppStore(): StoreApi<AppState> {
  return createStore<AppState>()((set) => ({
    phase: 'loading',
    identity: { kind: 'anonymous' },
    preferences: DEFAULT_PREFERENCES,
    enhancements: DEFAULT_ENHANCEMENTS,
    // OD-14: a new account is Invisible until its owner chooses otherwise.
    visibility: 'invisible',
    notifyOnSavedOnline: false,
    notifyOnRequests: true,
    setPhase: (phase) => set({ phase }),
    setIdentity: (identity) => set({ identity }),
    setPreferences: (preferences) => set({ preferences }),
    setEnhancements: (enhancements) => set({ enhancements }),
    setVisibility: (visibility) => set({ visibility }),
    setNotificationOptions: (options) => set((s) => ({ ...s, ...options })),
  }));
}

const AppStoreContext = createContext<StoreApi<AppState> | null>(null);

export function AppStateProvider({ children, store }: { children: ReactNode; store?: StoreApi<AppState> }) {
  const [own] = useState(() => store ?? createAppStore());
  return <AppStoreContext.Provider value={own}>{children}</AppStoreContext.Provider>;
}

/** The store itself, for code that must read or subscribe outside React rendering. */
export function useAppStore(): StoreApi<AppState> {
  const store = useContext(AppStoreContext);
  if (!store) throw new Error('AppStateProvider is missing');
  return store;
}

export function useAppState<T>(selector: (state: AppState) => T): T {
  const store = useContext(AppStoreContext);
  if (!store) throw new Error('AppStateProvider is missing');
  return useStore(store, selector);
}

/** The username shown in the UI, or null for an anonymous (no username yet) session. */
export const usernameOf = (identity: Identity): string | null =>
  identity.kind === 'anonymous' ? null : identity.username;
