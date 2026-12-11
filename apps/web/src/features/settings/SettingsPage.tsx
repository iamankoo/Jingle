import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/Button';
import { TextField } from '../../components/ui/Field';
import { StatePanel } from '../../components/ui/StatePanel';
import { ApiError } from '../../services/types';
import { useServices } from '../../services/context';
import { useAppState } from '../../state/appState';
import { EnhancementControls, ToggleRow } from './EnhancementControls';

function DeletionSection() {
  const { api } = useServices();
  const identity = useAppState((s) => s.identity);
  const setIdentity = useAppState((s) => s.setIdentity);
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  if (identity.kind !== 'registered') return null;
  const pending = identity.deletion;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password === '') return setError('Enter your current password.');
    setBusy(true);
    try {
      setIdentity(pending ? await api.restoreAccount(password) : await api.requestAccountDeletion(password));
      setPassword('');
      setError(undefined);
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === 'wrong_password'
          ? 'That password is not correct.'
          : 'Something went wrong. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-3 rounded-card border border-line p-4" aria-labelledby="del-h">
      <h2 id="del-h" className="text-xl font-bold text-ink">
        {pending ? 'Restore your account' : 'Delete your account'}
      </h2>
      {pending ? (
        <StatePanel kind="denied" title="Deletion is pending">
          Your account will be deleted after {new Date(pending.recoverUntil).toLocaleDateString()}. Enter your current
          password to restore it.
        </StatePanel>
      ) : (
        <p className="text-ink-soft">
          Deleting starts a 30-day recovery period. You can restore the account with your current password until it
          ends. Prototype: nothing is deleted.
        </p>
      )}
      <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-3">
        <TextField
          label="Current password"
          type="password"
          value={password}
          onChange={(e) => {
            setPassword(e.target.value);
            setError(undefined);
          }}
          error={error}
          autoComplete="current-password"
        />
        <Button type="submit" variant={pending ? 'primary' : 'danger'} disabled={busy}>
          {pending ? 'Restore account' : 'Delete account'}
        </Button>
      </form>
    </section>
  );
}

export function SettingsPage() {
  const identity = useAppState((s) => s.identity);
  const visibility = useAppState((s) => s.visibility);
  const setVisibility = useAppState((s) => s.setVisibility);
  const onlineOpt = useAppState((s) => s.notifyOnSavedOnline);
  const requestsOpt = useAppState((s) => s.notifyOnRequests);
  const setOpts = useAppState((s) => s.setNotificationOptions);
  const registered = identity.kind === 'registered';
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 px-4 py-8">
      <h1 className="text-3xl font-extrabold text-ink">Settings</h1>
      <section className="flex flex-col gap-1 rounded-card border border-line p-4" aria-labelledby="vis-h">
        <h2 id="vis-h" className="text-xl font-bold text-ink">
          Visibility
        </h2>
        {registered ? (
          <ToggleRow
            id="vis"
            label="Appear online"
            checked={visibility === 'online'}
            onChange={(on) => setVisibility(on ? 'online' : 'invisible')}
            hint={visibility === 'online' ? 'Online' : 'Invisible: saved users will not see you online.'}
          />
        ) : (
          <p className="text-ink-soft">Visibility is available to registered users.</p>
        )}
      </section>
      <section className="flex flex-col gap-1 rounded-card border border-line p-4" aria-labelledby="not-h">
        <h2 id="not-h" className="text-xl font-bold text-ink">
          Notifications
        </h2>
        {registered ? (
          <>
            <ToggleRow
              id="n-online"
              label="Saved user comes online"
              checked={onlineOpt}
              onChange={(v) => setOpts({ notifyOnSavedOnline: v })}
            />
            <ToggleRow
              id="n-req"
              label="Connection requests"
              checked={requestsOpt}
              onChange={(v) => setOpts({ notifyOnRequests: v })}
            />
          </>
        ) : (
          <p className="text-ink-soft">Notifications are available to registered users.</p>
        )}
      </section>
      <section className="rounded-card border border-line p-4" aria-labelledby="enh-h">
        <h2 id="enh-h" className="mb-2 text-xl font-bold text-ink">
          Video enhancements
        </h2>
        <EnhancementControls />
      </section>
      <DeletionSection />
    </div>
  );
}
