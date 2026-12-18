# Physical-device test plan (Phases 5 to 7)

Status: **not run**. Nothing below has been checked on real hardware. Automated browsers with synthetic media do not
count as device results.

## Setup

- A build of the pull request branch served over **HTTPS** to the devices (camera and microphone need a secure context;
  `localhost` counts only on the machine that serves it). `PUBLIC_ORIGINS` must list that origin.
- A TURN server both devices can reach is needed for the network-switching and relay rows.
- Neither exists yet. Making the app or TURN reachable by a phone exposes a service and needs the owner's approval.
- Two accounts, one per device; note device, OS version and browser version for every row.

## Devices

Android phone (Chrome), iPhone (Safari), iPad or Android tablet, Windows laptop or desktop (Chrome, Edge, Firefox).
Run every row on each, pairing different device types.

| # | Steps | Expected | Android | iPhone | Tablet | Windows |
|---|---|---|---|---|---|---|
| 1 | Age gate, guest entry, register; portrait and landscape | No clipped or unreachable control | | | | |
| 2 | Start matching; allow both permissions | Matching starts only after both are allowed | | | | |
| 3 | Deny one permission | Clear message; no matching | | | | |
| 4 | While searching and in a call, switch camera off/on and microphone off/on | Each works alone; partner sees the state; hardware indicator goes off | | | | |
| 5 | Switch front and rear camera, or between two cameras | Partner sees the new camera; call continues | | | | |
| 6 | Unplug the camera while searching, then in a call | Shown as off with a notice; its button reopens it | | | | |
| 7 | Unplug the microphone in a call | Same as row 6 | | | | |
| 8 | Revoke permission in browser or OS settings during a call | Shown as off; explanation on retry | | | | |
| 9 | Start a call while another app holds the camera | Clear "device in use" message | | | | |
| 10 | Switch Wi-Fi to mobile data and back | Call recovers, or ends after 30 s with "Connection lost" | | | | |
| 11 | Turn the network off for 10 s, then for 60 s | Recovers; then ends on both sides | | | | |
| 12 | Background the app or lock the screen for 10 s and 60 s | Note what each OS does; no stuck call | | | | |
| 13 | Send chat during row 11 | Delivered after recovery, or marked failed with retry | | | | |
| 14 | Enhancement on for 10 minutes; note tier, smoothness, battery, heat, memory | No freeze; tier steps down under load | | | | |
| 15 | Force canvas loss if the browser allows it, else skip | Raw camera continues | | | | |
| 16 | Full screen and layout switches | Video never restarts | | | | |
| 17 | Second tab during a search and a call | Says it is in another tab; no video there | | | | |
| 18 | Save from Recent Users; reload | List cleared after reload | | | | |
| 19 | Log out during a call | Partner is released | | | | |
| 20 | Relay only on: repeat rows 2, 10 and 11 | Works through TURN | | | | |

Record each cell as pass, fail (with what was seen) or not run.
