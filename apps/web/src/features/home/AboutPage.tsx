import { Link } from 'react-router';

/** Product information drawn only from the approved requirements (3.1, 3.5, 3.7, 3.8, 3.9, 3.11). */
export function AboutPage() {
  return (
    <article className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-10">
      <h1 className="text-4xl font-extrabold text-ink">About Jingle Mingle</h1>
      <p className="text-lg text-ink-soft">
        Jingle Mingle is a video chat for adults aged 18 and over. Meet strangers, chat face to face, and make
        connections.
      </p>
      <section className="flex flex-col gap-2">
        <h2 className="text-2xl font-bold text-brand-800">How it works</h2>
        <ul className="list-disc space-y-1 pl-6 text-ink-soft">
          <li>Choose a username and, if you like, add keywords, a gender preference, languages and where to look.</li>
          <li>Your preferences help find a better match. They are preferences, not guarantees.</li>
          <li>You can use Jingle Mingle as a guest. A registered account unlocks saved users and more.</li>
        </ul>
      </section>
      <section className="flex flex-col gap-2">
        <h2 className="text-2xl font-bold text-brand-800">Your privacy and control</h2>
        <ul className="list-disc space-y-1 pl-6 text-ink-soft">
          <li>Your camera and microphone are never turned on until you give permission.</li>
          <li>Calls are not recorded by default, and ordinary chat messages are not stored permanently.</li>
          <li>You can report and block people, and leave a call at any time.</li>
          <li>Our age question is a self-declaration. We do not verify your age.</li>
        </ul>
      </section>
      <p>
        <Link className="font-semibold text-brand-700 underline" to="/">
          Back to the homepage
        </Link>
      </p>
    </article>
  );
}
