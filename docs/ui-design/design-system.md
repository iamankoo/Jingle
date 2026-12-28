# Design system

Source of truth: `packages/design-tokens/tokens.css`. Both apps (Web Client and Admin Console) import it. Values come from the owner's PDFs (`reference-analysis.md`).

## 1. Themes

- **Dark is the default.** The bright theme is optional. The switch is the sun/moon button in the header (Web Client and Admin Console) and on the age gate; it changes the theme at once, with no reload.
- The theme is the `data-theme` attribute on `<html>` (`dark` or `light`). All colours are CSS variables (`--jm-*`) defined per theme; Tailwind's colour names (`ink`, `surface`, `brand-600`, ...) point at them (`@theme inline`), so a component never contains a colour.
- **No flash of the wrong theme:** `public/theme-init.js` (a separate same-origin file, because the Content Security Policy forbids inline scripts) runs in `<head>` before the first paint and sets `data-theme` from the saved choice. A saved value that is not exactly `dark` or `light` is ignored.
- **Persistence:** after an explicit choice only, one key `jm-theme` with the value `dark` or `light` is written to `localStorage`. Nothing is written before the person chooses, so the existing storage tests (AD-15: no storage across a full flow) still hold unchanged. This is a narrow exception to AD-15 and is recorded as **OD-UI-02, awaiting the owner's confirmation** (it holds no personal data; the alternative is no persistence).
- `<meta name="color-scheme">` and `color-scheme` on `html` make native controls (scrollbars, checkboxes, selects) follow the theme; `<meta name="theme-color">` follows the switch.

## 2. Colour tokens

| Token (Tailwind name) | Dark | Bright | Use |
|---|---|---|---|
| `page` | `#180f1b` | `#fbf4f6` | page background |
| `surface` | `#231424` | `#fffafc` | cards, panels |
| `surface-alt` | `#2a1325` | `#f5e4eb` | inputs, tinted panels |
| `surface-raised` | `#3a2032` | `#ffffff` | dialogs, toasts |
| `line` | `#4b2c44` | `#ecd3de` | dividers, card borders |
| `edge` | `#8d6b82` | `#9d6f8c` | input borders (3:1, WCAG 1.4.11) |
| `ink` / `ink-soft` / `muted` | `#fff2f7` / `#dcc9d3` / `#a99aa5` | `#291725` / `#5a4155` / `#75606f` | text |
| `brand-600` (primary) | `#d94f85` | `#ae3b6e` | primary actions |
| `on-brand` | `#180f1b` | `#ffffff` | text on primary |
| `brand-50 ... 900` | plum tints to light pinks | light pinks to deep raspberry | tints, borders, text accents |
| `accent-*` | `#ff86b0` / `#ffa6c4` text | `#b2335f` / `#962a52` text | secondary accent |
| `success` / `warning` / `danger` / `info` | `#5ad394` / `#f0b44c` / `#f47b83` / `#8ec5ff` | `#1f7a54` / `#8a5a00` / `#b3261e` / `#1b5fa8` | states |
| `on-danger` | `#180f1b` | `#ffffff` | text on a danger fill |
| `video`, `video-alt` | `#2a1325`, `#1f1022` | `#291725`, `#3a2132` | video tiles (dark in both themes) |
| `focus` | `#f6a9c5` | `#7d2550` | focus ring (3 px, 2 px offset) |
| `overlay` | 70% near-black | 55% plum | behind dialogs |

The brand scale is *semantic*, not literal: `brand-50` is always the faintest tint and `brand-900` the strongest text, so the same class reads correctly in both themes (a tint is dark in the dark theme and light in the bright theme).

## 3. Contrast

Measured on the shipped values (WCAG 2.x relative luminance):

| Pair | Dark | Bright |
|---|---|---|
| `ink` on `page` | 17.2:1 | 15.6:1 |
| `ink-soft` on `page` | 11.9:1 | 8.3:1 |
| `muted` on `page` | 7.0:1 | 5.3:1 |
| `muted` on `surface-alt` | 6.4:1 | 4.7:1 |
| `on-brand` on `brand-600` | 4.8:1 | 5.8:1 |
| `brand-800` text on `page` | 10.2:1 | 8.6:1 |
| `danger` text on `page` | 7.1:1 | 6.0:1 |
| `edge` against the input background (`surface-alt`) | 3.7:1 | 3.4:1 |

These were computed from the shipped hex values with the WCAG 2.x relative-luminance formula (a first draft of the bright `edge` colour measured 2.9:1 on the tinted input background, below the 3:1 non-text minimum, and was darkened). White text on the dark theme's pink (`#d94f85`) is 3.9:1 and fails AA, which is why the primary button uses dark text there, as the reference PDF does. The browser tests also run axe, including colour contrast, on the key screens in both themes at every viewport (see `responsive-validation.md`).

## 4. Typography

`--font-sans`: `Figtree`, `Outfit`, then the system UI stack (no font is downloaded: CSP and no new asset). Headings: weight 800, tracking -0.015em, balanced wrapping. Scale used: display 48 to 96 px (home headline, by width), page title 30 to 36 px, section 20 to 24 px, body 16 px (never below 14 px except 12 px captions), buttons 16 px. Text honours the user's font size (rem units) and was checked at 200% (see validation).

## 5. Shape, depth, spacing

- Radius: `rounded-card` 1.25 rem (cards, panels, tiles), `rounded-control` 0.75 rem (inputs), `rounded-full` (buttons, chips, the theme switch).
- Shadows: `shadow-card`, `shadow-pop` (dialogs, menus), defined per theme.
- Component heights: buttons and inputs 44 px (`min-h-11`); the layout chips on the call screen 40 px (`xs`), the largest primary buttons 48 px.
- Spacing: Tailwind's 4 px scale; page gutters 16 px (phones), 24 px (from 640 px); content width up to 80 rem (90 rem from 1600 px); safe-area insets are added to the header, the call screen and the footer.

## 6. Breakpoints and layout rules

| Width | Name | Rule |
|---|---|---|
| < 640 | phone | one column; the menu is a drawer; the call stacks |
| 640 to 1023 | large phone / tablet | one column with wider gutters; layout chips show full labels; the menu is still a drawer |
| 1024 to 1279 | laptop | inline navigation; two-column home and forms; chat is a right column |
| 1280 to 1599 | desktop | adds the signed-in name to the header |
| 1600 and up | large monitor | larger headline and spacing, content up to 90 rem |
| height <= 500 and landscape | phone held sideways | the header hides during a call; the controls sit beside the video; the chat covers the right part of the video |

**The call screen** is one CSS grid (`.call-grid` in `apps/web/src/index.css`) with the areas `stage`, `chat` and `controls`:

- phone and tablet portrait: stage, then (when open) the chat as a real lower half, then the controls. The chat never covers the controls, so Next, End Call and Report stay reachable with the keyboard open;
- from 1024 px: stage and controls on the left, the chat as a right column (20 to 26 rem);
- phone sideways: stage beside the controls (17 rem).

The `<video>` elements are never moved or re-created by a layout change: only CSS placement changes, so streams and calls are undisturbed (the existing `VideoTile` contract).

## 7. Components

`Button` (primary, secondary, ghost, danger; sizes xs, sm, md, lg), `TextField`, `Modal` (Radix Dialog), `StatePanel`, `Logo`, `ThemeToggle`, icon set `components/ui/icons.tsx` (inline SVG, decorative, the button carries the name). Conventions:

- A control that only shows an icon has an `aria-label` and a `title`; pressed states use `aria-pressed`.
- Primary action = filled pink pill; secondary = outlined pill; destructive = filled danger.
- Every list or page has loading, empty, error and denied states through `StatePanel`.
- Admin Console: the same tokens; the sidebar shows from 768 px; on a phone the modules are a horizontal strip with the open module kept in view, the department focus and sign-out row sit under the page, and tables become labelled cards (explicit ARIA table roles keep them tables for assistive technology).

## 8. Accessibility requirements

Keyboard operation of every control; a visible 3 px focus ring in both themes; focus moves to the page content on navigation and returns to the opener after a dialog; scrollable regions are focusable (the chat list); form errors are announced (`role="alert"`); touch targets 44 px (40 px for the secondary layout chips); `prefers-reduced-motion` stops every animation; text zoom to 200% without horizontal scrolling; colour is never the only signal (network status has text, toggles have labels); decorative images and icons are hidden from assistive technology (`ConnectionPreview` is `aria-hidden` and contains no control).
