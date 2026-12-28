# Responsive and accessibility validation (UI redesign)

Date: 2026-12-28. Branch `ui-reference-redesign`. This is browser-automation evidence (emulated viewports, Playwright's Chromium, Firefox and WebKit). It is **not** physical-device or screen-reader evidence: those stay BLOCKED exactly as in Phase 9.8.

## 1. What was tested

- Spec: `apps/web/e2e/ui-redesign.spec.ts`, config `apps/web/playwright.ui.config.ts`.
- **Viewports (17):** phones 320x568, 360x640, 375x667, 390x844, 412x915, 430x932 and 844x390 (landscape); tablets 600x960, 768x1024, 820x1180, 1024x768; laptops 1280x720, 1366x768, 1440x900; desktops 1600x900, 1920x1080; monitor 2560x1440.
- **Themes (2):** dark (default) and bright, each chosen through the stored preference.
- **Screens, per viewport and theme:** age gate, home, about, username to Find People preferences, camera permission, matching (searching), call with picture-in-picture, call with chat open, call 50/50, call ended, menu open (below 1024 px), settings, log in, register. **Admin Console** (11 modules, API stubbed) at 360x740, 768x1024, 1366x768 and 2560x1440 in both themes, plus the Reports module with realistic rows.
- **Checks on every screen:** no horizontal overflow; call controls inside the viewport, none overlapping another, none under the video, each at least 34 px tall (measured; the intended size is 44 px, 40 px for the layout chips); the video stage keeps a usable height (at least 180 px, 150 px on a phone held sideways, 120 px with the chat open, 100 px with the chat open on a screen 640 px tall or less; the CI runner's wider fonts make the header taller, so 360x640 measured 115 px there); the chat input stays inside the viewport with the chat open; axe (WCAG A and AA rules, **including colour contrast**) on the age gate, home, find, call states, settings, log in and the admin pages. Admin tables are checked to be cards below 768 px and tables above.
- **Cross-cutting tests:** the theme switches without a reload (a window variable survives the click) and the stored value is exactly `{"jm-theme":"light"}`; dark with an empty storage by default; a stored value that is not a theme is ignored; the stored theme is applied before the first paint after a reload; a visible 3 px focus ring on keyboard focus; text at 200% zoom on a phone has no horizontal overflow; reduced motion turns the animations off.
- **Existing suites re-run** because the layout changed: unit and component tests (668), the Phase 9.8 matrix (`journey`, `responsive`, `phase9-8-matrix`, `error-boundary`; 52 tests per browser).

## 2. Results

| Run | Browser | Result |
|---|---|---|
| UI redesign spec, all 17 viewports x 2 themes (final code) | Chromium | **75 passed, 0 failed** |
| Existing matrix (final code) | Chromium | **52 passed, 0 failed** |
| UI redesign spec, 7 representative viewports x 2 themes (final code) | Firefox and WebKit | 69 passed, 1 intermittent axe failure (Firefox, bright, 390x844): it passed 3 of 3 times when re-run alone; the rule was not captured (see section 4) |
| UI redesign spec, all 17 viewports (an earlier build, 4 parallel workers) | Firefox and WebKit | 41 of 142 failed, 38 of them 90 s timeouts inside `evaluate`, `screenshot` or `click` (machine overload over 28 minutes). Re-run with 2 workers: 39 passed; the other 2 passed when run alone. No assertion about layout failed |
| Existing matrix (earlier build) | Firefox and WebKit | 102 passed, 2 failed: one 30 s timeout that passed alone, and the keyboard-walkthrough test on WebKit (section 4) |
| Unit and component tests | jsdom | 668 passed, 1 skipped |
| Lint, format check, type check | - | clean |

Not run on the final code: the Firefox and WebKit existing matrix and the full 17-viewport UI spec in those two browsers (the CI `device-matrix` workflow runs the existing matrix in all three; the pull request's checks are the authority).

## 3. Defects the validation found and the fixes

Found by assertions: the chat message list was not keyboard-focusable once the layout made it scroll (axe `scrollable-region-focusable`); a control row overflowed the right edge on a phone held sideways; the video stage was too short at 360x640 and 320x568; the age gate's first Tab stop was the theme switch instead of the answer buttons; a clipped Cancel button on a phone held sideways (two existing tests caught the last two; the code was fixed, not the tests); the bright input border measured 2.9:1.

Found only by looking at the screenshots (assertions passed): at 320x568 with the chat open the chat panel was crushed and "Next" and "End Call" wrapped inside their buttons; the home page left a large empty block on a 2560x1440 monitor; the landscape chat column was too narrow ("Report" wrapped letter by letter); on a phone the admin account block pushed the content down by about 330 px. All fixed and re-checked.

## 4. Known limitations and remaining issues

- **Intermittent axe failures (cause found in one place, not proven for all):** the pull request's CI run showed that the age-gate step ran axe straight after navigation, sometimes while the page still showed only "Loading…" (no `h1`, rule `page-has-heading-one`). That race in the new test is fixed (it now waits for the age-gate heading). Two earlier one-off axe failures during the local runs (Chromium 320x568 and Firefox 390x844, each passing on every re-run) were not captured with their rule name, so this is the likely, not a confirmed, explanation.
- **WebKit on Windows and the keyboard walkthrough:** `journey.spec.ts` "keyboard-only walkthrough" fails on the Playwright WebKit build on this Windows computer because that browser does not make links Tab stops (the debug output showed it skipping every link); the same test passed in WebKit on the Linux CI runner on `main`. Not caused by this work (it also failed with the original shell file restored). CI decides.
- **Chat open on very small phones:** at 320x568 (with the prototype banner) the video is about 100 px tall while the chat is open, as in the reference's chat-open phone frame; the network note and layout chips are hidden then and return when the chat is closed. On iOS the on-screen keyboard behaviour could not be tested (no physical device); the page asks browsers to resize the layout for the keyboard (`interactive-widget=resizes-content`, honoured by Chromium-based browsers, not by Safari).
- **Fonts:** the reference's typefaces are named first in the font stack but no font file is downloaded or shipped (CSP and no new asset), so devices without them show the system font.
- **Contrast measured at design time** is in `design-system.md` section 3; axe measures it on the rendered pages. Gradients and images behind text were not measured separately (the primary-button gradient ends keep the same contrast pair).
- **Not done:** real-device checks, screen-reader testing, the "Text chat only", swipe-up and live text strip items from the PDFs (new product behaviour, owner decision), photographs of people (illustration only).

## 5. Screenshots

- Curated set (dark and bright, Chromium, 7 viewports, 5 screens each plus two admin shots): `docs/ui-design/screenshots/dark/` and `docs/ui-design/screenshots/light/`. File names: `<viewport>-<number>-<screen>.jpg` (02 home, 04 find, 07 call picture-in-picture, 08 call with chat open, 12 settings), `admin-reports-<size>.jpg`.
- Full set of 17 viewports, both themes and all screens: regenerate with `npx playwright test -c playwright.ui.config.ts --project=chromium` in `apps/web` (written to `apps/web/ui-shots/<browser>/<theme>/`, git-ignored).
- Before (unchanged): `docs/screenshots/phase-2/` (the 13 reference images are not overwritten).
- References: `docs/ui-design/reference/` (the six rendered PDF pages).
