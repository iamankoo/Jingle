import { useState } from 'react';
import { MAX_CONTINENTS } from '../../config';
import { CONTINENTS, GEOGRAPHY_IS_PLACEHOLDER } from '../../domain/geography';
import type { GeographyPreference } from '../../domain/types';
import { toggleContinent, toggleCountry } from '../../domain/validation';

/**
 * Geography: All, or 1 to 3 continents. Selecting a continent pre-selects all of its
 * countries, and each can be deselected individually (requirement 3.4). The dataset is a
 * placeholder until OD-25 is decided, and the UI says so.
 */
export function GeographyPicker({
  value,
  onChange,
  error,
}: {
  value: GeographyPreference;
  onChange: (next: GeographyPreference) => void;
  error?: string | undefined;
}) {
  const [limitMessage, setLimitMessage] = useState<string | undefined>();
  const selected = value.mode === 'selected' ? value.continents : {};
  const count = Object.keys(selected).length;

  function pickContinent(id: string) {
    const result = toggleContinent(value, id);
    setLimitMessage(result.error);
    if (!result.error) onChange(result.geography);
  }

  return (
    <div className="flex flex-col gap-3">
      <div role="radiogroup" aria-label="Where to look" className="flex flex-wrap gap-4">
        <label className="inline-flex min-h-11 items-center gap-2 font-semibold">
          <input
            type="radio"
            name="geo-mode"
            className="h-5 w-5 accent-brand-600"
            checked={value.mode === 'all'}
            onChange={() => {
              setLimitMessage(undefined);
              onChange({ mode: 'all' });
            }}
          />
          All
        </label>
        <label className="inline-flex min-h-11 items-center gap-2 font-semibold">
          <input
            type="radio"
            name="geo-mode"
            className="h-5 w-5 accent-brand-600"
            checked={value.mode === 'selected'}
            onChange={() => {
              setLimitMessage(undefined);
              if (value.mode === 'all') pickContinent(CONTINENTS[0]?.id ?? '');
            }}
          />
          Choose continents
        </label>
      </div>

      {value.mode === 'selected' ? (
        <>
          <fieldset className="flex min-w-0 flex-col gap-2">
            <legend className="text-sm font-semibold text-ink">
              Continents ({count} of {MAX_CONTINENTS} chosen)
            </legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {CONTINENTS.map((continent) => (
                <label
                  key={continent.id}
                  className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-line px-3"
                >
                  <input
                    type="checkbox"
                    className="h-5 w-5 accent-brand-600"
                    checked={continent.id in selected}
                    onChange={() => pickContinent(continent.id)}
                  />
                  {continent.name}
                </label>
              ))}
            </div>
          </fieldset>
          {limitMessage ? (
            <p role="alert" className="text-sm font-medium text-danger">
              {limitMessage}
            </p>
          ) : null}
          {CONTINENTS.filter((c) => c.id in selected).map((continent) => (
            <fieldset key={continent.id} className="min-w-0 rounded-xl border border-line p-3">
              <legend className="px-1 text-sm font-semibold text-brand-800">Countries in {continent.name}</legend>
              <div className="grid grid-cols-1 gap-1 sm:grid-cols-2 lg:grid-cols-3">
                {continent.countries.map((country) => (
                  <label key={country.code} className="inline-flex min-h-11 items-center gap-2">
                    <input
                      type="checkbox"
                      className="h-5 w-5 accent-brand-600"
                      checked={(selected[continent.id] ?? []).includes(country.code)}
                      onChange={() => onChange(toggleCountry(value, continent.id, country.code))}
                    />
                    {country.name}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
        </>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
      {GEOGRAPHY_IS_PLACEHOLDER ? (
        <p className="text-sm text-muted">
          Sample country list. The official continents and countries are not decided yet.
        </p>
      ) : null}
    </div>
  );
}
