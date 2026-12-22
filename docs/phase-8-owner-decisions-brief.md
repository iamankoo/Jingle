# Phase 8 closure: decisions that need the owner

Prepared 2026-12-22 from the exact text of each decision in [open-decisions.md](../system-design/open-decisions.md). **Nothing here is decided.** Each item gives the wording, the options, what each means, a recommendation and what building it would take. Where a legal answer is needed, this is an engineering view, not legal advice.

## OD-09: chat limits and the abuse-prevention buffer

**Already decided:** no evidence snapshot and no permanent chat storage (G3 review, 2026-12-11); undelivered messages are held only through the reconnect grace period (2026-12-18). **Still open, in the owner's words:** the real limits ("maximum message length and the per-user send rate"). Built and configurable: 1000 characters (`CHAT_MAX_CHARS`, 1 to 1000), 10 messages per 10 seconds (`CHAT_MESSAGES_PER_WINDOW`, `CHAT_WINDOW_S`), the number of messages per window can also be changed at runtime by staff within a validated range.

| Option | Meaning |
|---|---|
| A. Confirm the built values as the launch values | No code change. Staff can still tune the send rate. |
| B. Choose other numbers | Change the defaults and the web build setting (`JINGLE_PUBLIC_CHAT_MAX_CHARS` must match); one test list changes. |

**Recommendation: A.** The values are conventional for text chat beside video, are enforced on the server, the send rate can be tuned without a release, and nothing in the closure criteria depends on a different number. This needs the owner's word because the register calls them provisional.

## OD-18: staff identity, MFA, permission split, PII, bootstrap

Built: separate staff accounts, mandatory authenticator-app code, Super Admin and Admin roles, the matrix in [permission-matrix.md](permission-matrix.md), bootstrap in [founder-bootstrap.md](founder-bootstrap.md). **Needed from the owner:** review and sign the matrix, and answer its three questions (Admin access to contact details, deletion and the keyword list; step-up on the keyword list; whether a lower moderator role is wanted). **Recommendation:** accept as built for launch, because it is the least-privilege default, and add a moderator role later if staff grow. Changing any answer is a small code change plus the matrix tests.

## OD-19: account deletion details

Questions: (1) can the e-mail be reused during the 30 days and after the purge; (2) what counts as authentication for restoration; (3) which records are legally required, where, and how long; (4) are the user's own reports and blocks kept, anonymized or deleted.

As built: (1) the e-mail stays taken while the deletion is pending (the credential row exists; by design, not covered by a dedicated test) and is free after the purge (tested: re-registering after a purge gives a new ARIL ID); (2) the current password only, because e-mail reset is off (AD-25, OD-34); (3) nothing is held as "legally required" because no requirement is known (OD-26); (4) blocks are deleted at the purge (provisional); reports about or by a purged person stay on the retired identity until the 1-year schedule of OD-20 removes them.

**Recommendation:** confirm (1) and (2) as built; for (4) keep reports until the OD-20 schedule (safety evidence for repeat offenders, bounded by one year) and delete the person's blocks; for (3) take it with OD-26. Building this needs no code. The one choice with a cost is (4): anonymizing reports instead would need a new migration and is not recommended.

## OD-26: jurisdiction, data residency, compliance

Wording: which jurisdictions apply (worldwide, 18+, possibly special-category data), residency limits, lawful-request handling, and duties to report child sexual abuse material or other illegal content. **This needs a lawyer, not an engineer.** What the platform holds helps: no recordings, no chat storage, reports of a category and 500 characters, aggregate analytics, retention fixed by OD-20. **Recommendation:** (a) do not launch publicly before a legal review; (b) give counsel [data-lifecycle.md](../system-design/data-lifecycle.md) and the retention table; (c) ask them specifically about the reporting duty, lawful-request handling, and whether a 1-year report retention and 2-year audit retention fit. Until then no code is built for it, and nothing here claims compliance.

## OD-42: backups

Wording: how PostgreSQL is backed up under free-tier hosting, where encrypted backups live outside the provider's failure domain (new storage needs owner approval), and how long they are kept so purged data leaves them within a known period. It depends on OD-27 (recovery targets), OD-26 and OD-41 (provider). **Already set by the owner (OD-20):** backups kept 30 days.

| Option | Meaning |
|---|---|
| A. Provider backups of the chosen managed PostgreSQL | Least work; retention and encryption are what the provider offers; may not reach 30 days on a free tier. |
| B. Scheduled encrypted `pg_dump` to storage the owner approves | Full control of the 30 days; needs storage, a key, a job and a restore drill. |
| C. Both | Most resilient, most to run. |

**Recommendation:** decide it together with OD-41 (the hosting choice), because option A depends on it; choose B if the provider cannot give 30 days. The external ARIL ledger must be part of the plan. Built today: nothing. **Nothing here claims a backup exists or expires.** A restore drill (Phase 9) is the evidence that is still missing.

## Third-party age assurance (OD-12, deferred)

Built: the 18+ gate is a self-attestation, stated as such; an under-18 declaration blocks that browser for 24 hours without any identifier; reports about suspected underage users are reviewed first, and a suspension or ban needs a recorded credible finding. **Open:** whether to add real age assurance before launch (document check, face-based estimate, card or mobile-operator check). Each means sending personal or biometric data to an outside provider, has a cost, and is itself regulated. **Recommendation:** make no integration now; at the pre-launch review, take OD-26's answer first (it decides whether assurance is required where you launch), shortlist providers that return only a yes/no result and keep no image, and run the owner's privacy review before any data leaves the platform. The next safe step is that review, not code.

## What these decisions block

None of them blocks the code of Phase 8, which is built and tested. They block formal closure only because the closure rule asks that all mandatory owner decisions are resolved.
