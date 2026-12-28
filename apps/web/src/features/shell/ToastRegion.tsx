import { Button } from '../../components/ui/Button';
import { useServices } from '../../services/context';
import { useObservable } from '../../services/observable';
import { useAppState } from '../../state/appState';

/** Saved-user and request notifications (registered users only), announced politely. Text only. */
export function ToastRegion() {
  const { notifications } = useServices();
  const items = useObservable(notifications.items);
  const registered = useAppState((s) => s.identity.kind === 'registered');
  const onlineOpt = useAppState((s) => s.notifyOnSavedOnline);
  const requestsOpt = useAppState((s) => s.notifyOnRequests);
  const visible = registered ? items.filter((n) => (n.kind === 'saved-user-online' ? onlineOpt : requestsOpt)) : [];
  return (
    <div
      // A landmark only while there is something in it: the live region itself is always present so it is announced.
      {...(visible.length > 0 ? { role: 'region', 'aria-label': 'Live alerts' } : {})}
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-14 z-30 flex flex-col items-center gap-2 px-4"
    >
      {visible.map((n) => (
        <div
          key={n.id}
          className="pointer-events-auto flex w-full max-w-sm items-center justify-between gap-3 rounded-xl border border-brand-300 bg-surface-raised p-3 shadow-card"
        >
          <p className="text-ink">{n.text}</p>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => notifications.dismiss(n.id)}
            aria-label="Dismiss notification"
          >
            ✕
          </Button>
        </div>
      ))}
    </div>
  );
}
