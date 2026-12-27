# Phase 9.8 manual device checklist

For a person with real devices. **No row below has been run by this batch. Every row is BLOCKED (no physical device was available to the automation) or already recorded by the owner in `docs/device-test-plan.md`.** Emulated viewports in Playwright and Playwright's WebKit are not physical-device or Safari evidence and are not counted here.

Fill in the last three columns: **Actual**, **Evidence** (screenshot or note, without any personal data), **Tester and date**, and set Result to PASS, FAIL or BLOCKED.

Set-up: an HTTPS build served to the device (camera and microphone need a secure context), two accounts or one account plus a second browser, test accounts only. See `docs/device-test-plan.md` for the USB-connected Android route.

## A. The 16 outstanding checks (from `docs/manual-test-checklist.md`)

Classification: **P** = needs a physical device or a real person; **A** = an automated test exists but does not replace the manual pass.

| # | Device class | Browser / OS | Viewport | Procedure | Expected | Class | Result |
|---|---|---|---|---|---|---|---|
| 1 | Windows desktop | Chrome and Edge, Windows 11 | 1280×720 and above | Guest joins; match a second user; call connects with video and audio; chat; end call | Works; no clipped control | P (Chromium real-backend CI uses synthetic media; Edge never run) | BLOCKED |
| 2 | Windows desktop | Firefox | 1280×720 and above | Same as 1 | Same | P (Firefox real-backend ran earlier on older code) | BLOCKED |
| 3 | iPhone | Safari, iOS | 375×812 / 430×932 | Same; rotate; lock and unlock during the call | Call survives or ends with a clear message | P (no iPhone ever; WebKit engine only) | BLOCKED |
| 4 | Android phone | Chrome | 360×640 and above | Same; switch camera; background 10 s | Same | P (row also partly run by the owner on a vivo V2129, Android 13, 2026-12-19/20, see the device plan) | BLOCKED for the final code |
| 5 | Tablet | Safari or Chrome | 768×1024 and 1024×768 | Portrait and landscape: layout, call controls, report dialog | Usable in both | P / A (responsive suite covers layout only) | BLOCKED |
| 6 | Any phone | Any | – | Wi-Fi off during a call, then on | Recovers or ends cleanly with a message | P / A (Chromium blackhole and ICE-restart test) | BLOCKED |
| 7 | Any phone | Any | – | Switch Wi-Fi to mobile data in a call | Same | P | BLOCKED |
| 8 | Any | Any | – | Deny camera or microphone at the prompt | Clear message; no stuck state | P / A (Chromium test; the matrix now checks the layout of the denied state) | BLOCKED |
| 9 | Any | Any | – | Revoke camera permission in browser settings in a call | Shown off; explanation on retry | P | BLOCKED |
| 10 | Any | Any | – | Open the camera in another app first | Clear "device in use" message | P (a real busy camera cannot be simulated) | BLOCKED |
| 11 | Any | Any | – | Report in each of the 8 categories | Notice "No video, audio or chat is recorded or attached" shown | A (integration test; UI text unit test); manual pass pending | Not run |
| 12 | Desktop and 390 px window | Any | 1440×900, 390×844 | Admin Console: sign in as test staff; open all 11 modules; open a report; record each decision | Works at both widths | A (stubbed responsive test now covers all 9 viewports); manual pass against the real API pending | Not run |
| 13 | Desktop | Any | – | Admin: ban on a suspected-underage report with no finding (refused), then with "Credible" and notes | OD-12 behaviour | A (integration) | Not run |
| 14 | Desktop | Any | – | Admin Analytics: Daily, Weekly, Monthly; a figure under 5 shows "Fewer than 5" | Suppression shown | A | Not run |
| 15 | Desktop | Any | – | Admin signed in as an Admin: Staff, permanent delete and safety settings | Behaviour as updated 2026-12-22 | A | Not run |
| 16 | Desktop | NVDA (Windows) and VoiceOver (macOS or iOS) | – | Report dialog and Admin tables with a screen reader | Names, roles, states and changes are announced; nothing is read twice or leaks content | P (axe and the keyboard tests only; no screen reader run) | BLOCKED |

## B. Added by Phase 9.8 (not in the old 16)

| # | Device class | Procedure | Expected | Result |
|---|---|---|---|---|
| 17 | Phone, real | Open the app at 200 % browser text size and in landscape | No horizontal scroll on any page; the call controls stay on screen | BLOCKED |
| 18 | Phone with a notch or a home indicator | Call page in portrait and landscape | Controls are not under the notch or the indicator (safe-area insets) | BLOCKED |
| 19 | Any phone | Raise the on-screen keyboard in the username dialog and the report dialog | The focused field and the primary button stay reachable | BLOCKED |
| 20 | Any device with "reduce motion" on in the OS | Navigate and start a call | No large motion; nothing depends on animation | BLOCKED (automated check covers the CSS only) |
| 21 | Any device | Use the OS high-contrast or forced-colours mode | Controls, focus and dialog edges remain visible | BLOCKED (not emulated) |
| 22 | Tablet with a hardware keyboard | Tab through the home, find and call pages | Visible focus; logical order; Escape closes dialogs | BLOCKED (automated on desktop engines only) |

## C. Record

| # | Actual | Evidence | Tester, date | Result |
|---|---|---|---|---|
| (one line per row above) | | | | |
