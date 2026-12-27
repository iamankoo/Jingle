import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { USES_MOCK_SERVICES } from '../../config';
import { useServices } from '../../services/context';
import { ApiError, REPORT_CATEGORIES, REPORT_DESCRIPTION_MAX, type ReportCategory } from '../../services/types';
import { REPORT_LABELS } from './labels';

export interface ReportTarget {
  /** The call-participant or recent-entry reference. The server resolves who it is. */
  readonly ref: string;
  readonly username: string;
}

/** Report a user (Phase 8, task 8.10): a category, optional details, and an honest answer about what happened. */
export function ReportDialog({ target, onClose }: { target: ReportTarget | null; onClose: () => void }) {
  const { api } = useServices();
  const [category, setCategory] = useState<ReportCategory | ''>('');
  const [details, setDetails] = useState('');
  const [state, setState] = useState<'editing' | 'sending' | 'sent'>('editing');
  const [error, setError] = useState<string>();
  useEffect(() => {
    setCategory('');
    setDetails('');
    setState('editing');
    setError(undefined);
  }, [target?.ref]);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!target || category === '' || state === 'sending') return;
    setState('sending');
    setError(undefined);
    api.submitReport(target.ref, category, details.trim() === '' ? undefined : details).then(
      () => setState('sent'),
      (e: unknown) => {
        setState('editing');
        setError(e instanceof ApiError ? e.message : 'That did not work. Please try again.');
      },
    );
  }

  return (
    <Modal
      open={target !== null}
      onOpenChange={(o) => !o && onClose()}
      title="Report this user"
      description={
        USES_MOCK_SERVICES
          ? 'Tell us what went wrong. Prototype: reports are not sent anywhere yet.'
          : 'Tell us what went wrong. The other person is not told who reported them.'
      }
    >
      {state === 'sent' ? (
        <div className="flex flex-col gap-3">
          <p role="status" className="text-ink-soft">
            Thank you. Your report was received. Reports are reviewed by people; you will not be told the outcome.
          </p>
          <Button onClick={onClose}>Done</Button>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-3">
          <fieldset className="flex min-w-0 flex-col">
            <legend className="mb-1 text-sm font-semibold text-ink">
              What is wrong with <bdi>{target?.username}</bdi>?
            </legend>
            {REPORT_CATEGORIES.map((c) => (
              <label key={c} className="flex min-h-9 items-center gap-2 text-ink">
                <input
                  type="radio"
                  name="report-category"
                  value={c}
                  checked={category === c}
                  onChange={() => setCategory(c)}
                />
                {REPORT_LABELS[c]}
              </label>
            ))}
          </fieldset>
          <label className="flex flex-col gap-1 text-sm font-semibold text-ink">
            Details (optional)
            <textarea
              dir="auto"
              rows={3}
              maxLength={REPORT_DESCRIPTION_MAX}
              value={details}
              onChange={(e) => setDetails(e.target.value)}
              className="rounded-xl border border-line px-3 py-2 text-base font-normal"
            />
          </label>
          <p className="text-sm text-muted">No video, audio or chat is recorded or attached.</p>
          {error ? (
            <p role="alert" className="text-danger">
              {error}
            </p>
          ) : null}
          <Button type="submit" disabled={category === '' || state === 'sending'}>
            {state === 'sending' ? 'Sending…' : 'Submit report'}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
        </form>
      )}
    </Modal>
  );
}
