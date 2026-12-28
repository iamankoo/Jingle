import * as RadioGroup from '@radix-ui/react-radio-group';
import { useEffect, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { Button } from '../../components/ui/Button';
import { LANGUAGES } from '../../domain/geography';
import type { GenderPreference, Preferences } from '../../domain/types';
import { validatePreferences } from '../../domain/validation';
import { useServices } from '../../services/context';
import { useAppState } from '../../state/appState';
import { GeographyPicker } from './GeographyPicker';
import { KeywordInput } from './KeywordInput';

const GENDERS: readonly { value: GenderPreference; label: string }[] = [
  { value: 'female', label: 'Female' },
  { value: 'male', label: 'Male' },
  { value: 'any', label: 'Any' },
];

const legend = 'text-lg font-bold text-brand-800';

/**
 * Find People preferences (requirement 3.4). The copy presents these as soft preferences,
 * never as guarantees. A registered user's last-used preferences are remembered with the account; a guest's live in memory only.
 */
export function FindPage() {
  const { api } = useServices();
  const registered = useAppState((s) => s.identity.kind === 'registered');
  const saved = useAppState((s) => s.preferences);
  const setPreferences = useAppState((s) => s.setPreferences);
  const navigate = useNavigate();
  const [draft, setDraft] = useState<Preferences>(saved);
  const [errors, setErrors] = useState<{ geography?: string }>({});

  // The stored preferences arrive after the page may already be showing (a reload goes straight to this page).
  useEffect(() => setDraft(saved), [saved]);

  const update = (patch: Partial<Preferences>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setErrors({});
  };

  function submit(event: FormEvent) {
    event.preventDefault();
    const found = validatePreferences(draft);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setPreferences(draft);
    // A registered user's last-used preferences pre-fill the next search. A failed save never blocks the search.
    if (registered) api.saveProfile({ preferences: draft }).catch(() => undefined);
    navigate('/call');
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-8 sm:px-6 sm:py-10">
      <h1 className="text-3xl font-extrabold text-ink sm:text-4xl">Find People</h1>
      <p className="mt-2 text-ink-soft">
        Tell us what you are looking for. These are preferences, not guarantees: if nobody fits for a while, we widen
        the search. Blocks and safety rules always apply.
      </p>
      <form onSubmit={submit} noValidate className="mt-6 grid gap-5 lg:grid-cols-2">
        <fieldset className="flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface p-5 shadow-card">
          <legend className={legend}>Keywords</legend>
          <KeywordInput keywords={draft.keywords} onChange={(keywords) => update({ keywords })} />
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface p-5 shadow-card">
          <legend className={legend}>Gender preference</legend>
          <RadioGroup.Root
            aria-label="Gender preference"
            value={draft.gender}
            onValueChange={(v) => update({ gender: v as GenderPreference })}
            className="flex flex-wrap gap-3"
          >
            {GENDERS.map((g) => (
              <label
                key={g.value}
                className="inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-edge px-4 font-semibold has-[:checked]:border-brand-600 has-[[data-state=checked]]:border-brand-600 has-[[data-state=checked]]:bg-brand-50"
              >
                <RadioGroup.Item
                  value={g.value}
                  className="flex h-5 w-5 items-center justify-center rounded-full border-2 border-brand-600 bg-surface"
                >
                  <RadioGroup.Indicator className="h-2.5 w-2.5 rounded-full bg-brand-600" />
                </RadioGroup.Item>
                {g.label}
              </label>
            ))}
          </RadioGroup.Root>
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface p-5 shadow-card lg:col-span-2">
          <legend className={legend}>Languages</legend>
          <p className="text-sm text-muted">Choose any number. Sample language list.</p>
          <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-4">
            {LANGUAGES.map((language) => (
              <label key={language.code} className="inline-flex min-h-11 items-center gap-2">
                <input
                  type="checkbox"
                  className="h-5 w-5 accent-brand-600"
                  checked={draft.languages.includes(language.code)}
                  onChange={() =>
                    update({
                      languages: draft.languages.includes(language.code)
                        ? draft.languages.filter((x) => x !== language.code)
                        : [...draft.languages, language.code],
                    })
                  }
                />
                {language.name}
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface p-5 shadow-card lg:col-span-2">
          <legend className={legend}>Geography</legend>
          <GeographyPicker
            value={draft.geography}
            onChange={(geography) => update({ geography })}
            error={errors.geography}
          />
        </fieldset>

        <div className="flex flex-col gap-2 lg:col-span-2">
          <Button type="submit" size="lg" className="w-full sm:w-auto sm:self-start">
            Start finding people
          </Button>
          <p className="text-sm text-muted">
            Next, you will be asked for camera and microphone permission. Nothing is switched on before that.
          </p>
        </div>
      </form>
    </div>
  );
}
