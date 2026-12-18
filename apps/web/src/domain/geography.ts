/**
 * PLACEHOLDER geography dataset (OD-25).
 *
 * The continent model, the authoritative country list and the handling of
 * transcontinental and disputed territories are undecided. This is a small sample
 * so the selector's structure and behaviour can be built and tested. The UI says
 * so wherever it is shown. Replace it when OD-25 is decided.
 */
import { TUNABLES } from '../config';

export const GEOGRAPHY_IS_PLACEHOLDER = true;

export interface Country {
  readonly code: string;
  readonly name: string;
}
export interface Continent {
  readonly id: string;
  readonly name: string;
  readonly countries: readonly Country[];
}

const c = (code: string, name: string): Country => ({ code, name });

const SAMPLE: readonly Continent[] = [
  {
    id: 'africa',
    name: 'Africa',
    countries: [c('EG', 'Egypt'), c('KE', 'Kenya'), c('NG', 'Nigeria'), c('ZA', 'South Africa'), c('MA', 'Morocco')],
  },
  {
    id: 'asia',
    name: 'Asia',
    countries: [
      c('IN', 'India'),
      c('JP', 'Japan'),
      c('ID', 'Indonesia'),
      c('PH', 'Philippines'),
      c('AE', 'United Arab Emirates'),
      c('KR', 'South Korea'),
    ],
  },
  {
    id: 'europe',
    name: 'Europe',
    countries: [c('DE', 'Germany'), c('ES', 'Spain'), c('FR', 'France'), c('IT', 'Italy'), c('PL', 'Poland')],
  },
  {
    id: 'north-america',
    name: 'North America',
    countries: [c('CA', 'Canada'), c('MX', 'Mexico'), c('US', 'United States')],
  },
  {
    id: 'south-america',
    name: 'South America',
    countries: [c('AR', 'Argentina'), c('BR', 'Brazil'), c('CL', 'Chile'), c('CO', 'Colombia')],
  },
  {
    id: 'oceania',
    name: 'Oceania',
    countries: [c('AU', 'Australia'), c('NZ', 'New Zealand'), c('FJ', 'Fiji')],
  },
];

/** PLACEHOLDER language list (no decision yet on the authoritative list). */
export const LANGUAGES: readonly { readonly code: string; readonly name: string }[] = [
  { code: 'ar', name: 'Arabic' },
  { code: 'bn', name: 'Bengali' },
  { code: 'zh', name: 'Chinese' },
  { code: 'en', name: 'English' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'hi', name: 'Hindi' },
  { code: 'id', name: 'Indonesian' },
  { code: 'it', name: 'Italian' },
  { code: 'ja', name: 'Japanese' },
  { code: 'ko', name: 'Korean' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'ru', name: 'Russian' },
  { code: 'es', name: 'Spanish' },
  { code: 'tr', name: 'Turkish' },
  { code: 'ur', name: 'Urdu' },
];

/** A validated replacement may be configured at build time (D8); it is still provisional until OD-25 is decided. */
export const CONTINENTS: readonly Continent[] = TUNABLES.geography ?? SAMPLE;

export const continentById = (id: string): Continent | undefined => CONTINENTS.find((x) => x.id === id);
