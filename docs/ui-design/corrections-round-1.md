# UI corrections, round 1 (2026-12-29)

From the founder's review of the running application. Branch `ui-corrections-round-1`, on top of the merged redesign (PR #16). Phase 9, OD-41 and OD-42 stay open; Phase 10 has not started. No backend, database, EdgeFlow or dependency change.

## What changed

| # | Request | Result |
|---|---|---|
| 1 | Logo at the top-left of the navigation bar | The header is full width, so the logo sits in the top-left corner (16 px from the edge) at every width. It links to the home page. Slightly smaller below 360 px so everything fits on one row at 320 px. |
| 2 | Theme toggle bottom-right, compact, floating | A 44 px floating button at the bottom-right corner (respects the safe area). During a call the bottom-right belongs to the controls, so the call screen shows the same switch in the top-right corner of the video stage instead (hidden on a phone held sideways, where every pixel of height goes to the video). It never covers a call control, the header or the menu button (tested). |
| 3 | Login button top-right, prominent | A solid gradient "Log in" button, 44 px tall, left of the menu button. A registered person sees "Log out" there instead. |
| 4 | Simpler navigation | Home, About, Find People and Settings are no longer header links. A three-line menu button at the top-right opens Home, Settings, Account, About. Keyboard: Tab, Arrow Up/Down, Home, End, Escape (from anywhere, also after a mouse click; focus returns to the button), and an outside click closes it. Choosing an item goes to the page and closes the menu. |
| 5 | Remove language selection | The section is gone (controls, text and its card). |
| 6 | Remove geography selection | The section is gone (controls, text and its card). Keywords and gender preference remain, side by side from 1024 px. |
| 7 | Simplify call controls | Removed: 50/50, Picture-in-picture, Expand their video, Expand my video, Swap videos, Switch camera. Kept: camera, microphone, fullscreen, filters, chat, report, Next, End Call. The video elements and streams are untouched (tested: the same elements and the same stream objects across layout changes). |
| 8 | Automatic video layout | A call starts in 50/50. Opening the chat switches to picture-in-picture (their video main, yours a small floating preview); closing it returns to 50/50. A 0.3 s settle animation (none under reduced motion). The chat now starts closed on every screen size (before, it started open on wide screens). |
| + | Homepage image cards (second message) | Two illustrative cards on the home page: one random boy and one random girl from five images each. Every 15 s each card independently changes to a different image (never the one just shown; 25 combinations), with a cross-fade. Rotation stops while the page is hidden or scrolled out of view, and when the page is left. Labelled "Illustrative profile previews. They are not real people, and not people who are online." Responsive 3:4 cards. |

## Decisions and interpretations (please confirm or correct)

1. **Account menu item.** There was no Account page. To keep Saved users, Blocked users, Connection requests and Recent users reachable once they left the header, "Account" opens a small new page that links to them (plus Settings, Log in, Register or Log out). It adds no feature. If you meant something else by "Account" (for example the Settings page), tell me.
2. **Removed language and geography are not silently applied.** The stored data model is unchanged. But the Find People page now always searches with no language and no geography preference, even if an earlier one was saved with a registered account (otherwise a hidden old choice would keep narrowing the search).
3. **In-call theme toggle** sits in the stage's top-right corner (see 2 above) instead of the bottom-right.
4. **Header wraps at extreme text sizes** (200% text on a phone) onto a second row instead of overflowing.
5. **Image files.** The originals in `assests/` (about 2 MB each) are untouched. Web copies (720 px wide, 37 to 77 KB each, 566 KB in all) are in `apps/web/public/previews/`. The portraits are shown as supplied; `girl 5` is the most revealing, so please check that you are happy with it on the front page of an 18+ service.

## Tests

- Unit and component: 690 passed (new: header navigation and menu keyboard behaviour, Account page, theme toggle placement, find page without language and geography, search sent with no language/geography, the 50/50 and picture-in-picture layout and stream stability, no manual layout controls, image rotation including pause when hidden and timer clean-up, `pickImage` never repeating).
- Browser, Chromium: the UI spec 75 of 75 across 17 viewports and both themes (now also checks: logo, Log in and menu placement, the floating toggle's corner, menu contents and Escape, 50/50 with equal halves, picture-in-picture with the chat, no layout buttons, toggle never on a control, two image cards loaded), plus the 15-second rotation test with a fake clock; the existing matrix 52 of 52.
- Firefox and WebKit: the UI spec on 7 representative viewports, both themes: Firefox all passed; WebKit passed after fixing a real Escape-key gap found there (see below). The existing matrix: Firefox and WebKit all passed except the WebKit keyboard-only walkthrough, which fails on the Windows build of WebKit on this computer (links are not Tab stops there; unchanged by this work, and it passes on the Linux CI runner).
- Lint, format and type checks are clean.

## Defects found by the checks, and fixed

- The in-call theme toggle first covered the menu button (the prototype banner pushes the header down); it moved into the stage corner.
- At 320 px the logo and Log in wrapped to two rows; the logo and Log in are slightly smaller there now.
- At 200% text the header overflowed by 50 px; it now wraps.
- In Safari-family browsers a clicked button does not take focus, so Escape did not close a mouse-opened menu; Escape now works from anywhere.
- Mid-animation measurements gave 0.6 px layout differences in two tests; they wait for the settle animation.

## Limitations

- Real devices, a real Safari, an on-screen keyboard and a screen reader were not tested.
- On a phone held sideways the in-call theme switch is hidden; change the theme before the call or after it.
- The rotation was verified with a fake clock in a browser and with timers in unit tests, not by watching 15 s elapse on a device.
- The Admin Console is unchanged.

## Screenshots

- Before (round 0): `docs/ui-design/screenshots/` (call: `*-07-call-pip.jpg`, `*-08-call-chat.jpg`; header with all links).
- After: `docs/ui-design/corrections-round-1/after/{dark,light}/` (5 viewports: 390x844, 844x390, 768x1024, 1366x768, 1920x1080; screens: home, find, call 50/50, call with chat, menu open, settings, account).
