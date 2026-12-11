import { useCallback, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { StatePanel } from '../../components/ui/StatePanel';
import type { UserRef } from '../../domain/types';
import { useServices } from '../../services/context';
import { useObservable } from '../../services/observable';
import { useList, type ListState } from './useList';

function ListShell<T extends UserRef>({
  title,
  state,
  reload,
  emptyTitle,
  emptyText,
  row,
}: {
  title: string;
  state: ListState<T>;
  reload: () => void;
  emptyTitle: string;
  emptyText: string;
  row: (item: T) => ReactNode;
}) {
  return (
    <div className="mx-auto max-w-2xl px-4 py-8">
      <h1 className="text-3xl font-extrabold text-ink">{title}</h1>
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
          <ul className="flex flex-col divide-y divide-line rounded-card border border-line bg-white">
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
  return (
    <ListShell
      title="Saved users"
      state={state}
      reload={reload}
      emptyTitle="No saved users yet"
      emptyText="People you save after a call appear here."
      row={(u) => (
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Remove ${u.username} from saved`}
          onClick={() => void api.removeSavedUser(u.ref).then(reload)}
        >
          Remove
        </Button>
      )}
    />
  );
}

export function BlockedPage() {
  const { api } = useServices();
  const load = useCallback(() => api.listBlockedUsers(), [api]);
  const { state, reload } = useList(load);
  return (
    <ListShell
      title="Blocked users"
      state={state}
      reload={reload}
      emptyTitle="You have not blocked anyone"
      emptyText="People you block will not be matched with you."
      row={(u) => (
        <Button
          size="sm"
          variant="secondary"
          aria-label={`Unblock ${u.username}`}
          onClick={() => void api.unblockUser(u.ref).then(reload)}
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
  const { recent } = useServices();
  const users = useObservable(recent.users);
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
            <ul className="flex flex-col divide-y divide-line rounded-card border border-line bg-white">
              {users.map((u) => (
                <li key={u.ref} className="p-3">
                  <bdi className="font-semibold">{u.username}</bdi>
                </li>
              ))}
            </ul>
            <Button className="mt-4" variant="secondary" onClick={() => recent.clear()}>
              Clear recent users
            </Button>
          </>
        )}
      </div>
    </div>
  );
}
