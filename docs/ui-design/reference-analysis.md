# Visual reference analysis

Status: UI redesign, started 2026-12-28 as a separate activity after Phase 9 (Phase 9 stays OPEN; this work does not close or change it).

## 1. What was inspected

| File | Location | Pages | Content |
|---|---|---|---|
| `Jingle_Mingle_Dark_Design.pdf` | `assests/` | 3 | Dark theme: landing page mock-up (960 x 840 pt), laptop blueprint (984 x 855 pt), phone blueprint (1116 x 570 pt) |
| `Jingle_Mingle_Bright_Design.pdf` | `assests/` | 3 | The same three pages in the bright theme |
| `new-theme.png` | `assests/` | - | A dark landing-page rendering with photographs, a moon switch, icon buttons and a glow (used for the dark visual mood and the icon style) |
| `new logo.png`, `Connection Animation.png` | `assests/` | - | The logo (has transparency artefacts, so the vector redraw in `Logo.tsx` stays) and a neon connection animation still |

The two PDFs are image-only (no text layer). They were rendered page by page with PyMuPDF at 70 dpi into `docs/ui-design/reference/` (`dark-p01.png` ... `bright-p03.png`) and each page was looked at. The originals in `assests/` were not modified. The filenames say *Dark* and *Bright*, not *desktop* and *mobile*: the desktop and phone layouts are pages 2 and 3 of each file.

| Page | Dark | Bright |
|---|---|---|
| 1 Landing mock-up | `reference/dark-p01.png` | `reference/bright-p01.png` |
| 2 Laptop blueprint | `reference/dark-p02.png` | `reference/bright-p02.png` |
| 3 Phone blueprint | `reference/dark-p03.png` | `reference/bright-p03.png` |

## 2. Palette (sampled from the rendered pages)

Values were read from pixels (most frequent and button colours), not guessed.

| Role | Dark | Bright |
|---|---|---|
| Page background | `#180f1b` (deep aubergine) | `#fbf4f6` (blush white) |
| Band / alternate section | `#180f1b` | `#fef7f9` |
| Panel / video placeholder | `#2a1325` | `#f5e4eb` |
| Raised surface | `#3a2032` (the "finding people" panel) | `#fce6ee` |
| Footer | `#2b1426` | `#291725` (dark plum, light text) |
| Primary (buttons, outlines) | `#d94f85` (hot pink) | `#ae3b6e` (raspberry) |
| Primary button text | dark (`#180f1b`) | white |
| Secondary button | transparent, 1.5 px pink outline, pink text | the same, raspberry |
| "Next person" button | primary pink | soft pink `#ffb6cc` with dark text |
| Text | `#fff2f7` | `#291725` |
| Muted text | `#a49ba2`, `#9b9098` | derived (`#75606f`) |
| Highlight heading | pink (`Start in one tap`) | raspberry; the second heading is **green** (`Stay in control`) |
| Video tile ("Stranger") | `#2a1325` | `#291725` (dark in both themes) |

The new-theme image adds: a pink to coral gradient on the primary button, a faint pink glow at the lower right of the page, a green "online" dot and signal bars, and dark glass-like pills for labels over video.

## 3. Typography

The headline uses a heavy geometric grotesque (Bricolage/Familjen-like), the body a humanist geometric sans (Figtree-like). Hierarchy on the landing page: headline about 56 px at weight 800 with tight leading (1.05), lead paragraph about 18 px, feature titles about 20 px at weight 600, body 15 to 16 px, captions 12 to 13 px, brand wordmark lowercase pink in the PDF mock-up (`jingle mingle`) and two-colour `Jingle Mingle` in the new-theme image. Headlines are balanced (two lines).

Implementation: no web font is downloaded (the Content Security Policy allows no third-party origin, and a self-hosted font file would be a new asset). The stack names `Figtree` and `Outfit` first and falls back to the system UI font; headings use weight 800 and a negative tracking. Known limitation: on a device without those fonts the system font is shown.

## 4. Shapes, effects, icons

- Controls are pills (fully rounded) in `new-theme.png`; the PDF mock-up uses about 10 to 12 px radius. The implementation uses pills for buttons (matches the image the owner added most recently) and a 1.25 rem radius for cards (matches the PDF frames).
- Frames and cards carry a thin pink outline in the dark theme and a raspberry outline in the bright one.
- Shadows are soft in the bright theme (pink tint) and deep and dark in the dark theme. A subtle radial glow sits at the lower right in the dark theme (`new-theme.png`) and at the upper right in the bright theme.
- Icons are outline icons, 2 px stroke, round caps, in circular 44 px buttons (microphone, camera, flag, "more"); the primary action ("Next") is a pink pill with a shuffle icon.
- Video labels are small dark pills ("You", "Stranger") with a green signal icon on the remote tile.

## 5. Layout, page 1 (landing)

Header: wordmark left, "Log in" outlined button right (new-theme: centred navigation `Home / Features / Safety / About` with an underlined active item, a moon switch, `Log in`, and a filled `Get Started`). Hero in two columns: headline, lead text, two buttons (filled and outlined), a small "For people aged 18 and over" line on the left; on the right a framed call preview (two tiles, then a pink `Next person` bar and an outlined `Report`). Below: three short feature statements in a row (`Start in one tap`, `Stay in control`, `Pick your interests`), then a footer band with a one-line kindness message.

## 6. Layout, page 2 (laptop blueprint)

1. **Home**: top bar (logo, online count, Recent, Profile), a one-line tagline strip, the user's own video preview with a `Find match` button on it, an "About Jingle Mingle + live moments" panel at the right, a live text strip at the bottom.
2. **Your details**: one column of fields (name, gender, age 18+, interest keywords, language, location, who to meet) and a `Find match` button.
3. **Finding a match**: own video on the left, a "finding people" animation panel on the right (equal halves), a control row under both: Mic, Camera, Cut, Next, Chat, Report.
4. **In call, chat open**: the match video large, own video as a small picture in the lower right corner, a chat column on the right (messages, then a message box with Send), the same control row below the video.

Flow: Home, Details, Finding, In call. Next ends the call and returns to Finding; Cut ends the call and returns to Home.

## 7. Layout, page 3 (phone blueprint)

1. Home: slim top bar (JM, a dot, Recent, Me), the user's live video filling the screen with `Find match` on it, a live text strip.
2. Details: the same fields, one column.
3. Finding: the finding animation fills the screen, the user's own video shrinks to a corner, a three-by-two control grid (Mic, Camera, Cut / Next, Chat, Report) and the live text strip.
4. In call: the match video fills the screen ("swipe up for next"), own video in the corner, the same controls.
5. Chat open: the match video on the upper part, messages in the lower half, a message box with Send, and a row `Close chat / Next / Report`.

## 8. How the references were applied (and where they were not)

The brief asks to reproduce the visual language faithfully and not to invent product behaviour or change locked rules. The PDFs are partly a *visual* reference and partly a *product* sketch, so each difference was decided against the existing, owner-approved product:

| Reference shows | Decision | Why |
|---|---|---|
| Colours, outlines, pills, glow, icon style, two themes | **Applied** | Visual language |
| Landing: headline, two buttons, call preview, three feature points | **Applied** with the existing copy. The headline stays "Connect with World..." and the tagline "Meet Strangers. Make Connections." | The owner-approved wording is locked by tests (`owner-decisions.test.tsx`, journeys). The mock-up headline "Meet someone new tonight" is a sample. |
| "Text chat only" button | **Not added** | No text-only mode exists; it would be new product behaviour and needs an owner decision |
| Online count in the top bar | Kept on the home page (existing counter) | Existing behaviour |
| "Your details" collecting name, gender, age, language, location | The existing Find People page keeps its fields (keywords, gender preference, languages, geography) in cards; the username prompt is unchanged | Age is a gate (self-declaration, locked), username is its own step; no new data is collected |
| Control row Mic / Camera / Cut / Next / Chat / Report | **Applied** to the existing call controls (microphone, camera, switch camera, fullscreen, filters, chat, report, Next, End Call); `Cut` is the existing End Call | Same behaviours, PDF arrangement |
| Chat opens as a right column (laptop) and as the lower half (phone) | **Applied** | Layout only |
| Own video as a small corner picture | **Applied** (existing picture-in-picture, 50/50 and expand modes are kept) | Existing behaviour |
| "Swipe up for next" on the phone | **Not added** | A gesture that ends a call is new behaviour (accidental swipes); the Next button stays. Reported as a possible owner decision |
| "Live text strip", "live moments", a Profile button | **Not added** | No such feature exists |
| Finding animation panel | **Applied** as a pulsing connection animation behind the existing "Looking for someone..." status | Visual |
| Wordmark `jingle mingle` in text only | The existing logo mark and two-colour wordmark are kept | The owner's logo asset |
| Icon buttons with photographs | Illustration only on the home page (no real people or photographs) | No photographs or stock images are used |

## 9. Responsive transitions derived for sizes the PDFs do not show

The PDFs show two sizes (laptop and phone). The in-between sizes follow the same rules:

- Header: logo and theme switch always visible; below 1024 px the links collapse to a menu; from 1024 px the links are inline (the Signed-in-as text appears from 1280 px).
- Home: one column below 1024 px (text, then the preview); two columns from 1024 px; larger type and spacing from 1600 px.
- Find People: one column of cards; two columns from 1024 px.
- Call: see `design-system.md` (call grid): stacked on phones, chat as the lower half; tablets use the large stacked layout; chat becomes a right column from 1024 px; a phone held sideways puts the controls beside the video and the chat over the video.
- Admin: a sidebar from 768 px, a module strip on phones, tables as labelled cards on phones.
