import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { usernameOf, useAppState } from '../../state/appState';
import { useSessionActions } from '../../state/useSession';

const card = 'flex flex-col gap-3 rounded-card border border-line bg-surface p-5 shadow-card';
const row =
  'inline-flex min-h-11 items-center justify-between gap-3 rounded-xl border border-line px-4 font-semibold text-ink hover:border-brand-300 hover:bg-brand-50';

/**
 * The account area, reached from the menu. It adds no feature: it gathers the pages that used to sit in the header
 * (Saved, Blocked, Requests, Recent) and the sign-in options, and shows who is signed in.
 */
export function AccountPage() {
  const identity = useAppState((s) => s.identity);
  const username = usernameOf(identity);
  const { logout } = useSessionActions();
  const registered = identity.kind === 'registered';
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 py-8 sm:px-6 sm:py-10">
      <h1 className="text-3xl font-extrabold text-ink sm:text-4xl">Account</h1>
      <section aria-label="Who is using Jingle Mingle" className={card}>
        {registered ? (
          <p className="text-ink-soft">
            Signed in as <bdi className="font-semibold text-ink">{identity.username}</bdi>.
          </p>
        ) : identity.kind === 'guest' ? (
          <p className="text-ink-soft">
            You are using Jingle Mingle as a guest, <bdi className="font-semibold text-ink">{identity.username}</bdi>.
            Register to save people, block people and receive connection requests.
          </p>
        ) : (
          <p className="text-ink-soft">
            You have not chosen a name yet. You are asked for one the first time you start finding people.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          {registered ? (
            <Button variant="secondary" onClick={() => void logout()}>
              Log out
            </Button>
          ) : (
            <>
              <Link
                to="/login"
                className="inline-flex min-h-11 items-center rounded-full bg-brand-gradient px-5 font-semibold text-on-brand shadow-card hover:brightness-110"
              >
                Log in
              </Link>
              <Link
                to="/register"
                className="inline-flex min-h-11 items-center rounded-full border border-brand-500 px-5 font-semibold text-brand-800 hover:bg-brand-100"
              >
                Register
              </Link>
            </>
          )}
        </div>
      </section>
      <nav aria-label="Account pages" className={card}>
        <ul className="flex flex-col gap-2">
          {registered ? (
            <>
              <li>
                <Link className={row} to="/saved">
                  Saved users <span aria-hidden="true">›</span>
                </Link>
              </li>
              <li>
                <Link className={row} to="/blocked">
                  Blocked users <span aria-hidden="true">›</span>
                </Link>
              </li>
              <li>
                <Link className={row} to="/requests">
                  Connection requests <span aria-hidden="true">›</span>
                </Link>
              </li>
            </>
          ) : null}
          {username ? (
            <li>
              <Link className={row} to="/recent">
                Recent users <span aria-hidden="true">›</span>
              </Link>
            </li>
          ) : null}
          <li>
            <Link className={row} to="/settings">
              Settings <span aria-hidden="true">›</span>
            </Link>
          </li>
        </ul>
      </nav>
    </div>
  );
}
