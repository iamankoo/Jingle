import { Link } from 'react-router';
import { StatePanel } from '../../components/ui/StatePanel';

export function NotFound() {
  return (
    <div className="mx-auto max-w-xl px-4 py-10">
      <StatePanel
        kind="empty"
        heading="h1"
        title="Page not found"
        action={
          <Link className="font-semibold text-brand-700 underline" to="/">
            Go home
          </Link>
        }
      >
        We could not find that page.
      </StatePanel>
    </div>
  );
}
