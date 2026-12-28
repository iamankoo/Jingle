import { Link } from 'react-router';
import { Button } from '../../components/ui/Button';
import { FindPeopleEntry } from '../find/FindPeopleEntry';
import { OnlineCounter } from './OnlineCounter';
import { ConnectionPreview } from './ConnectionPreview';

const POINTS = [
  {
    title: 'Start in one tap',
    text: 'Allow your camera and microphone when you are ready, and you can start finding people.',
  },
  { title: 'Stay in control', text: 'Skip, block or report anyone at any time.' },
  { title: 'Pick your interests', text: 'Add keywords to get matched with people who like the same things.' },
] as const;

export function HomePage() {
  return (
    <div className="mx-auto flex max-w-7xl flex-col gap-12 lg:min-h-[calc(100dvh-11rem)] lg:justify-center px-4 pb-12 pt-8 sm:px-6 sm:pt-12 lg:gap-16 lg:pt-16 min-[1600px]:max-w-[90rem] min-[1600px]:gap-24 min-[1600px]:pt-28 min-[1600px]:pb-24">
      <section className="grid items-center gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] lg:gap-14">
        <div className="flex flex-col items-start gap-5">
          <OnlineCounter />
          <h1 className="text-brand-gradient text-5xl font-extrabold leading-[1.05] sm:text-6xl xl:text-7xl min-[1600px]:text-8xl">
            Connect with World...
          </h1>
          <p className="max-w-xl text-lg text-ink-soft sm:text-xl min-[1600px]:text-2xl">
            Meet Strangers. Make Connections.
          </p>
          <p className="max-w-xl text-base text-muted">
            Start a video chat with someone new. Say hello, and if it is not a match, move on to the next.
          </p>
          <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
            <FindPeopleEntry>
              {(start) => (
                <Button size="lg" onClick={start} className="w-full sm:w-auto">
                  Find People
                </Button>
              )}
            </FindPeopleEntry>
            <Link
              to="/about"
              className="inline-flex min-h-12 items-center justify-center rounded-full border border-brand-500 px-6 text-lg font-semibold text-brand-800 transition hover:bg-brand-100"
            >
              About Jingle Mingle
            </Link>
          </div>
          <p className="text-sm text-muted">For people aged 18 and over.</p>
        </div>
        <ConnectionPreview />
      </section>

      <section aria-label="How Jingle Mingle works" className="border-t border-line pt-10 min-[1600px]:pt-16">
        <ul className="grid gap-8 sm:grid-cols-3">
          {POINTS.map((p, i) => (
            <li key={p.title} className="flex flex-col gap-2">
              <h2
                className={
                  i === 0
                    ? 'text-xl font-bold text-brand-700'
                    : i === 1
                      ? 'text-xl font-bold text-success'
                      : 'text-xl font-bold text-ink'
                }
              >
                {p.title}
              </h2>
              <p className="text-ink-soft">{p.text}</p>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
