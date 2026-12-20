# Closure audit: Phases 5, 6 and 7

Date: 2026-12-17. Scope: every task and acceptance criterion of Phases 5, 6 and 7 in `Phases.md`, checked against the
architecture documents in `system-design/` and the code as it is now. Evidence was produced in the Codespace
`jingle-phase4` against real PostgreSQL 16 and Valkey (real browsers, real WebRTC), not from earlier records alone.

Status words: **Verified** (the behaviour is implemented and a test that ran today shows it), **Fixed in this audit**
(a defect or missing test was found and corrected, with a new test), **Open decision** (needs an owner decision, the build
follows the decision), **Not verified here** (cannot be shown in this environment; what is needed is named), **Deferred by
plan** (the roadmap itself assigns it to a later phase).

Sections 2, 3 and 5 record 2026-12-17; later sections supersede earlier ones where they differ. **Phases 1 to 7 were formally
closed by owner approval on 2026-12-20: section 12.**

## 1. Defects and gaps found by the audit

| # | Finding | Where | Result |
|---|---|---|---|
| A1 | `identity.test.ts` "no response echoes a password, and no error reveals a stack, a query or a driver message" failed in **GitHub Actions on 2026-12-13** and once in a full integration run today. Cause: the scan matched the pattern `pg_` against a transcript of random URL-safe tokens (a chance match, about 3.1% per transcript of 200 tokens, measured 620 of 20,000). The earlier note "cause unconfirmed" is replaced by this. | Phase 3 test | **Fixed in this audit**: random identifiers are stripped before the scan and `pg_` is word-anchored; 0 false positives in the same simulation, real leaks (a query, a `violates ... constraint "pg_..."` message) still caught. No product code was involved. |
| A2 | **A page reload during an active call left the partner in a dead call.** The reloaded page is the same identity, so the user stayed "live" and neither the presence sweep nor the liveness backstop ended the call; the reloaded user's new page was not in the call. Browser test showed no `call.ended` within 100 s. | Phase 6 item "reconnect of a reserved call deferred to Phase 7", Phase 7 task 7.4 | **Fixed in this audit**: the page that reports `call.connected` is recorded as the page that holds the media (`call:page:<call>:<user>`); when that page closes and does not come back within the presence grace period (same page-session id), the call ends (`left` for that user, `peer_left` for the partner). Another tab of the same user does not keep the call alive. Integration tests (reload ends the call; the same page back inside the grace keeps it) and a browser test (the partner was told after 12 s). Reconnect-resume of a call after a reload is **not** built: the media cannot survive a reload, so ending is the defined behaviour. |
| A3 | `contextlost` handling in the enhancer claimed "falls back to passthrough" but only paused frame production (the peer keeps the last frame). | Phase 7 task 7.8 | **Fixed in this audit** (comments and docs now say what it does) and tested in a real browser with the context events (the call continues and sending resumes after `contextrestored`). Not a switch to the raw camera: recorded as a limitation. A real GPU context loss cannot be provoked here. |
| A4 | **A second tab of the same identity receives call-scoped events** (observed: it received `signal.offer`). `system-design/realtime-communication.md` line 47 says call-scoped events go only to the connection that holds the participation (OD-17). | Phase 5 tasks 5.2 and 5.7, OD-17 | **Open decision (OD-17)**, observed behaviour recorded by a test. See section 5. |
| A5 | Phase 5/6 performance items were listed in section D and never measured. | Phase 5/6 section D | **Measured as a baseline, not a capacity claim** (section 4). |
| A6 | Browser test for J6 (preferences relax after 45 s) did not exist; only an integration test that forces the relaxation. | Phase 6 section D | **Fixed in this audit**: `phase6-relaxation.spec.ts` (English and French speakers with no shared keyword are not matched for 20 s, `match.relaxed` is delivered, the pair forms after about 48 s). |
| A7 | Browser tests for an ICE restart after an interruption and for TURN unavailable did not exist (unit tests with fakes only). | Phase 7 section D | **Fixed in this audit**: UDP on loopback was blackholed for about 12 s with the firewall: media stopped (checked), the offerer sent a restart offer, media resumed, the call was never ended (`phase7-faults.spec.ts`). With relay forced and coturn stopped, the call ended with `connect_timeout` after about 37 s and nobody was left stuck. |
| A8 | Status text in `Phases.md` was stale (Phase 6 said "not committed or pushed"; Phases 5 and 6 said "Completed" before this audit). | docs | **Fixed in this audit.** |
| A9 | As of 2026-12-17, GitHub Actions had never run for Phases 4 to 7: the workflow runs on pushes to `main` and on pull requests only. The last run on `main` (Phase 3 docs commit) failed on A1. | CI | **Not verified here**: needs an owner-approved pull request (section 6). |
| A10 | **A socket opened before login or registration stayed an anonymous connection for up to 30 s** (until the gateway's periodic re-validation), so the person had no presence, notifications, requests or matching in that time. Browser frames showed it: the page's socket reported `session.ready kind=anonymous` and only after the 30-second tick `session.revoked` then `session.ready kind=registered`. A request test (Phase 6) that was added next to the new J6 test failed 3 of 3 runs for exactly this reason (the target never became available within its 25-second retry window). This may explain the intermittent Phase 5 "saved user comes online" toast failure (1 of 6 runs), which depends on similar timing. | Phase 5 task 5.7 (client integration), client comment "identity changes need no extra wiring" | **Fixed in this audit**: the client reconnects at once after login, register, logout and a guest name (`reconnect()`, called from the HTTP client's `onSessionChanged`). New browser test `phase5-session-change.spec.ts` (registered within about 1 s; logout gives anonymous); the request test now passes in 2.2 s (was 10 to 25 s); unit test for `reconnect`. The toast test itself was never reproduced, so its cause stays an inference from this mechanism: it is not asserted as proven. |

## 2. Phase 5: realtime gateway, presence, notifications

| Req | Evidence | Status |
|---|---|---|
| 5.1 Connection Handler and Registry (age flag, Origin, `session.ready`, re-validation, close on `session.revoked`, username rule) | `phase5.test.ts` handshake, origin, age and revocation tests; real-backend e2e | Verified |
| 5.2 Event Router, delivery, rate limits (schema and size limits, authenticated identity only, cross-instance delivery, generic errors) | `phase5.test.ts` two-instance delivery; `gateway.test.ts` (size and shape); `phase7.test.ts` forged and invalid events; **exception "call-scoped events go to one connection" (OD-17) is not implemented** | Verified, except OD-17 (A4) |
| 5.3 Heartbeats, grace, resync, draining | `phase5.test.ts` lease expiry, grace resume, resync, drain; Phase 7 reload and resume tests | Verified |
| 5.4 Presence (leases, epochs, debounce, Invisible filter, uniform availability) | `phase5.test.ts` parity tests (Invisible versus offline: same shape, timing class), flapping | Verified |
| 5.5 Online counter (distinct identities, multi-tab counts once, production guard) | `phase5.test.ts` (second tab keeps the lease, recount); config guard test | Verified |
| 5.6 Notifications (watcher index, dedup key, cooldown, re-check, recovery window, ack) | `phase5.test.ts`; real-backend e2e "saved user comes online" | Verified; the one intermittent browser failure was not reproduced and **its root cause is unconfirmed** (A10 is a possible explanation) |
| 5.7 Client integration (one connection per page session, backoff, resync, counter, notification UI, multi-tab per OD-17) | e2e and unit tests | Verified, except multi-tab behaviour: **Open decision (OD-17)**; A10 fixed here (the socket now follows a session change at once) |
| 5.8 Enforcement and observability (`session.revoked`, `account.deletion_requested`; deliberately no `block.created` presence handler, owner decision 2026-12-17) | tests for each consumer; block enforced at dispatch, fail-closed | Verified |
| 5.9 WebSocket edge path bypasses EdgeFlow; EdgeFlow restart closes no socket | Playwright test restarts the EdgeFlow container with a live socket | Verified locally. Entry-proxy configuration and drain integration: **Deferred by plan (Phase 9, OD-35)** |
| AC only age-confirmed sessions connect; revocation closes at once | as 5.1 | Verified |
| AC cross-instance delivery, no sticky routing | as 5.2 | Verified |
| AC no WebSocket through EdgeFlow | as 5.9 | Verified (local) |
| AC no stale presence beyond lease TTL plus grace | `phase5.test.ts` gateway kill | Verified |
| AC Invisible parity | as 5.4 | Verified |
| AC notifications de-duplicated | as 5.6 | Verified |
| AC real counter, placeholder impossible in production | as 5.5 | Verified |
| D Performance: connections, heartbeat load, fan-out | baseline section 4: 160 connections held, request round trip p50 105 ms and p95 204 ms; heartbeat write load and notification fan-out were **not** measured | Partly measured; remainder deferred to Phase 9 load tests |
| D Manual: several tabs and devices | counted once by the integration test; no manual device pass | Not verified here |

## 3. Phase 6: matchmaking, reservation, requests

| Req | Evidence | Status |
|---|---|---|
| 6.1 Participant state and atomic reservation | `phase6.test.ts` racing reservations, exactly two, hard constraints re-read; three concurrent workers | Verified |
| 6.2 Queue admission and store (validation, one participation, cancel, indexes) | `phase6.test.ts`; preference limits (3 continents, keyword limits) in `validation.test.ts` and the admission tests | Verified (OD-33 media prerequisite is client-side only; decided 2026-12-18) |
| 6.3 Keyword normalization and blocklist hook | unit and integration tests; blocklist content is Phase 8 | Verified |
| 6.4 Candidate generation and hard constraints (blocks both ways, sanctions, tier eligibility both sides) | integration tests incl. stale block cache | Verified |
| 6.5 Scoring and gender tracker (gender never a filter, unknown neutral, targets 60/40, 50/50) | 15 scoring unit tests with a convergence simulation; capacity run showed exactly-once matching | Verified |
| 6.6 Relaxation at 45 s | integration (`relaxDue`, once) and **browser J6 (matched after 48 s)** | Verified (A6) |
| 6.7 Workers (lease-based, correctness independent of count) | three concurrent workers over 30 and over 160 users, nobody reserved twice | Verified |
| 6.8 Match delivery and cleanup (`match.found`, connect timeout, every path to IDLE) | integration; browser TURN-down test (`connect_timeout`); orphan reconciliation tests | Verified |
| 6.9 Connection Requests (one per pair, uniform unavailable, expiry, atomic acceptance) | `phase6.test.ts`; real-backend request e2e | Verified |
| 6.10 Client integration | e2e J2, cancel, J8, Invisible recipient, guest refusal | Verified |
| 6.11 Enforcement and observability (block, sanction, deletion, revocation purge; reconciliation) | integration for each consumer | Verified; known conservative behaviour: `session.revoked` ends matching even if another session is live |
| AC zero double reservations | concurrency suite and capacity run (`DISTINCT user_id` = users) | Verified |
| AC soft preferences never filter, relax at 45 s | as 6.5, 6.6 | Verified |
| AC gender convergence within the OD-06 tolerance | simulation passes; **the tolerance and weights are OD-06 values still provisional** | Verified against provisional values |
| AC requests unique, expiring, limited, atomic, uniform | as 6.9 | Verified |
| AC clean termination | as 6.8, plus A2 (reload) | Verified (A2 fixed) |
| D Performance: time-to-match, worker throughput | baseline section 4 | Measured as a baseline |
| D Manual: two or more browsers with different preferences | automated J6 and J2 browser tests; no manual device pass | Verified by automated browsers |
| D Starvation of long-waiting users | oldest-first pass order and the wait bonus are tested separately; **no long-run starvation simulation exists** | Not verified here |

## 4. Capacity baseline (a record, not a capacity claim)

One Codespace (shared cores), PostgreSQL, Valkey, the gateway and three matching workers in one test process, `capacity-baseline.test.ts`.
Numbers are in section 4a. They exist so a regression can be seen; Phase 9 measures the target host.

## 4a. Verification of the audit fixes (Codespace `jingle-phase4`, real PostgreSQL 16 and Valkey, 2026-12-17 and 18)

- `npm run ci` exit 0 (format, lint, typecheck, boundaries, unit tests 446 passed and 1 skipped, build; the skipped one is the opt-in benchmark); format, lint, typecheck and build each exit 0 on their own; `npm audit` 0 vulnerabilities.
- Integration `npx vitest run --project integration`: 13 files, **283/283** (includes the reload tests, the OD-17 observation and the capacity baseline).
- Real-backend Playwright, direct media, all specs (including the UDP blackhole test): **34 passed, 1 skipped** (the TURN-stopped test, which needs relay), run four times; the last run on the final clean files, with no firewall rule left behind (0 `DROP` rules after each run). The first three runs used a copy of `phase6.spec.ts` with temporary logging added for diagnosis; no assertion differed.
- Forced relay (`ICE_RELAY_ONLY=true`, coturn on the host address) with the TURN-stopped test: **7 passed, 4 skipped by design**; coturn was running again afterwards.
- Mock Playwright **23/23**.
- Capacity baseline (one shared Codespace, not a capacity claim): 160 gateway connections held, simultaneous request round trip p50 about 104 ms and p95 about 202 ms, about 56 MiB process growth; 160 users matched exactly once each by three workers in about 10 s (8 matches per second), join to `match.found` p50 about 10.3 s.

## 5. Phase 7: calls, enhancement, chat, Recent Users

| Req | Evidence | Status |
|---|---|---|
| 7.1 Signaling relay and authorization (participant, role, state, size, no logging) | `phase7.test.ts` (role, foreign call, ended call, anonymous, malformed, no SDP in logs); browser calls | Verified |
| 7.2 TURN credentials (per call and participant, expiry, refresh, private ranges denied, relay-only switch) | `ice.test.ts`; integration; coturn log shows `10.x` denied until one test address was allowed; forced-relay browser run | Verified (dev coturn). Production TURN placement (OD-30) and relay-only policy (OD-08) are open |
| 7.3 Peer Connection Manager (role flow, TURN fallback, `call.connected`, ICE restart, teardown) | browser direct and relay calls; **browser ICE restart under a real blackhole (A7)** | Verified |
| 7.4 Call lifecycle (`ACTIVE` on both, Next and End per OD-07, grace, symmetric end, enforcement) | integration; browser socket-drop-with-media-up; **reload (A2)**; block from the call | Verified (A2 fixed); OD-07 provisional |
| 7.5 Media capture and permissions (explicit click, stop on leaving, denial, unplug) | browser denial test; unit test for device loss; `getUserMedia` counted | Verified. Real device unplug is a fake-device unit test, not a hardware test |
| 7.6 Call controls (camera, mute, switch camera, fullscreen, status, quality) | browser test (no renegotiation, no new capture); unit tests | Verified. Fullscreen and camera switch on real phones: **Not verified here** |
| 7.7 Live layouts (never touch the connection) | browser test counts peer connections and captures across layout switches | Verified |
| 7.8 Camera enhancement (on device, adjustable, off, tiers and hysteresis, one track, skin-tone preservation, no lightening) | 22 unit tests on 7 reference tones; browser calls carry the processed track; **context loss (A3)**; pixel-stage cost measured (section 4) | Verified in tests. **Real-device frame budgets and a face-aware method are not done** (OD-23 provisional, classical only) |
| 7.9 Live chat (membership, text only, limits, dedup, ordering, no storage, cleared at the end) | `phase7.test.ts` (no content in logs, Valkey or PostgreSQL); browser chat; retry and ack unit tests | Verified. Limits are OD-09 provisional |
| 7.10 Recent Users (issued only for completed calls, in memory, cleared on refresh, invalidated on logout) | integration and browser tests | Verified, with one deviation: the reference is bound to the viewer and a per-viewer generation, **not to the page-session id** as the roadmap text says |
| 7.11 Enforcement and observability (metrics, reconciliation) | integration; metrics registered and exercised | Verified |
| AC direct and relayed calls, no media through application servers | direct and relay browser runs; frames to the gateway stay below 20 KB and carry no media | Verified |
| AC signaling and chat only from participants | forgery tests | Verified |
| AC every control works; layout switches never interrupt media | as 7.6, 7.7 | Verified (browser, Chromium) |
| AC enhancement requirements | as 7.8 | Verified except device budgets |
| AC chat lifecycle | as 7.9 | Verified |
| AC Recent Users lifecycle | as 7.10 | Verified, with the deviation above |
| D Cross-device manual (phone, tablet, laptop, desktop, common browsers) | not run | **Not verified here (needs the owner's devices)** |
| D Performance: enhancement frame budget per tier on low, mid, high devices; TURN throughput | pixel-stage cost on this Codespace CPU measured (tier 3 p95 about 18 ms against a 20 ms budget: tight on a shared virtual CPU); **no reference devices, no TURN throughput** | Partly measured |

## 6. What closing needed (as recorded 2026-12-17; since decided, see sections 7 and 8)

**Needs an owner decision (the build follows):**
1. **OD-17 multiple tabs.** Recommended: the page session that starts the search or accepts the request owns the call; call-scoped events go only to it; other tabs of the same user show "You are in a call in another tab" (read-only). Without a decision, 5.2/5.7 stay open.
2. **Deviation 7.10:** accept the viewer-plus-generation binding of Recent Users references, or require page-session binding.
3. **Phase 5 toast test:** its root cause is unconfirmed. A10 (a socket stuck anonymous after login for up to 30 s) is a possible explanation; A10 itself is fixed and covered by a regression test. The toast test itself never failed again, so the link is an inference from the mechanism and from the equivalent request test, not a reproduction. Close Phase 5 on that basis, or keep it open until the test has run many more times in CI.
4. **Provisional parameters** (OD-06, OD-16, OD-25, OD-33, OD-07, OD-09, OD-23): accept as launch-provisional defaults, or decide now.
5. **Not verifiable here:** the cross-device matrix and device frame budgets (needs the owner's devices), and TURN production placement (OD-30). Accept as launch gates, or run them first.
6. **GitHub Actions:** open a pull request from `phase7-implemented` into `main` (outward-facing; the workflow then runs on it). Not done without approval.

**Not done and not planned inside these phases:** long-run starvation simulation, notification fan-out and heartbeat write-load measurement, real GPU context loss, browsers other than Chromium.

## 7. Owner decisions and closure conditions (first round, 2026-12-18; closure conditions superseded by section 8)

**Decisions (approved by the owner):**
1. **OD-17 multiple tabs:** the tab that starts the search owns the call. Other tabs of the same user show "You are in a call in another tab" and receive no call-scoped signaling. **Status: decided, not yet built** (the observed behaviour in section 1, A4, is unchanged until it is built and tested).
2. **Recent Users (deviation 7.10):** references are bound to the page session, not only to the user and the generation counter. **Status: decided, not yet built.**

**Provisional parameters (OD-06, OD-07, OD-09, OD-16, OD-23, OD-25, OD-33 and the matching timeouts):** remain provisional launch values, not permanent product decisions; their current values and where they live are in the Phase 6 and Phase 7 records in `Phases.md`.

**Explicitly deferred and unverified:** the cross-device matrix and real-device enhancement frame budgets; production TURN placement and throughput (OD-30) and the OD-08 relay policy; a real GPU context loss; browsers other than Chromium; long-run starvation; notification fan-out and heartbeat write-load measurement (Phase 9); the entry-proxy drain and edge configuration (Phase 9, OD-35).

**Closure conditions:** (1) GitHub Actions passes on pull request 1 (`phase5-7-closure-audit`, commit `adb5640`); (2) both decisions above are recorded in the documentation; (3) the provisional parameters and the deferred items above stay documented; (4) the pull request is merged only after review and passing checks; (5) Phases 5, 6 and 7 are formally closed after the merge, on `main`. Phase 8 does not start before then.

## 8. Owner decisions of 2026-12-18 (second round) and remaining work

This section supersedes sections 6 and 7 where they differ. In particular, pull request 1 is **not** merged, and Phases 5 to 7
are not closed, until the remaining work is finished and verified. Phase 8 does not start before then.

GitHub Actions passed all four checks on `4a05260` (run 50219075490), which resolves A9 for the pull request.

| # | Decision | Built |
|---|---|---|
| D1 | Keep pull request 1 open; merge only after the remaining work and a final verification. | n/a |
| D2 | A connection request's call is owned by the tab that **sent** the request. If that tab has closed before acceptance, the response is a generic `unavailable`: no call starts and ownership is not transferred. On the receiving side, the tab that clicks Accept owns that participant's call. Same ownership model as OD-17 (the searching tab owns the call). | Yes |
| D3 | If the owner tab closes while searching, the search is cancelled. Search ownership is not transferred to another tab. | Yes |
| D4 | Logging out ends only the search or call owned by the revoked session, for unmatched searches as well as active calls. Other sessions of the same identity are unaffected. | Yes |
| D5 | A call whose media cannot recover ends after 30 seconds. | Yes |
| D6 | Chat sent while the partner is disconnected stays ephemeral through the reconnect grace period and is delivered on reconnection; it is never stored permanently. If delivery becomes impossible it is marked failed and can be retried. | Yes |
| D7 | On canvas context loss, send the raw camera at once and restore enhancement when the canvas recovers. | Yes |
| D8 | OD-06, OD-07, OD-09, OD-16, OD-23, OD-25 and OD-33 values remain provisional launch values, configurable and documented. They are to become configurable, with documented defaults and validation, as bounded work in step 7. The scope is those provisional launch values; other internal constants are not exposed. | Yes: numeric values and the geography placeholder. OD-33 has since been decided as fixed behaviour |
| D9 | Basic device and browser validation is required for closure. Production TURN and the IP-exposure policy are launch gates. GPU or face-aware enhancement is not required. | No |

Recent Users references are bound to the page session (decided earlier, section 7). Built, as is OD-17 (on the
pull request branch, not on `main`).

**Steps 2 to 4 (2026-12-18, verified in a Codespace; on the pull request branch, not on `main`):** the client asks `match.state` after a
reconnect and applies a missed `match.found` or `call.ended`; a search, call and connection request belong to one tab
(migration 0012), other tabs are only told the call is elsewhere; a recent entry works only for the tab it was issued to.
Finding 1 below is resolved by this work.

Verification (Codespace `jingle-phase4`, separate clone of `8f131eb` with the changes applied): integration 13 files,
291/291; real-backend Playwright, direct media, 34 passed and 2 skipped (network fault and TURN stopped, both opt-in),
twice; the network-fault specs with `JINGLE_E2E_NETFAULT=true`, 3 passed and 1 skipped; mock Playwright 23/23. The
forced-relay (TURN) run was not repeated, and physical-device testing is still outstanding. Limits:

- A search or call with no recorded owner is unrestricted (service-level callers only; the gateway and HTTP routes always record one).
- A sending tab whose socket is briefly down at the moment of acceptance counts as closed: the request fails as `unavailable`.
- Logout still invalidates the user's Recent Users references in every session (AD-15, existing behaviour; D4 covers searches and calls).

**Findings from the second read-only audit (code reading). All six are addressed by steps 2, 5, 6 and 7:**

1. The web client never sends `match.state`, so a `match.found` or `call.ended` missed during a reconnect is not recovered.
2. ICE restart is attempted only on a connection-state change, and nothing gives up (D5).
3. A chat message to a briefly disconnected partner is acknowledged as sent and dropped (D6).
4. A lost canvas context pauses the outgoing video (D7).
5. `reconcileHints` has no production caller; stale hints expire by TTL.
6. The outbox dispatcher ignores a wake-up hint that arrives during a pass; polling covers it.

**Steps 5 to 7 (2026-12-18, on the pull request branch, not on `main`):**

- **D5:** after media that had connected stays down for 30 seconds (ICE restart retried every 10 seconds), the client ends the call with `media_failed`; both sides see "Connection lost".
- **D6:** a message is `sent` only when the partner's client confirms it. Until then the sender retransmits (every 3 seconds, up to 20 seconds, and after a reconnect), then marks it failed with retry. No message text is stored on the server.
- **D7:** on canvas context loss the raw camera track replaces the processed one (no renegotiation), and the processed one returns after the canvas draws again.
- **Outbox:** a wake-up hint that arrives during a pass starts another pass. **Reservation hints:** a failed removal is retried while the hint can still exist, and the presence sweep repairs hints of users who dropped out. A process that dies between the commit and the removal, while both users stay connected, still relies on the TTL.
- **D8:** the server values are environment variables with defaults, ranges and startup validation (`.env.example`, "Provisional launch values"). The web values (`JINGLE_PUBLIC_*`: chat length, default enhancement intensity, tier frame budgets, geography placeholder) are read and validated at build time; chat length and intensity must be set to match the server.

Verification of steps 5 to 7 and OD-33 (Codespace `jingle-phase4`, separate clone of `a6daf13` with the changes applied): integration 13 files, 298/298; real-backend Playwright with `JINGLE_E2E_NETFAULT=true`, 37 passed and 1 skipped (TURN stopped); without it, 35 passed and 3 skipped; mock Playwright 23/23. Locally: typecheck, lint, format, module boundaries and build passed; unit and web tests 512 passed, 1 skipped. One network-fault test failed once: it lifted the blocked media path after a fixed wait, before the offerer had always asked for the ICE restart. It now waits for the restart offer itself, with the same assertions, and passed three times in a row and in the full run. Forced-relay TURN was not repeated and physical devices are untested.

**Not configurable, on purpose or still open:**

- **OD-33:** decided on 2026-12-18 as fixed behaviour, so it is not a setting: both permissions are needed to enter matchmaking, and camera and microphone are then switched independently while searching and in a call (`open-decisions.md`). Built with this: a lost device is reopened by its button and never shown as on while dead; each device error has its own message; a device delivered after the call screen was left is closed at once; the current choice is told to the partner again after a reconnect.
- **OD-07:** only the connection timeout is a setting. The 30-second media limit is the decided D5 value, and the other `Next` and End rules are behaviour.
- Internal constants (delivery window, retransmit and retry intervals, liveness deadlines, queue bounds) are not exposed (D8 scope).

**Remaining steps, in order:** (1) documentation and repository cleanup; (2) state recovery after a reconnect; (3) tab
ownership; (4) Recent Users page-session binding; (5) media recovery; (6) chat grace delivery and camera fallback;
(7) outbox wake-up, hint cleanup and the bounded configuration work of D8; (8) starvation simulation, fan-out, heartbeat load and a real Valkey restart; (9) Firefox,
Chromium and physical-device checks; (10) final audit, full regression, CI on `main` and owner approval.

The questions that were open before step 3 (the closed sending tab, the accepting tab, unmatched searches under D4, and
configurability under D8) were answered by the owner on 2026-12-18 and are part of D2, D3, D4 and D8 above.

**Status words in sections 2, 3 and 5:** they record what was verified on 2026-12-17. Where this section lists a gap, this
section applies: 5.2, 5.3 and 5.7; 6.8 to 6.11; 7.1, 7.3, 7.8, 7.9 and 7.10. The root cause of the toast failure is **unconfirmed**.

**Still unverified or not available:** production TURN (OD-30), the IP-exposure policy (OD-08), a production Valkey ACL
(documented only) and physical-device validation.

## 9. Steps 8 to 10 (2026-12-18, on top of `1e899bb`, on the pull request branch, not on `main`)

All runs: Codespace `jingle-phase4` (4 shared vCPUs, 16 GiB), real PostgreSQL 16, Valkey and coturn. These are
development-machine measurements, **not** a production capacity claim.

### 9.1 Defects found and fixed

| # | Finding | Fix and proof |
|---|---|---|
| B1 | After a real Valkey restart, the workers' cleanup could run before the gateways had rebuilt presence, and then end live calls and remove searches of connected users. Reproduced: with both gateways paused across the restart, 0 of 98 chat messages could be delivered at 200 users (every call had ended). | `roles/workers/rebuild-guard.ts`: cleanup that acts on absent presence waits 30 s after a store reset or a worker start. Unit tests; the same exercise passes at 200 and 1,000 users. |
| B2 | WebKit could leave `RTCPeerConnection.connectionState` at `connecting` while media already played, so one side never sent `call.connected` and the call would end at the 30 s connect timeout (2 of 3 runs failed). | `peer.ts` also reports connected when ICE is connected and RTP has been received. Unit test; 10 of 10 WebKit runs pass. |
| B3 | Two browser tests worked only in Chromium, and the TURN-stopped test always stopped `jingle-local-turn-1`, whatever stack was under test. | Engine-neutral checks; `JINGLE_TURN_CONTAINER`. |

### 9.2 Reliability (step 8)

- **Outbox:** duplicate, delayed and lost wake-up hints change nothing about what takes effect (new integration test). A killed worker leaves events pending in PostgreSQL; a restarted worker processed all 40 in 0.7 s, none dead, no consumer twice.
- **Starvation:** under 30 rounds of random joining, leaving, ending and blocking (40 users, 3 workers, seeded), no compatible pair was left waiting and nobody waited more than 8 rounds (210 calls); the longest waiter is served first. This is a bounded simulation, not a proof for every load shape.
- **Recovery:** a Valkey restart made every client resync (about 5.5 s at 1,000 users), rebuilt presence and queues, kept the calls, and produced no notification burst, lost search or duplicate call. Draining one gateway closed its sockets with 1012 and all reconnected to the other within 0.5 s.
- **Privacy under load:** debug-level logs held no password, token, chat text, SDP, candidate, ARIL ID or email.

| `tools/load-and-recovery.mjs` | 200 users | 500 users (before B1's fix) | 1,000 users |
|---|---|---|---|
| Sockets held, two gateways | 200 | 500 | 1,000 |
| Connect p95 | 69 ms | 59 ms | 49 ms |
| Join to `match.found`, p50 / p99 (one worker process) | 7.4 / 13.4 s | 18.3 / 34.2 s | 37 / 71 s |
| Chat burst: messages, p95 delivery | 792, 0.4 s | 1,992, 5.3 s | 3,992, 13.5 s |
| Heartbeats acknowledged over 61 s | 800/800 | 2,000/2,000 | 4,000/4,000 |
| Gateway CPU during that soak (each) | about 1% | about 1.4% | about 2% |
| Gateway RSS after churn (each) | about 154 MiB | about 213 MiB | about 201 MiB |
| Saved-user notifications (50 watchers), p99 | 104 ms | 110 ms | 115 ms |
| Failed checks | 0 | 0 | 0 |

The simultaneous chat burst is served at about 240 messages per second here, and matching at about 7 to 8 pairs per
second. The database pool default is 5 connections per process. Neither limit was tuned; production sizing needs a
measurement on the target host (Phase 9).

**Configuration (D8):** the provisional launch values are environment variables with defaults, ranges and startup
validation (`.env.example`, "Provisional launch values"; covered by the configuration tests). OD-33 is fixed behaviour.
The production Valkey ACL is described in `system-design/deployment-and-scalability.md` and, as code, in
`tools/dev-secrets.mjs` (the local ACL also allows `~test:*`, which production must not).

### 9.3 Browsers and devices (step 9)

| Engine (Playwright, Linux, synthetic camera and microphone) | Real backend | Mock UI |
|---|---|---|
| Chromium | all specs, including network fault and forced relay | 23/23 |
| Firefox | all specs after B3; forced relay: call spec only | 23/23 |
| WebKit | all specs after B2; forced relay: call spec only | 23/23 |

Playwright WebKit is **not** Safari, and no branded Chrome, Edge, Firefox or Safari release was tested. Device switching
is covered by unit and fake-device tests only. **No physical device was tested** (no Android phone, iPhone, tablet or
Windows machine with real camera hardware): camera unplug, permission revoke, device busy, Wi-Fi to mobile switching,
backgrounding and enhancement performance are unverified on hardware. Procedure: [device-test-plan.md](device-test-plan.md).

### 9.4 TURN and IP exposure (launch gates, OD-08 and OD-30)

- **Direct mode (current default):** the partner receives host, server-reflexive and relay candidates. In this environment Chromium and WebKit sent host addresses without mDNS names; Firefox hid some behind `.local`. A partner can therefore learn a user's public IP address.
- **Relay only (`ICE_RELAY_ONLY=true`):** in all three engines the partner received relay candidates only, with no real related address. The policy is applied by each honest client, so it protects that user's address even from a modified partner.
- **TURN unavailable:** with relay only, the call ends with the connection timeout and both users are released. Credentials are per call and participant, expire (1 hour default) and can be refreshed.
- **Not shown:** production TURN, TLS on TURN (the local coturn runs with `--no-tls`), real NAT traversal, throughput.
- **Recommendation:** launch with relay only, on a TURN host separate from the application, with TLS on port 443 available. Cost: all media crosses TURN. The alternative (direct by default) needs a clear notice to users that their partner can see their IP address. This needs the owner's decision.

### 9.5 Final audit (step 10)

- `features.md` and `SOURCE_OF_TRUTH.md`, named as audit sources, do not exist in the repository or its history. The audit used `Phases.md`, `architecture.md`, `system-design/` and this file.
- Corrected: stale status text in `Phases.md`, `webrtc-and-media.md`, `matchmaking.md`; `valkey-design.md` now says the designed call-key `SCAN` sweep was not built.
- **Open on 2026-12-18, addressed in section 10:** processed rows in `platform.outbox_events` were never deleted and held internal user ids, including after account purge.
- **Deployment readiness: not ready.** Present: forward-only checksummed migrations (rollback means a backup restore or a new migration), `/livez`, `/readyz`, `/metrics` on an internal port, bounded graceful shutdown, gateway draining. Missing: entry proxy (Caddy, OD-35) configuration, application container images or manifests, hosting approval (OD-31), production secrets handling, TURN with TLS, backups and a restore test, log collection, alerting.
- Release gates: physical-device validation, OD-08 and OD-30, review and merge of pull request 1, and then CI on `main`.

### 9.6 Full regression on the final files

`npm run ci` (format, lint, typecheck, boundaries, unit and web 517 passed and 1 skipped, build); `npm audit` 0
vulnerabilities; gitleaks 8.30.1 no leaks (24 commits and the working tree); integration 13 files, 301/301;
real-backend Chromium with network faults 37 passed and 1 skipped (TURN stopped), without them 35 passed and 3 skipped;
Firefox and WebKit 37 passed and 1 skipped each; forced relay with TURN stopped (Chromium, Phase 7 specs) 8 passed and
5 skipped; mock Chromium 23/23 (Firefox and WebKit mock runs, 23/23 each, predate B2's fix). Skips are the opt-in
benchmark and the specs that need the other media path. These results are from the Codespace; they are not a GitHub Actions result.

## 10. Android device session and outbox retention (2026-12-19 and 20, on top of `61e5bf5`; committed later as `1da5ca7`)

Where this section differs from section 9, it applies.

### 10.1 Device and access

vivo V2129, Android 13 (patch 2024-10-01), arm64, 5.8 GB RAM, 720×1600 (CSS 384×741, pixel ratio 1.875), Chrome
158.0.8127.107. The app ran in Codespace `jingle-phase4` and was reached privately: `adb reverse` from the phone to the
Windows PC, then an authenticated `gh codespace ports forward`. Nothing was made public. The phone's page was
`http://127.0.0.1:4173`, a secure context because it is loopback. Camera and microphone were the phone's real hardware.
The phone was on mobile data only, and the app traffic went over USB, so this says nothing about real networks.

### 10.2 Result

Two sessions: 2026-12-19 (phone alone) and 2026-12-20 (phone plus a second participant in Playwright Chromium on the
PC, synthetic camera and microphone there). Real two-way calls ran on the phone. Testing is still **partial**: see the
cells in [device-test-plan.md](device-test-plan.md).

| Check on 2026-12-20 | Observed |
|---|---|
| Same keyword | matched in 1.1 s |
| Different keywords, same language | matched |
| Four users: "cricket", "painting", none, "music" | all four in calls about 21 s after the first joined (mostly page setup); nobody needed relaxation |
| English against French, no shared keyword | not matched at 20 s; `match.relaxed` at 45.0 s; matched at 49.1 s |
| Rematch after a call | the same two were not paired again while waiting (cooldown) |
| Camera off/on, microphone off/on, camera switch in a call | partner saw "Camera is off" and "Muted"; muted audio carried no energy; both switches kept the call. After camera on, video dipped for 1 to 2 s |
| Chat | both directions; the sender saw "Sent" |
| End Call | the partner saw "left the call"; capture stopped on leaving the call screen |
| Home button for 10 s and 60 s | call stayed up; audio continued; **partner saw a frozen picture**; live again on return |
| Register, Recent Users, reload, logout | registered on the phone; partner listed; reload cleared the list; logout returned to anonymous. Saving a guest partner is refused (guests cannot be saved) |
| Path | direct over IPv6 between the phone on mobile data and the PC, round trip about 75 to 130 ms; the first sample used the relay |

Not run on a device: connection loss, Wi-Fi and mobile switching, lock screen, permission revoke in a call, device busy,
landscape, second tab, full screen and layouts, relay-only, a timed enhancement soak.

### 10.3 Defects found on the phone and fixed

| # | Finding | Fix and proof |
|---|---|---|
| C1 | **Switch camera did nothing:** the browser returned `NotReadableError` for the rear camera while the front one was held. | The current camera is released first; if the other cannot open, the previous one is taken again; if neither, the camera is shown as off. Unit tests; rechecked on the phone, alone and in a call. |
| C2 | Closing Chrome's permission prompt showed "access is blocked", although permission was still undecided. | A separate "were not allowed" message. The regression showed Firefox also leaves the permission undecided after a refusal that is not remembered, so it says "closed or declined" and points to site settings (that wording not rechecked on the phone). |
| C3 | "Prototype: mock data only" wording was shown with the real services. | Shown only with mock services. Unit test; rechecked on the phone. |
| C4 | The home page read "1 people online". | Singular for one. Unit test; rechecked on the phone. |
| C5 | **The phone sent 7 frames per second at 640×1138.** The tiers bounded the width, so a portrait camera cost 3.2 times the pixels of landscape, even at the lowest tier. | Tiers now bound the longer side (360×640 in portrait). Unit test; encode time fell from about 79 ms to 22 ms. |
| C6 | Still about 9 frames per second: copying the 720×1280 capture into the canvas took about 78 ms per frame, enhancement on or off. | The camera is asked for 640×360, the most that is ever sent. **19.8 frames per second** with enhancement on, in a fresh call on the phone. |

Resource reading during one call, not a soak: overall CPU about 54% of 8 cores, Chrome about 222 MB, battery 33.0 to
35.6 °C while charging over USB.

### 10.4 Outbox retention

The Background Workers delete dispatched events older than `OUTBOX_RETENTION_S` (default 604800, range 3600 to
7776000, startup validation), at start and then every 10 minutes, in batches that several workers can run at once.
`consumed_events` rows cascade. Pending and dead events are never touched. Delivery order does not depend on the deleted
rows (claims order by `event_id` from a sequence and look only at pending and dead events). Tested: age boundary, batch
smaller than the backlog, two concurrent sweeps, pending and dead kept, configuration range.

**Owner review:** 7 days is provisional (OD-20). Dead events keep internal user ids until resolved, and no resolution
procedure or tool exists yet.

### 10.5 Choices found on the device

The frozen picture of a backgrounded phone, the camera left open on the ended screen and while off, and the failing Save
for a guest were decided on 2026-12-20: section 11.

### 10.6 Regression on these files

Codespace `jingle-phase4`, 2026-12-20, on the final product code: `npm run ci` (unit and web 535 passed, 1 skipped);
`npm audit` 0 vulnerabilities; gitleaks no leaks (history and working tree); integration 13 files, 304/304;
real-backend Chromium with network faults 37 passed and 1 skipped, without 35 passed and 3 skipped; Firefox 37 passed
and 1 skipped; WebKit 36 passed, 1 skipped and 1 failed; forced relay with TURN stopped 8 passed and 5 skipped; mock
Chromium 23/23. The WebKit failure was a race in the EdgeFlow restart test (it could miss `session.ready`, 1 of 3
repeats); the test now listens from the moment the socket appears, and passed 10 of 10 on WebKit. Load and recovery at 200, 500 and 1,000 users passed
all checks earlier the same day; no server product code has changed since.

## 11. Owner decisions of 2026-12-20

| # | Decision | Implementation | Tests needed |
|---|---|---|---|
| 1 | A backgrounded participant shows as "Video paused" to the partner; cleared on return | `call.media_state` gains `videoPaused`; the client sends it when the page is hidden or shown; the gateway relays it | unit (client, tile), integration (relay), browser |
| 2 | The call-ended screen releases camera and microphone at once | stop capture when the call is over; "Find someone new" asks again | unit, browser |
| 3 | Camera off releases the camera; on reacquires it without renegotiation | stop the captured track; the processed track stays in the sender and is fed the new camera (the raw fallback uses `replaceTrack`) | unit, browser |
| 4 | No Save button for a guest | the recent entry says whether it can be saved | integration, unit, browser |
| 5 | Outbox: delivered and dead events kept 7 days; bounded cleanup; pending never deleted | `dead_at` column (migration 0013), bounded sweep, counts and event types only in logs | integration |
| 6 | OD-08: relay-only at launch | staging and production refuse to start without `ICE_RELAY_ONLY=true` | config unit, forced-relay browser |
| 7 | OD-30: separate TURN host, TLS on 443 | staging and production require a `turns:` address on 443 on a host of its own; example coturn configuration | config unit, TLS allocation on a local coturn |
| 8 | OD-31: production hosting not approved | record only | none |
| 9 | OD-35: Caddy routing | `infra/caddy/Caddyfile`; EdgeFlow unchanged | config unit, browser suites through a loopback Caddy |

### 11.1 Results (Codespace `jingle-phase4`, 2026-12-20; no physical device)

All nine decisions are recorded and implemented (8 is a record only). `npm run ci` (unit and web 558 passed, 1 skipped);
`npm audit` 0 vulnerabilities; gitleaks no leaks (history and working tree); integration 308/308; real-backend Chromium
with network faults 38 passed, 1 skipped, without 36 passed, 3 skipped; Firefox 38 passed, 1 skipped; WebKit 38 passed,
1 skipped; forced relay with TURN stopped 9 passed, 5 skipped; mock Chromium 24/24 (all run again after the landscape fix);
load and recovery at 200, 500 and 1,000 users all checks passed (no server code has changed since); real-backend Chromium through Caddy with the committed Caddyfile 36 passed, 3 skipped,
listening on loopback only. TURN example: certificate verified on 443 (self-signed test certificate), a relay-to-relay
allocation carried traffic, a wrong secret was refused.

Defect found by these tests and fixed: with the camera released nothing was drawn on the canvas, so a partner joining a
camera-off user received no video frames and their player never started.

Changed existing assertions, because decision 3 changes the behaviour: two browser tests now expect one new camera
request after switching the camera on again (still no new connection), and one unit test expects a new camera in the raw
fallback. The migration list gained 13 and the production configuration fixture a TURN address.

Limits: the browser suites reach TURN without TLS, because browsers reject a self-signed TURN certificate; TURN over TLS
was exercised with coturn's own client only. "Video paused" was tested by simulating a hidden page. Sweeping dead events
loses their effects for good, so someone must act on the dead-event alert within 7 days; no resolution tool exists.

### 11.2 Phone run of the decisions (vivo V2129, 2026-12-20, relay-only through Caddy, over USB)

Camera off: Android listed no camera client, the partner saw "Camera is off"; on: the camera reopened. Home (10 s, 60 s)
and screen lock (15 s, 60 s): the partner saw "Video paused", audio continued, video returned. Call ended: no camera or
microphone track left on either side. Guest partner: Block only; registered partner: Save worked. Logout in a call
released the partner and the camera. A second tab said the call is elsewhere. Layouts and full screen kept the videos
playing. A 9.5 minute call with enhancement on stayed at 16 to 17 frames per second with flat memory. Cells:
[device-test-plan.md](device-test-plan.md).

**Defect found and fixed:** in landscape the call controls, End Call included, were off screen and the partner's video
was cut off. On short landscape screens the controls now sit in a column beside the videos and the screen fits the height.
The videos stay stacked on a phone, as frontend-architecture.md section 3.2 fixes. Rechecked on the phone (call: partner
video 573×195, camera, microphone, switch, full screen, Next and End Call visible; the layout buttons scroll within the
column; waiting: nothing clipped) and covered by a browser test. A first version put the videos side by side; the
existing layout test rejected it.

Not run on the phone: connection loss and network switching (the app and media reach the phone over USB), permission
revoked in a call, camera held by another app, chat during an outage, canvas loss, iPhone, tablet, Windows.

## 12. Formal closure of Phases 1 to 7 (2026-12-20)

The owner approved merging pull request 1 and closing Phases 1 to 7. Checked before the merge: head `1da5ca7`, all four
CI checks green, no conflicts, no reviews or unresolved threads. Merged with a merge commit (`4938a66`, 15 commits kept);
the tree of `main` at that commit is identical to the tree of `1da5ca7`.

Phases 1 to 4 were already complete. Phases 5 to 7 are **closed by owner approval, not by meeting every criterion**
(`Phases.md` section 4.3, rule 6). Closure does not mean ready for production or for release.

**Carried forward, unverified:**

- Devices: network loss and Wi-Fi/mobile switching, permission revoked in a call, camera held by another app, device
  unplug, chat during an outage, canvas loss on hardware, enhancement under heavy load; iPhone, tablet, Windows and
  Safari.
- Cross-device and enhancement frame-budget items of sections 2, 3 and 5; the root cause of the Phase 5 toast test
  failure is unconfirmed.

**Carried forward, production readiness (not ready):**

- Production hosting is not approved (OD-31).
- A real TURN server with a trusted certificate; no browser has used TURN over TLS; real NAT traversal and throughput.
- Deployment assets, production secrets, the production Valkey ACL, backups and a restore test, log collection, alerting.
- Capacity on the target host (Phase 9); entry-proxy drain integration (Phase 9).
- Launch parameters that are still provisional (D8); dead outbox events are deleted after 7 days with no replay tool.
