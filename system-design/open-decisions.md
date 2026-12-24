# Open Architectural Decisions

> **Implementation status: this is a design document; what is built so far is recorded in [Phases.md](../Phases.md).**

## 1. Overview and Purpose

This document is the single register of architectural decisions that **cannot be finalized** from the available product requirements. Each entry states the question, why it matters, the options, and the impact on the architecture. Where the architecture needs a working assumption to stay consistent, that assumption is labelled **Interim assumption**. An interim assumption is not a decision, and the decision owner can replace it.

No entry here changes a finalized product requirement.

## 2. Responsibilities

- Record every unresolved decision exactly once, with a stable identifier (OD-xx).
- Make the implications of each option explicit.
- Show which documents depend on each decision.

## 3. Main Components

The register below, grouped by area.

## 4. Inputs and Outputs

- **Inputs:** gaps and ambiguities found while designing the architecture. See the Architecture Review Findings in [../architecture.md](../architecture.md).
- **Outputs:** decisions to be taken by the product owner (Super Admin / Founder) before or during technology selection and implementation planning.

## 5. Interactions with Other Components

Every component document links back here for its open questions.

## 6. Data Flow

Not applicable.

## 7. API / Event Boundaries

Not applicable.

## 8. Authentication and Authorization

The product owner decides these items. Decisions taken later should be recorded by moving the item into the decision register in [../architecture.md](../architecture.md).

## 9. Security and Privacy Considerations

Items OD-08, OD-09, OD-14, OD-18, OD-19, OD-21 and OD-26 have direct privacy or safety consequences and should be decided before public launch. OD-10, OD-11, OD-12 and OD-20 were decided on 2026-12-22 (OD-12 leaves third-party age assurance to a pre-launch review, and OD-20 leaves OD-19 and OD-42 open). OD-34 (account recovery while email is unverified) must be reviewed by the owner before public launch: either a recovery method is approved, or launching without account recovery is explicitly accepted.

## 10. Failure Handling

Not applicable.

## 11. Scalability Considerations

Items OD-02, OD-28, OD-30, OD-40 and OD-41 affect capacity planning.

## 12. Architectural Decisions

None. This document only records open items.

## 13. Open Questions

The register below.

## 14. Implementation Status

See [Phases.md](../Phases.md) for the current implementation status.

---

## Register

### Identity

#### OD-01 — ARIL suffix continuation sequence

- **Question:** The specification gives `ARIL00000001…ARIL99999999`, then `ARIL0A000001…ARIL0A999999`, then `ARIL0B000001…ARIL0B999999`, and then "continue the defined alphanumeric sequence". It does not say:
  - which block follows `ARIL0Z` (`ARIL1A`? `ARIL0a`? `ARILA0`?), or whether the letter position ever moves;
  - which alphabet is used (uppercase A–Z only? are visually ambiguous letters such as `O` and `I` excluded?);
  - whether `ARIL00000000` and each `…000000` suffix inside a lettered block are skipped (the examples start at `000001`);
  - what happens when the defined sequence is exhausted.
- **Why it matters:** allocation must be deterministic and never reuse IDs, so the encoding function must be fully defined before the first lettered ID is issued. The numeric range holds 99,999,999 IDs, and each lettered block holds 999,999.
- **Impact:** the allocator (AD-05) separates a monotonic counter from an encoding function `encode(n) → suffix`. Only the encoding function waits on this decision. The numeric range can be used safely before it is resolved.
- **Interim assumption:** the numeric range starts at `ARIL00000001`, and `ARIL00000000` is never issued.
- **Reconfirmed deferred (owner, 2026-12-13):** the allocator must refuse every ID beyond `ARIL99999999`. Requirement 3.3's `ARIL0A…`, `ARIL0B…` blocks are therefore **not produced** until this is decided; it is a known, accepted gap between requirement 3.3 and the built allocator.
- **Owner decision (2026-12-11, DBD-68), outside this question:** `ARIL00000001` … `ARIL00000010` are permanently reserved and ordinary allocation begins at `ARIL00000011`. The reservation does not change the format or the continuation question.
- **Affects:** [identity-and-aril-id.md](identity-and-aril-id.md).

#### OD-02 — Guest ARIL allocation and promotion on registration

- **Question:** Do guest identities draw ARIL IDs from the same never-reused sequence as registered accounts? When a guest registers, is the guest's ARIL ID promoted to the new account's permanent ID, or does the account get a new one?
- **Options:**
  - (a) Same sequence, promoted on registration. Blocks and references made against the guest carry over. Guest traffic consumes IDs permanently.
  - (b) Same sequence, not promoted. The account gets a new ID, and blocks made against the guest identity do not follow the person.
  - (c) A separate guest namespace. This would conflict with "every identity has an ARIL ID" in the 12-character format unless the format is extended, so it needs a product decision.
- **Impact:** ID consumption rate, block persistence across registration (F-14) and the guest-to-registered migration design.
- **Interim assumption:** (a).
- **Decided by the owner (2026-12-11, G3 approval):** option (a). A guest who registers keeps the same ARIL ID ([../database-decisions.md](../database-decisions.md) DBD-55). Username conflicts at registration remain OD-03.
- **Affects:** [identity-and-aril-id.md](identity-and-aril-id.md), [authentication.md](authentication.md), [reporting-and-moderation.md](reporting-and-moderation.md).

#### OD-03 — Username uniqueness and format

- **Question:** Must usernames be globally unique, unique among active identities, or non-unique display names? What length, character set, case sensitivity and profanity rules apply? What happens when a guest carries a username into registration and that name is already taken by a registered account?
- **Decided by the owner (2026-12-13, DBD-69):** usernames are **unique among registered accounts**, compared case-insensitively; **guests may use duplicate usernames and guest usernames are not reserved**. Length 3 to 20 characters. Allowed: Unicode letters, numbers, spaces, underscores, hyphens and periods. Stored names are NFC-normalized. A guest whose name is taken at registration is asked to choose another. Profanity filtering is deferred. The comparison key is NFKC-normalized and locale-independently case-folded in the application (confirmed 2026-12-13, DBD-69).
- **Impact:** registration validation, guest carry-over and impersonation risk (a report category).
- **Affects:** [authentication.md](authentication.md), [user-profile.md](user-profile.md).

### Matchmaking

#### OD-04 — Source and options of a participant's own gender

- **Question:** Gender distribution targets (60/40, 50/50) need each candidate's gender, but the requirements do not collect it. When is it collected (registration, first Find People, every queue join)? Which options are offered? How are users who decline or choose other options treated?
- **Impact:** without it, the gender distribution feature cannot work. The value is self-declared and unverified, and it is sensitive personal data under many privacy laws.
- **Interim assumption:** candidates with unknown gender are neutral. They neither help nor hurt a seeker's distribution deficit, and they are never excluded.
- **Affects:** [matchmaking.md](matchmaking.md), [user-profile.md](user-profile.md), [data-lifecycle.md](data-lifecycle.md).

#### OD-05 — Source of a participant's own languages and location; language catalogue

- **Question:** Language and geographic priority need each candidate's spoken languages and country. Are they self-declared, derived (for example from network location), or both? How are VPN users handled? Which languages are offered?
- **Impact:** matching quality, privacy (network-derived location is personal data) and the accuracy of geographic priority.
- **Affects:** [matchmaking.md](matchmaking.md), [user-profile.md](user-profile.md), [security.md](security.md).

#### OD-06 — Matchmaking scoring and relaxation parameters
- **Owner decision (2026-12-18):** current values stay provisional launch values. Configurable since closure step 7: `MATCH_*` (defaults and ranges in `.env.example`; startup refuses a keyword weight that does not exceed the sum of the other weights).

- **Question:**
  - What are the score weights for keywords, gender deficit, language and geography?
  - Within the 45-second window, is at least one shared keyword required, or is keyword overlap only a ranking factor?
  - Is relaxation one step at 45 seconds, or staged (for example geography first, then language)?
  - What rolling window is used for the gender distribution (last N matches, or a time window)?
  - Is the immediately previous partner excluded, and for how long (rematch cooldown)?
  - After a failed connection, does a participant re-enter the queue with the original wait time?
  - Is there a maximum queue time before a timeout?
- **Impact:** match quality and fairness. The architecture accepts any of these values as configuration.
- **Interim (Phase 6, provisional, still open):** keyword weight 1000 with language 100, geography 200, gender 100 and wait up to 100 (keyword dominance verified by a unit test); a shared keyword is only a ranking factor; one relaxation step at 45 s; gender window N = 20; rematch cooldown 5 minutes; a failed connection keeps the original `enqueued_at`; no maximum queue time. All are constants in `modules/matchmaking` and can change without a redesign. Gender and geography factors are inert while own attributes are not collected (DBD-74).
- **Affects:** [matchmaking.md](matchmaking.md), [admin-dashboard.md](admin-dashboard.md).

#### OD-32 — Custom keyword normalization, limits and moderation

- **Question:** How are free-text keywords normalized (case, whitespace, plurals, synonyms, transliteration)? What are the maximum number and length? Are offensive or solicitation keywords blocked, and is that blocklist an admin-managed configuration?
- **Impact:** match quality and abuse (keywords used to advertise or solicit).
- **Decided by the owner (2026-12-22), option A, final:** at most **10 keywords** per user and **30 characters** each (counted as characters, not UTF-16 units). Each keyword is trimmed, runs of whitespace are collapsed to one space, and the text is NFC-normalized. Keywords are compared **case-insensitively**, and duplicates are removed after normalization (a duplicate is refused with a field error, not silently dropped). Empty values and control characters are refused. **No translation, no semantic or AI matching, no stemming or synonyms: matching uses normalized equality only.** No arbitrary character or profanity restriction beyond the admin-managed blocklist that already exists. Keyword updates are **rate-limited** on the server; the client applies the same rules and the server is authoritative. Implemented in `modules/profile-preferences/validation.ts`, mirrored in `apps/web/src/domain/validation.ts`. **Provisional within the decision:** the number for the rate limit was not specified; the build uses 20 profile keyword updates per 10 minutes per user (`KEYWORD_UPDATES_PER_10_MIN`), and joins are limited by the existing WebSocket rate limit. Control characters are the C0/C1 controls plus the invisible format characters that hide or reorder text (zero-width space, bidirectional controls, word joiner, byte-order mark); the zero-width joiner and non-joiner stay allowed because some scripts and emoji sequences need them. Earlier builds compared keywords after NFKC folding; this decision replaces that with NFC only, so a ligature such as "ﬁ" no longer equals "fi".
- **Affects:** [matchmaking.md](matchmaking.md), [reporting-and-moderation.md](reporting-and-moderation.md).

#### OD-25 — Geographic reference data
- **Owner decision (2026-12-18):** current values stay provisional launch values. Since closure step 7 the web build accepts a validated replacement dataset in `JINGLE_PUBLIC_GEOGRAPHY_JSON`; the built-in sample is still a placeholder.

- **Question:** Which continent model is used (how many continents, how transcontinental countries are assigned)? What is the authoritative country list, and how are disputed territories handled? Who maintains it?
- **Affects:** [matchmaking.md](matchmaking.md), [frontend-architecture.md](frontend-architecture.md).

### Calls and media

#### OD-07 — `Next` and connection-termination semantics
- **Owner decision (2026-12-18):** values stay provisional launch values. A call whose media cannot recover ends after 30 seconds. Configurable since closure step 7: `CALL_CONNECT_TIMEOUT_S` (30; 5 to 120). The 30-second media limit (D5) and the Next/End behaviour are fixed.
- **Phase 7 provisional implementation (2026-12-17), not a decision:** Next ends the call with reason `next`; the user who pressed it searches again with the same preferences (sent from the client after the server confirms the end); the partner sees "partner left" and is not requeued; no confirmation step, no minimum duration; Next is disabled while still searching but allowed while a call is connecting; End Call and Next differ only in whether this side searches again; the previous partner is excluded only by the OD-06 rematch cooldown. On 2026-12-18 the owner kept the values provisional (above).

- **Question:** Required by section 3.5 as an interaction specification.
  - When user A presses Next, does A re-enter the queue automatically with the same preferences?
  - Is partner B requeued automatically, or shown a "partner left" state?
  - Is there a confirmation step or a minimum call duration?
  - Can Next be pressed while the call is still connecting?
  - How does End Call differ from Next for each side?
  - Is the previous partner excluded from the next match (see OD-06)?
- **Impact:** user experience, and queue load from automatic requeueing. The call state machine in [video-call.md](video-call.md) carries an end reason (`next`, `end`) so that any choice is supported without structural change.
- **Affects:** [video-call.md](video-call.md), [matchmaking.md](matchmaking.md), [frontend-architecture.md](frontend-architecture.md).

#### OD-08 — IP address exposure in peer-to-peer media
- **Owner decision (2026-12-18):** a launch gate, not a condition for closing Phases 5 to 7.

- **Question:** Direct peer-to-peer media reveals each participant's network address to a stranger. Options:
  - (a) Allow direct P2P, which follows the requirement literally and is the cheapest.
  - (b) Force relay through TURN for everyone, which hides addresses but carries a large bandwidth cost.
  - (c) A user-selectable privacy mode.
  - (d) Relay only for guests or for flagged sessions.
- **Impact:** privacy, doxxing and harassment risk, and TURN capacity and cost (relay share could approach 100%). The requirement "peer-to-peer first" is kept as finalized. This item decides whether a privacy exception is added.
- **Decided by the owner (2026-12-20):** **relay-only at launch.** All call media goes through TURN, so partners do not learn each other's addresses. The TURN service still sees them. TURN bandwidth then carries every call, and no call connects while TURN is down.
- **Affects:** [webrtc-and-media.md](webrtc-and-media.md), [security.md](security.md), [deployment-and-scalability.md](deployment-and-scalability.md).

#### OD-23 — Camera enhancement techniques, device tiers and defaults
- **Owner decision (2026-12-18):** values stay provisional launch values; GPU or face-aware processing is not required for closure; on canvas context loss the raw camera is sent until recovery. Configurable since closure step 7: `ENHANCEMENT_DEFAULT_INTENSITY` and `JINGLE_PUBLIC_ENHANCE_INTENSITY` (50; keep equal) and `JINGLE_PUBLIC_ENHANCE_BUDGET_MS` (20,18,14).
- **Phase 7 provisional implementation (2026-12-17), not a decision:** classical on-device techniques only (no detection model); four tiers 3 to 0 with the budgets in `apps/web/src/services/enhance/adaptive.ts`; defaults are the existing profile settings (on, intensity 50, beauty mode off, beauty mode = stronger smoothing of the same kind); the local preview shows the processed image. On 2026-12-18 the owner kept the values provisional (above); device budgets are unmeasured.

- **Question:** Is face-aware smoothing done with an on-device detection model or with classical techniques? What are the device capability tiers and the default intensities? Exactly how does beauty mode differ from Smooth Skin? Does the local preview show the processed image?
- **Constraint:** any model must run fully on the device. No external AI APIs.
- **Affects:** [camera-enhancements.md](camera-enhancements.md).

#### OD-33 — Media required to enter matchmaking
- **Decided by the owner (2026-12-18), final. This is fixed product behaviour, not a setting:**
  1. Both camera and microphone permission are required to enter matchmaking. They are requested only after the user's action.
  2. Once granted, both are on. Each can be switched off and on independently, while searching and during a call, and the choice carries into the match.
  3. Switching either off does not cancel the search or end the call, and needs no renegotiation.
  4. A device that is unplugged or revoked shows as off. Switching it on asks the browser for it again; it shows as on only once it is delivered.
  5. Denied permission, a missing device, a device in use and other device errors are each explained to the user.
- **Enforced by:** the web client only; the server never sees the media.
- **Affects:** [frontend-architecture.md](frontend-architecture.md), [matchmaking.md](matchmaking.md), [video-call.md](video-call.md).

#### OD-24 — Meaning of "no recording by default"

- **Question:** Can any recording ever happen, for example a user-initiated, consented capture or a legal hold? If not, the wording should become "no recording".
- **Impact:** the architecture currently has no recording path at all (AD-12). Adding one would need consent, storage, retention and access-control design.
- **Affects:** [webrtc-and-media.md](webrtc-and-media.md), [reporting-and-moderation.md](reporting-and-moderation.md), [data-lifecycle.md](data-lifecycle.md).

### Chat and safety

#### OD-09 — Chat limits and the abuse-prevention buffer
- **Decided by the owner (2026-12-22): final launch values.** Maximum message length **1,000 characters**; sustained rate **10 messages per 10 seconds per user**, with a short burst allowed up to that limit. Enforced on the server only (chat has no HTTP route; the realtime gateway also applies a per-connection bucket). Since 2026-12-22 the rate is a **sliding window** (a fixed window let twice the limit through at a window boundary). No automatic evidence snapshot and no permanent chat storage, as decided before; messages for a briefly disconnected partner exist only through the reconnect grace period. **Implemented and unit-tested** (`modules/chat/service.test.ts`); not browser-tested on real devices.
- **Owner decision (2026-12-18):** limits stay provisional launch values. Messages for a briefly disconnected partner are held only through the reconnect grace period and delivered on reconnection, never stored permanently; otherwise they are marked failed with retry. Configurable since closure step 7: `CHAT_MAX_CHARS` (1000; 1 to 1000; web build `JINGLE_PUBLIC_CHAT_MAX_CHARS` must match), `CHAT_MESSAGES_PER_WINDOW` (10; 1 to 15) and `CHAT_WINDOW_S` (10; 1 to 60).
- **Phase 7 provisional implementation (2026-12-17), not a decision:** at most 1,000 characters per message and 10 messages per 10 seconds per user; no buffer and no snapshot (as decided). Still open: the real limits.

- **Question:**
  - What are the maximum message length and the per-user send rate?
  - Does the server keep a rolling buffer of the last N messages of a call, so that a report can attach them as evidence?
  - If so, how many messages, and is the snapshot taken only when a report is filed?
  - How long is a snapshot attached to a report retained?
- **Interim assumption (withdrawn 2026-12-11):** a bounded, call-scoped buffer exists only in the ephemeral store and is destroyed at call end. A report filed during the call, or within a short post-call window, copies a snapshot into the report record.
- **Owner decision (G3 review, 2026-12-11):** **no automatic evidence snapshots** and no permanent chat storage. The snapshot interim assumption above is withdrawn, and the G3 design has no evidence buffer ([../database-decisions.md](../database-decisions.md) DBD-23, DBD-52). **Still open:** maximum message length and per-user send rate.
- **Affects:** [live-chat.md](live-chat.md), [reporting-and-moderation.md](reporting-and-moderation.md), [data-lifecycle.md](data-lifecycle.md).

#### OD-10 — Visual evidence for reports without recording

- **Question:** With no recording, how is evidence for nudity or sexual-content reports obtained? Options: (a) reporter's description only; (b) a reporter-initiated still frame of the remote video, captured on the reporter's device and attached to the report; (c) other trust-and-safety tooling.
- **Impact:** legal review is needed. Option (b) is a capture of another person's image and of possibly illegal content, which would need special handling and access restrictions.
- **Decided by the owner (2026-12-22), option A, final:** a report carries a **category and an optional written description only** (500 characters). There is **no attachment or upload system**, no automatic capture of screenshots, chat, audio or video, and no evidence-storage infrastructure. Reports are never described as containing captured evidence: staff see what the reporter wrote and the call reference. The server refuses any other field in a report (the body is strict), and no column or table that could hold evidence exists. A stronger evidence process would be a new decision with legal review.
- **Affects:** [reporting-and-moderation.md](reporting-and-moderation.md), [data-lifecycle.md](data-lifecycle.md).

#### OD-11 — Guest safety controls and ban evasion

- **Question:** Guests have no permanent blocking. Should a guest still get session-scoped "do not match me with this person again" after reporting or skipping? How are sanctions applied to guests whose identity is temporary? Which abuse signals (network, device) may be used to stop ban evasion, and what are their privacy implications?
- **Decided by the owner (2026-12-22), option A, final:** a sanction is enforced against the **original guest identity**: a suspension or ban ends that identity and its sessions. The guest creation, report and connection-request **rate limits apply** to guests. **There is no cross-session guest identification:** no IP address or device-fingerprint linkage and no hidden identity graph. A guest identity, its sessions and the account rows hold no address, device or agent data. **Accepted limitation:** a determined person can evade a guest sanction by starting a new guest identity, and the platform does not try to stop that beyond the rate limits. Registered accounts are the way to carry a reputation. Session-scoped "do not match me with this person again" for guests stays as built in Phase 6 (the rematch cooldown).
- **Affects:** [reporting-and-moderation.md](reporting-and-moderation.md), [matchmaking.md](matchmaking.md), [security.md](security.md).

#### OD-12 — Age assurance and underage handling
- **Confirmed by the owner (2026-12-22): 18+ is a self-attestation.** The entry flow asks whether the visitor is 18 or older: yes enters, no shows an age-restriction message (and blocks that browser for 24 hours without storing an identifier). No document is collected and no third-party provider is used; the platform never claims to verify age. Nobody is permanently banned on an unverified allegation (a suspension or ban on a suspected-underage report needs a recorded credible finding). **Implemented and tested** (web age-gate tests, server age tests, OD-12 integration tests). **Age assurance is revisited in the mandatory pre-launch legal review** ([../docs/pre-launch-gates.md](../docs/pre-launch-gates.md)).

- **Question:** Which age-assurance safeguards are evaluated and adopted before public launch? After someone declares they are under 18, is retrying blocked for the session or device? What escalation applies to "suspected underage user" reports (for example immediate matchmaking restriction pending review)?
- **Decided by the owner (2026-12-13, DBD-71), Phase 3 scope only:** after an under-18 declaration, a **persistent browser-scoped cookie (24 hours)** blocks retry. It is a deterrent, not verification. No IP address, device fingerprint or other identifier is used. The wording stays "self-declaration", never "verification". **Still open:** stronger age assurance before public launch, and escalation of "suspected underage user" reports (Phase 8 and the pre-launch legal review, OD-26).
- **Impact:** legal exposure. Self-declaration is never described as verified (AD-19).
- **Decided by the owner (2026-12-22), option A, final (completes the Phase 3 decision above):**
  - **Age gate:** the 18+ self-attestation gate stays and says plainly that it is **not age verification**.
  - **Under-18 declaration:** the browser session is blocked with the short-lived (24-hour) cookie flag already built. No fingerprinting and no persistent identity record. The flag is never treated as verified age and is not tied to a network address.
  - **Suspected-underage reports** are reviewed **first** (highest queue priority). **An unverified accusation alone does not justify a permanent ban**, and nothing is restricted automatically.
  - **When underage status is credibly established,** staff suspend access and apply an appropriate sanction.
  - **Staff decisions distinguish an allegation from a credible finding:** on a suspected-underage report a suspension or a ban needs the finding "credible" and the reasons in writing; dismissing, escalating or warning needs no finding ("not established" may be recorded). The finding is stored with the review and shown in the report. It is enforced on the server and tested.
  - **Third-party age assurance stays deferred** to a later pre-launch review (with OD-26).
- **Affects:** [authentication.md](authentication.md), [reporting-and-moderation.md](reporting-and-moderation.md), [security.md](security.md).

### Presence and social

#### OD-13 — Online counter semantics

- **Question:** Are age-confirmed anonymous sessions (no username, so no identity yet) counted, once per session? Are Invisible users included in the aggregate count? Showing an aggregate does not expose any individual, but at very low counts it might. How often is the count refreshed? Are low counts rounded or bucketed?
- **Decided (owner, 2026-12-17):** anonymous sessions may count; visible registered users count; **Invisible registered users do not count**; the public counter stays aggregate-only. Guest sessions are counted like anonymous sessions. Implemented in Phase 5 (`COUNT_SCRIPT`).
- ~~Interim assumption: the count includes Invisible identities.~~ Superseded.
- **Affects:** [presence-and-notifications.md](presence-and-notifications.md).

#### OD-14 — Presence eligibility and saving consent

- **Question:** Who counts as an "eligible user" who may see an Online user's status: anyone who saved them, only mutual saves, or only users with a past accepted connection? Does saving someone need that person's consent, or notify them?
- **Also:** when a block is removed, are the saved relationships that the block suspended restored, or must they be created again?
- **Impact:** without restrictions, anyone who matched with a user once can watch when that user is online, which is a stalking risk (F-18).
- **Interim assumption:** eligible means the viewer has saved the user, neither has blocked the other, both accounts are active, and the user is Online.
- **Affects:** [presence-and-notifications.md](presence-and-notifications.md), [saved-and-recent-users.md](saved-and-recent-users.md).

#### OD-15 — Notification channels and opt-in granularity

- **Question:** Are online notifications delivered only in the app over the live connection, or also through browser push or email? Is the opt-in global, per saved user, or both? Are quiet hours or rate caps needed?
- **Status (2026-12-11):** partly constrained. Email notifications are excluded from the initial release by the owner decision AD-25. Web Push is listed as deferred in the revised [../techstack.md](../techstack.md) proposal (not approved). Opt-in granularity, quiet hours and rate caps are still open.
- **Affects:** [presence-and-notifications.md](presence-and-notifications.md), [user-profile.md](user-profile.md).

#### OD-16 — Connection-request parameters and scope
- **Owner decision (2026-12-18):** current values stay provisional launch values. Configurable since closure step 7: `REQUEST_TTL_S` (120), `REQUEST_MAX_PER_SENDER_PER_HOUR` (10), `REQUEST_MAX_PER_PAIR_PER_HOUR` (3) and `REQUEST_DECLINE_COOLDOWN_S` (600).

- **Question:**
  - How long until a request expires?
  - What are the rate limits per sender, and per sender–recipient pair?
  - Can requests be sent only to saved users, or also from the Recent Users list?
  - Can guests send or receive requests (saved users are registered-only)?
  - If A and B request each other at the same time, does the second request auto-accept the first?
  - Can a user in the matchmaking queue accept a request?
- **Interim assumption:** only registered users send requests, and only to users they have saved. A reverse request while one is pending returns the existing request instead of creating a second one (AD-18). Accepting removes the acceptor from the queue.
- **Implemented in Phase 6 with these provisional values (still open):** expiry 2 minutes; 10 requests per requester per hour; 3 per pair per hour; 10 minutes decline cooldown; guests cannot send or receive; a queued user can accept (the search is removed in the same transaction).
- **Affects:** [saved-and-recent-users.md](saved-and-recent-users.md).

#### OD-17 — Multiple tabs and devices per identity
- **Decided (owner, 2026-12-18) and built:** the tab that starts the search, or sends the connection request, owns the call. Other tabs show "You are in a call in another tab" and receive no call-scoped signaling. If the sending tab has closed before acceptance, the response is a generic `unavailable`: no call starts and ownership is not transferred. On the receiving side, the tab that clicks Accept owns that participant's call. Closing the owner tab while searching cancels the search, and search ownership is not transferred. Logging out ends only the search or call owned by the revoked session; other sessions of the same identity are unaffected.

- **Question:** Only one active participation per identity is allowed (AD-06). What should the other tabs or devices show: a read-only state, a "take over here" option, or automatic takeover?
- **Affects:** [frontend-architecture.md](frontend-architecture.md), [realtime-communication.md](realtime-communication.md).

#### OD-22 — Public profile contents

- **Question:** What does another user see about a person: username only, or more (keywords, languages, country)? The brief mentions "public profiles" but does not define their contents.
- **Interim assumption:** username only.
- **Affects:** [user-profile.md](user-profile.md).

#### OD-39 — Profile-picture policy

- **Question:** Are profile pictures part of the product at all? If so, are they optional or required, who may see them (OD-22), how are they moderated, where are they stored, and how long are they kept?
- **Context:** the finalized requirements do not include profile pictures, and the public profile is username-only by interim assumption (OD-22). The owner's G3 review (2026-12-11) recorded the policy as **unresolved**.
- **Impact:** storage (a new third-party or object storage service would need owner approval), moderation of uploaded images, privacy and retention.
- **Current design:** no picture column, table or storage exists ([../postgresql-schema.md](../postgresql-schema.md) §3.1). Nothing is built unless the owner decides.
- **Affects:** [user-profile.md](user-profile.md), [../postgresql-schema.md](../postgresql-schema.md).

### Accounts, administration and compliance

#### OD-18 — Admin identity, authentication and permission split
- **Decided by the owner (2026-12-22): final hierarchy.** Super Admin Aniket Raj (Founder); Admins Lakshya Singh and Rishi Raj (Co-founders). **All three hold every permission** and are limited by no department; department assignments (Full-stack, AI and Web Design for one co-founder; Backend Engineering and System Design for the other; Support, Business Development, HR, Social Media and Planning also exist) only set default responsibilities and the default dashboard focus, and every founder can switch to and manage every department. Security controls are unchanged: server-side authorization, step-up within 5 minutes, immutable audit. **No Moderator role is approved.** **Implemented and integration-tested** (migration 0016, `FOUNDER_PERMISSIONS`, departments); **the permission matrix awaits the owner's sign-off** ([../docs/permission-matrix.md](../docs/permission-matrix.md)); the real accounts do not exist until the owner runs the bootstrap ([../docs/founder-bootstrap.md](../docs/founder-bootstrap.md)).

- **Question:**
  - Are staff accounts separate from user accounts?
  - Is multi-factor authentication mandatory for staff? (Recommended.)
  - Which permissions are reserved for the Super Admin (for example managing staff roles, deleting accounts permanently, changing safety-critical configuration)?
  - Which future roles exist below Admin (for example moderators)?
  - Which personal data may each role see?
  - How are founders' accounts provisioned securely (bootstrap procedure)?
- **Affects:** [admin-dashboard.md](admin-dashboard.md), [security.md](security.md).

#### OD-19 — Account deletion details
- **Decided by the owner (2026-12-22).** At the permanent purge: blocks are deleted in both directions; reports involving the purged user are kept under the OD-20 schedule (1 year after resolution); direct identifiers are removed wherever possible: the purge already deletes the e-mail, username and profile, and now **reports filed by the purged account no longer name their reporter** (`reporter_user_id` is set to NULL and `reporter_anonymized_at` recorded, migration 0016), while moderation history and audit stay intact. Reports about the purged account stay on the retired identity (a tombstone with no name or e-mail). The reporter's free-text description is kept as written (it describes someone else's conduct) and is not scanned for names. Email reuse (free after purge, taken during the 30 days) and password-only restoration were confirmed as built. **Implemented and integration-tested.** No separate legal-record store and no new retention period exist; "legally required" records are defined only through OD-26.

- **Question:**
  - Can the email address be reused to register while the account is pending deletion, or after the purge?
  - What counts as "appropriate authentication" for restoration? While AD-25 applies, the reset-link flow is not available, so login with the current password is the only authentication defined. A user who has forgotten the password cannot restore the account (see OD-34).
  - Which records are "legally required" and retained, in which store, and for how long?
  - Are the user's own reports and blocks against others kept, anonymized or deleted?
- **Affects:** [data-lifecycle.md](data-lifecycle.md), [authentication.md](authentication.md).

#### OD-20 — Retention periods per data class

- **Interim value (not an owner decision):** delivered outbox events are deleted after 7 days (`OUTBOX_RETENTION_S`, DBD-46). Their payloads hold internal user ids, including those of accounts purged since. Dead events keep those ids until they are resolved. The period and a rule for dead events need the owner's decision.
- **Question:** How long are reports, moderation actions, audit logs, operational logs, security logs, password-reset records (none exist while AD-25 disables email-based reset), expired sessions, analytics events and connection-request history kept?
- **Decided by the owner (2026-12-20), outbox only:** delivered **and dead** events are kept seven days, then deleted automatically in bounded batches. Pending events are never deleted. This replaces the interim value above. Deleting a dead event gives up its effect for good and releases later events of the same aggregate. All other data classes stay open.
- **Decided by the owner (2026-12-22), option A, final, all data classes (the outbox rule above is unchanged):**

  | Data | Retention |
  |---|---|
  | Revoked or expired registered sessions | 30 days |
  | Resolved connection requests and their events | 90 days |
  | Reports and moderation reviews | 1 year after resolution |
  | Sanction history | 1 year after the sanction ended (a sanction in effect is kept) |
  | Staff audit logs | 2 years |
  | Dispatched outbox events | 7 days |
  | Operational logs | 30 days |
  | Aggregated non-identifying metrics | 12 months |
  | Backups | 30 days (subject to OD-42 and legal requirements) |

  - Legal preservation overrides every period. **Reports involving deleted accounts need a separate decision (OD-19, still open).** Audit logs are protected from deletion by ordinary staff and by application code outside the retention function. Backups must expire on a documented schedule.
  - **Built:** automated cleanup runs hourly in bounded batches for registered sessions, connection requests, reports and reviews, sanction history, audit logs, outbox events and metrics. Active sanctions, open reports, pending requests and audit entries under two years are never deleted, and the database enforces that (see [data-lifecycle.md](data-lifecycle.md)). **Operational logs (30 days) and backups (30 days) are policy only:** they are handled by the log shipper and the backup provider, which are not built (OD-41, OD-42); nothing here claims they are deleted. No historical data was deleted when this was built.
- **Affects:** [data-lifecycle.md](data-lifecycle.md).

#### OD-21 — Password policy and the unverified-email risk

- **Decided by the owner (2026-12-11, recorded as AD-25 in [../architecture.md](../architecture.md)):**
  - No email-verification service and no paid email-delivery service in the initial release.
  - Registration accepts the entered email, checks basic syntax, enforces uniqueness and stores the address as **unverified**.
  - No verification emails and no email notifications are sent.
  - An unverified email is never treated as proof of ownership.
  - Email-based password reset and account recovery stay **disabled** while email ownership is unverified.
- **Still open:**
  - What are the minimum password strength and the breached-password checks?
  - What login lockout or backoff policy applies?
  - How is email normalized for the uniqueness rule (for example, case)? The rule in [../database-decisions.md](../database-decisions.md) (DBD-35: trim and lowercase, no dot or `+` removal) was **approved with G3** on 2026-12-11.
  - Uniqueness plus no verification means a person can register with someone else's address, and the real owner then cannot register with it. How is that handled? And how does the duplicate-email message avoid account enumeration as far as practical?
  - When, if ever, is email verification introduced? It would need an owner-approved provider, a privacy review and deliverability setup.
- **Only if email-based reset is enabled later:** the reset-link lifetime, and whether reset emails include a "this wasn't me" path.
- **Decided by the owner (2026-12-13, DBD-70), closing the open items except future verification:**
  - Password length 10 to 128 characters; no composition rules; a **locally bundled common-password list** is checked (no external breach service).
  - **Progressive backoff per account and per source; no hard account lockout.**
  - A duplicate email at registration gets a **generic "email unavailable" message**. This reduces, but does not eliminate, account enumeration (response timing and the success path differ).
  - The unverified-email squatting risk (F-11) is **accepted and recorded**: a squatted address blocks its real owner from registering, and there is no remedy while verification is disabled.
  - Email verification and email delivery stay disabled (AD-25). Introducing them later remains open.
- **Affects:** [authentication.md](authentication.md), [security.md](security.md).

#### OD-34 — Account recovery while email ownership is unverified

- **Question:** AD-25 disables email-based password reset and account recovery. How, if at all, does a registered user who has forgotten the password regain access? This includes the 30-day `DELETION_PENDING` period, where restoration needs authentication (OD-19).
- **Status:** open. **No recovery method is approved, and the architecture defines none.** Until the owner decides, a forgotten password means the account cannot be accessed, restored or deleted by its user. An unverified email address, or a claim to control one, is not accepted as proof of ownership by the system or by staff (AD-25).
- **Impact:** user support load, account abandonment, and the product requirement 3.2 recovery item, which is not delivered in the initial release. Any method proposed later needs a security review and owner approval before design.
- **Before launch:** the owner either approves a recovery method or explicitly accepts launching without account recovery.
- **Reconfirmed deferred (owner, 2026-12-13):** password recovery stays disabled throughout Phase 3.
- **Affects:** [authentication.md](authentication.md), [data-lifecycle.md](data-lifecycle.md), [admin-dashboard.md](admin-dashboard.md), [security.md](security.md).

#### OD-26 — Legal jurisdiction, data residency and compliance
- **Decided by the owner (2026-12-22) as a pre-launch governance requirement, not as code.** No hosting jurisdiction or data region is approved. Jurisdiction and residency are reviewed against the target launch countries and the chosen provider; **legal review is mandatory before public launch**; legal hold is **not promised** until a documented, access-controlled process exists; no separate legal-record database and no extended retention without a defined legal requirement. Recorded as gates in [../docs/pre-launch-gates.md](../docs/pre-launch-gates.md). Documenting this policy does not make the application compliant.

- **Question:** Which jurisdictions apply (the platform is worldwide and 18+, and processes sensitive and possibly special-category data)? What are the data-residency constraints and the lawful-request handling? What obligations exist to report child sexual abuse material or other illegal content?
- **Affects:** [data-lifecycle.md](data-lifecycle.md), [deployment-and-scalability.md](deployment-and-scalability.md), [reporting-and-moderation.md](reporting-and-moderation.md).

#### OD-29 — Analytics scope and privacy

- **Question:** Which analytics events are collected? Are they aggregated or pseudonymous, and how long are they retained? Is consent needed?
- **Decided by the owner (2026-12-22), option A, final: privacy-first aggregate analytics.**
  - **Metrics:** total users, registrations, active users, calls started and completed, average call duration, match success and failure rates, reports, moderation actions, sanction counts, and daily, weekly and monthly trends.
  - **Excluded:** per-user profiles or journeys, personal tracking, chat content and cohorts. No paid or external service and no extra personal data. **No user-level analytics in the Admin Console.** Access needs the analytics permission. Kept 12 months.
  - **Small groups:** a figure about people (registrations, reports, moderation actions, sanctions) from 1 to 4 is withheld ("fewer than 5"). Aggregates are not called "anonymous".
  - **Limits stated, not hidden:** "active users" is the **peak number connected in an hour**, not a count of different people (that would need a per-person record). The match rate is approximate (people matched out of searches; a search can also end because the person stopped waiting). Call counts start when the OD-29 counters were first deployed; earlier calls are not back-filled.
- **Affects:** [admin-dashboard.md](admin-dashboard.md), [observability-and-recovery.md](observability-and-recovery.md).

### Operations and technology

#### OD-27 — Availability, latency and recovery targets

- **Question:** What are the service-level objectives (availability, time to match, call setup success), the recovery point objective (RPO) and the recovery time objective (RTO)?
- **Status (2026-12-23): partially decided. Provisional targets approved by the owner; availability, time to match and call setup success remain unspecified; validation pending.** Full record: [../docs/phase-9-od27-decision.md](../docs/phase-9-od27-decision.md).
- **Approved by the owner (2026-12-23) as provisional Phase 9 acceptance objectives** (objectives to validate, not measurements and not production guarantees):

  | Metric | Approved target |
  |---|---|
  | API latency p50 | ≤ 100 ms |
  | API latency p95 | ≤ 250 ms |
  | API latency p99 | ≤ 500 ms |
  | Realtime delivery latency p95 | ≤ 200 ms |
  | Presence propagation | ≤ 2 seconds |
  | Concurrent connected users | 1,000 |
  | Sustained API throughput | 100 requests/second |
  | Process recovery | 30–60 seconds |
  | Outbox backlog drainage after recovery | ≤ 5 minutes |
  | Recovery Point Objective (RPO) | ≤ 15 minutes |
  | Recovery Time Objective (RTO) | ≤ 4 hours |
  | Open critical security findings at acceptance | 0 |
  | Open high security findings at acceptance | 0 |

- **Measurement and acceptance conditions:** API percentiles are measured under a documented workload. Realtime delivery is measured at the server boundary and excludes client internet and WebRTC media latency. Presence propagation runs from the originating change to visibility for an eligible subscriber. The user and throughput targets need a documented test configuration. Process recovery is measured separately for the HTTP API, the Realtime Gateway and the Background Workers. Outbox drainage is measured after the affected services recover. Security acceptance means zero unresolved critical and high findings. Details: [observability-and-recovery.md §10.3](observability-and-recovery.md).
- **Unspecified (no number approved, none to be inferred):** service availability, time to match, call setup success rate. **OD-27 is not closed.**
- **Limits:** approving RPO and RTO as objectives does not mean backups, a restore procedure or disaster-recovery capability exist. **OD-41** (hosting providers) and **OD-42** (backup method and location) stay open; **OD-28** and **OD-38** keep their status. No objective is achieved until test evidence exists (Phase 9, tasks 9.5 to 9.7).
- **Affects:** [observability-and-recovery.md](observability-and-recovery.md), [deployment-and-scalability.md](deployment-and-scalability.md), [../Phases.md](../Phases.md) (Phase 9).

#### OD-28 — Ephemeral state durability and partitioning

- **Question:** Must the ephemeral state store survive node failure (replication or persistence)? Will it be partitioned? If so, how do the two participants' keys stay co-located, or is a two-phase reservation with ordered locking used instead (see [matchmaking.md](matchmaking.md))?
- **Status (2026-12-11):** **open, with no proposed resolution.** The 2026-12-10 proposal (a single-shard Valkey server-side function with managed Multi-AZ failover) was withdrawn by the revised [../techstack.md](../techstack.md) proposal (section 6). That revision makes Valkey optional at first. Before any reservation design is approved, it requires a comparison of a Valkey-based reservation with a PostgreSQL transaction-and-locking design, documenting:
  - how both participants are reserved exactly once;
  - how concurrent searches and multiple tabs are handled;
  - how blocks, sanctions and account status are rechecked at reservation time (AD-08);
  - what happens after a process crash, a Valkey restart or a failover (asynchronous replication can lose a recent reservation);
  - how orphaned calls and reservations are reconciled;
  - how two active calls for one person are prevented (AD-06).
  
  The comparison also decides where the logical Ephemeral State Store tier (AD-03) is realized while Valkey is not deployed. This item closes only with the G3 database design, after owner review and concurrency and recovery tests.
- **Owner decisions (G2 approval and G3 review, 2026-12-11):** both PostgreSQL and Valkey are used. PostgreSQL is authoritative for reservation correctness; Valkey holds temporary candidate queues and fast lookups. The G3 proposal answers each point above in [../database-design.md §8](../database-design.md#8-matchmaking-reservation-design) and [../valkey-design.md](../valkey-design.md). The owner **approved G3** on 2026-12-11 with mandatory corrections, including the exact-two-participant invariant (DBD-56). **Still open** until the Phase 6 concurrency and recovery tests pass.
- **Affects:** [matchmaking.md](matchmaking.md), [video-call.md](video-call.md), [observability-and-recovery.md](observability-and-recovery.md).

#### OD-30 — Initial deployment topology
- **Owner decision (2026-12-18):** a launch gate, not a condition for closing Phases 5 to 7.

- **Question:** Single region or multiple regions at launch? Where are TURN servers placed relative to the user population? Are there separate staging and production environments from day one? (Recommended.)
- **Note (2026-12-11):** the revised [../techstack.md](../techstack.md) proposal (section 3.2) starts public deployment on one VPS, with TURN preferably on a separate host. That is a single point of failure, and it does not meet the launch shape in [deployment-and-scalability.md](deployment-and-scalability.md) §10 and §11.1: at least two instances per runtime role across failure domains, a durable-store replica, and a highly available ephemeral store. Before launch the owner must either provision that shape or explicitly accept the reduced availability, together with OD-27 (targets). The architecture requirements are unchanged until then.
- **Note (2026-12-11, EdgeFlow):** adopting one EdgeFlow instance (AD-26) does not change this item. One EdgeFlow instance is an additional single point of failure for HTTP API traffic, and several EdgeFlow processes on one host would not give host-level availability ([../edgeflow-integration-assessment.md](../edgeflow-integration-assessment.md) §5.4). This stays **open**.
- **Note (2026-12-11, G2 approval):** the owner approved a zero-cost-first deployment on free tiers and usage-based services, with no mandatory paid VPS. The single-VPS proposal above is superseded. The availability question remains: free-tier services are typically single-instance and may sleep or be limited [verify, OD-41]. This stays **open**.
- **Decided by the owner (2026-12-20), TURN only:** TURN runs on a **separate host** and offers **TLS on port 443**. Nothing is provisioned. Region, instance count and environments stay open.
- **Affects:** [deployment-and-scalability.md](deployment-and-scalability.md).

#### OD-31 — Technology stack selection

- **Question:** Frameworks, languages, durable store, ephemeral state store, event bus, TURN implementation, hosting, email provider and observability tooling.
- **Status:** a **revised proposal** (2026-12-11) in [../techstack.md](../techstack.md) replaces the 2026-12-10 proposal and is pending owner approval. Before approval, the owner reviews the ten items in its section 15.1:
  1. the reservation and recovery design (OD-28);
  2. the authentication comparison and the recovery implications of unverified email (AD-25, OD-34);
  3. single-VPS availability and backup risks (OD-27, OD-30);
  4. Valkey as an optional candidate rather than a requirement;
  5. the TURN privacy choice and bandwidth cost (OD-08);
  6. the entry proxy (OD-35);
  7. the reduced operations baseline (file-based secrets; self-hosted monitoring);
  8. approval of each proposed third-party service;
  9. provider cost quotes;
  10. the facts marked [verify].
  
  The stack was fully reconciled against AD-01 … AD-26 and OD-01 … OD-38 on 2026-12-11. The initial release has no email provider (AD-25). This item remains open until the owner approves that document. Selection criteria implied by the architecture are listed in [deployment-and-scalability.md](deployment-and-scalability.md).
- **Owner direction (2026-12-11):** EdgeFlow is adopted from the initial launch as the HTTP API gateway ([../techstack.md](../techstack.md) §5A; AD-26). This settles one component's direction only. OD-31 stays **open** until the owner approves the whole stack at G2.
- **Decided by the owner (G2 approval, 2026-12-11).** The approved stack is recorded at the top of [../techstack.md](../techstack.md): TypeScript; React + Vite; Tailwind CSS, Radix UI and selected shadcn/ui; Node.js + Fastify (HTTP API); Node.js + `ws` (Realtime Gateway); Background Workers in the same codebase; EdgeFlow; PostgreSQL and Valkey; in-house authentication; native WebRTC with STUN and TURN; Caddy; file-based secrets; Prometheus and Alertmanager; zero-cost-first hosting. Hosting providers remain to be verified and chosen (OD-41).
- **Owner (2026-12-20):** **production hosting is not approved.** No production infrastructure may be provisioned or exposed.
- **Affects:** all documents.

#### OD-35 — Entry proxy: Caddy or Nginx

- **Question:** Which entry proxy terminates TLS in front of EdgeFlow and routes WebSocket traffic to the Realtime Gateway: Caddy or Nginx?
- **Considerations:**
  - certificate issuance and renewal (automatic in Caddy; an external ACME client for Nginx);
  - per-source rate and connection limiting (built into Nginx; a third-party module for Caddy, to be verified);
  - health checks across Realtime Gateway instances;
  - what happens to open WebSocket connections on reload or restart;
  - overwriting `X-Forwarded-For`;
  - blocking EdgeFlow's internal paths.
  
  The Caddy and Nginx facts listed here were not verified against current documentation ([../edgeflow-integration-assessment.md](../edgeflow-integration-assessment.md) §10, U-1).
- **Status:** **decided by the owner (G2 approval, 2026-12-11): Caddy** is the entry reverse proxy (automatic HTTPS, static files, HTTP API routed to EdgeFlow, WebSocket routed directly to the Realtime Gateway). The Caddy facts above (per-source limiting, reload behaviour) still need verification during implementation.
- **Confirmed by the owner (2026-12-20):** Caddy does entry routing: HTTP API through EdgeFlow; WebSocket straight to the Realtime Gateway, bypassing EdgeFlow; media, STUN and TURN never through EdgeFlow. EdgeFlow itself is not modified.
- **Affects:** [deployment-and-scalability.md](deployment-and-scalability.md), [security.md](security.md), [realtime-communication.md](realtime-communication.md).

#### OD-36 — Trusted-proxy client identification in EdgeFlow

- **Question:** Should EdgeFlow later gain a trusted-proxy setting, so that it identifies clients from a trusted `X-Forwarded-For` entry instead of the TCP peer address? This would make its per-IP rate limiting usable behind the entry proxy.
- **Status:** open. Until it is decided and implemented, EdgeFlow's per-IP rate limiting stays **disabled**, and per-source limits are enforced by the entry proxy. EdgeFlow is the owner's separate project, and any change is made there under its own process.
- **Affects:** [security.md](security.md), [../techstack.md](../techstack.md) §5A.

#### OD-37 — WebSocket proxy support in EdgeFlow

- **Question:** Should WebSocket proxying ever be added to EdgeFlow? That would need upgrade handling, a bidirectional tunnel, separate timeouts, draining and new tests ([../edgeflow-integration-assessment.md](../edgeflow-integration-assessment.md) §5.2, Option B1).
- **Status:** open. Until then, and by AD-26, WebSocket traffic bypasses EdgeFlow and goes from the entry proxy directly to the Realtime Gateway.
- **Affects:** [realtime-communication.md](realtime-communication.md), [deployment-and-scalability.md](deployment-and-scalability.md).

#### OD-38 — EdgeFlow maintenance and security updates

- **Question:** Who maintains EdgeFlow for Jingle Mingle? This covers security fixes, dependency and base-image updates, vulnerability scanning, image pinning, running its test suite, and the response time for vulnerabilities. How do EdgeFlow releases reach Jingle?
- **Status:** open. EdgeFlow is declared finished as a project, so this ongoing work has no owner yet.
- **Affects:** [security.md](security.md), [observability-and-recovery.md](observability-and-recovery.md), [../techstack.md](../techstack.md) §5A.

#### OD-40 — Database connection pooling and provider connection limits

- **Question:** How do the HTTP API, Realtime Gateway and Background Workers connect to PostgreSQL under the zero-cost-first hosting model? Client-side pools in long-running processes, a server-side pooler in transaction mode, or both? What pool sizes fit the chosen provider's connection limit?
- **Context:** the owner asked that no permanently running database connection per serverless instance be assumed. The G3 design is compatible with transaction-mode pooling ([../database-design.md §12](../database-design.md#12-connection-pooling-and-the-free-tier-deployment-model), DBD-51).
- **Depends on:** OD-41 (the provider's limits and pooler) [verify].
- **Status:** open for production. **Interim development setting (owner, 2026-12-11):** each long-running process uses one small client-side pool (`DATABASE_POOL_MAX`, default 5), transaction-pooling compatible, so Phase 1 is not blocked. The production pooling approach and pool sizes are decided with OD-41.
- **Affects:** [../database-design.md](../database-design.md), [deployment-and-scalability.md](deployment-and-scalability.md).

#### OD-41 — Hosting providers under the ₹0 initial target

- **Question:** Which free-tier or usage-based providers host the frontend, the three runtime roles, EdgeFlow and Caddy, PostgreSQL, Valkey and the TURN service, so that the ₹0 target is met without breaking the approved stack?
- **Must be verified for each candidate** [verify]: PostgreSQL persistence and expiry of free databases, connection limits, triggers and foreign keys on generated columns, several roles and a **separate database for the EdgeFlow registry** (unlogged tables are no longer used, DBD-57); Valkey availability, Pub/Sub, persistence settings and limits; WebSocket support and idle timeouts; Docker and C++ (EdgeFlow) support; whether the platform already terminates TLS in front of Caddy; UDP ports for TURN and TURN bandwidth costs; backup features; sleeping or cold starts; data-residency regions (OD-26).
- **Rule (owner, G2):** do not claim the ₹0 target is guaranteed until compatibility and limits are verified. If an approved component cannot run on the chosen providers, the evidence goes to the owner before the approved direction changes. No new external service is used without owner approval.
- **Status:** open.
- **Preferred hosting direction approved by the owner (2026-12-23); not a closure.** Cloudflare Free for the domain, DNS, SSL, proxy and security; Oracle Cloud Always Free as the preferred staging infrastructure, **conditional on successful provisioning and available free capacity**; infrastructure budget ₹0 a month, excluding the domain purchase; no paid service, upgrade, subscription or billable resource without explicit owner approval. **No account was created, no resource was provisioned, and nothing is deployed.**
- **Still to verify with evidence before OD-41 can close:** whether Oracle Always Free capacity (Ampere A1, arm64) can be provisioned; arm64 compatibility of every image (PostgreSQL, Valkey, EdgeFlow built from source, coturn, Caddy with its rate-limit module, the Node server image); the free limits for bandwidth, storage and the TURN host (port 443 and relay traffic); UDP/TCP ports; backup features (OD-42); data-residency region (OD-26). If an approved component cannot run, the evidence goes to the owner before the direction changes.
- **Staging definition (Phase 9, task 9.1):** [../infra/staging/README.md](../infra/staging/README.md). A local Compose run of it is a test of the definition, not cloud staging.
- **Affects:** [deployment-and-scalability.md](deployment-and-scalability.md), [../database-design.md](../database-design.md), [../valkey-design.md](../valkey-design.md), [../techstack.md](../techstack.md).

#### OD-42 — Backup method, storage location and retention under free-tier hosting
- **Policy decided by the owner (2026-12-22); nothing is deployed.** Daily encrypted PostgreSQL backups, stored outside the primary provider's failure domain, kept 30 days, access limited to designated administrators, a restore test before public launch and periodic tests after; RPO and RTO to be defined once the provider is known; Valkey is not backed up as durable data. Purged data ages out of backups within the 30-day retention (so up to 30 + 30 days after a deletion request). See [../docs/backup-and-restore-policy.md](../docs/backup-and-restore-policy.md). **No backup is configured or tested**; provider, cost and capability review (OD-41) remain.

- **Question:** How is PostgreSQL backed up once the earlier plan (WAL archiving on a self-managed server) no longer applies? Provider backups, scheduled logical dumps, or another method? Where are encrypted backups stored outside the provider's failure domain (any new storage service needs owner approval)? How long are they kept, so that purged personal data leaves them within a known period?
- **Requirements already set:** [system-design/data-lifecycle.md §6.7](data-lifecycle.md#67-backup-and-restoration), including the ARIL high-water-mark restoration after any restore.
- **Added by the G3 corrections (2026-12-11):** where the external, append-only ARIL ledger is kept (needed before the first production identity is created, DBD-62), and whether a snapshot or point-in-time backup that cannot exclude the live data of the `matching` schema is acceptable (DBD-57).
- **Depends on:** OD-27 (RPO and RTO), OD-20 (retention), OD-26 (legal constraints), OD-41 (provider features).
- **Status:** open. Needed before the Phase 9 restore drill and before launch.
- **Affects:** [data-lifecycle.md](data-lifecycle.md), [observability-and-recovery.md](observability-and-recovery.md), [../database-design.md](../database-design.md).
- **ARIL reservation (2026-12-11):** whichever ledger location is chosen must keep the reserved range (`reserved_through = 10`) in every entry, so the restore can check the reservations (DBD-68).

#### OD-43 — Accounts and privileged roles on the reserved ARIL IDs

- **Question:** The owner reserved `ARIL00000001` … `ARIL00000010` (DBD-68) and stated that reserving an ID must not create or activate an account. How is an account created on a reserved ID, and how is a privileged role assigned to it?
  - Who may authorize it, and how is that authorization verified and recorded (audit entry, second approver)?
  - Which credentials and second factor such an account needs, given that email is never verified (AD-25);
  - Whether a reserved identity is a normal user account, a staff account (OD-18), or both, and whether the platform identity (`ARIL00000004`) is ever a login at all;
  - Whether a designation of `ARIL00000005` … `ARIL00000010` may be assigned later, and how.
- **Interim rule:** no account exists on a reserved ID. The database refuses every `identity.users` row numbered 1–10 (Phase 3 trigger), and the reservation register can be changed only by a reviewed migration.
- **Reconfirmed deferred (owner, 2026-12-13):** reserved IDs 1 to 10 are never used for ordinary registrations and no account is provisioned on them in Phase 3.
- **Depends on:** OD-18 (staff identity and MFA), OD-34 (account recovery).
- **Status:** open. Needed before any account is created on a reserved ID. It does **not** block ordinary registration or Phase 3.
- **Affects:** [identity-and-aril-id.md](identity-and-aril-id.md), [admin-dashboard.md](admin-dashboard.md), [../postgresql-schema.md](../postgresql-schema.md).
