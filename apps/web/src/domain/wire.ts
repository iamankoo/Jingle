/**
 * Mapping between the client's Find People preferences and the server's stored form (Phase 4).
 *
 * The client keeps the countries a user SELECTED per continent; the server stores the continents
 * and the countries DESELECTED inside them (postgresql-schema.md §3.3). Both sides use the same
 * placeholder dataset until OD-25 is decided. Nothing here describes the user: only what they want to find.
 */
import { continentById } from './geography';
import type { GeographyPreference, Preferences } from './types';

export interface WireMatchmaking {
  readonly genderPreference: 'female' | 'male' | 'any';
  readonly languages: readonly string[];
  readonly geography:
    | { readonly mode: 'all' }
    | {
        readonly mode: 'continents';
        readonly continents: readonly string[];
        readonly deselectedCountries: readonly string[];
      };
}

export function toWireMatchmaking(preferences: Preferences): WireMatchmaking {
  const geography: GeographyPreference = preferences.geography;
  if (geography.mode === 'all') {
    return { genderPreference: preferences.gender, languages: preferences.languages, geography: { mode: 'all' } };
  }
  const continents = Object.keys(geography.continents);
  const deselected = continents.flatMap((id) => {
    const selected = new Set(geography.continents[id] ?? []);
    return (continentById(id)?.countries ?? []).map((c) => c.code).filter((code) => !selected.has(code));
  });
  return {
    genderPreference: preferences.gender,
    languages: preferences.languages,
    geography: { mode: 'continents', continents, deselectedCountries: deselected },
  };
}

export function fromWireMatchmaking(wire: WireMatchmaking, keywords: readonly string[]): Preferences {
  if (wire.geography.mode === 'all') {
    return { keywords, gender: wire.genderPreference, languages: wire.languages, geography: { mode: 'all' } };
  }
  const deselected = new Set(wire.geography.deselectedCountries);
  const continents: Record<string, readonly string[]> = {};
  for (const id of wire.geography.continents) {
    continents[id] = (continentById(id)?.countries ?? []).map((c) => c.code).filter((code) => !deselected.has(code));
  }
  return {
    keywords,
    gender: wire.genderPreference,
    languages: wire.languages,
    geography: { mode: 'selected', continents },
  };
}
