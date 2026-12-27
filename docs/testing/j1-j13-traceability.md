# J1–J13 traceability matrix (Phase 9, task 9.3)

Journey names and steps are those of [system-design/overview.md](../../system-design/overview.md) (End-to-End User Journeys). Nothing is renamed.

**Test layers.** *Real-backend E2E* = `apps/web/e2e-real/*.spec.ts`: the production web build, EdgeFlow, the HTTP API, the Realtime Gateway, the Background Workers, real PostgreSQL and real Valkey, one independent browser context per person. Only the camera and microphone are synthetic (Chromium fake devices); nothing else is mocked. *Integration* = `apps/server/test/integration/*.test.ts`: real PostgreSQL and Valkey, real HTTP API and gateway, in-process.

**Status.** "Written" means the test exists and was reviewed. "Passed (local)" means it ran green on the developer machine (Windows, PostgreSQL and Valkey in Docker). "Passed (CI)" is filled in only from a CI run on Linux. **Nothing here has run against a real public staging environment: that is NOT VERIFIED for every journey** (no staging exists; see Phases.md 9.1).

| Journey | Actors | Modules | Operations and effects | Real-backend E2E (file: scenario) | Integration | Gaps and notes |
|---|---|---|---|---|---|---|
| **J1** First visit and age gate | visitor | Identity & Access, Presence | `ConfirmAge` (anonymous session in Valkey, HTTP-only cookie), under-18 denial and 24 h cookie deterrent, `presence.count` over the socket | `identity.spec`: age gate enforced by the server and survives reload; under 18; `phase5.spec`: live online count | `identity`, `phase5` (presence) | none |
| **J2** Guest finds a match and calls | 2 guests | Identity, Matchmaking, Call Orchestrator, Signaling, Chat | `CreateGuestIdentity`, `match.join`, atomic reservation, `match.found`, WebRTC, chat, Recent Users | **`phase9-journeys.spec`: J2 two guests matched, live media, no identifier on the wire (new)**; `phase6.spec`, `phase7.spec` (registered pairs, media, chat) | `phase6` (reservation), `phase7` | the 45 s relaxation is J6 |
| **J3** Registration and login | 1 user (+ guest) | Identity, Profile | register (guest promotion), login (session rotation), Recent Users cleared on account switch | `identity.spec`: guest, register, logout, login, wrong password; `phase5-session-change.spec` | `identity`, `phase4` | none |
| **J4** Password reset (disabled) | visitor | Identity | no reset token, route or storage (AD-25) | `identity.spec`: recovery is not offered and its endpoints do not exist | **`phase9-lifecycle`: no reset table, column or key (new)** | verified as not applicable |
| **J5** Next during a call | 2 users | Call Orchestrator, Matchmaking | `call.next`, peer receives the end, requeue (OD-07), Recent Users | `phase7.spec`: Recent Users, Next searches again; `phase9-journeys.spec`: J7 (Next first) | `phase6` | none |
| **J6** Fallback after 45 s | 2 users | Matchmaking | relaxation stage, `match.relaxed`, hard constraints stay | `phase6-relaxation.spec` | `phase6` (relaxation sweeps) | needs the 45 s wall time |
| **J7** Save a recent user, get an online notification | 2 registered | Social Graph, Presence, Notifications | `SaveUser` from a recent-entry reference, opt-in, one de-duplicated `notification.saved_user_online` | **`phase9-journeys.spec`: J7 and J10 (UI save, then the toast, once) (new)**; `phase5.spec`: toast | `phase5`, `phase7` | none |
| **J8** Connection request and acceptance | 2 registered | Connection Requests, Call Orchestrator | send, generic "unavailable", accept, atomic reservation | `phase6.spec`: request delivered and accepted; Invisible gets the same answer; guests refused | `phase6` 6.9 | none |
| **J9** Report and block during a call | 2 users | Moderation, Social Graph, Safety | report from the call id, block ends the call, never matched again | `phase8.spec`: J9; `phase7.spec`: block in call | `phase8` | OD-11 (guest avoidance) unchanged |
| **J10** Switching to Invisible | 2 registered | Profile, Presence, Notifications | visibility stored, notifications suppressed, matching continues | **`phase9-journeys.spec`: J7 and J10 (new)**; `phase5.spec`: nothing while Invisible; `phase6.spec`: same generic answer | `phase5`, `phase6` | Invisible is indistinguishable from offline (asserted by `phase6`) |
| **J11** Account deletion and restoration | 1 user (+ peer) | Account Lifecycle, all modules | deletion request, session revocation, live-state removal, restoration, purge at 30 days, tombstone | `phase4.spec`: delete, sign out everywhere, restore; **`phase9-journeys.spec`: J11 purge after the accelerated 30 days, retired identity, e-mail reusable, ARIL not reused (new)** | `phase4`, `phase8` (OD-19), **`phase9-lifecycle`: deletion audit across all modules, reconciliation (new)** | the clock is moved in the database; nobody waits 30 days |
| **J12** Staff moderation of a report | user + staff | Moderation, Administration | queue, review, suspend, active call ended, audit log | `phase8.spec`: J12 | `phase8` | none |
| **J13** Refresh, exit and logout | 2 users | Client, Presence, Social Graph | refresh clears Recent Users; exit ends the call for the partner; logout invalidates recent references, saved list unchanged | `phase7.spec`: refresh clears Recent Users; `phase7-faults.spec`: reload during a call; `phase5.spec`: logout closes the socket; **`phase9-journeys.spec`: J13 tab exit and logout (new)** | `phase6`, `phase7` | none |

## Latest run (Phase 9.10 audit, 2026-12-28)

Linux CI, GitHub Actions run 52162799903 on pull request 14 (head `4f02bc8`, merged as `205a174`), all seven jobs green; this supersedes the table below, which is kept as history.

| Layer | Passed | Failed | Skipped |
|---|---|---|---|
| Unit and web (quality job) | 643 | 0 | 1 |
| Integration, real PostgreSQL and Valkey (19 files) | 394 | 0 | 0 |
| Real-backend browser tests (J1 to J13 among them) | 42 | 0 | 3 (pre-existing) |
| UI tests (mock UI, axe, responsive) | 51 | 0 | 0 |
| J13 repeated 30 times (`j13-stability`, run 52162796788) | 30 | 0 | 0 |

Still **not** verified: any journey against a real public staging environment.

## Earlier result (Phase 9.3, kept as history)

Linux CI, GitHub Actions run 51980684084 on pull request 10 (head `98db191`, merged as `3906e20`), all seven jobs green:

| Layer | Passed | Failed | Skipped |
|---|---|---|---|
| Unit and web (quality job) | 617 | 0 | 1 |
| Integration, real PostgreSQL and Valkey (17 files, includes `phase9-lifecycle.test.ts`) | 388 | 0 | 0 |
| Real-backend browser tests (EdgeFlow, API, Gateway, Workers, PostgreSQL, Valkey; includes `phase9-journeys.spec.ts`) | 42 | 0 | 3 (pre-existing) |
| UI tests (Playwright, axe, responsive) | 24 | 0 | 0 |

The first CI run of the new browser specs failed three of four scenarios (a username over 20 characters, a missing per-person notification opt-in, a reused session in the J11 re-registration); the second run failed one (J13: the Recent Users entry arrives after the left-the-call screen). Both were test defects, fixed in the same pull request; the J13 scenario had passed in the run before, so it was timing-sensitive and is now waited for explicitly. It has passed once since the change; flakiness over repeated runs is not measured.

**Real public staging: NOT VERIFIED for every journey.** The runs above are containerized CI, not a deployed staging environment.

## J13 repeated-run stability (Phase 9.4/9.5 carry-forward, 2026-12-27)

Workflow `j13-stability.yml` runs the J13 scenario 30 times against the real backend in one job (`--repeat-each=30`; each repetition is its own test with its own browser contexts and its own synthetic users). Two runs of 30 on GitHub-hosted Linux: **60 of 60 passed** (7.7 and 7.6 minutes); the artifact `j13-stability` holds the log and the JUnit report. A full-suite run of the integration job failed J13 once (the Recent Users entry never appeared on the partner's page after "left the call" was shown), and the next full-suite run on the same code passed.

What is known about the single failure: the partner's page opened a second WebSocket with the same page session during the test (a reconnect), so it went through `match.state` recovery. On that path the client shows "left the call" even when the server answered without a Recent Users entry (`apps/web/src/services/realtime/call.ts`: `onEnded(ended ?? { reason: 'peer_left' })`), and on the server the end-of-call record is written some milliseconds after the call row is deleted (`call-orchestrator/service.ts`, `endCall`). That window is a plausible cause but is **not proven**: the server log of the failed run was not kept. No test or server synchronization change was made (the test already waits 30 s for the entry). Evidence is now kept for a recurrence: `dev-real.log` is uploaded by both workflows, and the server logs a warning when Recent Users names are unavailable. Status: stable alone (60/60), one intermittent failure in a full-suite run, root cause open.
