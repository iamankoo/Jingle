import { Link } from 'react-router';
import { Logo } from '../../components/Logo';
import { Button } from '../../components/ui/Button';
import { FindPeopleEntry } from '../find/FindPeopleEntry';
import { OnlineCounter } from './OnlineCounter';

export function HomePage() {
  return (
    <div className="mx-auto flex max-w-5xl flex-col items-center gap-10 px-4 py-10 text-center sm:py-16">
      <Logo size="lg" withTagline />
      <div className="flex flex-col items-center gap-4">
        <h1 className="text-brand-gradient text-4xl font-extrabold leading-tight sm:text-6xl">Connect with World...</h1>
        <p className="max-w-xl text-lg text-ink-soft">Meet Strangers. Make Connections.</p>
        <OnlineCounter />
      </div>
      <div className="grid w-full gap-6 sm:grid-cols-2">
        <section className="flex flex-col items-center gap-3 rounded-card border border-line bg-white p-6 shadow-card">
          <h2 className="text-2xl font-bold text-brand-800">Find People</h2>
          <p className="text-ink-soft">Add your keywords and preferences, then start a video chat with someone new.</p>
          <FindPeopleEntry>
            {(start) => (
              <Button size="lg" onClick={start}>
                Find People
              </Button>
            )}
          </FindPeopleEntry>
        </section>
        <section className="flex flex-col items-center gap-3 rounded-card border border-line bg-white p-6 shadow-card">
          <h2 className="text-2xl font-bold text-accent-700">About Jingle Mingle</h2>
          <p className="text-ink-soft">Learn how Jingle Mingle works and how it keeps you in control.</p>
          <Link
            to="/about"
            className="inline-flex min-h-12 items-center justify-center rounded-full border border-brand-300 px-6 text-lg font-semibold text-brand-800 hover:bg-brand-50"
          >
            About Jingle Mingle
          </Link>
        </section>
      </div>
    </div>
  );
}
