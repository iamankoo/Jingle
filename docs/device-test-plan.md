# Physical-device test plan (Phases 5 to 7)

Status: **partly run** on one Android phone (2026-12-19 and 2026-12-20); iPhone, tablet and Windows not run. Automated browsers with
synthetic media do not count as device results.

## Setup

- A build of the pull request branch served over **HTTPS** to the devices (camera and microphone need a secure context;
  `localhost` counts only on the machine that serves it). `PUBLIC_ORIGINS` must list that origin.
- A TURN server both devices can reach is needed for the network-switching and relay rows. None exists yet.
- For a USB-connected Android phone, no public address is needed: run the app in the Codespace, forward port 4173 to
  the PC (`gh codespace ports forward 4173:4173`), then `adb reverse tcp:4173 tcp:4173` and open `http://127.0.0.1:4173`
  on the phone. This cannot test real networks, and it does not work for iPhone.
- Two accounts, one per device; note device, OS version and browser version for every row.

## Devices

Android phone (Chrome), iPhone (Safari), iPad or Android tablet, Windows laptop or desktop (Chrome, Edge, Firefox).
Run every row on each, pairing different device types.

| # | Steps | Expected | Android | iPhone | Tablet | Windows |
|---|---|---|---|---|---|---|
| 1 | Age gate, guest entry, register; portrait and landscape | No clipped or unreachable control | partial: age gate, guest entry, keyboard, preferences and registration in portrait passed; call screen in landscape passed after fix; other screens in landscape not run | not run | not run | not run |
| 2 | Start matching; allow both permissions | Matching starts only after both are allowed | pass: the app explains first; no capture before the tap; both allowed, search starts | not run | not run | not run |
| 3 | Deny one permission | Clear message; no matching | pass after fix: closing the prompt and "Never allow" both block matching. Chrome asks for both in one prompt; denying only one not run | not run | not run | not run |
| 4 | While searching and in a call, switch camera off/on and microphone off/on | Each works alone; partner sees the state; hardware indicator goes off | pass: each switched alone while searching and in a call; partner saw the state; with camera off Android listed no camera client | not run | not run | not run |
| 5 | Switch front and rear camera, or between two cameras | Partner sees the new camera; call continues | pass after fix: front to rear and back, searching and in a call; partner kept receiving video | not run | not run | not run |
| 6 | Unplug the camera while searching, then in a call | Shown as off with a notice; its button reopens it | not run | not run | not run | not run |
| 7 | Unplug the microphone in a call | Same as row 6 | not run | not run | not run | not run |
| 8 | Revoke permission in browser or OS settings during a call | Shown as off; explanation on retry | not run | not run | not run | not run |
| 9 | Start a call while another app holds the camera | Clear "device in use" message | not run | not run | not run | not run |
| 10 | Switch Wi-Fi to mobile data and back | Call recovers, or ends after 30 s with "Connection lost" | not run | not run | not run | not run |
| 11 | Turn the network off for 10 s, then for 60 s | Recovers; then ends on both sides | not run | not run | not run | not run |
| 12 | Background the app or lock the screen for 10 s and 60 s | Note what each OS does; no stuck call | pass: Home 10 s and 60 s and screen lock 15 s and 60 s showed "Video paused" to the partner, audio continued, video returned, call stayed up | not run | not run | not run |
| 13 | Send chat during row 11 | Delivered after recovery, or marked failed with retry | not run | not run | not run | not run |
| 14 | Enhancement on for 10 minutes; note tier, smoothness, battery, heat, memory | No freeze; tier steps down under load | partial: 9.5 minutes with enhancement on, relay-only: 16 to 17 frames per second sent at 360×640, about 13 ms encode, 30.2 to 32.3 °C, memory flat, no freeze (on USB power; load not heavy enough to step a tier down) | not run | not run | not run |
| 15 | Force canvas loss if the browser allows it, else skip | Raw camera continues | not run | not run | not run | not run |
| 16 | Full screen and layout switches | Video never restarts | pass: 50/50, picture-in-picture, both expand views, swap and full screen; videos kept playing on the same connection | not run | not run | not run |
| 17 | Second tab during a search and a call | Says it is in another tab; no video there | pass: the second tab said the call is in another tab and showed no video (partner saw "Video paused" while it was in front) | not run | not run | not run |
| 18 | Save from Recent Users; reload | List cleared after reload | pass: guest partner offered Block only; registered partner offered Save and was saved; list cleared by reload | not run | not run | not run |
| 19 | Log out during a call | Partner is released | pass: logout during a call released the partner and the camera | not run | not run | not run |
| 20 | Relay only on: repeat rows 2, 10 and 11 | Works through TURN | partial: row 2 passed with relay only, both ends on the relay; rows 10 and 11 not run | not run | not run | not run |

Record each cell as pass, fail (with what was seen) or not run.

Android column: vivo V2129, Android 13, Chrome 158.0.8127.107, 2026-12-19 and 20, real camera and microphone, second participant
on the PC with synthetic media. Rows 1, 4, 12 and 16 to 19 were run again or first run after the owner's decisions of 2026-12-20, on the build with relay-only media
served through the Caddy configuration. The phone reached it over USB, so these rows say nothing about real networks.
