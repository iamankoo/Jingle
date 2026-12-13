import { useCallback } from 'react';
import { useServices } from '../services/context';
import { useAppState } from './appState';

/** Session actions: the UI calls these, never the mock service directly. */
export function useSessionActions() {
  const { api, realtime } = useServices();
  const setPhase = useAppState((s) => s.setPhase);
  const setIdentity = useAppState((s) => s.setIdentity);

  const bootstrap = useCallback(async () => {
    setPhase('loading');
    try {
      const session = await api.getSession();
      setIdentity(session.identity);
      setPhase(session.ageBlocked ? 'underage' : session.ageConfirmed ? 'ready' : 'needs-age');
      if (session.ageConfirmed) realtime.connect();
    } catch {
      setPhase('error');
    }
  }, [api, realtime, setIdentity, setPhase]);

  /** The user declared they are 18 or older. This is a self-declaration, never verification (AD-19: the server enforces in Phase 3). */
  const declareAdult = useCallback(async () => {
    try {
      const session = await api.confirmAge();
      setIdentity(session.identity);
      setPhase('ready');
      realtime.connect();
    } catch {
      setPhase('error');
    }
  }, [api, realtime, setIdentity, setPhase]);

  /** Declaring under 18 shows the denial message and no platform content. Nothing is requested or stored. */
  const declareUnderage = useCallback(() => {
    setPhase('underage');
    // The server records the deterrent; a failure must not change what the user sees.
    api.declareUnderage().catch(() => undefined);
  }, [api, setPhase]);

  const logout = useCallback(async () => {
    const session = await api.logout();
    setIdentity(session.identity);
  }, [api, setIdentity]);

  return { bootstrap, declareAdult, declareUnderage, logout };
}
