import { useNavigate } from 'react-router';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { StatePanel } from '../../components/ui/StatePanel';
import { usernameOf, useAppState } from '../../state/appState';
import { UsernamePrompt } from '../find/FindPeopleEntry';

/** Screens that need a username ask for one (the first-time prompt); cancelling returns to the homepage. */
export function RequireUsername({ children }: { children: ReactNode }) {
  const username = useAppState((s) => usernameOf(s.identity));
  const navigate = useNavigate();
  if (username) return <>{children}</>;
  return <UsernamePrompt open onClose={() => navigate('/')} onDone={() => undefined} />;
}

/**
 * Registered-only screens. Guests see a permission-denied state, and the navigation hides
 * the link. The server enforces the rule for real in later phases.
 */
export function RegisteredOnly({ feature, children }: { feature: string; children: ReactNode }) {
  const identity = useAppState((s) => s.identity);
  if (identity.kind === 'registered') return <>{children}</>;
  return (
    <div className="mx-auto max-w-xl px-4 py-10">
      <StatePanel
        kind="denied"
        heading="h1"
        title="Sign in to use this"
        action={
          <Link className="font-semibold text-brand-700 underline" to="/login">
            Log in or register
          </Link>
        }
      >
        {feature} {feature.endsWith('s') ? 'are' : 'is'} available to registered users only.
      </StatePanel>
    </div>
  );
}

/** An account pending deletion cannot start new matchmaking (requirement 3.12). */
export function RequireActiveAccount({ children }: { children: ReactNode }) {
  const identity = useAppState((s) => s.identity);
  if (identity.kind === 'registered' && identity.deletion) {
    return (
      <div className="mx-auto max-w-xl px-4 py-10">
        <StatePanel
          kind="denied"
          heading="h1"
          title="Your account is pending deletion"
          action={
            <Link className="font-semibold text-brand-700 underline" to="/settings">
              Go to settings to restore it
            </Link>
          }
        >
          You cannot start a new match while deletion is pending. You can restore your account with your current
          password until the recovery period ends.
        </StatePanel>
      </div>
    );
  }
  return <>{children}</>;
}
