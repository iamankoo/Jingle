import { useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../../components/ui/Button';
import { TextField } from '../../components/ui/Field';
import { Modal } from '../../components/ui/Modal';
import { LIMITS } from '../../config';
import { normalizeUsername, validateUsername } from '../../domain/validation';
import { useServices } from '../../services/context';
import { usernameOf, useAppState } from '../../state/appState';

/** The username prompt, shown on the first Find People click when there is no username (requirement 3.2). */
export function UsernamePrompt({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const { api } = useServices();
  const setIdentity = useAppState((s) => s.setIdentity);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const problem = validateUsername(name);
    if (problem) return setError(problem);
    setBusy(true);
    try {
      const session = await api.createGuestIdentity(normalizeUsername(name));
      setIdentity(session.identity);
      onDone();
    } catch {
      setError('We could not save your username. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      onOpenChange={(next) => !next && onClose()}
      title="Choose a username"
      description="This is the name the people you meet will see."
    >
      <form onSubmit={(e) => void submit(e)} noValidate className="flex flex-col gap-4">
        <TextField
          label="Username"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setError(undefined);
          }}
          error={error}
          autoComplete="nickname"
          autoFocus
          hint={`Up to ${LIMITS.usernameMax} characters.`}
        />
        <Button type="submit" disabled={busy}>
          {busy ? 'Saving…' : 'Continue'}
        </Button>
      </form>
    </Modal>
  );
}

/**
 * Wraps a trigger so that clicking it goes to Find People, first asking for a username
 * if the session has none.
 */
export function FindPeopleEntry({ children }: { children: (start: () => void) => ReactNode }) {
  const navigate = useNavigate();
  const username = useAppState((s) => usernameOf(s.identity));
  const [asking, setAsking] = useState(false);
  const start = () => (username ? navigate('/find') : setAsking(true));
  return (
    <>
      {children(start)}
      <UsernamePrompt
        open={asking}
        onClose={() => setAsking(false)}
        onDone={() => {
          setAsking(false);
          navigate('/find');
        }}
      />
    </>
  );
}
