import { useEffect, type ReactNode } from 'react';
import { Logo } from '../../components/Logo';
import { Button } from '../../components/ui/Button';
import { StatePanel } from '../../components/ui/StatePanel';
import { useAppState } from '../../state/appState';
import { useSessionActions } from '../../state/useSession';
import { AgeGate, UnderageNotice } from '../age-gate/AgeGate';

/**
 * The age-gate guard: hides ALL platform content until the session is confirmed.
 * (A UX convenience: the real gate is server-side, AD-19, Phase 3.)
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const phase = useAppState((s) => s.phase);
  const { bootstrap } = useSessionActions();
  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  switch (phase) {
    case 'loading':
      return (
        <main className="mx-auto flex flex-1 max-w-md flex-col items-center justify-center gap-6 px-6">
          <Logo size="lg" />
          <StatePanel kind="loading" title="Loading…" className="w-full" />
        </main>
      );
    case 'error':
      return (
        <main className="mx-auto flex flex-1 max-w-md flex-col items-center justify-center gap-6 px-6">
          <Logo size="md" />
          <StatePanel
            kind="error"
            title="We could not load Jingle Mingle"
            className="w-full"
            action={<Button onClick={() => void bootstrap()}>Try again</Button>}
          >
            Check your connection and try again.
          </StatePanel>
        </main>
      );
    case 'needs-age':
      return <AgeGate />;
    case 'underage':
      return <UnderageNotice />;
    case 'ready':
      return <>{children}</>;
  }
}
