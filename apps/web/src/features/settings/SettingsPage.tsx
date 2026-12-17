import { useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/Button';
import { TextField } from '../../components/ui/Field';
import { StatePanel } from '../../components/ui/StatePanel';
import { ApiError } from '../../services/types';
import { useServices } from '../../services/context';
import { useAppState } from '../../state/appState';
import { EnhancementControls, ToggleRow } from './EnhancementControls';

const wrongPassword = (e: unknown): boolean =>
  e instanceof ApiError && (e.code === 'wrong_password' || e.code === 'invalid_credentials');

function DeletionSection({ onRequested }: { onRequested: (recoverUntil: string) => void }) {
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
      if (pending) {
        setIdentity(await api.restoreAccount(password));
      } else {
        const result = await api.requestAccountDeletion(password);
        onRequested(result.recoverUntil);
        setIdentity(result.identity);
      }
      setPassword('');
      setError(undefined);
    } catch (e) {
      setError(
        wrongPassword(e)
          ? 'That password is not correct.'
          : e instanceof ApiError && e.code === 'throttled'
            ? 'Too many attempts. Wait a moment and try again.'
            : e instanceof ApiError && e.code === 'invalid'
              ? 'The recovery period has ended, so this account can no longer be restored.'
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
          Deleting signs you out everywhere and starts a 30-day recovery period. During it your account is hidden from
          other people. Log in with your current password before the period ends to restore it. After that, your
          profile, saved users, blocks and preferences are permanently deleted. There is no password recovery, so keep
          your password safe.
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
  const { api } = useServices();
  const identity = useAppState((s) => s.identity);
  const visibility = useAppState((s) => s.visibility);
  const setVisibility = useAppState((s) => s.setVisibility);
  const onlineOpt = useAppState((s) => s.notifyOnSavedOnline);
  const requestsOpt = useAppState((s) => s.notifyOnRequests);
  const setOpts = useAppState((s) => s.setNotificationOptions);
  const registered = identity.kind === 'registered' && identity.deletion === null;
  const [saveError, setSaveError] = useState<string | undefined>();
  const [requestedUntil, setRequestedUntil] = useState<string | undefined>();

  /** Optimistic change; the server's answer decides. A failure puts the old value back and says so. */
  async function persist(apply: () => void, revert: () => void, save: () => Promise<void>) {
    setSaveError(undefined);
    apply();
    try {
      await save();
    } catch {
      revert();
      setSaveError('We could not save that change. It has been undone. Please try again.');
    }
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 px-4 py-8">
      <h1 className="text-3xl font-extrabold text-ink">Settings</h1>
      {requestedUntil ? (
        <StatePanel kind="denied" title="Account deletion requested">
          You have been signed out. Your account is hidden and will be deleted after{' '}
          {new Date(requestedUntil).toLocaleDateString()}. Log in with your current password before then to restore it.
        </StatePanel>
      ) : null}
      {saveError ? (
        <div role="alert" className="rounded-card border border-danger/40 bg-danger/10 p-3 text-ink">
          {saveError}
        </div>
      ) : null}
      <section className="flex flex-col gap-1 rounded-card border border-line p-4" aria-labelledby="vis-h">
        <h2 id="vis-h" className="text-xl font-bold text-ink">
          Visibility
        </h2>
        {registered ? (
          <ToggleRow
            id="vis"
            label="Appear online"
            checked={visibility === 'online'}
            onChange={(on) => {
              const next = on ? 'online' : 'invisible';
              const before = visibility;
              void persist(
                () => setVisibility(next),
                () => setVisibility(before),
                () => api.setVisibility(next),
              );
            }}
            hint={
              visibility === 'online'
                ? 'Online: people who saved you can see when you are online.'
                : 'Invisible: saved users will not see you online. This is the default.'
            }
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
              onChange={(v) => {
                const before = onlineOpt;
                void persist(
                  () => setOpts({ notifyOnSavedOnline: v }),
                  () => setOpts({ notifyOnSavedOnline: before }),
                  () => api.setSavedUserNotifications(v),
                );
              }}
              hint="In the app only, and only for saved users you also switch on in Saved users. Off by default."
            />
            <ToggleRow
              id="n-req"
              label="Connection requests"
              checked={requestsOpt}
              onChange={(v) => setOpts({ notifyOnRequests: v })}
              hint="This setting is kept for this visit only until connection requests arrive."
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
      <DeletionSection onRequested={setRequestedUntil} />
    </div>
  );
}
