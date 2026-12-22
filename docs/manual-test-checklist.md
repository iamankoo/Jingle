# Phase 8 manual and device test checklist

For the owner or a tester with real devices. **None of these have been run.** Mark each line with the date, the device, the browser version and pass or fail. Automated suites cannot cover real cameras, real networks or Safari itself (Playwright's WebKit is not Safari).

Set-up: run the stack as in [README.md](../README.md) (`npm run dev:deps`, `npm run db:migrate`, `npm run dev`), and the Admin Console with `npm run dev --workspace @jingle/admin`. Use two devices, or one device and a second browser. For a phone, use the same Wi-Fi or a secure tunnel to a **local** build; do not expose a public deployment.

| # | Device and browser | Check | Result |
|---|---|---|---|
| 1 | Windows desktop, Chrome and Edge | Guest joins, matches a second user, a call connects with video and audio; chat works; end call | |
| 2 | Windows desktop, Firefox | The same | |
| 3 | iPhone, Safari | The same; rotate the phone; lock and unlock the screen during the call | |
| 4 | Android, Chrome | The same; switch the camera; background the browser for 10 seconds | |
| 5 | Tablet (any), portrait and landscape | Layout, call controls and the report dialog stay usable | |
| 6 | Any phone | Turn Wi-Fi off during a call, then on: the call recovers or ends cleanly with a message | |
| 7 | Any phone | Switch Wi-Fi to mobile data during a call | |
| 8 | Any | Deny the camera or microphone at the browser prompt: a clear message, no stuck state | |
| 9 | Any | Revoke the camera permission in browser settings during a call | |
| 10 | Any | Open the camera in another app first (camera busy): a clear message | |
| 11 | Any | Report the other person in each of the 8 categories; confirm "No video, audio or chat is recorded or attached" is shown | |
| 12 | Admin Console, desktop and a 390 px window | Sign in as test staff, open all 11 modules, open a report, record each decision | |
| 13 | Admin Console | On a suspected-underage report try a ban with no finding (refused), then with "Credible" and notes | |
| 14 | Admin Console | Analytics page: switch Daily, Weekly, Monthly; a figure under 5 shows "Fewer than 5" | |
| 15 | Admin Console | Sign in as an Admin and confirm Staff, permanent delete and safety settings are refused | |
| 16 | Keyboard and screen reader (NVDA or VoiceOver) | Report dialog and the Admin Console tables are usable | |

Use test accounts only. Do not create the real founder accounts for this; those follow [founder-bootstrap.md](founder-bootstrap.md).
