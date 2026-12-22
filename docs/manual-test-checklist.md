# Phase 8 manual and device test checklist

For the owner or a tester with real devices. **None of these has been run by a person; none is marked verified.** The status column is a classification, and automated evidence is not manual verification. Mark each line with the date, the device, the browser version and pass or fail. Automated suites cannot cover real cameras, real networks or Safari itself (Playwright's WebKit is not Safari).

Set-up: run the stack as in [README.md](../README.md) (`npm run dev:deps`, `npm run db:migrate`, `npm run dev`), and the Admin Console with `npm run dev --workspace @jingle/admin`. Use two devices, or one device and a second browser. For a phone, use the same Wi-Fi or a secure tunnel to a **local** build; do not expose a public deployment.

Status values: **Verified** (a person ran it and recorded the result), **Failed**, **Not run**, **Blocked by environment**, **Requires owner action**. As of 2026-12-22 there are **0 verified, 0 failed, 16 not run** (10 need a physical device or the owner; 6 are manual passes of behaviour that is covered by automated tests).

| # | Check | Status | Automated evidence (not a substitute) | Result (date, device, browser, pass or fail) |
|---|---|---|---|---|
| 1 | Windows desktop, Chrome and Edge: Guest joins, matches a second user, a call connects with video and audio; chat works; end call | Requires owner action | Chromium real-backend suite passed in CI (synthetic camera); Edge never run | |
| 2 | Windows desktop, Firefox: The same | Requires owner action | Firefox real-backend passed in Codespaces on earlier code (40 passed); not run on final code | |
| 3 | iPhone, Safari: The same; rotate the phone; lock and unlock the screen during the call | Requires owner action | Playwright WebKit (not Safari) ran on earlier code; no iPhone ever | |
| 4 | Android, Chrome: The same; switch the camera; background the browser for 10 seconds | Requires owner action | none recorded for the final code | |
| 5 | Tablet (any), portrait and landscape: Layout, call controls and the report dialog stay usable | Requires owner action | Mock responsive suite covers tablet viewports in CI (layout only) | |
| 6 | Any phone: Turn Wi-Fi off during a call, then on: the call recovers or ends cleanly with a message | Requires owner action | Network blackhole and ICE restart covered by a Chromium test; no real network switch | |
| 7 | Any phone: Switch Wi-Fi to mobile data during a call | Requires owner action | none | |
| 8 | Any: Deny the camera or microphone at the browser prompt: a clear message, no stuck state | Requires owner action | Chromium test of permission denied (earlier phases) | |
| 9 | Any: Revoke the camera permission in browser settings during a call | Requires owner action | none | |
| 10 | Any: Open the camera in another app first (camera busy): a clear message | Requires owner action | Chromium synthetic-device fault tests only; a real busy camera is not simulated | |
| 11 | Any: Report the other person in each of the 8 categories; confirm "No video, audio or chat is recorded or attached" is shown | Not run (manual) | Integration test covers all 8 categories; UI text covered by unit tests | |
| 12 | Admin Console, desktop and a 390 px window: Sign in as test staff, open all 11 modules, open a report, record each decision | Not run (manual) | Unit tests and the stubbed responsive test in CI; not run against the real API by a person | |
| 13 | Admin Console: On a suspected-underage report try a ban with no finding (refused), then with "Credible" and notes | Not run (manual) | Integration tests (OD-12) | |
| 14 | Admin Console: Analytics page: switch Daily, Weekly, Monthly; a figure under 5 shows "Fewer than 5" | Not run (manual) | Integration and unit tests | |
| 15 | Admin Console: Sign in as an Admin and confirm Staff, permanent delete and safety settings are refused | Not run (manual) | Integration tests (OD-18). **Updated 2026-12-22:** a co-founder Admin is allowed, only ordinary staff are refused | |
| 16 | Keyboard and screen reader (NVDA or VoiceOver): Report dialog and the Admin Console tables are usable | Requires owner action | axe-core automated checks only; no screen reader run | |

Use test accounts only. Do not create the real founder accounts for this; those follow [founder-bootstrap.md](founder-bootstrap.md).
