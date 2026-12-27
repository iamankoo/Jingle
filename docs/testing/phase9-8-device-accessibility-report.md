# Phase 9.8 device compatibility and accessibility report

Status: **automated responsive, accessibility and keyboard checks implemented and run on three browser engines in CI; physical-device verification not done.** Phase 9 is not closed, and 9.8 is **not** closed: the manual device checks and a screen-reader pass are still open (see section 8).

What the evidence is and is not:

- Playwright **emulates** viewports. It does not model a phone's touch behaviour, safe areas, on-screen keyboard, browser chrome or real fonts.
- Playwright's **WebKit is an engine build, not Safari**; its **Firefox is a patched build**. A pass in one engine says nothing about the other two or about a real iPhone.
- Camera and microphone in CI are **synthetic** (fake devices); no real camera, microphone or network was used.
- axe-core finds about a third of accessibility problems. It is one input here, next to explicit keyboard, focus, structure and layout assertions.

## 1. Page and route inventory

Every route in `apps/web/src/App.tsx` and every Admin Console module, with states, the checks added in 9.8, and what is still missing.

| Page / state | Route | Interactions | 9.8 automated coverage | Missing |
|---|---|---|---|---|
| Age gate; under-18 denial | any route before confirmation | confirm / deny | Matrix (9 viewports × 3 engines) incl. axe, landmark, h1; existing `journey.spec.ts` | – |
| Home | `/` | Find People, nav, online count | Matrix; keyboard focus-visibility sweep (first 25 Tab stops) | – |
| About | `/about` | read | Matrix | – |
| Username dialog | opened from Find People | typing, Enter, Escape, Tab / Shift+Tab | Matrix (fits in every viewport, axe); focus trap, Escape, **focus restored to the opener** | iOS on-screen keyboard (manual 19) |
| Find / preferences | `/find` | username-gated form, continents, keywords, gender, languages | Matrix; 320 px; 200 % text | – |
| Camera explainer; permission denied | `/find` states | allow / deny | Matrix; denied-permission layout test | Real browser prompts (manual 8, 9, 10) |
| Matching (searching) | `/find` state | cancel, simulate match | Matrix | – |
| Call: picture-in-picture, 50/50 | `/call` | layout switch, controls, chat, report | Matrix; call controls reached, operated and left by keyboard only | Real media, real network (manual 1–7) |
| Report dialog | from the call | 8 categories, submit | Matrix (fits, axe); dialog focus rules | Screen reader (manual 16) |
| Login, Register | `/login`, `/register` | forms | Matrix | Error states by screen reader |
| Saved, Blocked, Requests | `/saved`, `/blocked`, `/requests` | signed-out gate shown (registered-only) | Matrix; **h1 added** | Signed-in list states are covered by the mock UI tests, not by the matrix |
| Recent | `/recent` | list | Matrix | – |
| Settings | `/settings` | enhancement slider, account | Matrix; **slider height fixed** | – |
| Not found | `*` | home link | Matrix; **h1 added** | – |
| Admin Console, 11 modules | `apps/admin` `/overview … /audit` | navigation, tables | 9 viewports × 3 engines: 11 module links, no overflow, no axe violations (staff API stubbed) | Real staff API by a person (manual 12–15); screen reader (16) |

## 2. Viewport and browser matrix

Viewports: 320×568, 360×640, 375×812, 430×932, 768×1024, 1024×768, 1280×720, 1440×900, 1920×1080 (phones, tablets portrait and landscape, laptops, a large desktop), plus the existing six in `responsive.spec.ts` (390×844 and 844×390 landscape among them). Engines: Chromium, Firefox, WebKit. Each public or account page and each dialog or call state is visited at every viewport; every visit asserts:

- no horizontal overflow of the document;
- no axe-core violation (the `region` rule is off, as in the existing suite);
- exactly one `main` landmark and at most one `h1`, no heading level skipped;
- no interactive element smaller than 24×24 CSS px (WCAG 2.5.8 minimum); the number of elements below 44 px is recorded (section 4) but not asserted.

Dialogs are also asserted to lie inside the viewport. The call page is checked in picture-in-picture and 50/50 layouts. Results of the final CI run are in section 9.

## 3. Defects found and fixed (all verified by the matrix)

| # | Finding | Severity | Fix |
|---|---|---|---|
| 1 | After Escape closed the username dialog, **focus did not return to the opener** (the dialog is opened from state, so Radix had no trigger to restore to). Keyboard and screen-reader users lost their place (WCAG 2.4.3). Affects every dialog built on `Modal` | High | `Modal` remembers the focused element when it opens and focuses it again on close |
| 2 | The sign-in gate on Saved / Blocked / Requests and the 404 page had **no h1** (axe `page-has-heading-one`) | Medium | `StatePanel` takes a `heading` prop; those pages render `h1` |
| 3 | The enhancement-intensity slider was 16 px tall, below the 24 px minimum target | Medium | `min-h-6` |
| 4 | On Linux Firefox and WebKit the **preferences page scrolled sideways at 320 px** (19 px and 5 px): fieldsets and the keyword field kept their intrinsic minimum width, and buttons did not wrap. Chromium and Windows fonts hid it | Medium | `min-w-0` on the fieldsets and the keyword field; buttons get `max-w-full` and centred, wrapping text |
| 5 | In an engine without `MediaStream` the mock stream binding threw and **React unmounted the whole page** (blank screen) | Medium | `VideoTile` guards the assignment. The real-media path was not affected (it needs `getUserMedia` first) |

## 4. Findings not fixed

| # | Finding | Severity | Why not fixed |
|---|---|---|---|
| A | **There is no error boundary.** Any render exception blanks the page (this is how finding 5 showed itself). A friendly recovery page is a copy and design decision | Medium | Needs an owner-visible copy and behaviour decision; not a minimal fix |
| B | **Only a light theme exists** (white surfaces, purple and pink accents, product requirement 3.1). The batch brief mentions a dark plum theme and light/dark support; neither exists. The test records that `prefers-color-scheme: dark` does not change the page | Owner decision | Adding a dark theme is a redesign, not an accessibility fix. The pink accent was not touched |
| C | At **320 px wide with text-only 200 % zoom** the header wordmark overflows by about 30 px. At 640 px with 200 % text there is no overflow, and at 320 px with normal text there is none | Low | The WCAG reflow criterion (1.4.10) is met by narrowing the viewport, which is what the 320 px checks do; text-only 200 % at 320 px is stricter than the requirement |
| D | Elements between 24 and 44 px: recorded counts per page are in `phase9-8/<engine>.jsonl` (CI artifact), for example the call page has up to 23 controls below 44 px at some sizes. They meet WCAG 2.5.8 (24 px). The project's own default button is 44 px | Low | The 44 px figure is a design guideline (WCAG 2.5.5 Level AAA), not asserted |
| E | The earlier axe `color-contrast` flake in `journey.spec.ts` (PR #13, one run, passed on rerun, web code unchanged) was **not reproduced** in this batch's runs of that spec on three engines. It remains unexplained | Low | Cannot be fixed without a reproduction |

## 5. Accessibility audit

| Area | Result |
|---|---|
| Semantics and landmarks | One `main` per page on every visited state; one `h1`; no skipped heading levels (asserted) |
| Names, roles, labels | axe finds no unnamed control, unlabelled input or invalid ARIA on any visited state. Dialog close buttons carry `aria-label="Close dialog"`; Radix names dialogs from their titles |
| Error association | Form errors are tied to their fields with `aria-describedby` / `aria-invalid` (reviewed in `Field.tsx`, `KeywordInput.tsx`); not re-tested by a screen reader |
| Keyboard | Username dialog: Tab and Shift+Tab stay inside, Escape closes, focus returns to the opener (finding 1). Home page: every one of the first 25 Tab stops shows a visible focus indicator. Call controls: reached, activated and left by keyboard only. The existing keyboard walkthrough in `journey.spec.ts` also runs on all three engines |
| Focus visible | Global `:focus-visible` outline (3 px, brand colour) in `tokens.css` |
| Live regions | Present where state changes (`role="status"`, `aria-live="polite"`, `role="alert"` for errors). A test asserts regions exist and that none uses `aria-live="assertive"`. Nothing high-frequency (online count, timers) announces. Chat content is not placed in a live region that would read private text aloud unprompted — **not verified with a screen reader** |
| Contrast | axe `color-contrast` reports no violation on any visited state in the single light theme. Hover, disabled and every error state were not each audited; the pink accent is unchanged |
| Reduced motion | `tokens.css` zeroes animation and transition durations under `prefers-reduced-motion: reduce`; the test emulates it and requires the longest transition and animation under 50 ms |
| Zoom and text size | 200 % text at 640 px: no overflow and the primary action reachable. 320 px: see finding C |
| Permissions denied | Camera or microphone denied: a clear message, no matching started, layout intact on all viewports (test) |
| Screen reader | **Not run.** No NVDA or VoiceOver pass exists (manual check 16) |

## 6. Browser matrix limits

| Engine | What it is | What a pass does not show |
|---|---|---|
| Chromium | The Chrome engine, synthetic devices | Edge, real devices, Android Chrome behaviour |
| Firefox | Playwright's patched Firefox | Desktop Firefox on Windows or macOS; Firefox on Android. A local Windows run of this build was unstable (graphics crashes, timeouts) and is **not** used as evidence; only Linux CI is |
| WebKit | Playwright's WebKit build | **Safari**, iOS Safari, iOS keyboard, safe areas. The Windows build of Playwright's WebKit has no `MediaStream`, so the local Windows run could only test the non-media parts; Linux CI is the evidence |

## 7. Manual device checklist

[phase9-8-manual-device-checklist.md](phase9-8-manual-device-checklist.md): the 16 outstanding checks classified (needs a person or device versus covered by an automated test that does not replace the manual pass), six new device-only checks, and a record table. **Every physical row is BLOCKED; none is claimed.** The owner's earlier partial results on one Android phone (`docs/device-test-plan.md`) are unchanged.

## 8. What remains (not closable by automation)

- All physical-device checks, iPhone and Safari in particular, real keyboards, safe areas, real networks.
- A screen-reader pass (NVDA, VoiceOver) of the report dialog, forms and Admin tables.
- Forced-colours and OS high-contrast checks.
- The owner decisions in findings A and B.

## 9. Results of the final CI run

See the pull request. The `device-matrix` workflow publishes each engine's per-page measurements (`phase9-8/<engine>.jsonl`: overflow, axe findings, heading and landmark counts, undersized targets) as an artifact.
