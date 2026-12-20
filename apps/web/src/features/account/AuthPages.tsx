import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { Button } from '../../components/ui/Button';
import { TextField } from '../../components/ui/Field';
import { StatePanel } from '../../components/ui/StatePanel';
import { validateLogin, validateRegistration } from '../../domain/validation';
import { USES_REAL_ACCOUNTS } from '../../config';
import { useServices } from '../../services/context';
import { ApiError } from '../../services/types';
import { useAppState, useAppStore } from '../../state/appState';

const PROTOTYPE_NOTE = USES_REAL_ACCOUNTS
  ? 'Password recovery is not available yet, so keep your password safe.'
  : 'Prototype: no account is created or saved anywhere yet. Real registration arrives in a later phase.';

export function RegisterPage() {
  const { api } = useServices();
  const setIdentity = useAppState((s) => s.setIdentity);
  const store = useAppStore();
  const navigate = useNavigate();
  const [form, setForm] = useState({ username: '', email: '', password: '', confirmPassword: '' });
  const [errors, setErrors] = useState<ReturnType<typeof validateRegistration>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setErrors((er) => ({ ...er, [key]: undefined }));
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found = validateRegistration(form);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setFailed(false);
    try {
      const session = await api.register(form);
      // A guest's preferences carry over to the new account (user-profile.md §6). Best effort: never blocks registration.
      const { enhancements, preferences } = store.getState();
      await api.saveProfile({ enhancements, preferences }).catch(() => undefined);
      setIdentity(session.identity);
      navigate('/');
    } catch (error) {
      if (error instanceof ApiError && error.code === 'username_taken') {
        setErrors((er) => ({ ...er, username: 'That username is taken. Choose another.' }));
      } else if (error instanceof ApiError && error.code === 'email_unavailable') {
        setErrors((er) => ({ ...er, email: 'That email address cannot be used.' }));
      } else if (error instanceof ApiError && error.code === 'invalid' && error.fields) {
        const f = error.fields;
        setErrors((er) => ({
          ...er,
          ...(f['username']
            ? { username: 'That username is not allowed (3 to 20 letters, numbers, space, _ - .).' }
            : {}),
          ...(f['email'] ? { email: 'Enter a valid email address.' } : {}),
          ...(f['password'] ? { password: 'Use 10 to 128 characters, and not a commonly used password.' } : {}),
          ...(f['confirmPassword'] ? { confirmPassword: 'The passwords do not match.' } : {}),
        }));
      } else {
        setFailed(true);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md px-4 py-10">
      <h1 className="text-3xl font-extrabold text-ink">Create an account</h1>
      <p className="mt-2 text-sm text-muted">{PROTOTYPE_NOTE}</p>
      <form onSubmit={(e) => void submit(e)} noValidate className="mt-6 flex flex-col gap-4">
        <TextField
          label="Username"
          value={form.username}
          onChange={set('username')}
          error={errors.username}
          autoComplete="nickname"
        />
        <TextField
          label="Email"
          type="email"
          value={form.email}
          onChange={set('email')}
          error={errors.email}
          autoComplete="email"
          hint="Your email is not verified, and is not used for recovery."
        />
        <TextField
          label="Password"
          type="password"
          value={form.password}
          onChange={set('password')}
          error={errors.password}
          autoComplete="new-password"
        />
        <TextField
          label="Confirm password"
          type="password"
          value={form.confirmPassword}
          onChange={set('confirmPassword')}
          error={errors.confirmPassword}
          autoComplete="new-password"
        />
        {failed ? (
          <StatePanel kind="error" title="We could not create your account">
            Please try again.
          </StatePanel>
        ) : null}
        <Button type="submit" size="lg" disabled={busy}>
          {busy ? 'Creating…' : 'Register'}
        </Button>
        <p className="text-sm text-ink-soft">
          Already registered?{' '}
          <Link className="font-semibold text-brand-700 underline" to="/login">
            Log in
          </Link>
        </p>
      </form>
    </div>
  );
}

export function LoginPage() {
  const { api } = useServices();
  const setIdentity = useAppState((s) => s.setIdentity);
  const navigate = useNavigate();
  const [form, setForm] = useState({ email: '', password: '' });
  const [errors, setErrors] = useState<ReturnType<typeof validateLogin>>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const set = (key: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setForm((f) => ({ ...f, [key]: e.target.value }));
    setErrors((er) => ({ ...er, [key]: undefined }));
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found = validateLogin(form);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    setFailed(false);
    try {
      setIdentity((await api.login(form)).identity);
      navigate('/');
    } catch (error) {
      if (error instanceof ApiError && error.code === 'invalid_credentials') {
        setErrors({ password: 'The email or password is not correct.' });
      } else if (error instanceof ApiError && error.code === 'throttled') {
        setErrors({ password: 'Too many attempts. Wait a moment and try again.' });
      } else {
        setFailed(true);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-md px-4 py-10">
      <h1 className="text-3xl font-extrabold text-ink">Log in</h1>
      {USES_REAL_ACCOUNTS ? null : (
        <p className="mt-2 text-sm text-muted">
          Prototype: any well-formed email and password signs you in to a mock account.
        </p>
      )}
      <form onSubmit={(e) => void submit(e)} noValidate className="mt-6 flex flex-col gap-4">
        <TextField
          label="Email"
          type="email"
          value={form.email}
          onChange={set('email')}
          error={errors.email}
          autoComplete="email"
        />
        <TextField
          label="Password"
          type="password"
          value={form.password}
          onChange={set('password')}
          error={errors.password}
          autoComplete="current-password"
        />
        {failed ? (
          <StatePanel kind="error" title="We could not log you in">
            Please try again.
          </StatePanel>
        ) : null}
        <Button type="submit" size="lg" disabled={busy}>
          {busy ? 'Logging in…' : 'Log in'}
        </Button>
        {/* AD-25: no recovery in the initial release, so there is deliberately no reset form. */}
        <p className="rounded-xl bg-surface-alt p-3 text-sm text-ink-soft" data-testid="forgot-notice">
          <strong>Forgot your password?</strong> Password recovery is not available in the initial release. If you
          forget it, you will need to register a new account.
        </p>
        <p className="text-sm text-ink-soft">
          New here?{' '}
          <Link className="font-semibold text-brand-700 underline" to="/register">
            Create an account
          </Link>
        </p>
      </form>
    </div>
  );
}
