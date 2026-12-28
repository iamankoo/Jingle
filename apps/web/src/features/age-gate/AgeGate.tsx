import { Logo } from '../../components/Logo';
import { Button } from '../../components/ui/Button';
import { ThemeToggle } from '../../theme/ThemeToggle';
import { useSessionActions } from '../../state/useSession';

/**
 * The 18+ age gate (product requirement 3.1). It is presented as a SELF-DECLARATION:
 * it never says or implies that the age was verified. Until the session is confirmed
 * no platform content is rendered (see SessionGate). The server-side gate arrives in Phase 3 (AD-19).
 */
export function AgeGate() {
  const { declareAdult, declareUnderage } = useSessionActions();
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-6 px-4 py-10 text-center sm:px-6">
      <Logo size="lg" withTagline />
      <div className="flex w-full flex-col items-center gap-5 rounded-card border border-line bg-surface p-6 shadow-card sm:p-8">
        <h1 className="text-3xl font-extrabold text-ink">Are you 18 or older?</h1>
        <p className="text-lg text-ink-soft">
          Jingle Mingle is for adults only. Please tell us whether you are 18 years of age or older to continue.
        </p>
        <div className="flex w-full flex-col gap-3 sm:flex-row sm:justify-center">
          <Button size="lg" onClick={() => void declareAdult()}>
            I am 18 or older
          </Button>
          <Button size="lg" variant="secondary" onClick={declareUnderage}>
            I am under 18
          </Button>
        </div>
        <p className="max-w-md text-sm text-muted">
          This is a self-declaration. Jingle Mingle does not verify your age, and your answer is your own statement.
        </p>
        <ThemeToggle className="absolute right-4 top-[max(1rem,env(safe-area-inset-top))]" />
      </div>
    </main>
  );
}

/** Shown after an under-18 declaration. No platform content, navigation or counter is rendered. */
export function UnderageNotice() {
  return (
    <main className="mx-auto flex w-full max-w-xl flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
      <Logo size="md" />
      <h1 className="text-3xl font-extrabold text-ink">Sorry, you cannot use Jingle Mingle</h1>
      <p className="text-lg text-ink-soft">Jingle Mingle is only for people aged 18 and over.</p>
      <p className="text-sm text-muted">You can close this page.</p>
    </main>
  );
}
