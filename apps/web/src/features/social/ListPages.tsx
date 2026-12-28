import { useCallback, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { StatePanel } from '../../components/ui/StatePanel';
import type { UserRef } from '../../domain/types';
import { useServices } from '../../services/context';
import { useObservable } from '../../services/observable';
import { useAppState } from '../../state/appState';
import { useList, type ListState } from './useList';
import { ReportDialog, type ReportTarget } from '../safety/ReportDialog';

/** Runs a change on a list entry, then reloads. A failure is announced instead of being swallowed. */
function useListAction(reload: () => void) {
  const [error, setError] = useState<string | undefined>();
  const run = useCallback(
    (action: () => Promise<void>) => {
      setError(undefined);
      action().then(reload, () => {
        setError('That did not work. Please try again.');
        reload();
      });
    },
    [reload],
  );
  return { run, error };
}

function ListShell<T extends UserRef>({
  title,
  state,
  reload,
  emptyTitle,
  emptyText,
  row,
  actionError,
  notice,
}: {
  title: string;
  state: ListState<T>;
  reload: () => void;
  emptyTitle: string;
  emptyText: string;
  row: (item: T) => ReactNode;
  actionError?: string | undefined;
  notice?: string | undefined;
}) {
  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <h1 className="text-3xl font-extrabold text-ink">{title}</h1>
      {actionError ? (
        <div role="alert" className="mt-4 rounded-card border border-danger/40 bg-danger/10 p-3 text-ink">
          {actionError}
        </div>
      ) : null}
      {notice ? (
        <p role="status" className="mt-4 text-ink">
          {notice}
        </p>
      ) : null}
      <div className="mt-6">
        {state.status === 'loading' ? <StatePanel kind="loading" title="Loading…" /> : null}
        {state.status === 'error' ? (
          <StatePanel
            kind="error"
            title="We could not load this list"
            action={<Button onClick={reload}>Try again</Button>}
          >
            Check your connection and try again.
          </StatePanel>
        ) : null}
        {state.status === 'ready' && state.rows.length === 0 ? (
          <StatePanel kind="empty" title={emptyTitle}>
            {emptyText}
          </StatePanel>
        ) : null}
        {state.status === 'ready' && state.rows.length > 0 ? (
          <ul className="flex flex-col divide-y divide-line rounded-card border border-line bg-surface">
            {state.rows.map((item) => (
              <li key={item.ref} className="flex flex-wrap items-center justify-between gap-2 p-3">
                <bdi className="break-all font-semibold text-ink">{item.username}</bdi>
                <span className="flex gap-2">{row(item)}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    </div>
  );
}

export function SavedPage() {
  const { api } = useServices();
  const load = useCallback(() => api.listSavedUsers(), [api]);
  const { state, reload } = useList(load);
  const { run, error } = useListAction(reload);
  const [notice, setNotice] = useState<string | undefined>();
  // One answer for every reason a request cannot be made: the sender never learns why (AD-14).
  const askToConnect = (ref: string) => {
    setNotice(undefined);
    api.sendConnectionRequest(ref).then(
      (result) => setNotice(result === 'sent' ? 'Request sent.' : 'That person is not available right now.'),
      () => setNotice('That did not work. Please try again.'),
    );
  };
  return (
    <ListShell
      title="Saved users"
      state={state}
      reload={reload}
      actionError={error}
      notice={notice}
      emptyTitle="No saved users yet"
      emptyText="People you save after a call appear here."
      row={(u) => (
        <>
          <Button size="sm" aria-label={`Ask ${u.username} to connect`} onClick={() => askToConnect(u.ref)}>
            Ask to connect
          </Button>
          <Button
            size="sm"
            variant="secondary"
            aria-pressed={u.notifyOnline}
            aria-label={`Notify me when ${u.username} is online`}
            onClick={() => run(() => api.setSavedUserNotify(u.ref, !u.notifyOnline))}
          >
            {u.notifyOnline ? 'Notifications on' : 'Notifications off'}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            aria-label={`Remove ${u.username} from saved`}
            onClick={() => run(() => api.removeSavedUser(u.ref))}
          >
            Remove
          </Button>
        </>
      )}
    />
  );
}

export function BlockedPage() {
  const { api } = useServices();
  const load = useCallback(() => api.listBlockedUsers(), [api]);
  const { state, reload } = useList(load);
  const { run, error } = useListAction(reload);
  return (
    <ListShell
      title="Blocked users"
      state={state}
      reload={reload}
      actionError={error}
      emptyTitle="You have not blocked anyone"
      emptyText="People you block will not be matched with you."
      row={(u) => (
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Unblock ${u.username}`}
          onClick={() => run(() => api.unblockUser(u.ref))}
        >
          Unblock
        </Button>
      )}
    />
  );
}

export function RequestsPage() {
  const { api } = useServices();
  const load = useCallback(() => api.listConnectionRequests(), [api]);
  const { state, reload } = useList(load);
  return (
    <ListShell
      title="Connection requests"
      state={state}
      reload={reload}
      emptyTitle="No connection requests"
      emptyText="Requests you send and receive appear here."
      row={(u) =>
        u.direction === 'incoming' ? (
          <>
            <Button
              size="sm"
              aria-label={`Accept ${u.username}`}
              onClick={() => void api.respondToRequest(u.ref, true).then(reload)}
            >
              Accept
            </Button>
            <Button
              size="sm"
              variant="secondary"
              aria-label={`Decline ${u.username}`}
              onClick={() => void api.respondToRequest(u.ref, false).then(reload)}
            >
              Decline
            </Button>
          </>
        ) : (
          <span className="text-sm text-muted">Pending</span>
        )
      }
    />
  );
}

/** Recent users: this page-session only, never written to browser storage. Clearing them never touches saved users. */
export function RecentPage() {
  const { recent, api } = useServices();
  const users = useObservable(recent.users);
  const registered = useAppState((s) => s.identity.kind === 'registered' && s.identity.deletion === null);
  const [message, setMessage] = useState<string | undefined>();
  const [report, setReport] = useState<ReportTarget | null>(null);
  const act = (action: () => Promise<void>, done: string) => {
    setMessage(undefined);
    action().then(
      () => setMessage(done),
      () => setMessage('That did not work. Please try again.'),
    );
  };
  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <h1 className="text-3xl font-extrabold text-ink">Recent users</h1>
      <p className="mt-2 text-sm text-muted">Kept only while this page is open. Refreshing clears them.</p>
      <div className="mt-6">
        {users.length === 0 ? (
          <StatePanel
            kind="empty"
            title="No recent users"
            action={
              <Link className="font-semibold text-brand-700 underline" to="/find">
                Find People
              </Link>
            }
          >
            People you finish a call with appear here.
          </StatePanel>
        ) : (
          <>
            <ul className="flex flex-col divide-y divide-line rounded-card border border-line bg-surface">
              {users.map((u) => (
                <li key={u.ref} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <bdi className="font-semibold">{u.username}</bdi>
                  <span className="flex gap-2">
                    <Button size="sm" variant="ghost" aria-label={`Report ${u.username}`} onClick={() => setReport(u)}>
                      Report
                    </Button>
                    {registered ? (
                      <>
                        {u.saveable ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            aria-label={`Save ${u.username}`}
                            onClick={() => act(() => api.saveUser(u.ref), `${u.username} was saved.`)}
                          >
                            Save
                          </Button>
                        ) : null}
                        <Button
                          size="sm"
                          variant="secondary"
                          aria-label={`Block ${u.username}`}
                          onClick={() => act(() => api.blockUser(u.ref), `${u.username} was blocked.`)}
                        >
                          Block
                        </Button>
                      </>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
            <p role="status" className="mt-3 min-h-6 text-ink-soft">
              {message ?? ''}
            </p>
            <Button className="mt-4" variant="secondary" onClick={() => recent.clear()}>
              Clear recent users
            </Button>
          </>
        )}
      </div>
      <ReportDialog target={report} onClose={() => setReport(null)} />
    </div>
  );
}
