# Jingle Mingle — Development Phases and Implementation Roadmap

> **Status (2026-12-18):** Phases 1 to 3 are complete and verified in CI; Phase 4 was closed by the owner; **Phases 5 to 7 are implemented but not closed** (section 4.1); Phases 8 to 10 have not started. The history below records how the roadmap was made.
> **Last updated:** 2026-12-11. The roadmap was created on 2026-12-10, and gate G2 was updated the same day after `techstack.md` was proposed. On 2026-12-11, `techstack.md` was replaced by a revised proposal, and the owner's email decision (AD-25) was applied to Phases 1, 2, 3, 9 and 10. Later on 2026-12-11, the owner's decision to adopt EdgeFlow from launch (AD-26) added gateway tasks to Phases 1, 5, 9 and 10. No gate was approved at that point.
> **Update (2026-12-11, G2 and G3):** the owner **approved G2** (the technology stack) on 2026-12-11, recorded in [techstack.md](techstack.md). The G3 database design was then produced as five documents ([database-design.md](database-design.md), [postgresql-schema.md](postgresql-schema.md), [valkey-design.md](valkey-design.md), [system-design/data-lifecycle.md](system-design/data-lifecycle.md), [database-decisions.md](database-decisions.md)). The owner then **approved G3** on 2026-12-11, subject to mandatory review corrections that are now incorporated ([database-decisions.md §4.1](database-decisions.md#41-mandatory-g3-review-corrections)). **G0 and G1 are still not approved, so Phase 1 stays Blocked** ([gate-approval-package.md](gate-approval-package.md)).

This file is the single roadmap for building Jingle Mingle. It splits the work into **10 phases** and defines, for each one, its tasks, tests, acceptance criteria, deliverables, checklist and risks. It tracks progress, but it does **not** restate the product or architecture specifications. It links to them.

---

## Contents

1. [Source documents and current planning state](#1-source-documents-and-current-planning-state)
2. [Planning gates before Phase 1](#2-planning-gates-before-phase-1)
3. [Phase execution policy](#3-phase-execution-policy)
4. [Roadmap summary and progress tracking](#4-roadmap-summary-and-progress-tracking)
5. [Documentation maintenance](#5-documentation-maintenance)
6. [Cross-phase rules](#6-cross-phase-rules)
7. [Phases 1–10](#7-phases)
8. [Feature-to-phase coverage matrix](#8-feature-to-phase-coverage-matrix)
9. [Roadmap verification record](#9-roadmap-verification-record)

---

## 1. Source documents and current planning state

### 1.1 Documents inspected

| Document | Exists | State | Role in this roadmap |
|---|---|---|---|
| `PRD.md` | **No** (not required) | — | The owner approved the requirements baseline in [architecture.md](architecture.md) as the official product requirements (gate G1, 2026-12-11). A separate `PRD.md` is not required at this stage. |
| [architecture.md](architecture.md) | Yes | Architecture baseline: decision register AD-01 … AD-26, review findings F-01 … F-25 | Source of truth for architectural decisions |
| [system-design/](system-design/README.md) | Yes (22 files) | Architecture baseline, all components marked *Not implemented* | Source of truth for components, logical operations and events |
| [system-design/open-decisions.md](system-design/open-decisions.md) | Yes | 42 entries (OD-01 … OD-42; OD-39 … OD-42 added 2026-12-11 for G3). OD-31 and OD-35 were decided by the owner's G2 approval; OD-21 is partly decided by AD-25. All others are open. | Determines which tasks are blocked |
| [techstack.md](techstack.md) | Yes (**approved by the owner at G2**, 2026-12-11) | The approval record at its top lists the approved decisions and the body sections they supersede | Gate G2 met |
| G3 database design: [database-design.md](database-design.md), [postgresql-schema.md](postgresql-schema.md), [valkey-design.md](valkey-design.md), [system-design/data-lifecycle.md](system-design/data-lifecycle.md), [database-decisions.md](database-decisions.md) | Yes (2026-12-11) | **Approved by the owner (2026-12-11)**, with the mandatory review corrections incorporated. These five documents replace the single `database.md` planned earlier. | Gate G3 met |
| [edgeflow-integration-assessment.md](edgeflow-integration-assessment.md) | Yes (2026-12-11) | Technical assessment of EdgeFlow, plus the owner's adoption decision | Basis for the EdgeFlow tasks in Phases 1, 5, 9 and 10 |
| [summary.md](summary.md), [memory.md](memory.md) | Yes (created 2026-12-10 at owner request) | Planning log and resume notes | Maintained every session |
| [CHANGELOG.md](CHANGELOG.md) | Yes (created in Phase 1, task 1.9) | Unreleased | Change log |

### 1.2 What is finalized and what is pending

- **Finalized:** the product requirements baseline (sections 3.1–3.13 in [architecture.md](architecture.md)) and the architectural decisions AD-01 … AD-26. AD-26 (2026-12-11, owner decision) makes the Edge Gateway two layers: an entry proxy, and the HTTP API gateway EdgeFlow, one instance from launch, for HTTP API traffic only. AD-25 (2026-12-11, owner decision) means the 3.2 recovery item, "password recovery by a time-limited, single-use reset link", is **not delivered in the initial release**: email is unverified, and email-based reset and recovery are disabled.
- **Pending:** the formal owner approval of the architecture baseline (gate G0), the database design (gate G3; the technology stack was approved at G2 on 2026-12-11), and the open decisions listed per phase below (including OD-34, account recovery, and OD-35 … OD-38 on the entry proxy and EdgeFlow).
- **Implementation progress:** Phase 1 completed and verified in CI (2026-12-11); the code is on `main` of `github.com/iamankoo/Jingle`. Phase 2 completed and verified in CI (2026-12-12). Phase 3 completed and verified (2026-12-13; Actions run `49135138151`).

### 1.3 Naming rules used in this roadmap

- Module, operation and event names (for example *Call Orchestrator*, `SubmitReport`, `match.found`) are the **logical contract names** defined in [system-design/](system-design/README.md). They are not final URL paths, message formats, table names or source-code paths.
- No technology, library, product, endpoint path, database table or source path is named here. They are decided in `techstack.md` and the G3 database documents, and this roadmap is updated to reference them once they are approved. **One exception:** EdgeFlow is named because the owner decided on 2026-12-11 to adopt it from launch (AD-26, [techstack.md](techstack.md) §5A). That decision does not approve the rest of the stack (G2).
- "Data item" refers to the data inventory in [system-design/data-lifecycle.md](system-design/data-lifecycle.md), not to a schema.

---

## 2. Planning gates before Phase 1

These are **not phases**. They are planning approvals that must exist before Phase 1 can start. Phase 1 is **Blocked** until G0–G3 are met.

| Gate | Requirement | Output | Status |
|---|---|---|---|
| G0 | Owner approves the architecture baseline ([architecture.md](architecture.md), [system-design/](system-design/README.md)) | Approval recorded in [architecture.md](architecture.md) | **Approved by the owner (2026-12-11)**, subject to the recorded open decisions |
| G1 | Product requirements approved as the official baseline | The requirements baseline in [architecture.md](architecture.md) (owner decision: no separate `PRD.md` at this stage) | **Approved by the owner (2026-12-11).** Requirement 3.2 states the approved email policy. |
| G2 | Technology stack selected against the criteria in [deployment-and-scalability.md §11.3](system-design/deployment-and-scalability.md) | `techstack.md`, OD-31 closed | **Approved by the owner (2026-12-11).** The approved decisions are recorded at the top of [techstack.md](techstack.md). OD-31 is decided. |
| G3 | Database and ephemeral-state design produced from the data inventory in [data-lifecycle.md](system-design/data-lifecycle.md). It includes the reservation and recovery design (OD-28), compared between Valkey and a PostgreSQL transaction-and-locking approach, and whether Valkey is needed initially. It records the email uniqueness and normalization rule (OD-21). | [database-design.md](database-design.md) and its four companion documents; OD-28 closed | **Approved by the owner (2026-12-11)**, subject to mandatory review corrections, which are incorporated ([database-decisions.md §4.1](database-decisions.md#41-mandatory-g3-review-corrections)). The reservation design is in [database-design.md §8](database-design.md#8-matchmaking-reservation-design); OD-28's design is approved, and OD-28 closes after the Phase 6 concurrency and recovery tests. The email normalization rule is approved with G3 (DBD-35). |
| G4 | Open decisions that block a given phase are resolved before that phase starts (see each phase's section B) | Updates to [open-decisions.md](system-design/open-decisions.md) | Pending, per phase |

---

## 3. Phase execution policy

These rules are mandatory for every execution session.

1. **Work on exactly one phase at a time.**
2. **Do not start a subsequent phase** until the current phase is completed and verified (all acceptance criteria met, verification status *Verified*).
3. **One execution session aims to complete one phase.** If a phase cannot safely be completed in one session, record the unfinished tasks in the phase checklist and in `memory.md`, and resume **that same phase** in the next session.
4. **Never mark incomplete work as completed.** A checkbox is ticked only when its task is implemented, tested and documented.
5. **Run the relevant tests after implementation**: unit, integration, end-to-end, negative, security and performance tests as specified in the phase.
6. **Fix failures before declaring completion.** A phase with failing or skipped required tests is not complete.
7. **Update documentation alongside implementation** (see section 5).
8. **Do not make unapproved architecture, technology-stack or database changes.** If implementation shows that one is needed, stop, document it as a proposed change or a new OD item, and wait for approval.
9. **Do not introduce unnecessary dependencies or services.** Every new dependency must be justified against `techstack.md`.
10. **Never commit or push unless explicitly authorized** for that session.
11. **Git author and committer identity**, when commits are authorized, must be `iamankoo <aniketraj00384@gmail.com>`.
12. **Do not add Claude Code or AI co-author attribution** to commits, pull requests or documentation.

Additional standing rules inherited from the architecture:

- No external AI APIs (camera enhancement and any future content processing run on the device or on owned servers).
- Soft preferences (keywords, gender, language, geography) must never become hard filters. Safety restrictions and blocks must never be relaxed.
- Environment files and secrets are never committed. Any change to environment variables updates the example environment file in the same change.

---

## 4. Roadmap summary and progress tracking

### 4.1 Roadmap summary

| # | Phase | Status | Depends on | Completion | Verification |
|---|---|---|---|---|---|
| 1 | Project Foundation and Infrastructure | **Completed** (2026-12-11) | Gates G0–G3 (all approved) | 100% | Verified (CI) |
| 2 | Frontend Foundation and User Interface | **Completed** (2026-12-12) | 1 | 100% | Verified (CI) |
| 3 | Authentication, Guest Sessions and ARIL Identity | **Completed** (2026-12-13) | 1, 2 | 100% | Verified (CI) |
| 4 | User Profiles, Preferences, Social Graph and Account Lifecycle | **Completed** (2026-12-16; closed by the owner 2026-12-17) | 3 | 100% | Codespace; later passed in CI; merged to `main` 2026-12-20 |
| 5 | Real-Time Infrastructure, Presence and Notifications | **Closed by owner approval** (2026-12-20), with exceptions | 3, 4 | Accepted with open items (closure audit, section 12) | Codespace and CI; partial validation on one Android phone |
| 6 | Matchmaking Engine, Call Reservation and Connection Requests | **Closed by owner approval** (2026-12-20), with exceptions | 4, 5 | Accepted with open items (closure audit, section 12) | Codespace and CI; partial validation on one Android phone |
| 7 | WebRTC Video Calling, Camera Enhancements, Live Chat and Recent Users | **Closed by owner approval** (2026-12-20), with exceptions | 6 | Accepted with open items (closure audit, section 12) | Codespace and CI; partial validation on one Android phone |
| 8 | Safety, Moderation and Administration | Not Started | 4, 5, 6, 7 | 0% | Not Verified |
| 9 | Integration, Data Lifecycle, Security and Comprehensive Testing | Not Started | 1–8 | 0% | Not Verified |
| 10 | Production Deployment and Launch | Not Started | 9 | 0% | Not Verified |

**Phases 1 to 7 were formally closed by the owner on 2026-12-20**, when pull request 1 was merged into `main` (merge commit `4938a66`). For Phases 5 to 7 this is an owner-approved exception to section 4.3, rule 6: unticked tasks and criteria stay unticked, and nothing untested is recorded as verified. Open items: [closure audit](docs/closure-audit-phases-5-7.md), section 12. **Phase 8 was formally closed by the owner on 2026-12-23** (pull request 4 merged as `042faaa`; the closure instruction was "Everything is good we can close phase 8 now and mark it as finished"). Like Phases 5 to 7 this is an owner-approved exception to section 4.3, rule 6: nothing untested is recorded as verified, and the exceptions are listed under Phase 8, section I.

Phase order and dependencies:

```mermaid
flowchart LR
    G["Gates G0 to G3"] --> P1["1 Foundation"]
    P1 --> P2["2 Frontend foundation"]
    P2 --> P3["3 Auth, guests, ARIL"]
    P3 --> P4["4 Profiles, social, lifecycle"]
    P4 --> P5["5 Real-time and presence"]
    P5 --> P6["6 Matchmaking and reservation"]
    P6 --> P7["7 WebRTC, camera, chat, recent"]
    P7 --> P8["8 Safety, moderation, admin"]
    P8 --> P9["9 Integration, security, testing"]
    P9 --> P10["10 Production and launch"]
```

The roadmap is strictly sequential (rule 1). Where a phase also depends on earlier, non-adjacent phases, this is listed in its section B.

### 4.2 Status values

| Field | Allowed values | Meaning |
|---|---|---|
| Status | Not Started | No task of the phase has begun |
| | In Progress | At least one task has begun and the phase is not complete |
| | Blocked | The phase cannot start or continue because of an unmet gate, an unresolved blocking OD item, or an external dependency. The blocker must be named. |
| | Completed | Every task and acceptance criterion is checked **and** verification status is *Verified* |
| Verification | Not Verified | No phase-level verification has been run |
| | Verification In Progress | The phase test plan is being executed |
| | Verified | Every required test passes, and the manual verification steps are recorded as done |
| | Failed | Verification found defects. The phase returns to *In Progress*. |

### 4.3 How progress is updated

1. **When a phase starts:** set Status to *In Progress* and record the start date in the phase header.
2. **Completion percentage** = ticked task checkboxes ÷ total task checkboxes in the phase's completion checklist (section G), rounded down to the nearest 5%. Acceptance-criterion checkboxes do not count toward the percentage. They gate *Completed*.
3. **Tick a task** only after its code, tests and documentation are done and its tests pass (rule 4).
4. **Blockers:** set Status to *Blocked*, name the blocker (OD item, gate, external service) in the phase header, and record it in `memory.md`.
5. **Verification:** set *Verification In Progress* while running section D. Set *Verified* only when all required tests pass. Set *Failed* and return to *In Progress* on any failure.
6. **Completion:** set *Completed* only when 100% of tasks and all acceptance criteria are ticked and verification is *Verified*. Then record the end date, append the phase entry to `summary.md`, and update `CHANGELOG.md`.
7. **Every session end:** update the summary table above, the phase checklist and `memory.md`, even if the phase is not finished.
8. **Evidence:** every *Completed* claim must be supported by repository evidence (test results, commits once authorized, documentation). If evidence is missing, the status reverts.

---

## 5. Documentation maintenance

| Document | Relationship to `Phases.md` | Update rule |
|---|---|---|
| `PRD.md` (to be created, G1) | Defines **what** the product must do. Phases implement it and must not change it. | Product changes are made in the PRD first, with owner approval. Then affected phases are updated. |
| [architecture.md](architecture.md) | Defines **how** the system is structured (AD decisions). Phases reference AD items. | A phase that finds an architecture gap stops and proposes an AD change (rule 8). |
| [techstack.md](techstack.md) (approved at G2, 2026-12-11) | Defines the approved technologies. Phases use only these. | After approval, this roadmap's tasks are updated to reference concrete technologies where needed. |
| [database-design.md](database-design.md) and companions (G3, approved 2026-12-11) | Defines the data design. Phases implement it. | Schema changes need approval and an update to the G3 documents before implementation. |
| [system-design/](system-design/README.md) | Component designs. Each phase links to the documents it implements. | Implementation details learned during a phase are written back to the relevant document, and its *Implementation status* is updated (for example *Partially implemented in Phase 5*). |
| [system-design/open-decisions.md](system-design/open-decisions.md) | Lists unresolved decisions. Phases name their blocking OD items. | When an OD item is resolved, record the decision in [architecture.md](architecture.md) and unblock the affected phase. |
| `summary.md` (created in Phase 1) | Append-only log: one entry per completed phase (what was built, test results, deviations). | Appended at phase completion. |
| `memory.md` (created in Phase 1) | Session-resume notes: current phase, unfinished tasks, blockers, next steps. Never contains secrets. | Updated at the end of every session. |
| `CHANGELOG.md` (created in Phase 1) | Change history by phase or release. | Updated at phase completion and at each release. |

`Phases.md` never duplicates full specifications. Each phase links to the governing documents, and those documents remain authoritative if there is any conflict.

---

## 6. Cross-phase rules

These rules apply to every phase that builds the named components. They exist so that cross-cutting requirements are not lost between phases.

| Rule | Requirement | Source |
|---|---|---|
| X-1 Enforcement consumers | Every module that holds per-user state must, in the phase that builds it, subscribe to `block.created`, `sanction.applied`, `account.deletion_requested` and `session.revoked` (where relevant), apply them idempotently, and include tests for them. | AD-16, AD-17, AD-21 |
| X-2 No ARIL exposure | Every new response or event payload passes allow-listed serialization. Each phase adds tests asserting that no ARIL ID appears in any client-visible output. | AD-04 |
| X-3 Observability | Each phase adds the metrics, structured logs and health signals for its components listed in [observability-and-recovery.md](system-design/observability-and-recovery.md). Chat text, credentials, tokens, SDP and ICE payloads are never logged. | AD-12 |
| X-4 Rate limits | Each new user-facing operation or event gets its rate limit at the correct layer. | [security.md](system-design/security.md) §3.3 |
| X-5 Fail closed | Safety checks (blocks, sanctions, account state, age flag) deny when they cannot be verified. | [security.md](system-design/security.md) |
| X-6 Module boundaries | Code respects the layer rules. Upward communication happens only through events. | AD-01, AD-02 |
| X-7 Responsive and accessible UI | Every new screen works on phones, tablets, laptops and desktops, and meets the accessibility baseline set in Phase 2. | Product requirement 3.6 |
| X-8 Documentation | Each phase updates the *Implementation status* of the system-design documents it touches. | Section 5 |

---

## 7. Phases

Each phase uses the same structure: **A** Overview · **B** Prerequisites · **C** Tasks · **D** Testing · **E** Acceptance criteria · **F** Deliverables · **G** Checklist · **H** Risks and unresolved decisions.

---

## Phase 1 — Project Foundation and Infrastructure

**Status:** Completed · **Started:** 2026-12-11 · **Completed:** 2026-12-11

**Verification:** all required tests passed on a GitHub-hosted runner (CI), not in the owner's Codespace: see section I. The CLI could not reach that Codespace, and the owner's rule allows containers in Codespaces or CI.

### A. Phase overview

- **Purpose:** create the codebase skeleton, development environment, shared infrastructure adapters and engineering guardrails that every later phase builds on.
- **Expected outcome:** a buildable, testable modular-monolith skeleton with three runtime roles, Layer-0 adapters, the transactional outbox, configuration and secrets handling, an observability baseline and continuous integration. It has no product features.
- **In scope:** repository initialization; code organization per `techstack.md`; runtime role skeletons; module-boundary enforcement; adapters for the durable store, the ephemeral store (in the form chosen in G3) and the event bus, with no email adapter (AD-25); the EdgeFlow HTTP API gateway in the local environment (AD-26); the outbox; configuration and environments; the logging, metrics and tracing baseline; health endpoints; CI; local development environment; project documentation files.
- **Out of scope:** any user-facing feature, any business module logic, production infrastructure (Phase 10).

### B. Prerequisites and dependencies

- **Previous phases:** none.
- **Gates (all must be met):** G0, G1, G2 and G3, **all approved by the owner on 2026-12-11.** The owner authorized Phase 1 on 2026-12-11.
- **Architecture:** AD-01, AD-02, AD-03, AD-16, AD-22 ([backend-architecture.md](system-design/backend-architecture.md), [data-lifecycle.md](system-design/data-lifecycle.md)).
- **External services (local or development instances):** PostgreSQL, Valkey and the event bus (outbox plus Valkey Pub/Sub, approved in G3), all as approved in `techstack.md` and the G3 documents. No email delivery is used (AD-25). EdgeFlow: one local container (AD-26), with its registry in a separate database.
- **Blocking decisions:** OD-28 (its reservation design was approved with G3 on 2026-12-11, so it no longer blocks Phase 1; the Phase 6 tests close it). OD-40 (connection pooling and pool sizes) stays open for production; the owner agreed an **interim development setting** on 2026-12-11 (one client-side pool per long-running process, `DATABASE_POOL_MAX` default 5, transaction-pooling compatible), so it does not block Phase 1. OD-31 was decided by the G2 approval (2026-12-11).

### C. Detailed implementation tasks

**1.1 Repository initialization**
- **What:** initialize version control in the project folder, connect the remote `iamankoo/Jingle`, set the git identity (`iamankoo <aniketraj00384@gmail.com>`) for the repository, and add ignore rules for environment files, secrets, build output and local data.
- **Why:** the folder is not yet a repository, and identity and ignore rules must be correct before any commit.
- **Behavior:** environment files and other secrets cannot be staged by accident.
- **Components:** repository.
- **Security:** ignore rules cover every environment-file variant and secret material.
- **Depends on:** gates. No commit or push without authorization (policy rules 10–12).

**1.2 Codebase structure and module boundaries**
- **What:** create the code organization defined in `techstack.md` for the Web Client, the Admin Console, the backend (13 modules in 5 layers) and shared contracts. Add automated enforcement of the layer rule: a module may call lower layers only.
- **Why:** AD-01 and AD-02 require separable modules with no circular dependencies.
- **Behavior:** a build or CI check fails when a module imports a same-layer or higher-layer module, or reads another module's storage.
- **Components:** all backend modules (as empty shells), both frontends.
- **Subtasks:** 1.2.1 module shells with public interfaces only; 1.2.2 dependency-rule check; 1.2.3 a shared contracts area for logical operations and events.
- **Depends on:** 1.1.

**1.3 Runtime role skeletons**
- **What:** runnable entry points for the HTTP API, Realtime Gateway and Background Workers roles, each loading only the module entry points it needs, with graceful shutdown.
- **Why:** AD-01: three independently scalable roles.
- **Behavior:** each role starts, exposes internal health and readiness endpoints, and shuts down cleanly (the Realtime Gateway drains connections).
- **Components:** HTTP API, Realtime Gateway, Background Workers.
- **Depends on:** 1.2.

**1.4 Layer-0 infrastructure adapters**
- **What:** adapters for the durable store (transactions, uniqueness constraints, atomic counters), the ephemeral state store (TTL keys, the atomic conditional multi-key update or the two-phase fallback chosen in G3), and the event bus (publish/subscribe with per-key ordering). No email adapter is built in the initial release (AD-25).
- **Why:** every module depends on them, and AD-03 requires clear tier separation.
- **Behavior:** adapters expose only the capabilities the architecture requires. Connection failures surface as typed errors so callers can fail closed.
- **Components:** Layer 0.
- **Interactions:** schema and migration tooling as defined in the G3 documents ([postgresql-schema.md](postgresql-schema.md)) (structure only: no product tables until the phase that owns them).
- **Security:** credentials come from configuration and secrets only. Connections are encrypted where supported.
- **Depends on:** 1.2, G3.

**1.5 Transactional outbox and event dispatch**
- **What:** a generic outbox: write an event in the same durable transaction as a domain change, a dispatcher in Background Workers that publishes and marks events, and consumer support for idempotency (processed-event tracking).
- **Why:** AD-16 keeps the durable and ephemeral stores consistent and guarantees enforcement events.
- **Behavior:** at-least-once delivery, ordered per aggregate key, with redelivery after a dispatcher crash.
- **Components:** Background Workers, Event Bus adapter.
- **Depends on:** 1.4.

**1.6 Configuration, environments and secrets**
- **What:** layered configuration (defaults, per environment, secrets) with startup validation; development, staging and production profiles; a secrets source as defined in `techstack.md`; an example environment file kept in sync.
- **Why:** environment separation and the AD-22 production guard.
- **Behavior:** the development-only online-count placeholder (100) can be enabled only in development. A production profile with the flag set **refuses to start**.
- **Security:** no secret in source control or client bundles.
- **Depends on:** 1.3.

**1.7 Observability baseline**
- **What:** structured logging with correlation IDs, metrics, tracing hooks, and a redaction layer that blocks chat text, passwords, tokens, reset links, SDP and ICE payloads.
- **Why:** X-3, and the observability architecture.
- **Behavior:** every request or event carries a correlation ID across roles. Sensitive fields are redacted by default.
- **Depends on:** 1.3.

**1.8 Continuous integration and quality gates**
- **What:** CI running build, lint, type or static checks (per stack), unit tests, the dependency-rule check, a secret scan and a dependency vulnerability scan.
- **Why:** policy rules 5, 6 and 9.
- **Behavior:** a failing check blocks merge. CI never needs production secrets.
- **Depends on:** 1.2–1.7.

**1.9 Project documentation files**
- **What:** create `CHANGELOG.md` (`summary.md` and `memory.md` already exist and are kept up to date), a developer README for local setup, and a contribution guide restating the execution policy.
- **Why:** section 5 maintenance rules.
- **Depends on:** 1.1.

**1.10 Local development environment**
- **What:** one-command local startup of the roles and their development dependencies, with seed-free empty data and a test-data reset command.
- **Why:** reproducible development and testing for all later phases.
- **Depends on:** 1.3–1.6.

**1.11 EdgeFlow HTTP API gateway integration (local)**
- **What:**
  - **Deployment:** one EdgeFlow container in the local environment, in front of the HTTP API role. The EdgeFlow image is pinned by digest. EdgeFlow's own test suite runs once against the pinned version.
  - **Registry database and credentials:** a separate EdgeFlow database and a least-privilege user on the PostgreSQL server. The registry admin token and the database password are provided through the secrets and configuration mechanism of 1.6. The example environment file gains their **names** only.
  - **Configuration:** a version-controlled EdgeFlow configuration without secrets, as specified in [techstack.md](techstack.md) §5A:
    - `round_robin`;
    - `proxy.connection_counting: never`;
    - reliability on, with default retryable methods;
    - circuit breaker on;
    - response cache **off**;
    - per-IP rate limiting **off**;
    - Redis **off**;
    - metrics on, internal only;
    - `admin.token_env` set.
  - **Health-check configuration:** `type: http` against a uniform readiness path answered by the HTTP API role.
  - **Service registration and deregistration:** a deploy-tooling script that registers, drains (`draining`) and deregisters HTTP API instances with the admin token, and removes stale entries.
  - **API request routing:** HTTP API requests reach the API through EdgeFlow's `/proxy/{service}/...` route. Until the entry proxy is chosen (OD-35), local requests reach EdgeFlow directly on loopback.
  - **HTTP API adaptations:**
    - routes served without the gateway prefix;
    - security decisions never based on `Host` or `X-Forwarded-Proto`;
    - the client address read from a fixed `X-Forwarded-For` position;
    - `X-Request-Id` logged.
  - **Not routed:** Background Workers are not registered. The Realtime Gateway is not routed through EdgeFlow.
- **Why:** AD-26. Owner decision to run EdgeFlow from launch, even with one API instance.
- **Behavior:**
  - API calls succeed through EdgeFlow.
  - An unhealthy or `draining` instance receives no traffic.
  - A missing or wrong admin token is refused (`401`).
  - EdgeFlow publishes no port beyond loopback.
- **Security:**
  - The admin token and registry password never appear in source control, logs or example values.
  - The EdgeFlow paths `/services`, `/metrics`, `/health` and `/echo` are never exposed publicly. This is enforced at the entry proxy once it exists (Phase 9 and Phase 10).
- **Depends on:** 1.3, 1.6, 1.10, G2 (EdgeFlow configuration in `techstack.md` §5A), G3 (the application database design; the EdgeFlow registry stays in its own database).

### D. Testing and verification

- **Unit:** configuration validation (including the production placeholder guard); redaction layer; outbox writer.
- **Integration:** outbox commit and publish against the real development stores; atomic multi-key conditional update (or two-phase fallback) under concurrent contention; TTL expiry; per-key ordering on the bus.
- **Negative and edge cases:** dispatcher crash mid-batch, which redelivers without loss; a store connection failure, which produces typed errors; an invalid configuration, which refuses to start.
- **Security:** secret scan passes; an environment file cannot be committed (ignore-rule test); the redaction test proves sensitive fields never reach logs.
- **Architecture:** the dependency-rule check rejects a deliberately illegal import.
- **EdgeFlow (1.11):**
  - a request through EdgeFlow reaches the HTTP API with `X-Request-Id` preserved;
  - a stopped API instance becomes unroutable after the failure threshold, and returns after recovery;
  - a `draining` instance gets no new requests;
  - registry calls without the token are refused;
  - the HTTP API ignores a forged `X-Forwarded-Proto` and `Host` for security decisions;
  - no per-request registry writes occur (connection counting off).
- **Performance:** baseline throughput of an atomic conditional update on the ephemeral store (recorded for later capacity planning).
- **Manual:** start all three roles locally; check health endpoints; run CI on a clean checkout.

### E. Acceptance criteria

- All three roles build, start, report healthy and shut down gracefully.
- The dependency-rule check is active in CI and fails on a layer violation.
- The outbox delivers every committed event at least once, in per-key order, in integration tests.
- The ephemeral-store atomic primitive chosen in G3 passes a concurrency test with zero double updates.
- The production profile refuses the placeholder flag.
- No secret or environment file is tracked. The secret scan passes.
- `summary.md`, `memory.md`, `CHANGELOG.md` and the developer README exist.
- HTTP API traffic flows through one EdgeFlow instance locally, with the mandatory settings of [techstack.md](techstack.md) §5A, and registration, draining and deregistration work through the tooling.

### F. Deliverables

Repository skeleton; runtime role skeletons; Layer-0 adapters; outbox and dispatcher; configuration system and example environment file; observability baseline; CI pipeline; local development setup; EdgeFlow local integration (configuration, registry database and user, registration tooling, API adaptations); project documentation files; tests listed in D.

### G. Completion checklist

- [x] 1.1 Repository initialized with identity and ignore rules (no commit or push: not authorized)
- [x] 1.2 Codebase structure and module-boundary enforcement
- [x] 1.3 Runtime role skeletons
- [x] 1.4 Layer-0 adapters
- [x] 1.5 Transactional outbox and dispatcher
- [x] 1.6 Configuration, environments, secrets, placeholder guard
- [x] 1.7 Observability baseline with redaction
- [x] 1.8 CI quality gates
- [x] 1.9 Project documentation files
- [x] 1.10 Local development environment
- [x] 1.11 EdgeFlow HTTP API gateway integration (local)
- [x] AC: roles healthy and graceful
- [x] AC: dependency rule enforced
- [x] AC: outbox delivery verified
- [x] AC: atomic primitive concurrency-safe
- [x] AC: production placeholder guard verified
- [x] AC: no secrets tracked
- [x] AC: documentation files present
- [x] AC: HTTP API routed through EdgeFlow with mandatory settings

### H. Risks and unresolved decisions

- **Blocking:** none. Gates G0–G3 are approved (2026-12-11). OD-40 is handled by the interim development setting and stays open for production. (OD-31 was decided at G2.)
- **Open, non-blocking for Phase 1:** OD-38 (EdgeFlow maintenance responsibility), OD-41 (hosting providers; local development does not depend on them). OD-35 was decided at G2: the entry proxy is Caddy.
- **Risk:** EdgeFlow is a separate C++ project with no assigned maintainer (OD-38). Mitigation: pin by digest, run its tests, scan the image.
- **Risk:** the chosen ephemeral store lacks multi-key atomicity. Mitigation: the two-phase ordered-lock protocol in [matchmaking.md](system-design/matchmaking.md), decided in G3.
- **Risk:** over-building infrastructure. Mitigation: build only the capabilities required by the architecture (policy rule 9).

### I. Implementation record (2026-12-11)

**Reconciliation with the G3 corrections** (announced in the G3 approval note): task 1.4 includes the `identity.aril_counter` sequence (start and minimum 11), the `identity.aril_reserved_ids` register of the owner's reserved IDs `ARIL00000001` … `ARIL00000010` (DBD-68, 2026-12-11), the `identity.aril_allocation_ceiling` table (created at the reserved floor, 10), the hash-chained development file ledger and the ceiling-extension worker (ledger first, then compare-and-set; DBD-62). The triggers `trg_users_within_ceiling` and `trg_users_reserved_ids` are created with `identity.users` in Phase 3. Task 1.5 implements the DBD-59 and DBD-60 rules (event-type catalogue, forbidden fields, leases, per-aggregate head-of-line ordering, backoff, dead events, `consumed_events` in the same transaction). No task was added or removed.

**Implementation decisions taken inside Phase 1 scope:**

| Decision | Choice | Basis |
|---|---|---|
| SQL access (techstack.md §6.2, "chosen in Phase 1") | Explicit parameterized SQL with node-postgres; no ORM or query builder | Keeps transactions and row locks visible; one fewer dependency |
| Migration tooling | In-house forward-only runner; files immutable once applied (checksum); history in a tooling schema `jingle_migrations` | G3 placed migration tooling out of its scope. The history table is tooling metadata outside the seven approved schemas and the 28-table design. **Flagged for owner awareness.** |
| Event payload fields | Not defined in Phase 1. The writer refuses any type without an allow-list | No document fixes the fields. Each owning phase adds its types' allow-lists. |
| Database roles | Group roles `jingle_application`, `jingle_retention`, `jingle_readonly` (migration 0001); logins `jingle_owner` and `jingle_app` and the EdgeFlow user created by environment provisioning | DBD-45 |
| Valkey client | `iovalkey` (the Valkey project's client) | Valkey approved at G2 |
| Metrics client | `@prometheus-io/client` (`prom-client` is deprecated in favour of it) | techstack.md §11.2 |
| TypeScript | 6.0 (typescript-eslint does not yet support 7.x) | Tooling compatibility |
| Ops endpoints | `/livez`, `/readyz`, `/metrics` on an internal port per role. The HTTP API also answers `/readyz` on its main port for EdgeFlow | `/metrics` must never be reachable through `/proxy/api/...` |
| Realtime Gateway | Development and test only: accepts connections from configured origins, processes no message, and drains with close code 1012. All other profiles refuse upgrades (503) until handshake authentication exists (Phases 3 and 5) | No unauthenticated socket outside development |
| Development environment | Containers, PostgreSQL, Valkey and EdgeFlow run only in GitHub Codespaces or CI | Owner instruction, 2026-12-11 |

**Verification (completed 2026-12-11, GitHub Actions run 48839252227 on commit `597d914`; all three jobs green):**

- **Quality job:** format check, lint (0 warnings), type checks in four packages, the module-boundary check, 172 unit tests, build of all four packages, `npm audit` (0 vulnerabilities).
- **Secret scan:** gitleaks 8.30.1 over the git history and the working tree: no findings.
- **Integration job (real PostgreSQL 17.6, Valkey 8.1 and EdgeFlow 169b4c8): 6 files, 52 tests, all passed.**
  - **Durable store and migrations (12):** commits and rollbacks; typed errors with constraint names; `SET LOCAL` timeouts; atomic sequence allocation under concurrency; migrations apply once and refuse a changed checksum; designed constraint and index names; the sequence from 11 and the ceiling at 10; the application role cannot run DDL, delete the ceiling or read the migration history.
  - **Outbox (7):** commit and rollback with the domain change; delivery and wake-up hint; at-least-once delivery in per-aggregate order with three concurrent dispatchers; redelivery after a dispatcher crash mid-batch; retry with backoff, dead events and head-of-line blocking of only the failing aggregate; exactly-once PostgreSQL effects under a race; nothing durable on the bus.
  - **Ephemeral store (9):** TTL expiry; `SET NX` creates once; the multi-key conditional update applies all writes or none and has zero double updates under concurrent contention; per-key bus messages arrive in publish order; channels outside the allow-list are refused; the store epoch is created once and stable; the application user cannot run administrative commands or touch keys outside its groups; the throughput baseline.
  - **ARIL ceiling and reserved IDs (9):** ledger written before the database; concurrent extenders; recovery after a crash between ledger and database; reserved register intact; the first ordinary value is 11 and the sequence cannot go below it; the register cannot be changed, even by the schema owner.
  - **EdgeFlow (9):** a request through EdgeFlow reaches the API with `X-Request-Id`; a stopped instance becomes unroutable and returns after recovery; a draining instance gets no new requests; registry calls without the token are refused; a forged `X-Forwarded-Proto` or `Host` is ignored; the client address comes from the fixed `X-Forwarded-For` position and ignores a forged chain; round robin over two healthy instances; no per-request registry writes; the Realtime Gateway and Workers are never routed.
  - **Runtime roles (6):** all three become ready (`/livez` and `/readyz` 200 with both stores up); the API serves `/readyz` for EdgeFlow and echoes the request ID; metrics only on the internal port; Workers extend the ARIL ceiling; the Gateway closes a message with 1003 and drains with 1012; **every role exits 0 on SIGTERM within the grace period**; no secret or error in the logs.
- **EdgeFlow's own suite**, run during the image build: 828 tests, 100% passed, 0 failed (PostgreSQL- and Redis-dependent tests skip in that build, as EdgeFlow documents).
- **`npm run dev:reset`** and **`npm run dev`** executed in CI. `npm run dev` started the stack, applied migrations, started the roles, registered the API with EdgeFlow, served `GET /proxy/api/v1/meta` through EdgeFlow, and stopped cleanly on SIGTERM.
- **Performance baseline (recorded for Phase 9 capacity planning; a CI-runner measurement, not a capacity claim):** the ephemeral-store conditional update (one key, Lua script) ran at 8,412 operations per second sequentially (2,000 operations) and 28,761 per second with 8 parallel clients.
- **Typed store-connection failures** are covered by unit tests against closed ports (PostgreSQL and Valkey) that ran in the quality job.
- **Earlier local checks:** a no-store smoke test of the three roles; a deliberately illegal import fails the boundary check with exit code 1.

**Defects found and fixed by the integration run (all in Phase 1 code):**

| Defect | Fix |
|---|---|
| Local secrets were mode 0600, so the PostgreSQL and Valkey containers could not read the bind-mounted files | Files 0644 inside a 0700 directory |
| `transaction()` rewrapped the caller's own errors (a handler's `TypeError`, a `MigrationError`) as `StoreQueryError`, which hid the error class in the outbox's `last_error` | Errors thrown by the caller keep their class; database errors are still mapped |
| The reserved-ID check sorted `user_id` as text (`10` before `2`) and falsely reported a problem | Sort by the numeric column |
| Two tests still expected the sequence from 1 and the ceiling at 0 | Updated to DBD-68 (11 and 10) |

**Limits of this verification (reported, not hidden):**

- It ran on a GitHub-hosted runner, not in the owner's Codespace, which the CLI could not reach. The container stack is the same.
- The EdgeFlow image is built from the pinned commit and has no registry digest (its image ID changes with each build). The base image is `ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391`.
- Production hosting, the production ledger location (OD-42) and production pooling (OD-40) are open by design; Phase 1 uses development settings only.

---

## Phase 2 — Frontend Foundation and User Interface

**Status:** Completed and verified in CI · **Started:** 2026-12-11 · **Completed:** 2026-12-12

**Authorization:** the owner authorized Phase 2 on 2026-12-11. Commits and pushes of Phase 2 work need separate explicit permission, so CI cannot verify Phase 2 until the owner allows a push.

### A. Phase overview

- **Purpose:** build the Web Client and Admin Console shells, the visual design system and every user-facing screen, using **mock data only**, so later phases connect real behaviour to finished UI.
- **Expected outcome:** all screens exist, are responsive across phones, tablets, laptops and desktops, meet the accessibility baseline, and have no backend logic.
- **In scope:** app shells, routing, design system (white background, purple/pink branding), the age-gate screen, homepage, About page, Find People form, call-screen layouts with mock video, chat panel UI, account and settings screens, the Admin Console shell, client service interfaces with mock implementations.
- **Out of scope:** real authentication (Phase 3), the real-time connection (Phase 5), media capture and WebRTC (Phase 7), admin functionality (Phase 8).

### B. Prerequisites and dependencies

- **Previous phases:** 1.
- **Architecture:** [frontend-architecture.md](system-design/frontend-architecture.md), [video-call.md](system-design/video-call.md) §6.2, AD-13, AD-15, AD-20.
- **Decisions:** OD-25 (continent and country reference data) blocks the geography selector data (the UI structure can be built with a clearly marked placeholder dataset). OD-22 (peer info shown) affects the call-screen header. OD-07 affects the Next and End Call UX states. OD-33 affects the permission screens.

### C. Detailed implementation tasks

**2.1 App shell, routing and design system**
- **What:** Web Client shell with client-side routing that never reloads the document; a design system (tokens, typography, components) with a white background and purple/pink branding; a responsive breakpoint system; an accessibility baseline (keyboard navigation, focus management, contrast, labels).
- **Why:** AD-15 requires in-memory state to survive navigation. X-7.
- **Behavior:** navigating between screens preserves in-memory stores. Routes never contain ARIL IDs or call IDs.
- **Security:** a strict content security policy is prepared. All user text is rendered as text.

**2.2 Age gate screen and guard**
- **What:** the age-gate screen (18+ confirmation, under-18 denial message) and a guard that hides all platform content until the session is confirmed. Uses a mocked `GetSession` and `ConfirmAge` in this phase.
- **Why:** product requirement 3.1. AD-19 (the server-side enforcement comes in Phase 3).
- **Behavior:** the wording presents the gate as **self-declaration**, never as verification. Declaring under 18 shows the denial message and no platform content.

**2.3 Homepage and About page**
- **What:** headline "Connect with World...", the live online-counter component (bound to a mock source showing the development placeholder 100), the Find People and About Jingle Mingle cards, and the About page.
- **Why:** product requirement 3.1.
- **Behavior:** the counter component accepts updates from a source interface, which is replaced by `presence.count` in Phase 5.

**2.4 Username prompt and Find People preferences**
- **What:** the username prompt shown on the first Find People click without a username; the preferences form with multiple custom keywords, gender preference (Female, Male, Any), multiple languages, and geography (All, or 1–3 continents, with all countries of a selected continent pre-selected and individually deselectable).
- **Why:** product requirements 3.2 and 3.4.
- **Behavior:** a continent limit of 3 is enforced in the UI (and later on the server). The form shows soft preferences as preferences, never as guarantees.
- **Decisions:** OD-25 (dataset), OD-32 (keyword limits; UI limits are configurable), OD-04 and OD-05 (whether own attributes are collected here).

**2.5 Call screen layouts with mock media**
- **What:** the Layout Manager and call screen: during matching, 50/50 side by side (desktop: left camera, right finding-match) and stacked (mobile: top camera, bottom finding-match); after a match, remote full-screen with local picture-in-picture in the bottom-right; user-switchable 50/50, picture-in-picture and expanded selected video; the control bar (camera, mic, switch camera, fullscreen, Next, End Call, chat toggle, filters, network status) in mock states.
- **Why:** product requirements 3.5 and 3.6. AD-13.
- **Behavior:** layout switching only re-arranges view elements bound to existing streams. Tested with mock streams to prove no stream is recreated.

**2.6 Chat panel UI**
- **What:** message list with timestamps, `sending`/`sent`/`failed` states, emoji input, copy message, auto-scroll (with "new messages" handling when scrolled up), a typing indicator, and report and block entry points.
- **Why:** product requirement 3.8.
- **Behavior:** text-only rendering; no attachments UI.

**2.7 Account, social and settings screens**
- **What:** Register and Login forms (with email-format and confirm-password validation as a UX mirror), and a "Forgot password" notice saying that password recovery is not available in the initial release, with no reset form (AD-25); Saved users, Blocked users, Connection requests and Recent users lists; Settings (visibility Online/Invisible, notifications, enhancement controls, account deletion and restoration flow). All with mock data.
- **Why:** product requirements 3.2, 3.9, 3.10, 3.12.
- **Behavior:** registered-only screens are hidden for guests (the server enforces later).

**2.8 Client service interfaces with mocks**
- **What:** interfaces and mock implementations for the HTTP client, Realtime Connection Manager, Call Controller, Peer Connection Manager, Media Pipeline, Chat Service, Recent Users Store (memory only) and Notification Service, as named in [frontend-architecture.md](system-design/frontend-architecture.md).
- **Why:** later phases replace mocks without changing the UI.
- **Security:** the Recent Users Store and chat transcript use memory only, never persistent browser storage.

**2.9 Admin Console shell**
- **What:** a separate build and origin for the Admin Console, with navigation for the 11 administration modules and empty states.
- **Why:** AD-20.
- **Behavior:** it shares no session or storage with the Web Client.

### D. Testing and verification

- **Unit:** form validation (email format, password confirmation, continent limit, keyword input); Layout Manager state transitions; chat panel state rendering.
- **Integration (component level):** layout switching keeps the same mock stream objects bound (no recreation); in-memory stores survive route changes.
- **End-to-end (mocked backend):** age gate, then homepage, Find People, username prompt, preferences, matching layout and call layout; under-18 denial path.
- **Negative and edge cases:** under-18 declaration; selecting a 4th continent; deselecting every country of a continent; extremely long usernames and keywords; right-to-left and emoji text in chat.
- **Security:** user text containing markup renders inertly; no persistent storage writes of Recent Users or chat (verified by inspecting storage after use).
- **Accessibility:** automated accessibility checks plus a keyboard-only walkthrough.
- **Responsive:** visual checks at phone, tablet (portrait and landscape), laptop and desktop sizes.
- **Manual:** design review against the branding requirement; confirm the age-gate wording says self-declaration.

### E. Acceptance criteria

- Every screen in [frontend-architecture.md §3.1](system-design/frontend-architecture.md) exists and renders at all four device classes.
- Matching and call layouts match product requirement 3.6 exactly, and layout switching never recreates media streams in tests.
- The age gate blocks all platform content and uses self-declaration wording.
- No sensitive state is written to persistent browser storage.
- The accessibility checks pass the agreed baseline.
- The Admin Console is a separate build with no shared session.

### F. Deliverables

Web Client shell and screens; design system; Layout Manager; chat panel; account, social and settings screens; client service interfaces with mocks; Admin Console shell; UI tests; screenshots at each breakpoint in the phase entry in `summary.md`.

### G. Completion checklist

Ticked on 2026-12-20 from the section I evidence; the boxes had been left empty.

- [x] 2.1 App shell, routing, design system, accessibility baseline
- [x] 2.2 Age gate screen and guard
- [x] 2.3 Homepage and About page
- [x] 2.4 Username prompt and Find People preferences
- [x] 2.5 Call screen layouts and controls (mock)
- [x] 2.6 Chat panel UI
- [x] 2.7 Account, social and settings screens
- [x] 2.8 Client service interfaces with mocks
- [x] 2.9 Admin Console shell
- [x] AC: all screens responsive at four device classes
- [x] AC: layouts match requirement 3.6 without stream recreation
- [x] AC: age gate wording and blocking verified
- [x] AC: no sensitive persistent browser storage
- [x] AC: accessibility baseline met
- [x] AC: Admin Console isolated

### H. Risks and unresolved decisions

- **Decisions:** OD-25 (geography data), OD-22 (peer info), OD-07 (Next UX), OD-33 (permission requirements), OD-04 and OD-05 (attribute collection UI), OD-32 (keyword limits).
- **Risk:** UI built before behaviour is finalized may need rework. Mitigation: keep the affected UI behind the service interfaces, and mark placeholder datasets clearly.

### I. Implementation record (2026-12-12)

All nine tasks (2.1 to 2.9) are implemented, in order, with mock data only. Evidence comes from commands run locally on Windows (Node 24.14) and from GitHub Actions run 48854295325 on commit `ac7d7da` (all four jobs green: quality, secret scan, UI tests, integration). The first CI run (`79236da`) failed in the UI job on three timing races in the tests themselves (measuring a tile and a button before its layout or fade finished); `ac7d7da` made the tests wait, and the application code was unchanged.

| Task | Result | Evidence |
|---|---|---|
| 2.1 App shell, routing, design system | Done | `@jingle/design-tokens`, Tailwind 4, Radix, React Router (no reloads), skip link, focus moved to the page on navigation, strict CSP `<meta>` (checked in the production build), text-only rendering (`dangerouslySetInnerHTML` banned by lint) |
| 2.2 Age gate and guard | Done | Self-declaration wording; under-18 shows a denial and no platform content; mocked `GetSession` and `ConfirmAge` |
| 2.3 Homepage and About | Done | "Connect with World..."; `OnlineCounter` takes an `OnlineCountSource`; the placeholder 100 is shown only outside production, and a production build shows "Online count unavailable" (tested in unit and in Playwright against the production build) |
| 2.4 Username prompt and preferences | Done | Keywords, gender, languages, geography with the 3-continent limit and per-country deselection; OD-25 dataset and the limits are marked placeholder or provisional |
| 2.5 Call layouts | Done | `layoutManager` reducer; both `<video>` elements stay mounted for the whole call; control bar complete; Playwright proves the same DOM nodes and unit tests prove the same stream objects after every switch |
| 2.6 Chat panel | Done | Timestamps, sending/sent/failed with retry, emoji, copy, auto-scroll and "new messages", typing indicator, report and block entry points (clearly prototype), no attachments, `dir="auto"` |
| 2.7 Account, social, settings | Done | Register/Login validation mirror; forgot-password notice with no reset form (AD-25); lists with loading, empty, error and denied states; settings and deletion/restoration by current password; guests see a permission-denied state |
| 2.8 Service interfaces and mocks | Done | Eight interfaces plus `MockControls`; memory-only state, no `persist`; storage inspection finds nothing written |
| 2.9 Admin Console shell | Done | Separate Vite build on port 5174 with 11 modules and empty states; test proves no import from the Web Client |

**Test evidence:**
- `npm run format:check`, `npm run lint` (0 warnings), `npm run typecheck`, `npm run check:boundaries`, `npm run build` (both apps) and `npm run audit:deps` (0 vulnerabilities): all pass.
- `npm run test:unit`: 238 tests in 17 files pass (66 are the new web and admin tests, including axe checks in jsdom).
- `npm run test:e2e` (Playwright, Chromium, production builds): 23 tests pass, covering the journey, the under-18 path, the production counter rule, storage inspection, the CSP-violation check, a keyboard-only walkthrough, axe (including colour contrast) on every main screen, and six viewports: phone 390x844, phone landscape 844x390, tablet portrait 820x1180, tablet landscape 1180x820, laptop 1366x768, desktop 1920x1080, each with an overflow check and layout geometry assertions (side by side from 1024px wide, stacked below).
- Screenshots: [docs/screenshots/phase-2/](docs/screenshots/phase-2/) (44 images).

**Defects found by the tests and fixed:** the call screen had no `h1`; `role="log"` on a list and `role="status"` on a heading failed axe; a duplicate landmark in the notification region; the Radix modal injects one `<style>` element that the CSP blocked (now allowed by its content hash, not by `unsafe-inline`); on phones the stacked chat squeezed the video to nothing (chat is now an overlay below 1024px); the picture-in-picture tile blended into the background.

**Outstanding items and remaining decisions:**
- The approved logo file is not in the repository. The owner pasted artwork into the conversation (the "JM" chat-bubble-and-camera mark), and `LogoMark` redraws it as a vector. Replace the body of `apps/web/src/components/Logo.tsx` if the original file is added. The wordmark colours approximate the artwork. The owner should review the branding.
- CI: the `ui-tests` job in `.github/workflows/ci.yml` passed. The CSP style hash depends on the Radix dependency and is guarded by a test.
- `eslint-plugin-jsx-a11y` is not installed (it supports ESLint 9 at most; the repo uses 10). Accessibility is covered by axe-core.
- Open and provisional: OD-03, OD-09 and OD-32 limits; OD-25 country data; OD-12 age-gate wording; OD-21 password rules (only non-empty and match are mirrored); OD-07 Next/End Call UX; OD-22 (peer name only); OD-33 (camera and microphone both required); OD-23 enhancement defaults. OD-01, OD-40, OD-42 and OD-43 are unaffected.
- The mock-scenario panel shows in development, and in a production build only when `JINGLE_PUBLIC_MOCK_PANEL=true` (used by the UI tests).
- Phase 3 has not been started.

---

## Phase 3 — Authentication, Guest Sessions and ARIL Identity

**Status:** Complete and verified (Codespaces and GitHub Actions, 2026-12-13); production settings and launch dependencies remain provisional, see the record and section H · **Started:** 2026-12-13 · **Completed:** 2026-12-13

> **Implementation and verification record (2026-12-13; implemented in commit `beb8184`; Codespace `jingle-phase3b`, 4 cores).
>
> **GitHub Actions:** run `49135138151` on commit `beb8184` passed all four jobs: secret scan (gitleaks); format, lint, types, boundaries, unit tests, build and dependency audit; UI tests (Playwright, axe, responsive); integration tests (PostgreSQL, Valkey, EdgeFlow), including the real-backend browser step and the one-command start step.**
>
> **Built:** migrations 0004 to 0006; the identity-access module (ARIL encoding that refuses past `ARIL99999999`, Argon2id, session store, throttle, guests, registration with guest promotion through a `RegistrationHook`, login, logout, sweeps); HTTP routes `GET /v1/session`, `POST /v1/session/age|guest`, `POST /v1/account/register|login|logout`; worker sweeps and ARIL metrics; web `HttpApiClient` (`JINGLE_PUBLIC_API_MODE=real`, Vite proxy `/v1` to EdgeFlow `/proxy/api`); client validation mirrors the server.
>
> **Evidence (actual results):** clean-database migrations 1 to 6 applied; `npm run ci` (format, lint, typecheck, boundaries, 323 unit tests, build) passed; `npm audit` 0 vulnerabilities; PostgreSQL and Valkey integration project 113 of 113 passed (8 files, including 57 identity tests and the benchmark); Phase 2 Playwright 23 of 23 passed; real-backend Playwright 7 of 7 passed (browser, EdgeFlow, HTTP API, PostgreSQL, Valkey); `dev:reset` and the one-command `npm run dev` start and clean stop through EdgeFlow passed.
>
> **Benchmarks (Codespace, 4 cores; indicative only):** Argon2id m=19456 KiB, t=2, p=1: hash p50 20 ms (p95 31 ms), verify p50 20 ms (p95 32 ms), about 125 verifications per second at concurrency 4. ARIL allocation (nextval, insert, triggers) with 20 writers: about 1,480 identities per second, p50 12 ms, p95 21 ms, p99 32 ms. Results are written to `.data/perf-baseline-identity.json`. The Argon2 profile and all session and throttle values stay PROVISIONAL until measured on production hardware.
>
> **Defects found by running it for real, and fixed:** `.devcontainer/devcontainer.json` pinned a non-existent image tag (`javascript-node:1-24-bookworm`), so a Codespace fell back to a bare Alpine recovery container; it now uses `5-24-bookworm`, and the `sshd` feature was added so `gh codespace ssh` and `gh codespace cp` work. Integration test fixes: parameter typing, cache-versus-database expiry, per-run source addresses.
>
> **Remaining gaps (honest):** no load test beyond the numbers above; no production-hardware benchmark; the Prometheus metrics added in task 3.9 (`arilRemaining`, `arilAllocations`, `authOperations`) are defined and updated by the code but no test asserts their values; the rule "a username must contain at least one letter or number" is **owner-confirmed (2026-12-13, DBD-73)** and covered by unit tests (`username.test.ts`, web `validation.test.ts`: `___` and `...` rejected) and by the integration suite (`...` rejected on guest creation); trigger `trg_users_transitions` (see postgresql-schema.md §2.2: forbids changing `user_id`/`aril_id`, `registered` to `guest`, and any status change of an `expired` or `purged` row; permits guest promotion and ordinary status changes) is exercised only through the legal transitions of the integration suite (promotion, retirement), and **direct integration tests of its forbidden transitions are still outstanding**.
>
> **For the owner (decisions and risks):** the username letter-or-number rule is owner-confirmed (DBD-73); trigger `trg_users_transitions` (added, documented in postgresql-schema.md §2.2; owner confirmation of the trigger still requested; its forbidden-transition tests are outstanding); default visibility `invisible` is provisional (OD-14); new secret `KEYED_HASH_SECRET`; `GetSession` reads the username from PostgreSQL; per-account backoff lets an attacker delay a victim's logins (the accepted price of no hard lockout); **ARIL ceiling headroom is 1,000 per block and the worker checks every 5 s, so a burst of more than about 500 new identities within 5 s is refused with 503 until the ceiling is extended: tune block size and check interval before launch**; startup race: EdgeFlow can exit if PostgreSQL restarts during first initialisation (rerun `npm run dev:deps`).
>
### A. Phase overview

- **Purpose:** implement the Identity & Access module: the server-enforced age gate, anonymous, guest and registered sessions, registration, login, logout, the email policy of AD-25 (password reset disabled), the ARIL allocator and the opaque reference service.
- **Expected outcome:** users can pass the age gate, become guests with a username, register (carrying the guest username over) with a unique, unverified email, and log in and out. Password reset is deliberately unavailable (AD-25). Every identity has a unique, never-reused internal ARIL ID that is never exposed.
- **In scope:** everything in [authentication.md](system-design/authentication.md) and [identity-and-aril-id.md](system-design/identity-and-aril-id.md).
- **Out of scope:** profile fields beyond the username (Phase 4); WebSocket authentication (Phase 5, which reuses this phase's session validation); account deletion (Phase 4).

### B. Prerequisites and dependencies

- **Previous phases:** 1, 2.
- **Architecture:** AD-04, AD-05, AD-19, AD-21 (tombstones), AD-25 (unverified email; reset disabled).
- **Technology:** in-house authentication with vetted primitives (Argon2id, random session tokens stored as hashes), approved at G2 on 2026-12-11 ([techstack.md](techstack.md)).
- **External:** none. No email delivery in the initial release (AD-25).
- **Blocking decisions: all resolved by the owner.** OD-02 (DBD-55), OD-03 (DBD-69), OD-21 (DBD-70). **Non-blocking:** OD-43 (accounts and privileged roles on the reserved ARIL IDs `ARIL00000001` … `ARIL00000010`), deferred again on 2026-12-13; Phase 3 creates no account on a reserved ID and its trigger `trg_users_reserved_ids` refuses them.
- **Non-blocking:** OD-01 (only blocks allocation beyond the numeric range; the allocator must refuse rather than guess); OD-12 (Phase 3 retry rule decided, DBD-71; stronger assurance deferred); OD-34 (account recovery; reset stays disabled).

### C. Detailed implementation tasks

**3.1 Server-enforced age gate (`ConfirmAge`)**
- **What:** create an anonymous session with the age-gate flag after an 18+ declaration. Make every other operation (and, in Phase 5, the WebSocket handshake) require the flag.
- **Why:** AD-19 and product requirement 3.1.
- **Behavior:** without the flag, every protected operation is refused. An under-18 declaration creates no flagged session. After an under-18 declaration a persistent browser-scoped cookie (24 hours) blocks retry (DBD-71); no IP or fingerprinting.
- **Interactions:** `ConfirmAge`, `GetSession`.
- **Security:** the only stored data is the declaration and its timestamp. The wording is self-declaration everywhere.

**3.2 Session Manager**
- **What:** opaque random session tokens in secure, HTTP-only, same-site cookies; server-side records for anonymous, guest and registered sessions per [authentication.md §3.1](system-design/authentication.md); rotation on privilege change; revocation; CSRF protection for state-changing requests.
- **Why:** the basis of all authorization.
- **Behavior:** logout returns to an anonymous session that keeps the age flag. Revocation publishes `session.revoked`.
- **Depends on:** 3.1.

**3.3 ARIL allocator and identity registry**
- **What:** a durable monotonic counter incremented atomically in the identity-creation transaction; `encode(n)` for the numeric range `ARIL00000001`–`ARIL99999999`; a uniqueness constraint; tombstones; capacity metrics.
- **Why:** product requirement 3.3, AD-05.
- **Behavior:** strictly increasing, never reused. `ARIL00000000` is never issued (interim assumption, OD-01). Allocation **refuses** beyond the numeric range until OD-01 defines the continuation.
- **Security:** IDs exist only server-side. Allow-listed serialization prevents leaks (X-2).

**3.4 Reference Service**
- **What:** issue and resolve random, viewer-bound opaque references with scoped lifetimes ([identity-and-aril-id.md §3.3](system-design/identity-and-aril-id.md)).
- **Why:** AD-04. Used by Phases 4, 6, 7 and 8.
- **Behavior:** a reference presented by another session is rejected. References carry no information about the ARIL ID.

**3.5 Guest identities (`CreateGuestIdentity`)**
- **What:** collect the username on the first Find People and allocate a guest identity per OD-02.
- **Why:** product requirements 3.2 and 3.3.
- **Behavior:** the username is reused for the session without prompting again. Validation follows OD-03.

**3.6 Registration, login and logout**
- **What:** `Register` (username, email, password, confirmation; email syntax validation; email uniqueness per the normalization rule DBD-35 in `database-decisions.md`; email stored as unverified per AD-25; password policy per OD-21), with the guest username carried over and guest-to-registered migration per OD-02; `Login` with email and password; `Logout`; memory-hard password hashing; per-account and per-source throttling.
- **Why:** product requirement 3.2.
- **Behavior:** session rotation on login and registration; account-switch signal to the client so Recent Users are cleared (AD-15); responses that do not reveal whether an email exists, as far as practical.
- **Security:** passwords are never logged or returned; brute-force protection; the email is never treated as proof of ownership (AD-25).

**3.7 Password recovery disabled (AD-25)**
- **What:** do **not** expose `RequestPasswordReset` or `ResetPassword`, do not store reset tokens and do not send any email. The "Forgot password" entry point shows that password recovery is not available in the initial release.
- **Why:** AD-25 (owner decision, 2026-12-11): an unverified email cannot authorize recovery. No alternative recovery method is approved (OD-34), so none is built.
- **Behavior:** a request to a reset path is refused like any unknown operation. No code path uses the stored email to authorize account access.

**3.8 Wire the frontend**
- **What:** replace the Phase 2 mocks for the age gate, session, username prompt, registration, login and logout with real operations. Keep the recovery-unavailable notice.
- **Behavior:** the username is never asked for again once it exists.

**3.9 Enforcement and observability**
- **What:** emit `identity.created`, `identity.promoted` and `session.revoked` through the outbox; add metrics (allocations, remaining capacity, failed logins, registration attempts).
- **Why:** X-1, X-3.

### D. Testing and verification

- **Unit:** `encode(n)` boundaries (1, 99,999,999, refusal at 100,000,000); password policy; reference binding; token hashing.
- **Integration:** concurrent allocation with no duplicates and a strictly increasing sequence; a transaction abort leaves a gap and no duplicate; guest-to-registered migration per OD-02; no reset operation is reachable and no email is sent (AD-25); session rotation; revocation.
- **End-to-end:** J1 (age gate), the guest username part of J2, J3 (registration and login), J4 (the recovery-unavailable notice), the session parts of J13 ([overview.md](system-design/overview.md)).
- **Negative and edge cases:** under-18 path; a protected operation without the flag; duplicate email or username under concurrent registration; mismatched confirmation; invalid email formats; a request to a reset path (refused); a reference used by another session.
- **Security:** no ARIL ID in any response, cookie, URL or error (automated scan of all responses in the test suite); CSRF rejection; cookie flags; brute-force throttling; account-enumeration response parity; passwords never in logs (log assertion).
- **Performance:** login throughput with the chosen hashing parameters; allocation throughput under concurrency.
- **Manual:** walk the guest-to-registered flow; inspect cookies and network traffic for identifiers.

### E. Acceptance criteria

- No protected operation succeeds without the age flag.
- Concurrent allocation produces zero duplicates over a large test run, and allocation beyond the numeric range is refused.
- The automated scan finds no ARIL ID in any client-visible output.
- Registration, login and logout meet product requirement 3.2 as amended by AD-25: hashed passwords; emails syntax-checked, unique and stored as unverified; no reset operation, reset token or email exists.
- A guest username carries into registration without a second prompt.

### F. Deliverables

The Identity & Access module (age gate, sessions, guest identities, registration, login, logout; reset disabled); the ARIL allocator and registry; the Reference Service; frontend integration; tests; updated [authentication.md](system-design/authentication.md) and [identity-and-aril-id.md](system-design/identity-and-aril-id.md) implementation status.

### G. Completion checklist

Evidence: identity integration suite 57 of 57 and full integration project 113 of 113 (Codespace and Actions); real-backend Playwright 7 of 7; unit tests 323; Actions run `49135138151`.

- [x] 3.1 Server-enforced age gate (integration: age gate, under-18 deterrent; real e2e)
- [x] 3.2 Session Manager with rotation, revocation and CSRF (integration: rotation, logout revocation, cache rebuild, CSRF and Origin)
- [x] 3.3 ARIL allocator, registry, tombstones (integration: concurrency, reserved IDs, ceiling, past-range refusal, expiry never reuses an ID)
- [x] 3.4 Reference Service (unit tests only: viewer binding, scope, expiry, no raw reference stored; no integration test against real Valkey)
- [x] 3.5 Guest identities (integration and real e2e)
- [x] 3.6 Registration, login, logout (integration and real e2e)
- [x] 3.7 Password recovery disabled per AD-25 (no reset operation, token or email) (integration: all recovery paths 404, no table or column; real e2e)
- [x] 3.8 Frontend wired (real-backend Playwright through EdgeFlow)
- [~] 3.9 Events and metrics: events verified (outbox payloads allow-listed); metrics implemented but not asserted by any test
- [x] AC: age flag enforced everywhere
- [x] AC: allocation unique and never reused, refuses past the numeric range
- [x] AC: no ARIL exposure (integration scan of every response and of the logs; real e2e scan)
- [x] AC: requirement 3.2 satisfied as amended by AD-25
- [x] AC: guest username carry-over (same identity and ARIL ID on promotion)

### H. Risks and unresolved decisions

- **Blocking:** none remaining (OD-02, OD-03, OD-21 decided; see DBD-55, DBD-69, DBD-70).
- **Open:** OD-01 (continuation), OD-12 (stronger age assurance), OD-19 (restoration authentication, used in Phase 4), OD-34 (account recovery).
- **Risk:** email squatting without verification (F-11). Account access is protected by AD-25, but a squatted address blocks its real owner from registering (OD-21, before launch).
- **Risk:** users who forget their password cannot recover their account (OD-34). The owner must review this before launch.
- **Risk:** guest traffic consumes IDs permanently (OD-02). Monitor capacity.
- **Launch dependency, ARIL ceiling under bursts:** the ceiling grows 1,000 at a time and the worker checks every 5 seconds, so more than about 500 new identities within 5 seconds are refused with 503 until it extends. Tune block size and check interval before launch. Not finalized.
- **Launch dependency, EdgeFlow startup race:** EdgeFlow can exit if PostgreSQL restarts during its first initialisation; rerun `npm run dev:deps`. Production orchestration must start it after PostgreSQL is stable. Not resolved.
- **Provisional, not finalized:** Argon2 profile (m=19456 KiB, t=2, p=1), all session lifetimes, throttle and rate-limit values, the guest and session retention, and the default visibility `invisible` (OD-14). The numbers come from a 4-core Codespace; they must be re-measured on production hardware.
- **Accepted trade-off, per-account backoff:** with no hard lockout, anyone who knows an e-mail address can keep that account's logins delayed (up to the maximum delay) by sending wrong passwords. Reconsider with OD-34 and abuse monitoring.
- **Follow-up, trigger `trg_users_transitions`:** owner confirmation of the trigger is still requested, and direct integration tests for its forbidden transitions (changing the ARIL ID, `registered` to `guest`, leaving `expired` or `purged`) are outstanding. The username letter-or-number rule is owner-confirmed (DBD-73). Item 3.9 stays partial (`[~]`) until metric values are asserted by a test.

---

## Phase 4 — User Profiles, Preferences, Social Graph and Account Lifecycle

**Status:** Completed, Codespace verified (Codespace `jingle-phase4`, 2026-12-16). Formally closed by the owner on 2026-12-17 on that evidence. As of 2026-12-17 the full GitHub Actions run had not been made (no push was authorized). · **Started:** 2026-12-16 · **Completed:** — **Update 2026-12-18:** the full workflow has since passed in CI run 50219075490 on commit `4a05260` (pull request 1, not yet on `main`).

> **Implementation record (2026-12-16).**
>
> **Decisions made by the implementation (privacy-preserving defaults, recorded as DBD-74 to DBD-77 in [database-decisions.md](database-decisions.md); the owner can overturn any of them):**
>
> - **OD-04 / OD-05:** the user's own gender, languages and country are **not collected** in Phase 4. There is no `profiles.user_attributes` table. Only what the user wants to *find* is stored (gender preference, languages, geography, keywords). Collection is revisited in Phase 6, when matching gives it a purpose.
> - **OD-14:** a new account is **Invisible**. A presence viewer must have saved the user, with no block either way, both accounts active. Saving needs no consent and sends no notification. Unblocking makes earlier saved entries reappear (suspension is computed, not deleted); revisit before Phase 5.
> - **OD-15:** notifications are in-app only (email excluded by AD-25, Web Push deferred). Opt-in is global (`saved_user_notifications_enabled`, off) plus per saved entry (`notify_online`, off). Quiet hours and rate caps are Phase 5. No column exists for connection-request notifications.
> - **OD-19:** the email stays reserved while deletion is pending and is freed at purge. Restoration is login with the current password (AD-25). At purge, blocks and saved entries are deleted in both directions; sanctions are kept. Records retained for legal reasons and the user's own reports have no tables yet and are deferred to Phases 8 and 9.
> - **OD-22:** the public profile is the **username only**.
> - OD-32 keyword limits remain provisional (10 keywords, 30 characters). Guest preferences stay in the browser and carry over on registration.
>
> **What was built:** migrations 0007 to 0010 (`social.saved_users`, `social.blocked_users`, `social.block_set_versions`, `profiles.matchmaking_preferences`, `profiles.user_keywords`, `moderation.user_sanctions`, and a wider outbox type constraint with 17 types); modules `profile-preferences`, `social-graph`, `safety-policy`, `account-lifecycle`; account state primitives in `identity-access`; `roles/compose.ts` wiring; routes `/v1/profile*`, `/v1/saved*`, `/v1/blocked*`, `/v1/account/delete` and `/restore`; a purge sweep in the workers; the web client, Settings, Saved, Blocked and Recent screens.
>
> **Enforcement consumers (task 4.8):** the account state is read at request time, so a pending or purged account is excluded from saved lists immediately and there is no cache to invalidate. The block set is a versioned Valkey cache repaired by an outbox handler, and every lookup fails closed. Purge hooks delete profile and social data in the purge transaction.
>
> **Owner approvals (2026-12-16):** DBD-74 (OD-04, OD-05), DBD-75 (OD-14, OD-15) and OD-22 approved as written. DBD-76 (OD-19) approved with one condition: sanctions are retained, but the retention period and legal basis must be reviewed in Phases 8 and 9. Owner requirements kept explicit: Invisible means excluded from discoverability and presence exposure (not only hidden in the UI); blocking prevents matching, requests and notifications in both directions (those consumers arrive in Phases 5 and 6 and must call the block check); the unblock behaviour (earlier saved entries reappear) is documented and covered by an integration test; pending deletion blocks ordinary activity; the purge is idempotent and safe to retry.
>
> **Verification evidence (Codespace `jingle-phase4`, 4 cores, working tree copied without a push, 2026-12-16):**
>
> - Migrations 0001 to 0010 applied to a clean database (`migrations applied: [1..10]`, second run applies nothing).
> - Integration project **170 of 170** against real PostgreSQL and Valkey (113 earlier tests plus the 57 in `phase4.test.ts`; includes the Phase 1 to 3 regression and the EdgeFlow tests).
> - Real-backend Playwright **13 of 13** (7 Phase 3 plus 6 new in `phase4.spec.ts`: persistence across reload, preferences and keywords remembered, empty lists, deletion, login offers restoration, restore, guest refusal, axe, 360 px width), repeated **3 times**, each after `dev:reset`.
> - Mock Playwright **23 of 23**; `npm run ci` (format, lint, typecheck, boundaries, unit, build) exit 0; `npm audit` 0 vulnerabilities. Locally: unit 283, web 70.
>
> **Defects found by this verification and fixed:** (1) the Valkey application ACL had no key group for `social:blocks:*` (`~social:*` added in `tools/dev-secrets.mjs`; **production ACLs must add it**); (2) a migration-count assertion in `durable-store.test.ts` still expected six migrations; (3) the Find People form did not show stored preferences after a page reload (it copied them before they loaded); (4) two spec races (a response waited for after the click; navigating before a login finished). An intermittent `503 no_routable_instance` seen in earlier runs was caused by stale development stacks left running by the verification scripts, not by the product (three clean runs afterwards, no stale processes).
>
> **Open as of 2026-12-17:** a green full GitHub Actions run (no push was authorized). The 57-test smoke on the in-process harness is not counted as evidence. **Update 2026-12-18:** the full workflow passed in CI run 50219075490 on commit `4a05260` (pull request 1, not yet on `main`).

### A. Phase overview

- **Purpose:** implement the Layer-2 modules: Profile & Preferences, Social Graph (saved users and blocks), Safety Policy (the sanctions registry core) and Account Lifecycle (deletion with 30-day recovery).
- **Expected outcome:** registered users manage their profile, visibility, notification and enhancement preferences, saved users and blocked users, and can request account deletion and restore it within 30 days. The sanctions registry exists for later phases to enforce.
- **In scope:** [user-profile.md](system-design/user-profile.md); the saved-user and block parts of [saved-and-recent-users.md](system-design/saved-and-recent-users.md) and [reporting-and-moderation.md](system-design/reporting-and-moderation.md); the Safety Policy data and interfaces; the deletion state machine in [data-lifecycle.md](system-design/data-lifecycle.md).
- **Out of scope:** presence and notifications delivery (Phase 5); recent users and connection requests (Phases 6 and 7); the staff sanction workflow (Phase 8). Saved-user entries are created from recent-entry references, which exist from Phase 7; in this phase that path is tested with references issued by test fixtures through the Reference Service.

### B. Prerequisites and dependencies

- **Previous phases:** 3.
- **Architecture:** AD-04, AD-14 (visibility storage), AD-16, AD-17, AD-21.
- **Blocking decisions:** OD-04 and OD-05 (whether and where own gender, languages and location are collected), OD-14 (default visibility; restoring saved entries on unblock), OD-15 (notification opt-in granularity), OD-19 (restoration authentication, email reuse, retained records), OD-22 (public profile contents). OD-39 (profile-picture policy) does not block this phase: no profile picture is built unless the owner decides otherwise.

### C. Detailed implementation tasks

**4.1 Profile & Preferences module**
- **What:** `GetProfile`, `UpdateProfile`, `SetVisibility`, `UpdateNotificationPreferences`; storage of username, visibility mode, notification opt-ins, enhancement preferences, last-used matchmaking preferences and self-declared attributes (per OD-04 and OD-05); guest equivalents in the guest session; events `profile.updated` and `visibility.changed`.
- **Why:** product requirements 3.2, 3.7, 3.10.
- **Behavior:** only Online and Invisible exist. Guest preferences can carry over on registration.
- **Security:** self-declared attributes are sensitive, unverified and never shown to others unless OD-22 allows.

**4.2 Public profile projection**
- **What:** an allow-listed projection of what other users see (interim: username only, OD-22).
- **Why:** AD-04, privacy.
- **Behavior:** new fields are hidden unless explicitly added.

**4.3 Social Graph: saved users**
- **What:** `ListSavedUsers`, `SaveUser`, `RemoveSavedUser`, `SetSavedUserNotify`; registered-only; unique per pair; saved-entry references; events `saved.created` and `saved.removed`.
- **Why:** product requirement 3.9.
- **Behavior:** a guest cannot be saved permanently. Duplicate saves are idempotent.

**4.4 Social Graph: blocks**
- **What:** `BlockUser`, `UnblockUser`, `ListBlockedUsers`; registered-only; blocks target ARIL IDs (including guests' IDs); block events through the outbox; synchronous update of cached, versioned block sets in the ephemeral store; suspension of saved relationships in both directions while the block exists.
- **Why:** product requirement 3.11, AD-17.
- **Behavior:** guests cannot block permanently (OD-11 decides session-scoped avoidance). Block lookups fail closed (X-5).

**4.5 Safety Policy: sanctions registry core**
- **What:** storage and query interface for active sanctions (warning, matchmaking restriction, temporary suspension, ban) with scope and expiry; events `sanction.applied` and `sanction.lifted`; enforcement in login and session validation from Phase 3.
- **Why:** needed by matchmaking (Phase 6) and moderation (Phase 8).
- **Behavior:** a suspended or banned user cannot log in. A restricted user is flagged for later queue checks.

**4.6 Account Lifecycle**
- **What:** the `ACTIVE` → `DELETION_PENDING` → `PURGED` state machine; `RequestAccountDeletion` (re-authentication required) and `RestoreAccount`; login of a pending account offers only restoration; immediate session revocation; hiding the account from others' saved lists; a resumable, idempotent purge job after 30 days; ARIL tombstoning; conditional transitions to prevent the restoration-versus-purge race; separate retention of legally required records per OD-19.
- **Why:** product requirement 3.12, AD-21.
- **Behavior:** consumers in later phases add their own effects (X-1): queue removal, presence withdrawal, call termination, request cancellation.

**4.7 Wire the frontend**
- **What:** connect the Settings, Saved users, Blocked users and account-deletion screens.

**4.8 Enforcement consumers for this phase's modules**
- **What:** Profile and Social Graph react to `account.deletion_requested` and `account.restored`. Social Graph reacts to deletion purges (removing relationships in both directions).
- **Why:** X-1.

### D. Testing and verification

- **Unit:** visibility values; public projection allow-list; sanction expiry logic; deletion state transitions.
- **Integration:** block written durably, with the cache updated and the event emitted; cache repair from the event when the synchronous update is skipped; saved relationships suspended while a block exists; purge job idempotency and resumption.
- **End-to-end:** J11 (deletion and restoration) for the parts available in this phase; save and remove a user (fixture reference); block and unblock.
- **Negative and edge cases:** a guest tries to save or block (refused); saving a guest identity (refused); restoration exactly at the 30-day boundary; concurrent restoration and purge; deletion without re-authentication (refused); blocking an already blocked user (idempotent).
- **Security:** the public projection never leaks email, attributes or ARIL IDs; a suspended user cannot log in; staff paths are not reachable from the user surface.
- **Manual:** check visibility and notification settings persist; walk the deletion and restoration flow.

### E. Acceptance criteria

- Profile, visibility (Online and Invisible only), notification and enhancement preferences persist correctly for registered users and per session for guests.
- Saved users and blocks are registered-only, idempotent, and use opaque references.
- Block checks fail closed, and block events reach the ephemeral cache.
- Deletion revokes sessions immediately, restoration works within 30 days, and the purge runs after 30 days without a race.
- The sanctions registry blocks login for suspended and banned users.

### F. Deliverables

Profile & Preferences, Social Graph, Safety Policy (core) and Account Lifecycle modules; purge job; frontend integration; tests; updated system-design implementation status.

### G. Completion checklist

Evidence: integration 170 of 170 and real-backend Playwright 13 of 13 (three runs) in a Codespace on 2026-12-16; as of 2026-12-16 no GitHub Actions run had been made, so the phase was not formally closed at that time (the owner closed it on 2026-12-17). **Update 2026-12-18:** the full workflow passed in CI run 50219075490 on commit `4a05260` (pull request 1, not yet on `main`).

- [x] 4.1 Profile & Preferences module
- [x] 4.2 Public profile projection (unit-tested allow-list: username only)
- [x] 4.3 Saved users
- [x] 4.4 Blocks (versioned cache, repair handler; unit-tested cache logic)
- [x] 4.5 Sanctions registry core (no admin route; the FKs to reports and admins arrive in Phase 8)
- [x] 4.6 Account Lifecycle and purge job
- [x] 4.7 Frontend wired (web, mock and real-backend Playwright pass)
- [x] 4.8 Enforcement consumers
- [x] AC: preferences persist correctly
- [x] AC: saved users and blocks registered-only and idempotent
- [x] AC: block checks fail closed
- [x] AC: deletion, restoration and purge verified
- [x] AC: sanctions block login
- [x] Phase 3 follow-up: direct tests of `trg_users_transitions` forbidden transitions and expired to purged (in `phase4.test.ts`; trigger unchanged)
- [ ] Full GitHub Actions run green on `main` (passed on pull request 1 on 2026-12-18; not required for Phase 4 closure, as accepted by the owner)

### H. Risks and unresolved decisions

- **Blocking:** OD-04, OD-05, OD-14, OD-15, OD-19, OD-22: **resolved by the implementation with privacy-preserving defaults** (DBD-74 to DBD-77), pending owner confirmation.
- **Phase 5 and 6 dependency (owner, 2026-12-17):** presence (Phase 5) and matching, connection requests and notifications (Phase 6) must enforce the block check and fail closed. **Production Valkey ACLs must include `~social:*`** for the application user.
- **Remaining risks (Phase 4):** no rate limits on the Phase 4 write routes (OD-16); the sanction FKs to reports and admins wait for Phase 8; sessions are revoked on a suspension rather than re-checked on every request; unblocking restores earlier saved entries, including the blockee's; a stale block cache is bounded by its 10-minute TTL plus the repair handler; the participation lock is an interim advisory lock; no password recovery (OD-34), so a forgotten password forfeits the account after 30 days; legal-record retention and report handling at purge are deferred (Phases 8 and 9); keyword limits and the enhancement fields are provisional (OD-32, OD-23).
- **Related:** OD-11 (guest avoidance), OD-20 (retention), OD-34 (account recovery).
- **Constraint (AD-25):** restoration uses login with the current password only. The password-reset flow is not available, and the unverified email is never accepted as proof of ownership. A user who has forgotten the password cannot restore the account until OD-34 is decided.
- **Risk:** later phases forget their deletion and block consumers. Mitigation: rule X-1, plus the Phase 9 end-to-end deletion audit.

---

## Phase 5 — Real-Time Infrastructure, Presence and Notifications

**Status:** **Closed by owner approval (2026-12-20)**, with exceptions to section 4.3, rule 6. Merged into `main` in pull request 1 (`4938a66`). Evidence and open items: [docs/closure-audit-phases-5-7.md](docs/closure-audit-phases-5-7.md), sections 9 to 12. Unticked items below remain unverified. · **Started:** 2026-12-17 · **Closed:** 2026-12-20

### A. Phase overview

- **Purpose:** build the Realtime Gateway (authenticated WebSocket connections, multi-instance routing, heartbeats, grace periods, rate limits) and the Presence and Notifications modules.
- **Expected outcome:** each page session holds one authenticated real-time connection. The homepage shows the real online counter. Saved-user online notifications respect visibility, blocks and opt-ins, with no duplicates. Session revocation closes connections.
- **In scope:** [realtime-communication.md](system-design/realtime-communication.md) (transport, registry, routing, delivery, heartbeats, `session.*` events); [presence-and-notifications.md](system-design/presence-and-notifications.md).
- **Out of scope:** match, signaling and chat events (Phases 6 and 7). Connection-request notifications are delivered in Phase 6 using this phase's dispatcher.

### B. Prerequisites and dependencies

- **Previous phases:** 3 (session validation), 4 (visibility, saved users, blocks, account state).
- **Architecture:** AD-09 (routing foundation), AD-14, AD-18, AD-22.
- **Blocking decisions:** OD-13 (counter semantics), OD-14 (presence eligibility), OD-15 (channels and granularity), OD-17 (multiple tabs and devices).
- **Related:** OD-28 (ephemeral durability).

### C. Detailed implementation tasks

**5.1 Connection Handler and Registry**
- **What:** WebSocket handshake that validates the session and age flag and checks the Origin; registration of the connection (`identity → {connectionId, gatewayInstance, pageSessionId}`) with TTL; `session.ready`; periodic re-validation; closing on `session.revoked`.
- **Why:** AD-19, real-time foundation.
- **Behavior:** connections without the age flag are refused. Connections without a username may only receive `presence.count`.

**5.2 Event Router, delivery and rate limiting**
- **What:** schema validation and size limits; routing of client events to module commands using the **authenticated** identity; a Delivery Subscriber that delivers bus messages addressed to an identity or connection across instances; per-connection and per-event-type rate limits with shared counters; generic `error` replies.
- **Why:** AD-09 foundation, X-4.
- **Behavior:** no sticky routing is needed. A delivery reaches every connection of the identity, except call-scoped events (OD-17).

**5.3 Heartbeats, grace period and resync**
- **What:** heartbeat-driven lease refresh; a disconnect grace period before releasing state; resumption by page-session ID; `session.resync` after detected state loss; draining on deploy.
- **Why:** prevents stale presence (F-22) and keeps participation across network blips.

**5.4 Presence module**
- **What:** per-identity leases; the Transition Detector with debounce and online epochs; the Visibility Filter (Invisible users emit no individual events, and switching to Invisible emits nothing); `isAvailableForRequest` returning a uniform boolean; reaction to `visibility.changed`, blocks and deletion.
- **Why:** product requirement 3.10, AD-14.
- **Behavior:** Invisible users are indistinguishable from offline users everywhere. Invisible users can still use matchmaking (verified in Phase 6).

**5.5 Online counter**
- **What:** the Counter Aggregator (distinct identities with live leases, per OD-13), periodic `presence.count` broadcast, `GetOnlineCount` fallback, the development placeholder only through development configuration (AD-22).
- **Why:** product requirement 3.1.
- **Behavior:** several tabs or devices of one identity count once.

**5.6 Notifications module**
- **What:** the Watcher Index; the Notification Dispatcher with the de-duplication key `(watcher, target, epoch)`, per-pair cooldown, eligibility re-check at dispatch, and a recovery-window suppression after a store reset; `notification.saved_user_online`; `notification.ack`.
- **Why:** product requirements 3.9 and 3.10, AD-18.
- **Behavior:** notifications only when the watcher opted in, the target is Online, there is no block, and both accounts are active.

**5.7 Client integration**
- **What:** the Realtime Connection Manager (one connection per page session, reconnect with backoff, resubscribe, resync handling); the live homepage counter; notification UI; the multi-tab behaviour per OD-17.

**5.8 Enforcement and observability**
- **What:** consumers for `session.revoked`, `block.created`, `account.deletion_requested` (presence withdrawal with no notifications); metrics for connections, reconnects, delivery latency, bus lag, live leases and suppressed duplicates.
- **Why:** X-1, X-3.

**5.9 WebSocket edge path (bypasses EdgeFlow)**
- **What:**
  - the WebSocket path is routed to the Realtime Gateway instances **without** passing EdgeFlow (AD-26);
  - `Origin`, the session cookie and the real client address reach the gateway;
  - the gateway drain procedure is integrated with the edge: take the instance out of the entry proxy's upstreams, send the reconnect hint or `session.resync`, then close.
  
  Until OD-35 is decided, local tests connect directly to the gateway. The entry-proxy configuration is completed in Phase 9.
- **Why:** EdgeFlow does not proxy WebSocket (OD-37). Live signaling must not depend on the HTTP API gateway.
- **Behavior:** an EdgeFlow restart does not close any WebSocket connection. A drained gateway's clients reconnect within the grace period.

### D. Testing and verification

- **Unit:** lease and epoch logic; debounce; the de-duplication key; the visibility filter; counter de-duplication across tabs.
- **Integration:** cross-instance delivery (two gateway instances); grace period resume; lease expiry after a gateway kill; eligibility re-check that drops stale notifications; block and visibility changes taking effect.
- **End-to-end:** J7 (online notification part), J10 (switching to Invisible), J13 (refresh and logout effects on connections).
- **Negative and edge cases:** handshake without the age flag or with a bad Origin; oversized or malformed events; event floods hitting rate limits; presence flapping; an Invisible user connecting (no notification); a blocked watcher (no notification); store reset (notification suppression window).
- **Security and privacy:** timing and response parity between Invisible and offline in availability checks; no ARIL IDs in any delivery; the client cannot choose a delivery target.
- **Performance:** connection capacity per gateway instance; heartbeat write load; notification fan-out to many watchers.
- **Manual:** open several tabs and devices and confirm the counter counts once; toggle visibility and watch the notification behaviour.

### E. Acceptance criteria

- Only age-confirmed sessions can connect, and revocation closes connections immediately.
- Cross-instance delivery works with no sticky routing.
- WebSocket traffic does not pass EdgeFlow, and restarting EdgeFlow closes no WebSocket connection.
- No stale online status lasts beyond the lease TTL plus the grace period after an instance failure.
- Invisible users produce no observable individual presence signal, as shown by the parity tests.
- Notifications are de-duplicated across tabs, reconnects and flapping.
- The production counter shows real distinct identities, and the placeholder cannot be enabled in production.

### F. Deliverables

Realtime Gateway; Presence module; Notifications module; client Realtime Connection Manager and notification UI; tests (including multi-instance); updated system-design implementation status.

### G. Completion checklist

Evidence (Codespace `jingle-phase4`, 2026-12-17, real PostgreSQL 16 and Valkey): `npm run db:migrate` (no new migration in this phase; 0001 to 0010 already applied); integration **215/215** (170 earlier plus 45 in `phase5.test.ts`), run repeatedly; real-backend Playwright **17/17** on three runs after `dev:reset` (13 earlier plus 4 new, including an EdgeFlow container restart with the WebSocket staying open); mock Playwright 23/23; `npm run ci` exit 0 (format, lint, typecheck, boundaries, unit 374/374 incl. web, build); `npm audit` 0 vulnerabilities. GitHub Actions: not run as of 2026-12-17 (update 2026-12-18: GitHub Actions run 50219075490 on commit `4a05260` passed for pull request 1; this is pull-request CI, not CI on `main`).

- [x] 5.1 Connection Handler and Registry
- [x] 5.2 Event Router, delivery, rate limiting (completed in closure steps 2 to 7)
- [x] 5.3 Heartbeats, grace, resync, draining (completed in closure steps 2 to 7)
- [x] 5.4 Presence module
- [x] 5.5 Online counter
- [x] 5.6 Notifications module
- [x] 5.7 Client integration (completed in closure steps 2 to 7)
- [x] 5.8 Enforcement and metrics
- [x] 5.9 WebSocket edge path bypassing EdgeFlow
- [x] AC: authenticated, revocable connections
- [x] AC: cross-instance delivery
- [x] AC: WebSocket path independent of EdgeFlow
- [x] AC: no stale presence
- [x] AC: Invisible parity verified
- [x] AC: notifications de-duplicated
- [x] AC: real counter and production guard

### H. Risks and unresolved decisions

**Implementation record (Phase 5)**

- **Design as built:** one lease per identity (multi-tab counts once), online epochs, Lua scripts for atomic changes, sweep of `presence:live` for expiry (no keyspace notifications), in-process announce by the gateway, `visibility.changed` and `account.deletion_requested` through the outbox, Pub/Sub delivery (`bus:deliver:user:*`, `bus:broadcast:count`), no Redis Streams, no LISTEN/NOTIFY, no new infrastructure. Nothing about calls, chat, signaling or media is stored; no ARIL ID or internal id reaches a client (payload `{id, ref, username}`).
- **Decision, no block handler:** there is deliberately no `block.created` consumer for presence, because a resync after a block would reveal the block to the blocked user. Blocks are enforced at dispatch with the fail-closed lookup (tested both directions and with the lookup unavailable). The task 5.8 wording for `block.created` is therefore met by enforcement at dispatch.
- **Decision, visibility read per heartbeat:** the gateway reads visibility from PostgreSQL on every heartbeat so a stale cache cannot re-announce a user who just went Invisible.
- **Owner decisions (2026-12-17):** the provisional values below are approved as defaults, stay configurable and provisional until production load testing. No `block.created` presence handler; blocks are checked silently in both directions and fail closed, never revealed through presence, notifications or relationship updates. **OD-13:** anonymous sessions and visible registered users count, Invisible registered users do not (guests count like anonymous sessions); the counter stays aggregate-only. OD-35 stays in Phase 9; EdgeFlow is not modified.
- **Provisional values** (in-code settings; approved as defaults): lease 45 s, connection 60 s, grace 10 s, debounce 5 s, epoch 24 h, pair cooldown 60 s, recovery window 30 s, heartbeat 15 s, idle timeout 45 s, session re-validation 30 s, 300 messages per minute per identity, counter broadcast 5 s, sweep 15 s.
- **5.9 edge path:** the WebSocket goes directly to the gateway; locally the Vite `/ws` proxy stands in for the entry proxy. EdgeFlow is unchanged. Restarting the local EdgeFlow container did not close the socket (Playwright test). The real entry-proxy configuration, including drain integration with its upstreams, is Phase 9 (OD-35).
- **Production ACL (documented only):** the application Valkey user needs `~social:*` and `+@scripting` in addition to the existing key groups, with `KEYS` denied. See valkey-design.md and system-design/deployment-and-scalability.md. No production infrastructure or credential was changed.
- **Closure audit (2026-12-17), [docs/closure-audit-phases-5-7.md](docs/closure-audit-phases-5-7.md):** every task and acceptance criterion re-checked against the tests that ran that day. Open: (1) OD-17 (multi-tab): a second tab of the same identity receives call-scoped events, which `realtime-communication.md` says should go only to the connection holding the participation; it was then a recorded observation awaiting the owner; (2) the intermittent toast test (1 of 6 runs): the closure audit found that a socket opened before login or registration stayed anonymous until the gateway's 30-second re-validation, a possible explanation; that defect is fixed (the client now reconnects at once, with a browser regression test), but the toast failure was never reproduced and its root cause is unconfirmed; (3) performance: a baseline of 160 gateway connections was recorded (request round trip p50 105 ms, p95 204 ms); heartbeat write load and notification fan-out were not measured (Phase 9 load tests); (4) the entry-proxy drain and edge configuration are Phase 9 (OD-35). **Update 2026-12-18:** OD-17 is decided and built. The root cause of the toast failure remains unconfirmed.
- **Remaining risks:** notifications are best effort (a watcher with no live connection gets none); the per-instance connection capacity and notification fan-out were not load tested (no performance test in this phase); a Valkey reset is handled by the recovery window plus resync but was tested by simulating the loss of keys, not a real restart; the Playwright notification test seeds the saved entry with SQL because the Recent-users route is Phase 7.
- **Phase 6 dependencies:** matching, connection requests and request notifications must call `presence.isAvailableForRequest` and the fail-closed block check, and send events through the same dispatcher and bus; `request.received` and `request.updated` still need their consumers; call-scoped events need the OD-17 rule (not every tab).

- **Blocking:** OD-13, OD-14, OD-15, OD-17.
- **Related:** OD-28, OD-35 (entry proxy for the WebSocket path), OD-37 (no WebSocket support in EdgeFlow).
- **Risk:** presence leaks through timing differences. Mitigation: parity tests in D.
- **Risk:** notification storms after outages. Mitigation: the suppression window.

---

## Phase 6 — Matchmaking Engine, Call Reservation and Connection Requests

**Status:** **Closed by owner approval (2026-12-20)**, with exceptions to section 4.3, rule 6. Merged into `main` in pull request 1 (`4938a66`). Evidence and open items: [docs/closure-audit-phases-5-7.md](docs/closure-audit-phases-5-7.md), sections 9 to 12. Unticked items below remain unverified. · **Started:** 2026-12-17 · **Closed:** 2026-12-20

### A. Phase overview

- **Purpose:** implement the Call Orchestrator core (participant state, the atomic dual reservation, call records and timers), the Matchmaking module (queue, scoring, gender distribution, language and geography tiers, 45-second relaxation, concurrent workers) and the Connection Requests module, which shares the reservation primitive.
- **Expected outcome:** users join the queue from Find People and are paired by mutual compatibility. Soft preferences relax after 45 seconds, and hard constraints never do. Each pair is reserved atomically, and both receive `match.found`. Registered users can send and accept connection requests that reserve both users atomically.
- **In scope:** [matchmaking.md](system-design/matchmaking.md); the participant state, reservation and call registry parts of [video-call.md](system-design/video-call.md); the connection-request part of [saved-and-recent-users.md](system-design/saved-and-recent-users.md).
- **Out of scope:** WebRTC media and signaling, TURN credentials, chat (Phase 7). In this phase `match.found` carries the call ID, role, peer username and call-participant reference. TURN credentials are added in Phase 7. A reserved call that never reports connected ends by the connection-establishment timeout.

### B. Prerequisites and dependencies

- **Previous phases:** 4 (preferences, blocks, sanctions, account state), 5 (gateway, presence, notifications).
- **Architecture:** AD-06, AD-07, AD-08, AD-17, AD-18, AD-23, AD-24.
- **Blocking decisions:** OD-04 and OD-05 (candidate attributes), OD-06 (weights, phase-1 keyword rule, relaxation staging, rolling window, rematch cooldown, requeue rules, maximum queue time), OD-16 (request parameters), OD-25 (geography data), OD-28 (atomicity approach), OD-32 (keyword normalization), OD-33 (media required to queue).
- **Related:** OD-07 (requeue after Next, finalized in Phase 7), OD-11 (guest session avoidance).

### C. Detailed implementation tasks

**6.1 Participant state and reservation primitive (Call Orchestrator)**
- **What:** the participant state machine (`IDLE`, `QUEUED`, `RESERVED`, `IN_CALL`) keyed by identity; `reserve(A, expectA, B, expectB, origin)` as one atomic conditional operation that re-validates blocks, sanctions, account state and the rematch cooldown; call records in `CONNECTING`; timers stored as data and swept by workers; `endCall(callId, reason)`.
- **Why:** AD-06, AD-07, AD-08.
- **Behavior:** at most one participation per identity across tabs and devices. A failed check changes nothing.

**6.2 Queue admission and queue store**
- **What:** `match.join` validation (age flag, username, `ACTIVE` account, no matchmaking restriction, `IDLE` state, media prerequisites per OD-33); `IDLE` → `QUEUED` through the Call Orchestrator; queue entries with indexes for keywords, language, country, continent and wait time; `match.cancel`; `match.queued`; removal after the disconnect grace period.
- **Why:** product requirement 3.4 (queue management, cancellation).
- **Behavior:** Invisible users may queue. Preferences are validated on the server (continent limit 1–3, keyword limits per OD-32).

**6.3 Keyword normalization**
- **What:** the normalization rules and limits from OD-32, plus a keyword blocklist hook (managed in Phase 8).
- **Why:** keyword-priority matching quality.

**6.4 Candidate generation and hard constraints**
- **What:** bounded, index-based candidate sets; the hard-constraint filters from [matchmaking.md §3.2](system-design/matchmaking.md); tier eligibility using **both** participants' current stages.
- **Why:** AD-08, AD-24.
- **Behavior:** hard constraints are never relaxed.

**6.5 Scoring engine and gender distribution tracker**
- **What:** the mutual score `S_A(B) + S_B(A)` with keyword dominance, gender-deficit score, language score, geography tiers (selected country, then selected continent, then others after fallback) and a wait bonus; the rolling gender window per OD-06 with the targets Female 60/40, Male 60/40, Any 50/50; unknown gender treated as neutral (interim, OD-04).
- **Why:** product requirement 3.4.
- **Behavior:** gender is **never** a filter. Targets are statistical and best-effort.

**6.6 Relaxation scheduler**
- **What:** advance a queue entry to `RELAXED` at 45 seconds (plus any further stages from OD-06); `match.relaxed`; the random fallback once soft weights fall away; `match.timeout` only if OD-06 adopts a maximum queue time.
- **Why:** the finalized 45-second rule.

**6.7 Matchmaking workers**
- **What:** lease-based workers that pick seekers oldest-first, score, attempt reservation with bounded retries to the next candidate, and remove queue entries after success; optional seeker sharding.
- **Why:** AD-23: concurrent workers.
- **Behavior:** correctness never depends on how many workers run.

**6.8 Match delivery and cleanup**
- **What:** `match.found` to both participants (call ID, deterministic offerer/answerer role, peer username, call-participant reference); the connection-establishment timeout ending the call with `connect_timeout`; requeue rules per OD-06 and OD-07; cleanup of state on every path.
- **Why:** match creation and cleanup requirement.

**6.9 Connection Requests module**
- **What:** `SendConnectionRequest`, `RespondToConnectionRequest`, `CancelConnectionRequest`, `ListConnectionRequests`; one pending request per unordered pair; uniform "unavailable" outcomes; per-requester and per-pair rate limits and decline cooldown; expiry checked at acceptance plus the Request Expiry Job; acceptance through the reservation primitive (`IDLE` or `QUEUED` expected); `request.received` and `request.updated` through the Phase 5 dispatcher.
- **Why:** product requirement 3.9, AD-14, AD-18.
- **Behavior:** acceptance races safely with matchmaking. Invisible, offline, busy, blocked and deletion-pending recipients are indistinguishable to the requester.

**6.10 Client integration**
- **What:** Find People submits preferences; the matching layout shows queue and relaxation states; cancel; the request send, accept and decline UI.

**6.11 Enforcement and observability**
- **What:** consumers that purge queue entries and end reserved calls on `block.created`, `sanction.applied`, `account.deletion_requested` and `session.revoked`; metrics for queue depth, time-to-match, relaxation rate, reservation conflicts, achieved versus target gender shares, and request outcomes; the reconciliation jobs for participant state and queue entries.
- **Why:** X-1, X-3.

### D. Testing and verification

- **Unit:** score function properties (one more shared keyword outranks the other factors in the preferred stage; gender never filters); geography tier ordering; deficit computation including unknown gender; stage transition at exactly 45 seconds; pair key ordering.
- **Integration:** the reservation primitive under heavy concurrent contention (no participant reserved twice); a block arriving between candidate selection and reservation (rejected); acceptance racing with matchmaking (one wins); request uniqueness under simultaneous mutual requests; expiry.
- **Simulation:** a synthetic queue population verifying long-run gender shares converge toward targets where supply allows; relaxation widening language and geography; no starvation of long-waiting users.
- **End-to-end:** J2 up to `match.found`, J6 (fallback after 45 seconds), J8 up to `match.found`.
- **Negative and edge cases:** joining while already queued or in a call; cancel during reservation; a 4th continent; an empty candidate pool; a candidate with unknown gender; a sanctioned or deletion-pending user; the rematch cooldown; requests to Invisible, offline, busy and blocked users (identical responses).
- **Security:** no queue contents or other users' attributes in any event; the client cannot choose a partner or a role; rate limits on join and cancel cycles and on requests.
- **Performance:** time-to-match and worker throughput at target queue sizes; reservation conflict rate with multiple workers.
- **Manual:** two or more browsers matching with different preferences; observe relaxation.

### E. Acceptance criteria

- Zero double reservations in the concurrency suite, and hard constraints are re-checked inside the reservation.
- Soft preferences behave as preferences in all tests, never as filters, and relax at 45 seconds.
- The gender distribution simulation shows convergence toward the targets within the tolerance agreed under OD-06.
- Connection requests are unique per pair, expire, are rate-limited, reserve atomically, and give uniform unavailable results.
- Every termination path leaves participants in `IDLE` with no orphan queue entries (reconciliation verified).

### F. Deliverables

Call Orchestrator core; Matchmaking module and workers; Connection Requests module and expiry job; reconciliation jobs; client integration; tests and the simulation harness; updated system-design implementation status.

### G. Completion checklist

- [x] 6.1 Participant state and reservation primitive
- [x] 6.2 Queue admission and queue store
- [x] 6.3 Keyword normalization
- [x] 6.4 Candidate generation and hard constraints
- [x] 6.5 Scoring and gender tracker
- [x] 6.6 Relaxation scheduler
- [x] 6.7 Matchmaking workers
- [x] 6.8 Match delivery and cleanup (completed in closure steps 2 to 7)
- [x] 6.9 Connection Requests (completed in closure steps 2 to 7)
- [x] 6.10 Client integration (completed in closure steps 2 to 7)
- [x] 6.11 Enforcement, metrics, reconciliation (completed in closure steps 2 to 7)
- [x] AC: zero double reservations
- [x] AC: soft preferences never filter; 45-second relaxation
- [x] AC: gender distribution convergence
- [x] AC: connection requests correct
- [x] AC: clean termination paths

### H. Risks and unresolved decisions

- **Blocking:** OD-04, OD-05, OD-06, OD-16, OD-25, OD-28, OD-32, OD-33.
- **Related:** OD-07, OD-11.
- **Risk:** low user supply makes the gender targets unachievable. Acceptable: they are targets, not guarantees, and this must be stated in product communication.
- **Risk:** candidate generation cost grows with queue size. Mitigation: bounded indexes, and region partitioning later.

---

### I. Implementation record (2026-12-17)

- **Built:** migration `0011` (six tables); `modules/call-orchestrator` (atomic reservation, end, sweeps, hint reconciliation, purge hook); `modules/matchmaking` (admission, Valkey queue store with Lua, scoring, gender window, worker pass, relaxation, liveness sweep, reconcile); `modules/connection-requests` (send, respond, cancel, list, expiry, silent cancellation); gateway events `match.join`, `match.cancel`, `call.end`, `match.state` and deliveries `match.queued`, `match.relaxed`, `match.cancelled`, `match.found`, `call.ended`, `request.received`, `request.updated`; worker loops (pass 1 s, relaxation 2 s, cleanups 5 s, request expiry 10 s, queue reconcile 30 s, presence-sweep removals); outbox consumers for `block.created`, `sanction.applied`, `account.deletion_requested`, `session.revoked`; HTTP routes under `/v1/requests`; metrics; web: real call controller (matching only; media stays mock until Phase 7), request UI, notification of incoming requests, redirect to the call screen after an accepted request.
- **Rules held:** exactly two participants (unique index plus mutual deferred foreign keys); hard constraints re-read from PostgreSQL inside the reservation; blocks in both directions for matching, requests and notifications and never revealed; no ARIL or internal id on the wire (peer = username plus a per-call reference); neutral `call.ended` reasons; nothing about calls persisted; EdgeFlow untouched; no WebSocket or media through EdgeFlow.
- **Interim, provisional launch values (kept provisional by the owner, 2026-12-18):** OD-06 weights, shared keyword as ranking only, one relaxation step, gender window 20, rematch cooldown 5 minutes, requeue keeps `enqueued_at`, no maximum queue time; OD-16 expiry 2 minutes, 10 per requester per hour, 3 per pair per hour, 10 minutes decline cooldown; connect timeout 30 s, liveness 60 s; OD-33 enforced on the client only; OD-25 and own attributes (DBD-74, DBD-79): gender and geography scoring is neutral; OD-28: PostgreSQL-authoritative design implemented and tested, the Valkey outage and loss behaviour verified, no load figures.
- **Evidence (Codespace `jingle-phase4`, real PostgreSQL and Valkey):** `phase6.test.ts` 42 integration tests (reservation atomicity and exactly-two, racing reservations, three concurrent workers over 30 users, block in both directions including a stale cache, request lifecycle and expiry, uniform unavailable answers, fail-closed Valkey outage, connect timeout, liveness, worker restart and index rebuild, sanction, deletion and logout enforcement, no content columns); 15 scoring unit tests including a gender-convergence simulation; 5 real-backend Playwright tests (J2 to `match.found`, cancel, J8 request to accepted call, Invisible recipient, guest refusal). Full suites are in the CHANGELOG entry.
- **Open issues tracked before Phase 6 is fully closed (owner list, 2026-12-17):** (1) intermittent failure of the Phase 5 saved-user toast real-backend test (1 run in 6 failed; the timing race is to be investigated, not ignored); (2) matching throughput and concurrency under load are unmeasured; (3) a disconnected user can stay queued for about 25 s; (4) session revocation ends matching even when another live session exists; (5) reconnection of a reserved call is deferred to Phase 7; (6) as of 2026-12-17 GitHub Actions had not run for Phase 6. The OD-06, OD-16, OD-25, OD-33 and timeout values stay provisional and are not permanent product decisions. **Update 2026-12-18:** items (2) and (6) are answered by the capacity baseline and CI; the current list is in the closure audit, section 8.
- **Phase 5 toast test investigation (2026-12-17):** the one failure (1 of 6 full real-backend runs, after Phase 6 was added) was **not reproduced**: 20 isolated runs, 8 consecutive full suites in one stack, 20 further isolated runs after the change below, a run with the watcher page CPU-throttled 20x, and a run with the watcher's WebSocket handshake delayed 6 s all passed. Reading the path found no defect: a heartbeat cannot overwrite a lease's visibility (the connect script keeps the stored value), subscription precedes `session.ready`, reconnect attach/detach of the same identity keeps the subscription, dedup and cooldown keys are per user id and Valkey is emptied with the database. The only genuine gap is in the test: it waited for the watcher socket's creation, not for `session.ready`, and a notification published before the watcher's channel is subscribed is dropped by design (no inbox; already covered by an integration test). The test now waits for `session.ready`. The worker now logs the skip reasons (counts only) when a visibility switch does not notify, so a recurrence is diagnosable. **The root cause is unconfirmed; this is not claimed as fixed.** The failure artifacts of the original run were overwritten by later runs. The closure audit later fixed a related defect (finding A10) that is a possible explanation; the root cause remains unconfirmed.
- **Closure audit (2026-12-17), [docs/closure-audit-phases-5-7.md](docs/closure-audit-phases-5-7.md):** (1) fixed: a reload during a call left the partner in a dead call and the reloaded user could not search (see Phase 7 record); (2) added: the J6 browser test (different languages wait, then match after the 45-second relaxation: matched after 48 s); (3) measured, not a claim: 160 queued users and three concurrent workers on one Codespace were matched exactly once each in about 10 s (`capacity-baseline.test.ts`, numbers in CHANGELOG.md); (4) not done: a long-run starvation simulation; (5) the OD-06, OD-16, OD-25, OD-33 values stay provisional.
- **Known limits:** no load or throughput measurement; relaxation and fallback quality depend on the unset OD-06 values; a vanished user leaves the queue after the presence grace plus the sweep interval (about 25 s) at worst, and a ghost match ends at the 30 s connect timeout; `session.revoked` ends the user's matching participation even if another session of theirs is live (conservative); candidate generation reads at most 300 entries per seeker; reconnect resume of a RESERVED call is not implemented (Phase 7); as of 2026-12-17 GitHub Actions had not run. **Update 2026-12-18:** a capacity baseline now exists and GitHub Actions passed on pull request 1.

## Phase 7 — WebRTC Video Calling, Camera Enhancements, Live Chat and Recent Users

**Status:** **Closed by owner approval (2026-12-20)**, with exceptions to section 4.3, rule 6. Merged into `main` in pull request 1 (`4938a66`). Evidence and open items: [docs/closure-audit-phases-5-7.md](docs/closure-audit-phases-5-7.md), sections 9 to 12. Unticked items below remain unverified. · **Started:** 2026-12-17 · **Closed:** 2026-12-20

### A. Phase overview

- **Purpose:** turn reserved matches into live calls: WebRTC signaling and its authorization, STUN/TURN with short-lived credentials, media capture and permissions, all call controls, the local camera-enhancement pipeline, temporary live chat, and Recent Users.
- **Expected outcome:** matched users see and hear each other peer-to-peer (or through TURN), with all controls and layouts working without interrupting media. Enhancement runs locally with adaptive fallback. Chat works only between the two participants and disappears at call end. Completed-call partners appear in Recent Users for the page session.
- **In scope:** [webrtc-and-media.md](system-design/webrtc-and-media.md), the call lifecycle part of [video-call.md](system-design/video-call.md), [camera-enhancements.md](system-design/camera-enhancements.md), [live-chat.md](system-design/live-chat.md), and the Recent Users part of [saved-and-recent-users.md](system-design/saved-and-recent-users.md).
- **Out of scope:** report intake and moderation (Phase 8). The report button is wired in Phase 8. The block button already works from Phase 4 and ends the call here.
- **Note:** this is the largest phase. Under policy rule 3, it may span several sessions. Recommended internal order: 7.1–7.5 (calls), 7.6–7.7 (controls and layouts), 7.8 (enhancement), 7.9 (chat), 7.10 (recent users).

### B. Prerequisites and dependencies

- **Previous phases:** 6.
- **Architecture:** AD-09, AD-10, AD-11, AD-12, AD-13, AD-15, AD-17.
- **External:** STUN/TURN service in development (per `techstack.md`), with the shared-secret credential mechanism.
- **Blocking decisions:** OD-07 (Next and termination semantics), OD-09 (chat limits and buffer), OD-23 (enhancement techniques, tiers, defaults).
- **Must be decided before launch (not before this phase):** OD-08 (IP exposure policy; the relay-only capability is built here either way), OD-24 (recording wording; no recording path is built).

### C. Detailed implementation tasks

**7.1 Signaling relay and authorization**
- **What:** `signal.offer`, `signal.answer` and `signal.ice_candidate` routed by call ID; the sender must be a participant holding the participation, in an allowed call state; the recipient is derived from the call record; size limits; no payload logging.
- **Why:** AD-09.
- **Behavior:** events for unknown calls, foreign calls or wrong states are dropped with a generic error and a security metric.

**7.2 TURN credential issuer and STUN/TURN integration**
- **What:** per-call, per-participant, time-limited credentials derived from a shared secret; delivered in `match.found`; refresh through call-scoped signaling for long calls; TURN configured to deny relaying to private ranges; a per-call relay-only policy switch (not enabled unless OD-08 decides).
- **Why:** AD-11, product requirement 3.5.

**7.3 Peer Connection Manager**
- **What:** create the peer connection with the server-issued ICE configuration; the offer/answer flow by assigned role; ICE gathering; automatic TURN fallback; `call.connected`; ICE restart on network change; teardown.
- **Why:** product requirement 3.5.

**7.4 Call lifecycle completion**
- **What:** `CONNECTING` → `ACTIVE` on both `call.connected`; `IN_CALL` participant state; the connection-establishment timeout; `call.next` and `call.end` per OD-07; `call.ended` with reasons; the disconnect grace period (call kept while media continues); symmetric termination; Enforcement Listener ending calls on block, sanction, deletion and revocation.
- **Why:** [video-call.md](system-design/video-call.md), AD-17.

**7.5 Media capture and permissions**
- **What:** request camera and microphone only after explicit user action and browser permission; stop capture on leaving the call screen; handle denial per OD-33; device change and unplug handling.
- **Why:** product requirement 3.5 (no activation without permission).

**7.6 Call controls**
- **What:** camera on/off and microphone mute (track enable or disable, plus `call.media_state` and `call.peer_media_state`); switch camera (track replacement, no renegotiation); fullscreen; Next; End Call; network and connection status from peer statistics and connection state; optional `call.quality` metrics.
- **Why:** product requirement 3.5.

**7.7 Live layouts**
- **What:** bind real local and remote streams to the Phase 2 Layout Manager; remote full-screen with local picture-in-picture by default after a match; switching layouts during a call.
- **Why:** product requirement 3.6, AD-13.
- **Behavior:** layout changes never touch the peer connection or capture.

**7.8 Camera enhancement pipeline**
- **What:** frame source, then analysis, lighting correction (exposure, tone, white balance), skin smoothing (face-aware if OD-23 chooses an on-device method), optional beauty mode, and output; the Adaptive Controller with tiers 3 to 0 and hysteresis; one processed track for both the preview and the sender; intensity and off controls stored through Profile & Preferences; GPU-context-loss recovery.
- **Why:** product requirement 3.7.
- **Security and ethics:** fully on-device; no external AI APIs; no skin lightening, whitening, geometry or identity changes, verified by tests.

**7.9 Live chat**
- **What:** the Chat module (membership check through the Call Orchestrator, text-only validation, length and rate limits per OD-09, `clientMsgId` de-duplication, server ordering and timestamps, the bounded call-scoped buffer destroyed at call end or snapshotted per OD-09); `chat.send`, `chat.message`, `chat.ack`, `chat.typing`; client states `sending`, `sent` and `failed` with retry; emoji; copy; auto-scroll; transcript cleared at call end.
- **Why:** product requirement 3.8, AD-10.

**7.10 Recent Users**
- **What:** on `call.ended` for a call that reached `ACTIVE`, issue a recent-entry reference bound to the viewer and page-session ID; the client appends the entry to the in-memory list; the list is kept across navigation and cleared on refresh, exit, logout and account switch; server invalidation of references on logout or account switch; save (registered viewer and registered target) and block from a recent entry.
- **Why:** product requirement 3.9, AD-15.
- **Behavior:** clearing Recent Users never affects Saved Users.

**7.11 Enforcement and observability**
- **What:** call termination consumers; metrics for ICE success, relay share, time to connect, round-trip time and loss, end reasons, chat rejections, and enhancement tier distribution (anonymous); the orphan-call reconciliation job.

### D. Testing and verification

- **Unit:** signaling authorization rules; credential derivation and expiry; chat validation and de-duplication; the Recent Users store lifecycle; Adaptive Controller tier transitions; colour-correction constraints (skin-region hue and chroma preserved within tolerance on reference images).
- **Integration:** two real browser clients connect directly and with forced relay; an ICE restart after a simulated network change; the grace period while the WebSocket drops but media continues; block during a call ending it immediately; chat buffer destroyed at call end.
- **End-to-end:** J2 complete, J5 (Next), J8 complete (request to call), J9 (block part), J13 (Recent Users on refresh and logout).
- **Negative and edge cases:** forged signaling for another call; chat after `call.ended`; chat flood (rate-limited); camera permission denied; device unplugged mid-call; TURN unavailable (`connect_timeout`); both sides pressing Next at once; GPU context loss; extremely weak device (passthrough).
- **Security and privacy:** no media or chat stored server-side; no SDP, ICE or chat in logs; expired TURN credentials refused; TURN refuses private ranges; no ARIL IDs in call or chat payloads.
- **Performance:** enhancement frame budget per tier on reference low, mid and high devices; time to connect; TURN throughput per relayed call.
- **Cross-device manual:** calls between phone, tablet, laptop and desktop in common browsers; layout switching during a call; fullscreen; camera switch on mobile.

### E. Acceptance criteria

- Calls connect directly and through relay, and media never reaches application servers.
- Signaling and chat are accepted only from call participants, as shown by the forgery tests.
- Every control in product requirement 3.5 works, and layout switches never interrupt media.
- Enhancement is on by default, adjustable, can be disabled, runs on the device, degrades to passthrough, and passes the skin-tone preservation tests.
- Chat meets product requirement 3.8, and nothing persists after the call except OD-09 snapshots.
- Recent Users appear only for completed calls and clear exactly as specified.

### F. Deliverables

Signaling relay; TURN credential issuer and development STUN/TURN setup; Peer Connection Manager; full call lifecycle; controls and live layouts; enhancement pipeline; Chat module and UI; Recent Users; tests and device test records; updated system-design implementation status.

### G. Completion checklist

- [x] 7.1 Signaling relay and authorization (completed in closure steps 2 to 7)
- [x] 7.2 TURN credentials and STUN/TURN integration
- [x] 7.3 Peer Connection Manager (completed in closure steps 2 to 7)
- [x] 7.4 Call lifecycle completion
- [x] 7.5 Media capture and permissions
- [x] 7.6 Call controls
- [x] 7.7 Live layouts
- [x] 7.8 Camera enhancement pipeline (completed in closure steps 2 to 7)
- [x] 7.9 Live chat (completed in closure steps 2 to 7)
- [x] 7.10 Recent Users (completed in closure steps 2 to 7)
- [x] 7.11 Enforcement, metrics, reconciliation
- [x] AC: direct and relayed calls; no server media
- [x] AC: signaling and chat authorization
- [x] AC: all controls; uninterrupted layout switches
- [~] AC: enhancement requirements and fallbacks (implemented and tested; device frame budgets unmeasured, see section I)
- [x] AC: chat lifecycle (completed in closure steps 2 to 7)
- [x] AC: Recent Users lifecycle (completed in closure steps 2 to 7)

### H. Risks and unresolved decisions

- **Blocking:** OD-07, OD-09, OD-23.
- **Before launch:** OD-08, OD-24.
- **Related:** OD-17, OD-30 (TURN placement).
- **Risk:** browser and device fragmentation. Mitigation: the device test matrix and tier fallback.
- **Risk:** phase size. Mitigation: the recommended internal order and multi-session continuation (rule 3).

### I. Implementation record (2026-12-17)

**Device testing (2026-12-19, not committed):** partly run on one Android phone, including real calls with a PC participant; it led to fixes in camera switching, permission messages and video frame rate. See [docs/closure-audit-phases-5-7.md](docs/closure-audit-phases-5-7.md) section 10.

**Owner decisions (2026-12-20, not committed):** paused-video notice, camera and microphone release, guest Save, outbox retention, relay-only, TURN host, Caddy routing. See [docs/closure-audit-phases-5-7.md](docs/closure-audit-phases-5-7.md) section 11. Production hosting is not approved.

- **Built (server):** `call-orchestrator/ice.ts` (STUN list, per-call per-participant TURN credentials in the `use-auth-secret` form, relay-only capability), signaling relay with role enforcement (`signal.offer` from the offerer only, `signal.answer` from the answerer only, candidates from either), `call.connected` to `call.active`, `call.next`, `call.media_state` to `call.peer_media_state`, `call.ice_refresh`, `call.quality`, Recent Users entries in `call.ended`, `peerOfRef` (block from inside a call); `modules/chat` (validation, rate and duplicate control, relay, no storage); optional config `STUN_URLS`, `TURN_URLS`, `TURN_CREDENTIAL_TTL_S`, `ICE_RELAY_ONLY` and the optional secret `TURN_SHARED_SECRET`; metrics (signals, chat outcomes, call path and relay share, connect time, RTT, loss, enhancement tier, anonymous); Reference Service `revokeAll` called on logout, login and register; a pinned coturn in the local Compose stack (`dev-secrets` creates its secret).
- **Built (web):** real Media Pipeline, Peer Connection Manager, chat and call controller for real mode (the mocks stay for mock mode); the enhancement pipeline (`services/enhance`); peer camera and microphone state on the remote tile; device-lost notice; block from inside the call is real; the Phase 2 layouts are unchanged and keep one connection and one capture.
- **Rules held:** media is peer to peer or through TURN and never through an application server (the gateway carries SDP and candidates only, 16 KiB frames for signaling and 4 KiB for everything else); signaling and chat are accepted only from a participant of that live call and the peer is derived from the call record; no SDP, candidate, credential or chat text in logs, Valkey values or PostgreSQL (tested); no ARIL ID in any call, chat or recent payload; camera and microphone are requested only from the explicit click and stopped on leaving; enforcement still ends calls with the neutral `ended` reason, and a block gives no recent entry.
- **Provisional launch values (kept provisional by the owner, 2026-12-18):** OD-07 (Next: see open-decisions.md), OD-09 limits (1,000 characters, 10 per 10 s, no buffer as decided), OD-23 (classical techniques, four tiers, defaults), the TURN credential lifetime (1 hour), the 6-hour Recent Users reference lifetime. OD-08 (IP exposure) and OD-24 (recording) are launch decisions: the relay-only switch exists and is off; there is no recording path.
- **Evidence (Codespace `jingle-phase4`, real PostgreSQL and Valkey, two real Chromium contexts with synthetic camera and microphone):** see the verification table in CHANGELOG.md. Direct path: live video and audio both ways, `call.active` for both, chat, Next, Recent Users with save and refresh clearing, block from the call, socket drop and return with media uninterrupted, permission denied. Forced relay (`ICE_RELAY_ONLY=true`, local coturn): the same call and chat and Recent Users tests with the selected candidate pair asserted to be `relay`; the TURN log showed allocations. coturn refused relaying to a 10.x peer until one test address was explicitly allowed (evidence for the private-range rule).
- **Not verified, or deferred (updated by the closure audit, 2026-12-17):** (1) the cross-device manual matrix (phone, tablet, laptop, desktop, browsers other than Chromium, mobile camera switch, fullscreen) and enhancement frame budgets on real low, mid and high devices (the pixel stage was measured on the Codespace CPU only: tier 3 about 15 to 18 ms at the 95th percentile against a 20 ms budget; run it with `JINGLE_BENCH=true`); (2) a real GPU context loss cannot be provoked here (the events were dispatched in a real browser: the call continues and sending resumes; while lost the peer keeps the last frame, the raw camera is not swapped in); (3) TURN throughput per relayed call and a TURN host separate from the application (OD-30); (4) the production TURN configuration (public address, TLS, review of denied ranges); (5) multi-tab behaviour (OD-17): built 2026-12-18, so only the owning tab receives call-scoped events; (6) Recent Users references: bound to the page session since 2026-12-18, and all of a user's references are still invalidated on logout, login and register in any session; (7) as of 2026-12-17 GitHub Actions had not run (the workflow runs on `main` and pull requests only); (8) report is Phase 8. **Resolved by the audit:** ICE restart after an interruption (browser test with the media path blackholed), TURN unavailable (browser test: `connect_timeout`, nobody stuck), the reload orphan (see below). **Update 2026-12-18:** item (7) is resolved for pull request 1; items (5) and (6) are built (closure audit, section 8).
- **Tracked, unchanged:** the Phase 5 saved-user toast test failure remains OPEN with the root cause UNCONFIRMED (see the Phase 6 record). In addition, `identity.test.ts` "no response echoes a password, and no error reveals a stack, a query or a driver message" failed once in a full integration run and passed on every rerun, including alone (57/57); it scans a transcript containing random tokens with the pattern `pg_`, so a chance match is the likely, but UNCONFIRMED, cause.
- **Closure audit findings (2026-12-17), [docs/closure-audit-phases-5-7.md](docs/closure-audit-phases-5-7.md):** (a) a page reload during an active call left the partner in a dead call; fixed: the page that reports `call.connected` is recorded in Valkey (`call:page:<call>:<user>`, removed with the call), and when that page closes and does not return within the presence grace period the call ends (`left` for that user, `peer_left` for the partner); integration tests and a browser test (the partner was told after 12 s); (b) `identity.test.ts` flake root cause established (random tokens matched `pg_`), test fixed; (c) enhancer context-loss comments corrected; (d) new browser tests: ICE restart under a real blackhole, TURN stopped, reload, canvas context events; J6 (Phase 6) added.
- **Closure steps 5 to 7 (2026-12-18):** a call whose media cannot recover ends after 30 s (D5); chat is retransmitted through the reconnect grace period until the partner confirms it (D6); the raw camera is sent while the canvas context is lost (D7); the outbox no longer drops a wake-up that arrives during a pass, failed reservation-hint removals are retried, and the provisional launch values are configurable (D8). Forced-relay TURN was not repeated and physical devices are still untested. OD-33 is decided: both permissions to enter matchmaking, then camera and microphone switched independently, while searching and in a call.
- **Phase 7 does not start Phase 8.** The work was committed after this record was written and is in pull request 1.

---

## Phase 8 — Safety, Moderation and Administration

**Status:** Implemented, with the owner's six decisions of 2026-12-22 built and tested in CI; **not formally closed**: Codespace-only verification (full WebKit, forced relay, real-backend Firefox on the final code), manual testing, the founder bootstrap run and the permission-matrix review are outstanding, and OD-09, OD-18, OD-19, OD-26 and OD-42 are open · **Started:** 2026-12-20 · **Completed:** —

### A. Phase overview

- **Purpose:** implement report intake and moderation, the staff sanction workflow with platform-wide enforcement, the separate admin surface with RBAC, the append-only audit log, configuration management, and the 11 administration modules.
- **Expected outcome:** any user can report a call partner in the 8 categories. Staff review prioritized queues, apply sanctions that take effect everywhere, monitor the platform through aggregate metadata only, manage configuration, and every staff action is audited.
- **In scope:** [reporting-and-moderation.md](system-design/reporting-and-moderation.md) (reports, queues, decisions, sanction enforcement), [admin-dashboard.md](system-design/admin-dashboard.md).
- **Out of scope:** the future ARIL Workspace (Support, Business Development, HR, Social Media, Planning, engineering teams). Only RBAC extensibility is kept.

### B. Prerequisites and dependencies

- **Previous phases:** 4 (blocks, sanctions registry, account lifecycle), 5 (delivery), 6 (participant and call records), 7 (call-participant and recent-entry references, chat buffer).
- **Architecture:** AD-12, AD-17, AD-20.
- **Blocking decisions:** OD-09 (chat snapshot policy), OD-18 (staff identity, MFA, permission split, PII access, bootstrap). **Decided by the owner on 2026-12-22 (all option A):** OD-10 (visual evidence: category and description only), OD-11 (guest sanctions on the original identity, no linkage), OD-12 (underage handling: finding-based decisions, third-party age assurance deferred), OD-20 (retention periods), OD-29 (privacy-first aggregate analytics), OD-32 (keyword rules).
- **Before launch:** OD-26 (legal reporting obligations).

### C. Detailed implementation tasks

**8.1 Report intake (`SubmitReport`)**
- **What:** accept reports with one of the 8 categories and an optional description, using a call-participant or recent-entry reference (the reported identity is resolved on the server); attach a chat snapshot per OD-09 and evidence per OD-10; per-reporter rate limits; `report.created`; available to guests and registered users.
- **Why:** product requirement 3.11.
- **Security:** the reporter is never disclosed to the reported user; evidence is access-restricted.

**8.2 Review queues and prioritization**
- **What:** queues by category and severity; "Suspected underage user" prioritized, with no automatic restriction and a staff finding required for a suspension or ban (OD-12, decided 2026-12-22); backlog metrics.

**8.3 Decision service and sanction enforcement**
- **What:** staff decisions (dismiss, warn, restrict matchmaking, suspend, ban) recorded with reason; sanctions applied through Safety Policy with outbox events; verification that every consumer from Phases 3–7 enforces `sanction.applied` (session revocation, call termination, queue purge, request cancellation, notification suppression); sanction lifting; guest sanctions per OD-11.
- **Why:** AD-17.

**8.4 Guest session avoidance (if adopted)**
- **What:** session-scoped "do not match again" for guests after reporting or skipping, if OD-11 adopts it, enforced as a hard constraint in matchmaking. **Decided 2026-12-22 (OD-11, option A): not adopted beyond the rematch cooldown; no cross-session guest identification.**

**8.5 Admin surface, staff identity and RBAC**
- **What:** a separate admin API surface and origin; staff authentication per OD-18 (MFA recommended); short-lived staff sessions with re-authentication for destructive actions; the role and permission model with Super Admin and Admin per [admin-dashboard.md §3.2](system-design/admin-dashboard.md); server-side permission checks in every operation; RBAC extensible for future roles.
- **Why:** AD-20, product requirement 3.13.

**8.6 Secure founder bootstrap**
- **What:** a one-time, audited provisioning procedure that creates the Super Admin (Aniket Raj) and Admins (Lakshya Singh, Rishi Raj) as data. No credentials in code, documentation or configuration files.
- **Why:** product requirement 3.13.

**8.7 Append-only audit log**
- **What:** record actor, action, target, before and after, reason and time for every staff action, including denied attempts and evidence viewing; tamper evidence (recommended); no role can modify or delete entries; a staff action fails if its audit write fails.

**8.8 Configuration service**
- **What:** versioned, validated runtime parameters (matchmaking weights and windows, rate limits, feature flags, keyword blocklist) with `config.changed`, rollback and audit; the finalized product values (45-second window, gender targets) as defaults whose changes need the permission defined in OD-18.

**8.9 Administration modules in the Admin Console**
- **What:** Platform overview, User management (search by username, email or ARIL ID for permitted staff; status, sanctions, reports; restore and delete), Live monitoring, Matchmaking monitoring, Active-call monitoring (**metadata only**), Reports and moderation, Safety controls (sanctions, emergency matchmaking pause, keyword blocklist), Analytics (OD-29), Notifications (system announcements), Configuration, Audit logs. Admin operations as listed in [admin-dashboard.md §7](system-design/admin-dashboard.md).
- **Behavior:** monitoring modules read aggregates only and are read-only.

**8.10 Wire the user-side report UI**
- **What:** the report button in the call screen, chat panel and Recent Users, with category selection.

### D. Testing and verification

- **Unit:** permission matrix evaluation; sanction scope and expiry; report category validation; configuration validation.
- **Integration:** a sanction applied during an active call ends it and revokes sessions where required; a suspended user cannot queue or log in; underage reports reach the priority queue; chat snapshot attached only within the OD-09 window; a configuration change propagates through `config.changed`; rollback works.
- **End-to-end:** J9 (report and block), J12 (staff moderation).
- **Negative and edge cases:** a report with a foreign or expired reference; report flooding; an Admin attempting a Super-Admin-only action; staff action when the audit store is unavailable (fails); invalid configuration (rejected).
- **Security:** no admin operation is reachable from the user surface or origin; staff session isolation; an audit entry cannot be modified (attempted modification fails); monitoring screens contain no media, chat content or ARIL IDs except in permitted user-management views; evidence access is audited.
- **Manual:** run the founder bootstrap in a test environment; review the permission matrix with the owner.

### E. Acceptance criteria

- Guests and registered users can report in all 8 categories, and the reported identity is always resolved on the server.
- Sanctions take effect across sessions, queue, calls, requests and notifications within the documented latency.
- Every staff action, including denied attempts, appears in the immutable audit log.
- RBAC is enforced on the server, and only holders of `staff.manage` manage staff (decided 2026-12-22, OD-18: the Super Admin and both co-founder Admins hold every permission; ordinary staff do not).
- All 11 administration modules exist, and monitoring shows metadata only.

### F. Deliverables

Moderation module (intake, queues, decisions); sanction enforcement verification; admin API surface; staff authentication and RBAC; founder bootstrap procedure; audit log; configuration service; Admin Console modules; report UI; tests; an updated permission matrix in [admin-dashboard.md](system-design/admin-dashboard.md).

### G. Completion checklist

- [x] 8.1 Report intake
- [x] 8.2 Review queues and prioritization
- [x] 8.3 Decisions and sanction enforcement
- [x] 8.4 Guest session avoidance: decided not to adopt cross-session identification (OD-11, 2026-12-22); sanctions on the original guest identity, rate limits, evasion accepted
- [x] 8.5 Admin surface, staff identity, RBAC
- [x] 8.6 Secure founder bootstrap
- [x] 8.7 Append-only audit log
- [x] 8.8 Configuration service
- [x] 8.9 Administration modules
- [x] 8.10 User-side report UI
- [x] AC: reporting for all users and categories
- [x] AC: sanctions enforced everywhere
- [x] AC: complete immutable audit
- [x] AC: server-side RBAC
- [x] AC: 11 modules, metadata-only monitoring

### H2. Formal closure (2026-12-23)

**Closed by the owner on 2026-12-23.** All five acceptance criteria are implemented and pass the automated tests (CI on `main`); the owner's instruction is recorded as acceptance of the permission matrix and of the exceptions below. The matrix document carries no handwritten signature.

**Owner-accepted exceptions (carried forward, not verified):** (1) the founder bootstrap has not been run and no real staff account exists; it is an owner action before any real use; (2) real-backend Chromium, Firefox, WebKit and forced-relay runs on the final code, and the two integration tests that fail only on the Windows host, are verified on Linux or CI later ([docs/linux-verification.md](docs/linux-verification.md)); (3) the 16 manual device checks are not run ([docs/manual-test-checklist.md](docs/manual-test-checklist.md)); (4) pre-launch gates stay open ([docs/pre-launch-gates.md](docs/pre-launch-gates.md)): legal review, jurisdiction and region, age assurance, backup restore test, RPO and RTO.

### I. Implementation result (2026-12-21)

Requirement by requirement, with files, tests and exact results: [docs/phase-8-checklist.md](docs/phase-8-checklist.md). Migration 0014; staff API under `/admin/v1` on its own port and origin; Admin Console with 11 modules; reports, warnings and announcements in the web app. Verified in a Codespace: `npm run ci` 562 passed; integration 339 of 339; real-backend browser journeys J9 and J12 in Chromium, Firefox and WebKit. **Not repeated on the final code:** the full WebKit and forced-relay runs (Codespace billing block). **Owner actions:** review the permission matrix; create the three founder accounts with `npm run admin:bootstrap`.

**Update 2026-12-22, the owner's six decisions (all option A), built on branch `phase8-owner-decisions` (pull request 2):** OD-10 category and description only; OD-11 sanctions on the original guest identity with no linkage; OD-12 finding-based decisions and the 18+ self-attestation; OD-20 retention schedule with hourly bounded cleanup (migration 0015); OD-29 aggregate analytics with a threshold of 5; OD-32 keyword rules. Verified on GitHub Actions: unit and web 576 passed; integration 359 of 359; real-backend Chromium 38 passed, 3 skipped; mock UI 24 passed. Details: [docs/phase-8-checklist.md](docs/phase-8-checklist.md). **Closure attempt (2026-12-22):** a local Docker run (PostgreSQL 16, Valkey 8, no EdgeFlow or TURN) applied migrations 1 to 15 and ran the integration suite: 351 passed, 2 failed, 9 skipped, plus `edgeflow.test.ts` unable to start; both failures reproduce on the commit before this work and are host limits (capacity, Windows has no SIGTERM). The permission matrix, the decision brief for OD-09, 18, 19, 26 and 42 and the third-party age-assurance review, and a manual test checklist are in `docs/`. **Phase 8 is not closed:** owner decisions and sign-off, real-backend Firefox/WebKit/relay runs, manual device checks and the founder bootstrap remain.

**Update 2026-12-22, the owner's second set of decisions (OD-09, 12, 18, 19, 26, 42), branch `phase8-final-decisions`:** founders unrestricted with departments as default focus (migration 0016, `FOUNDER_PERMISSIONS`, `administration.departments`); purge anonymizes the reporter of reports the purged account filed and deletes blocks both ways (OD-19); chat limits as a sliding window (OD-09); backup, jurisdiction and age-assurance recorded as policy and pre-launch gates (OD-42, OD-26, OD-12), nothing deployed. Local Docker: migrations 1 to 16 apply on an empty database and on top of 15; integration 363 passed, 2 failed (host limits, identical on the commit before this work), 9 skipped; unit and web 586 passed, 1 skipped; mock UI 24 passed; dependency audit 0 vulnerabilities. **Phase 8 is still not closed**: see [docs/phase-8-closure-assessment.md](docs/phase-8-closure-assessment.md).

**Closure review (2026-12-22):** the permission matrix was reviewed route by route and two tests were added (integration 362 of 362 on commit `ab1c454`). **Acceptance criteria:** all five are verified by automated tests (Codespace runs on the earlier code and CI on this code); none was manually verified on devices. **Not verified:** the Codespace suites (it still cannot start, HTTP 402), the full WebKit, Firefox and forced-relay runs on this code, manual tests, a real founder bootstrap ([instructions](docs/founder-bootstrap.md); no founder account exists), and the owner's sign-off of the permission matrix. Operational-log and backup retention are policy only. **Phase 8 is not formally closed.** Phases 9 and 10 are not started.

### H. Risks and unresolved decisions

- **Blocking:** OD-09, OD-18 (and OD-19, OD-42 for the parts of the retention decision that depend on them). OD-10, OD-11, OD-12, OD-20, OD-29 and OD-32 were decided on 2026-12-22.
- **Before launch:** OD-26, and the third-party age-assurance review of OD-12.
- **Risk:** insider misuse of user data. Mitigation: least privilege, audit of search and evidence access.
- **Risk:** guest ban evasion (F-24). Accepted by the owner (OD-11, 2026-12-22): rate limits only, no address or device linkage.

---


---

## Phase 9 — Integration, Data Lifecycle, Security and Comprehensive Testing

**Status:** In Progress · **Started:** 2026-12-23 · **Completed:** —

- **Milestones:** the baseline audit (requirements cross-check and current-state review, read-only) was completed on 2026-12-23. **Implementation has not started.** No task or acceptance criterion below is complete. The OD-27 provisional targets were approved on 2026-12-23 ([docs/phase-9-od27-decision.md](docs/phase-9-od27-decision.md)).

### A. Phase overview

- **Purpose:** prove that the complete system works end to end, is secure, meets performance and recovery expectations, and handles data correctly over its whole lifecycle, in a production-like **staging** environment.
- **Expected outcome:** all end-to-end journeys pass; the security review is complete with no open critical or high findings; load, failure and recovery tests pass against the targets in OD-27; retention, purge and reconciliation jobs are complete and verified.
- **In scope:** staging environment provisioning (non-production), end-to-end test suites, security testing, performance and load testing, failure and chaos testing, retention jobs per OD-20, the backup and restore drill, accessibility and cross-device testing, documentation reconciliation.
- **Out of scope:** production infrastructure and launch (Phase 10). New features are out of scope: defects found here are fixed, while missing features go back to their owning phase's documentation as a deviation.

### B. Prerequisites and dependencies

- **Previous phases:** 1–8 completed and verified.
- **Architecture:** all ADs, especially AD-03, AD-12, AD-14, AD-16, AD-17, AD-21.
- **External:** a staging environment built from the approved technology stack, a TURN service reachable from test networks, a load-generation capability.
- **Blocking decisions:** OD-20 (retention periods; decided 2026-12-22), OD-27 (SLOs, RPO, RTO), OD-42 (backup method, needed for the restore drill). OD-35 was decided at G2 (Caddy); staging must use the production edge.
  - **OD-27 (2026-12-23): partially decided.** Provisional targets are approved (see 9.5 to 9.7 and [docs/phase-9-od27-decision.md](docs/phase-9-od27-decision.md)); **validation is pending**. Availability, time to match and call setup success have **no approved target** and none is inferred.
  - **OD-42** (backup method and location) stays open and remains a dependency of the disaster-recovery drill (9.7). **OD-41** (hosting provider) stays open.
- **Related:** OD-28 (ephemeral durability behaviour under failover), OD-38 (EdgeFlow maintenance); both remain open.

### C. Detailed implementation tasks

**9.1 Staging environment**
- **What:** a production-like, non-production environment per `techstack.md`, with production configuration semantics (the placeholder disabled), synthetic data only, and the admin surface restricted. It includes the full edge:
- the entry proxy (OD-35) with TLS, the API-path rewrite to EdgeFlow, overwriting of `X-Forwarded-For`, per-source limits, and **blocking of `/services`, `/metrics`, `/health` and `/echo`**;
- one EdgeFlow instance with the production configuration;
- the WebSocket path straight to the Realtime Gateway.

- **Follow-up (2026-12-24):** staging CI jobs (entry proxy, full Compose stack on Linux, arm64 build and smoke run) are written but have not run; the entry proxy build is pinned and the module check is part of the build. Nothing is ticked.
- **Progress (2026-12-23, first batch; not complete, no acceptance item ticked):**
  - Done in the repository: the staging definition [infra/staging](infra/staging/README.md) (Compose topology, Caddy entry proxy with the rules above, EdgeFlow staging configuration, server and edge images, secrets and internal-TLS tooling); 24 unit tests (`staging-config.test.ts`, in CI); a live entry-proxy check (`npm run staging:verify-edge`, 20 checks passed locally against fake upstreams, not in CI); a running-stack check (`npm run staging:verify-stack`, 18 checks passed locally for PostgreSQL, Valkey, migrations and the three roles, not in CI).
  - **Not done:** no staging environment exists. Nothing is deployed or provisioned (Cloudflare Free and Oracle Cloud Always Free are the approved preferred direction, OD-41 still open); EdgeFlow, the `register` job and the proxy container were not run in the stack (the EdgeFlow and web-build image builds did not complete on the development machine: network stalls); TURN, arm64 and a Linux host have not been exercised; restricting the admin surface behind a real staff path is gate G-10.

**9.2 Data retention and lifecycle jobs**
- **What:** retention jobs for every data class in [data-lifecycle.md §3.1](system-design/data-lifecycle.md) per OD-20 (reset tokens only if reset has been enabled under OD-34; expired sessions, resolved requests, reports, moderation records, audit logs, operational logs, analytics); backup ageing consistent with deletion; the deletion reconciliation job.
- **Why:** product requirement 3.12, AD-21.

- **Progress (2026-12-26, implementation in review; no acceptance item ticked, not verified on Linux CI at the time of writing):**
  - Audited per data class ([docs/testing/data-lifecycle-audit-9-2.md](docs/testing/data-lifecycle-audit-9-2.md)). OD-20 retention for requests, reports, sanctions, audit, metrics and outbox events, and the OD-19 purge, already existed and are tested; they were not duplicated.
  - Added: the deletion and lifecycle reconciliation job (`roles/workers/lifecycle-reconciler.ts`, every 5 minutes, bounded, idempotent, multi-instance safe, fails closed, never touches an active account), run and lifecycle metrics for every retention, purge and expiry loop (`job-runner.ts`), `social.evictBlockCache`, and 13 integration tests (`phase9-lifecycle.test.ts`) including the 30-day registered-session boundary, guest expiry, absence of reset and chat/call storage, reconciliation cases and the cross-module deletion audit.
  - **Not implemented, by design:** operational-log and backup retention (policy only; OD-41 and OD-42 are open and no provider exists). **Not done:** the backup ageing check and the restore drill (9.7).
  - Implementation status: done in code. Verification status: local integration run green except the known Windows-only failures; CI and real staging NOT VERIFIED.

**9.3 End-to-end journey suite**
- **What:** automated end-to-end tests for journeys J1–J13 in [overview.md](system-design/overview.md) across two or more real clients, including the account deletion audit (every module removes or hides the user as specified, and the purge after 30 days removes personal data and tombstones the ARIL ID).

- **Progress (2026-12-26, implementation in review; no acceptance item ticked):** [docs/testing/j1-j13-traceability.md](docs/testing/j1-j13-traceability.md) maps J1 to J13 to their tests. New real-backend specs (`apps/web/e2e-real/phase9-journeys.spec.ts`): J2 with two guests, J7 and J10 (save from the UI, one toast, none after Invisible), J11 purge after an accelerated 30 days with the identity retired and not reused, J13 tab exit and logout. They have **not yet run** at the time of writing; the Linux CI job is the first run. The deletion audit across all modules, with the accelerated purge, restoration and stale-event checks, is in `phase9-lifecycle.test.ts`. **No journey has been run against a real public staging environment: NOT VERIFIED.**

**9.4 Security assessment**
- **Progress (2026-12-27, implementation in review in PR #12; no acceptance item ticked):** [docs/security/phase9-4-security-assessment.md](docs/security/phase9-4-security-assessment.md). Every staging image is now scanned in CI with the strict gate; the server, PostgreSQL, Valkey and TURN images were rebuilt with 0 CRITICAL and 0 HIGH, the Caddy exception is unchanged, scoped to the entry proxy and its expiry is tested; new authorization and real Valkey outage tests. The one HIGH in the EdgeFlow image (CVE-2026-150246, `login`/`passwd`) was fixed with an owner-approved derived image (unmodified pinned build plus the Ubuntu update); all six images show 0 CRITICAL and 0 HIGH apart from the Caddy exception. The identifier-leak scan and a full privilege matrix were not redone.
- **What:** verification against every threat in [security.md §3.2](system-design/security.md); authorization tests for every operation and event; an identifier-leak scan across all client-visible output; Invisible-presence parity tests; a dependency and secret audit; penetration testing (internal or external, as the owner decides); fixing all critical and high findings.

**9.5 Performance and load testing**
- **Progress (2026-12-27, implementation in review in PR #12; no acceptance item ticked):** reproducible synthetic harness `tools/performance/perf.mjs` and workflow `performance.yml` (separate from normal CI). Linux CI result against the provisional OD-27 objectives: API p50/p95/p99 4.5/7.9/35.2 ms at 100 req/s sustained with 0 errors; 1,000 concurrent WebSockets; server-boundary delivery p95 ≤ 5 ms; presence propagation p95 0.59 s; process recovery under 1 s; outbox drain 15 s. Single host, loopback, no TURN or WebRTC media; see [the report](docs/testing/phase9-5-performance-report.md) and [methodology](docs/testing/phase9-5-load-test-methodology.md). TURN relay load was not tested.
- **What:** concurrent connections per gateway, matchmaking under target queue sizes with multiple workers, the reservation conflict rate, chat and signaling throughput, notification fan-out, TURN relay throughput, and login throughput, against the OD-27 targets.
- **Approved OD-27 objectives to validate (2026-12-23, provisional):** API latency p50 ≤ 100 ms, p95 ≤ 250 ms, p99 ≤ 500 ms; realtime delivery latency p95 ≤ 200 ms (server boundary, excluding client internet and WebRTC media); presence propagation ≤ 2 seconds; 1,000 concurrent connected users; 100 requests/second sustained API throughput.
- **Record for every run:** workload, infrastructure, duration, percentiles, throughput, errors and resource utilization.
- **Not targets:** availability, time to match and call setup success have no approved objective and none is invented here.

**9.6 Failure, chaos and recovery testing**
- **What:** every row of the failure-mode catalogue in [observability-and-recovery.md §10.1](system-design/observability-and-recovery.md): instance crashes, ephemeral-store failover with `session.resync`, durable-store failover, bus outage, TURN outage, outbox lag (no email provider exists in the initial release, AD-25); reconciliation jobs repairing drift.
- **Approved OD-27 objectives to validate (2026-12-23, provisional):** process recovery in 30–60 seconds (measured separately for the HTTP API, the Realtime Gateway and the Background Workers); outbox backlog drained within 5 minutes after the affected services recover.
- **Record:** actual recovery times, data loss and duplicate side effects.

- **Progress (2026-12-27, PR #13, implementation in review; no acceptance item ticked):** failure-injection harness and 13 scenarios in `tools/reliability/` (PostgreSQL, Valkey, API, Gateway, Workers, outbox, graceful shutdown); readiness probes are bounded (2 s) and dependency availability metrics exist; inventory in [docs/reliability/phase9-6-failure-mode-inventory.md](docs/reliability/phase9-6-failure-mode-inventory.md), results in [docs/reliability/phase9-6-recovery-results.md](docs/reliability/phase9-6-recovery-results.md). **Not covered:** TURN outage, EdgeFlow upstream outage in the staging stack, DNS, orchestrator restart and detection time (no such infrastructure exists). Process-recovery times are the harness restarting at once and are NOT orchestrator recovery.

**9.7 Backup and disaster-recovery drill**
- **What:** a durable-store point-in-time restore in staging measured against RPO and RTO; restore of configuration and audit log integrity; runbooks validated.
- **Approved OD-27 objectives to validate (2026-12-23, provisional):** RPO ≤ 15 minutes (maximum acceptable loss of committed durable data); RTO ≤ 4 hours (maximum acceptable time to restore service). Also validate durable-store restoration, configuration restoration, audit-log integrity and the purge reconciliation after a restore.
- **Blocked** until the backup method and location exist under OD-42. Approving the objectives does not mean any backup or restore capability exists.

- **Progress (2026-12-27, PR #13, implementation in review; no acceptance item ticked):** provider-neutral backup, verification and disposable-target restore (`tools/backup/`), the ARIL high-water-mark restore command, an encrypted disaster-recovery drill and a combined 9.6 + 9.7 drill on disposable containers with synthetic data, in [docs/reliability/phase9-7-backup-restore-disaster-recovery.md](docs/reliability/phase9-7-backup-restore-disaster-recovery.md). **Still BLOCKED:** a real backup schedule, ageing and deletion, off-site storage, key custody, a restore from an external location, and any production RPO/RTO measurement (OD-41, OD-42 open). Local drill timings are not the production RTO.

**9.8 Cross-device, browser and accessibility testing**
- **What:** the device and browser matrix for calls, layouts, enhancement tiers and the responsive UI; an accessibility audit.

- **Progress (2026-12-28, PR #14, implementation in review; no acceptance item ticked):** a 9-viewport, 3-engine responsive, accessibility and keyboard matrix and workflow (`device-matrix`), five defects fixed (dialog focus restoration, missing `h1` on two page kinds, slider target size, 320 px overflow in Firefox and WebKit, blank page without `MediaStream`), a manual device checklist, and [the report](docs/testing/phase9-8-device-accessibility-report.md). **Not done:** every physical-device check (the 16 manual checks stay open; none is claimed), a screen-reader pass, and the owner decisions on an error boundary and on a dark theme. Emulated viewports and Playwright's WebKit are not device or Safari evidence.

**9.9 Observability completeness**
- **What:** dashboards and alerts for every metric area; alert tests (each alert fires in a simulated condition); log redaction re-verified.

- **Progress (2026-12-28, PR #14, implementation in review; no acceptance item ticked):** outbox dead, blocked and store-reset visibility metrics, observability tests (cardinality, log shape, correlation, a sensitive-log source scan, redaction), the alert catalogue (approved versus proposed; no availability target invented), health and readiness audit, and the EdgeFlow integration verification with controlled outage drills in the CI staging-stack job ([observability report](docs/operations/phase9-9-observability-report.md), [EdgeFlow report](docs/operations/phase9-9-edgeflow-integration-report.md)). **Not done:** dashboards (no collector, blocked on OD-41), alerts firing in a simulated condition, backup-age visibility (OD-42), request-id propagation into outbox events, real staging evidence. Local-topology evidence is not staging evidence.

**9.10 Documentation reconciliation**
- **What:** update every system-design document's *Implementation status*; record deviations; confirm that `PRD.md`, `architecture.md`, `techstack.md` and `database.md` match the built system.

- **Progress (2026-12-28, PR #15, implementation in review; no acceptance item ticked):** Phase 9 evidence reconciled in [docs/acceptance/phase9-10-evidence-reconciliation.md](docs/acceptance/phase9-10-evidence-reconciliation.md) and the [final acceptance matrix](docs/acceptance/phase9-final-acceptance-matrix.md). **Not done:** the line-by-line audit of every system-design *Implementation status* and of `PRD.md`, `architecture.md`, `techstack.md`, `database.md`.

**9.11 EdgeFlow integration, load and failure testing**
- **What:** on staging, and on a host sized like production ([edgeflow-integration-assessment.md](edgeflow-integration-assessment.md) §6.3):
  - **Integration:** API journeys through the entry proxy and EdgeFlow; `X-Request-Id` end to end; correct client address and scheme handling in the API; registry token enforcement; the public denial of `/services`, `/metrics`, `/health` and `/echo`.
  - **Load:**
    - the HTTP API mix with session cookies, measuring the latency EdgeFlow adds against a direct path;
    - EdgeFlow's CPU and memory use next to the other services;
    - concurrent WebSocket connections on the bypass path, combined with the HTTP load.
  - **Failure:**
    - API instance killed and hung, checking the effect of the upstream timeout;
    - **EdgeFlow restarted**: measure the HTTP outage window and confirm no WebSocket is closed;
    - registry PostgreSQL outage: fast `503`, recovery without restart;
    - a rolling API deploy with `draining`: zero failed requests;
    - entry-proxy reload with open WebSockets.
  - **Supply chain:** EdgeFlow image digest pinned and scanned; EdgeFlow's test suite passing for the pinned version.
- **Image scanning (owner decision 2026-12-26):** the server, PostgreSQL, Valkey and EdgeFlow images are scanned for vulnerabilities in CI, as the staging entry proxy image already is (Trivy gate in the staging-edge job, infra/staging/README.md), before production readiness. The web application's npm audit stays a separate dependency check.
- **Why:** AD-26. EdgeFlow's published benchmarks were measured on a different machine and workload, so they are not Jingle capacity figures.

- **Progress (2026-12-28, PR #14 and PR #15, implementation in review; no acceptance item ticked):** local-topology verification in CI (`npm run staging:verify-edgeflow`): routing, internal-path privacy, correlation id, oversized bodies, EdgeFlow, API, Gateway and PostgreSQL outages with recovery, a WebSocket surviving an EdgeFlow and an API outage, a hung API bounded by the upstream timeout, EdgeFlow's added latency, the derived image scan (0 CRITICAL, 0 HIGH). **Not done:** staging on a production-sized host (OD-41), EdgeFlow CPU and memory under load, EdgeFlow's own test suite, zero-failure rolling deploy under load. Reports: [docs/operations/phase9-9-edgeflow-integration-report.md](docs/operations/phase9-9-edgeflow-integration-report.md).

### D. Testing and verification

This phase **is** the comprehensive test phase. In addition to 9.3–9.9:

- **Regression:** the full unit and integration suites of Phases 1–8 pass in CI and against staging.
- **Negative:** fuzzing of HTTP inputs and real-time event schemas.
- **Privacy:** verify that no permanent chat storage exists, no media path exists, and no sensitive fields appear in logs, using storage and log inspection.
- **Manual:** an exploratory test session by the owner covering guest and registered journeys on mobile and desktop.

### E. Acceptance criteria

- Journeys J1–J13 pass end to end in staging.
- No open critical or high security findings.
- Performance meets the OD-27 targets, or deviations are approved by the owner.
- Every failure mode recovers as documented, and the DR drill meets RPO and RTO.
- Retention and purge jobs are verified for every data class.
- Documentation matches the implementation.
- The EdgeFlow integration, load and failure tests in 9.11 pass, and EdgeFlow's internal paths are unreachable from the internet.

### F. Deliverables

Staging environment; EdgeFlow integration, load and failure test report; retention and reconciliation jobs; the end-to-end suite; security assessment report and fixes; load and chaos test reports; DR drill report; device and accessibility reports; dashboards and alerts; reconciled documentation.

### G. Completion checklist

- [ ] 9.1 Staging environment
- [ ] 9.2 Retention and lifecycle jobs
- [ ] 9.3 End-to-end journey suite
- [ ] 9.4 Security assessment and fixes
- [ ] 9.5 Performance and load testing
- [ ] 9.6 Failure and recovery testing
- [ ] 9.7 Backup and DR drill
- [ ] 9.8 Cross-device and accessibility testing
- [ ] 9.9 Observability completeness
- [ ] 9.10 Documentation reconciliation
- [ ] 9.11 EdgeFlow integration, load and failure testing
- [ ] AC: all journeys pass
- [ ] AC: no critical or high findings
- [ ] AC: performance targets met or approved
- [ ] AC: recovery and DR verified
- [ ] AC: retention verified
- [ ] AC: documentation reconciled
- [ ] AC: EdgeFlow tests pass; internal paths not public

### H. Risks and unresolved decisions

- **Blocking:** OD-20 (decided 2026-12-22), OD-27 (partially decided 2026-12-23; validation pending), OD-42 (open).
- **Related:** OD-28 (open), OD-38 (open), OD-41 (open).
- **Risk:** defects that need architecture changes. Mitigation: policy rule 8 (stop and propose).
- **Risk:** staging differs from production. Mitigation: the same configuration semantics and infrastructure definitions.

---

## UI Redesign — dedicated post-Phase-9 activity (not a numbered phase)

**Status:** In Progress (PR open for owner review, not merged) · **Started:** 2026-12-28 · **Completed:** —

- **What this is:** the owner authorized the UI design and implementation work while **Phase 9 stays OPEN** (an owner-approved sequencing choice recorded as OD-UI-01; it is not a waiver of any Phase 9 acceptance criterion). It is tracked here as its own activity so that it is not mistaken for Phase 9 or Phase 10 work.
- **Unchanged:** Phase 9 remains OPEN with the blockers in [docs/acceptance/phase9-final-acceptance-matrix.md](docs/acceptance/phase9-final-acceptance-matrix.md). OD-41 and OD-42 remain OPEN. Phase 10 has not started. Nothing was deployed and no infrastructure was provisioned.
- **Scope:** dark theme by default with an optional bright theme, built from the two reference PDFs in `assests/` (`Jingle_Mingle_Dark_Design.pdf`, `Jingle_Mingle_Bright_Design.pdf`); responsive layouts from 320 px phones to 2560 px monitors; the existing screens, call screen and Admin Console restyled without changing functionality, wording locked by the owner, permissions or the data model.
- **Documents:** [docs/ui-design/reference-analysis.md](docs/ui-design/reference-analysis.md), [docs/ui-design/design-system.md](docs/ui-design/design-system.md), [docs/ui-design/responsive-validation.md](docs/ui-design/responsive-validation.md).
- **Owner decisions this work needs (none decided by Claude):** **OD-UI-02** whether the chosen theme may be remembered in the browser (one `localStorage` key, `jm-theme`, written only after the person chooses; an exception to AD-15; without approval the theme resets to dark on every visit); whether to add the PDF items that are new product behaviour (a "Text chat only" mode, swipe-up for Next, a live text strip, a Profile button); and review and merge of the UI pull request.

---

## Phase 10 — Production Deployment and Launch

**Status:** Not Started · **Started:** — · **Completed:** —

### A. Phase overview

- **Purpose:** provision production, deploy the verified system, satisfy the launch-readiness gates (including the age-assurance and legal decisions), and launch with monitoring and on-call support.
- **Expected outcome:** Jingle Mingle runs in production with real online counts, regional TURN, backups, alerting and runbooks. Founders' admin accounts are provisioned securely, and post-launch monitoring confirms healthy operation.
- **In scope:** production infrastructure per `techstack.md` and OD-30, secrets, deployment pipeline, production data stores with backups, the TURN fleet, observability, launch readiness, rollout, post-launch hypercare.
- **Out of scope:** new features; the ARIL Workspace.

### B. Prerequisites and dependencies

- **Previous phases:** 9 completed and verified.
- **External:** production hosting, the TURN fleet, secrets handling and monitoring, all per the approved `techstack.md`. No email delivery in the initial release (AD-25). The entry proxy (OD-35) and one EdgeFlow instance (AD-26).
- **Must be resolved before launch:** OD-08 (IP exposure policy), OD-12 (age-assurance safeguards; required by product requirement 3.1 before public launch), OD-21 (the parts still open, including the squatting effects of unverified email), OD-24 (recording wording), OD-26 (jurisdiction, residency, legal reporting obligations), OD-27 (partially decided; see the two categories below), OD-30 (topology and TURN placement, including whether the reduced availability of the initial free-tier deployment is acceptable for launch), OD-34 (account recovery: approve a method or explicitly accept launching without one), OD-38 (who maintains EdgeFlow and applies its security updates), OD-41 (hosting providers verified against the ₹0 target and the stack's needs), OD-42 (backups). The pre-launch privacy and safety set named in [open-decisions.md §9](system-design/open-decisions.md) must be closed.
- **OD-27 is partially decided.** Its 13 provisional objectives approved on 2026-12-23 must be validated during Phase 9 before Phase 10 launch readiness. Service availability, time-to-match and call-setup-success targets remain unspecified; the Product Owner / Founder must explicitly decide these before Phase 10 launch-readiness approval. OD-41 and OD-42 must also be resolved sufficiently to implement and verify production backup and restore capability. Two categories:
  - **Category 1, approved provisional objectives (awaiting Phase 9 validation):** API latency p50 ≤ 100 ms, p95 ≤ 250 ms, p99 ≤ 500 ms; realtime delivery p95 ≤ 200 ms; presence propagation ≤ 2 seconds; 1,000 concurrent connected users; 100 requests/second sustained; process recovery 30–60 seconds; outbox drainage ≤ 5 minutes; RPO ≤ 15 minutes; RTO ≤ 4 hours; zero open critical and zero open high security findings. Phase 10 must not treat approval alone as successful validation ([docs/phase-9-od27-decision.md](docs/phase-9-od27-decision.md)).
  - **Category 2, outstanding owner decisions:** service availability, time-to-match and call-setup-success rate have no approved target. **Decision owner: Product Owner / Founder. Decision deadline: before Phase 10 launch-readiness approval.** No value or default threshold is proposed or assumed here.

### C. Detailed implementation tasks

**10.1 Production infrastructure**
- **What:** provision every deployable unit in [deployment-and-scalability.md §3.1](system-design/deployment-and-scalability.md) per `techstack.md` and OD-30: content delivery, Edge Gateway, at least two instances of each runtime role across failure domains, the network-restricted admin surface, the durable store with replica and point-in-time recovery, the highly available ephemeral store, the event bus, the regional TURN fleet, and network segmentation.
- **Note:** the revised [techstack.md](techstack.md) proposal starts public deployment on one VPS. That does not meet this task's availability shape ([deployment-and-scalability.md §10](system-design/deployment-and-scalability.md)). Before launch, the owner either provisions this shape or explicitly accepts the reduced availability under OD-27 and OD-30. In both cases, off-host backups, a tested restore and documented recovery steps are required.
- **EdgeFlow deployment (AD-26):**
  - one EdgeFlow instance on the private application network, with no public port, and a restart policy;
  - its registry in a separate production database with a least-privilege user;
  - the production configuration per [techstack.md](techstack.md) §5A: round robin, connection counting off, cache off, per-IP rate limiting off, no Redis, metrics internal only, admin token mandatory;
  - the entry proxy forwards only the API routes and **blocks `/services`, `/metrics`, `/health` and `/echo`** from public access;
  - HTTP API instances registered by deploy tooling;
  - Background Workers not registered;
  - WebSocket, STUN, TURN and media bypass EdgeFlow.

**10.2 Secrets and configuration**
- **What:** production secrets in secrets management (TURN shared secret, store credentials, signing material, the EdgeFlow registry admin token and registry database password; no email credentials in the initial release, AD-25); rotation procedures; the production profile with the placeholder guard verified at startup.

**10.3 Deployment pipeline**
- **What:** an automated, reproducible deployment from CI with rolling updates, connection draining for the Realtime Gateway, rollback, and environment promotion from staging to production. Runs only with owner authorization. **Graceful API deployment through EdgeFlow:**
  1. register the new API instance;
  2. wait until it is routable;
  3. mark the old instance `draining`;
  4. wait for in-flight requests to finish;
  5. stop and deregister it;
  6. clean up stale registrations.
  
  EdgeFlow itself is updated by replacing its single instance, which causes a brief HTTP API outage. That outage is announced or scheduled; WebSocket sessions are unaffected.

**10.4 Production observability and on-call**
- **What:** production dashboards and alerts, the on-call rota and escalation, runbooks (failover, mass session revocation, key rotation, matchmaking pause, incident communication). **EdgeFlow monitoring and failure recovery:**
- an internal scrape of EdgeFlow metrics;
- alerts on EdgeFlow health, the 5xx ratio, circuit-breaker trips, an empty routable set and registry unavailability;
- runbooks for EdgeFlow restart, admin-token rotation, registry repair (stale or missing instances) and rollback of the EdgeFlow image.

**10.5 Launch-readiness review**
- **What:** confirm the pre-launch decisions in B are resolved and implemented; age-assurance safeguards in place as decided under OD-12; legal texts (terms, privacy notice, self-declaration wording); the moderation staffing plan; Phase 9 reports accepted; a security sign-off.

**10.6 Founder admin provisioning**
- **What:** run the audited bootstrap procedure in production for the Super Admin and the two Admins; enforce MFA per OD-18.

**10.7 Rollout and smoke testing**
- **What:** deploy; production smoke tests (age gate, guest match and call through TURN and directly, chat, report, admin login); a staged rollout if OD-30 defines one; verify the real online counter.

**10.8 Post-launch hypercare**
- **What:** a defined hypercare period monitoring time-to-match, call success, relay share, reports and errors; a defect triage process; the first DR backup verification in production.

**10.9 Launch documentation**
- **What:** final `CHANGELOG.md` release entry, `summary.md` launch entry, an operations handbook, and an updated `memory.md`.

### D. Testing and verification

- **Smoke:** the production smoke suite in 10.7.
- **Integration:** TURN reachability from multiple regions and networks; backups running and copied off-host.
- **Security:** the production configuration audit (no debug flags, placeholder off, admin surface restricted, TLS everywhere, secrets not in images or configuration files); a final external scan.
- **Performance:** a production capacity check against the expected launch load.
- **Recovery:** restore of a production backup into an isolated environment.
- **Manual:** the owner performs the final acceptance walkthrough on mobile and desktop.

### E. Acceptance criteria

- All pre-launch decisions are resolved and implemented, and the age-assurance safeguards are in place.
- Production passes smoke, security-configuration and backup-restore checks.
- Alerts and on-call are active, and the runbooks are validated.
- Founders' admin accounts are provisioned through the audited procedure with MFA.
- The owner gives explicit launch approval.

### F. Deliverables

Production environment; deployment pipeline; production secrets and configuration; dashboards, alerts and runbooks; launch-readiness record; smoke test results; operations handbook; release notes.

### G. Completion checklist

- [ ] 10.1 Production infrastructure
- [ ] 10.2 Secrets and configuration
- [ ] 10.3 Deployment pipeline
- [ ] 10.4 Observability and on-call
- [ ] 10.5 Launch-readiness review
- [ ] 10.6 Founder admin provisioning
- [ ] 10.7 Rollout and smoke testing
- [ ] 10.8 Post-launch hypercare
- [ ] 10.9 Launch documentation
- [ ] AC: pre-launch decisions resolved
- [ ] AC: production checks pass
- [ ] AC: alerting and runbooks active
- [ ] AC: founder accounts provisioned securely
- [ ] AC: owner launch approval
- [ ] AC: EdgeFlow deployed with mandatory settings, internal paths blocked, alerts active

### H. Risks and unresolved decisions

- **Blocking:** OD-08, OD-12, OD-21, OD-24, OD-26, OD-27 (13 objectives to validate in Phase 9; availability, time-to-match and call-setup-success to be decided by the Product Owner / Founder before launch-readiness approval), OD-30, OD-34, OD-38, OD-41, OD-42.
- **Risk:** the single EdgeFlow instance is a single point of failure for HTTP API traffic. Mitigation: restart policy, alerts, runbooks, and the WebSocket path kept independent (AD-26). Host-level availability remains OD-30.
- **Risk:** TURN costs exceed expectations, especially if OD-08 chooses relay-only. Mitigation: capacity monitoring and the cost model from Phase 9.
- **Risk:** launch traffic spikes. Mitigation: horizontal scaling and the matchmaking pause control.
- **Risk:** legal or age-assurance non-compliance. Mitigation: launch is gated on OD-12 and OD-26.

---

## 8. Feature-to-phase coverage matrix

| Feature (product requirement) | Primary phase | Supporting phases |
|---|---|---|
| 18+ age gate UI and wording (3.1) | 2 | 3 (server enforcement), 10 (age assurance) |
| Homepage, branding, cards (3.1) | 2 | — |
| Live online counter and development placeholder (3.1) | 5 | 1 (production guard), 2 (UI) |
| Registration, login, logout, email validation, hashing (3.2) | 3 | 2 (forms) |
| Password reset (3.2): **disabled in the initial release** (AD-25); recovery method open (OD-34) | 3 (disabled state and notice) | 2 (notice UI), 10 (OD-34 launch review) |
| Guest access and usernames, no repeated prompts, carry-over (3.2) | 3 | 4 |
| ARIL allocation, uniqueness, non-reuse, internal-only (3.3) | 3 | 9 (leak scan) |
| Keywords, gender, language, geography preferences UI (3.4) | 2 | 6 |
| Weighted mutual scoring, keyword priority (3.4) | 6 | — |
| Gender distribution targets (soft) (3.4) | 6 | — |
| Language and geographic priority and fallback (3.4) | 6 | — |
| 45-second relaxation; hard constraints never relaxed (3.4) | 6 | — |
| Queue, cancellation, atomic reservation, duplicate prevention, workers (3.4) | 6 | — |
| WebRTC, STUN/TURN, separate signaling (3.5) | 7 | 10 (TURN fleet) |
| Call controls incl. Next, End Call, fullscreen, switch camera (3.5) | 7 | 2 (UI) |
| Media permissions; no recording (3.5) | 7 | — |
| Media connection recovery (ICE restart, grace period) (3.5) | 7 | 5 (grace period) |
| Video layouts, responsive (3.6) | 2 | 7 (live media) |
| Camera enhancements and fallbacks (3.7) | 7 | 4 (preferences) |
| Live chat and temporary message lifecycle (3.8) | 7 | 2 (UI), 8 (report snapshot) |
| Saved users (3.9) | 4 | 5 (notifications) |
| Recent users (3.9) | 7 | 2 (UI) |
| Connection requests (3.9) | 6 | 5 (delivery) |
| Online and Invisible modes (3.10) | 5 | 4 (storage) |
| Reporting (3.11) | 8 | 7 (references, chat buffer) |
| Blocking and blocked-user management (3.11) | 4 | 6, 7 (enforcement) |
| Moderation and sanctions (3.11) | 8 | 4 (registry) |
| Account deletion and 30-day recovery (3.12) | 4 | 5–7 (consumers), 9 (lifecycle audit) |
| Admin roles, permissions, 11 modules, audit logs (3.13) | 8 | 10 (founder provisioning) |
| Data retention and privacy | 9 | 4, 7, 8 |
| Monitoring and operational recovery | 9 | 1 (baseline), 10 (production) |
| HTTP API gateway (EdgeFlow, AD-26): deployment, registry database and credentials, registration and draining, health checks, routing | 1 (local, task 1.11) | 9 (integration, load and failure tests, 9.11), 10 (production, deploy pipeline, monitoring) |
| WebSocket edge path bypassing EdgeFlow | 5 (task 5.9) | 9 (staging edge), 10 (production) |
| ARIL Workspace | Future scope (not scheduled) | 8 (RBAC extensibility only) |

---

## 9. Roadmap verification record

Checks run when this roadmap was created (2026-12-10):

| Check | Result |
|---|---|
| No more than 10 phases | Pass: exactly 10 |
| Every major product feature assigned to a phase | Pass: see section 8 |
| Dependencies respect the module layers (AD-02) and the implementation order | Pass: each phase depends only on earlier phases |
| Duplicated responsibilities | None: blocks are built in Phase 4, reports in Phase 8; the reservation primitive is built once in Phase 6 and reused by connection requests |
| Soft preferences kept soft; safety never relaxed | Pass: Phase 6 acceptance criteria |
| Testing and acceptance criteria present in every phase | Pass |
| Unresolved decisions identified per phase | Pass: all 33 OD items are assigned to at least one phase or gate |
| Links to existing documentation | Pass: verified when the roadmap was written |
| No implementation, dependency installation, schema, deployment or commit performed | Confirmed |

**Missing documentation identified:** `PRD.md` (gate G1), `techstack.md` (gate G2), `database.md` (gate G3; later replaced by five G3 documents); `summary.md`, `memory.md` and `CHANGELOG.md` (created in Phase 1).

**Update (2026-12-10):** `techstack.md` now exists as a proposal awaiting owner approval. Gate G2 is not yet met.

**Update (2026-12-11):** `techstack.md` was replaced by a revised proposal, which awaits owner approval; G2 is not met. The owner's email decision was applied as AD-25: email is unverified, no email is sent, and email-based reset and recovery are disabled. OD-34 (account recovery) was added, and OD-21, OD-28, OD-30 and OD-31 were updated. Re-checked: still exactly 10 phases; all 34 OD items are assigned to a phase or gate; gates G0–G3 are all unmet; Phase 1 remains **Blocked**.

**Update (2026-12-11, EdgeFlow):**
- The owner decided to adopt EdgeFlow from launch as the HTTP API gateway (AD-26): one instance, HTTP API only; WebSocket, STUN, TURN and media bypass it; Workers are not registered.
- Added tasks 1.11, 5.9 and 9.11, and EdgeFlow work inside 10.1–10.4, with matching tests, acceptance criteria and checklist items.
- Added OD-35 … OD-38.
- Re-checked:
  - still exactly 10 phases;
  - all 38 OD items are assigned to a phase or gate;
  - gates G0–G3 are all unmet; the EdgeFlow direction does not approve G2;
  - Phase 1 remains **Blocked**.

**Update (2026-12-11, G2 reconciliation):**
- [techstack.md](techstack.md) was reconciled section by section against AD-01 … AD-26, OD-01 … OD-38 and this roadmap. Its Appendix B maps each component to the phase task that first builds it. No task was added or removed.
- Re-checked: still exactly 10 phases; gates unchanged (G0 Pending, G1 Pending, G2 revised proposal, G3 not started).

**Update (2026-12-11, G2 approval and G3 design):**
- The owner approved G2. OD-31 (stack) and OD-35 (entry proxy: Caddy) are decided. Valkey is used together with PostgreSQL, with PostgreSQL authoritative.
- The G3 database design was produced as five documents (see section 1.1). G3 awaits final owner approval; OD-28 stays open until then and until the Phase 6 tests.
- Added OD-39 (profile pictures), OD-40 (connection pooling), OD-41 (hosting providers under the ₹0 target) and OD-42 (backups). Assigned: OD-40 to Phase 1; OD-39 noted in Phase 4 (non-blocking); OD-42 to Phases 9 and 10; OD-41 to Phase 10 (non-blocking in Phase 1).
- References to `database.md` now point to the G3 documents. No task was added or removed.
- Re-checked: still exactly 10 phases; gates G0 Pending, G1 Pending, G2 Approved, G3 proposal pending approval; Phase 1 remains **Blocked**.

**Update (2026-12-11, G3 approval and gate check):**
- The owner approved G3, subject to mandatory review corrections. The corrections are incorporated in the five G3 documents ([database-decisions.md §4.1](database-decisions.md#41-mandatory-g3-review-corrections)): exactly-two-participant invariant, logged matching tables with deadline recovery, stale call and chat key removal, outbox payload restriction and consumer rules, presence TTL exceptions, ARIL high-water-mark ledger, guest-session and promotion invariants, session replacement references, moderation parent relationships, and fail-closed rate limiting while Valkey is unavailable.
- OD-02 was decided by the owner (same ARIL on promotion). OD-28's design is approved; the Phase 6 tests close it. OD-42 now also covers the ARIL ledger location and the backup exclusion of live matching data.
- Gate check from the repository: G0 **not approved**, G1 **not approved** (`PRD.md` does not exist), G2 approved, G3 approved. Under the owner's instruction, Phase 1 stays **Blocked** until G0 and G1 are approved. The smallest approval package is [gate-approval-package.md](gate-approval-package.md).
- Phase 1 task details are reconciled with the G3 corrections (ARIL ceiling and development ledger, outbox dispatcher rules) when Phase 1 starts. Still exactly 10 phases; no task was added or removed.

**Update (2026-12-11, G0 and G1 approval; Phase 1 started):**
- The owner approved G0 (architecture baseline, subject to the recorded open decisions) and G1 (the requirements baseline in [architecture.md](architecture.md) is the official product requirements; no separate `PRD.md`). Requirement 3.2 now states the approved email policy. All four gates are approved.
- The owner authorized Phase 1. Git initialization was authorized separately (init only: no commit, no push). The owner agreed an interim development setting for OD-40 and required GitHub Codespaces for all container work.
- Phase 1 started 2026-12-11 (completed the same day, see below). Its implementation record is section I of Phase 1. Still exactly 10 phases; no task was added or removed.

**Update (2026-12-11, reserved ARIL IDs):**
- The owner reserved `ARIL00000001` (Founder: Aniket Raj), `ARIL00000002` (Co-Founder: Lakshya Singh), `ARIL00000003` (Co-Founder: Rishi Raj), `ARIL00000004` (Platform identity: Jingle Mingle) and `ARIL00000005` … `ARIL00000010` (future owner-authorized use). Ordinary allocation begins at `ARIL00000011` (DBD-68).
- Realized in Phase 1 task 1.4 (migration 0003, the ceiling worker and the development ledger) and planned for Phase 3 (trigger `trg_users_reserved_ids`). Added OD-43 (accounts and privileged roles on reserved IDs), assigned to Phase 3 as non-blocking. The G3 design now has 28 tables. Still exactly 10 phases; no task was added or removed.

**Update (2026-12-11, Phase 1 completed and verified):**
- All 11 tasks and all acceptance criteria are done; the required tests passed in CI (GitHub Actions run 48839252227 on commit `597d914`). Details and the defects found are in section I of Phase 1.
- Phase 1 is **Completed** and **Verified (CI)**. The owner reviews the report. **Phase 2 has not been started** and starts only on the owner's instruction.

**Update (2026-12-12, Phase 2 completed locally):**
- All 9 tasks and all acceptance criteria pass locally; see section I of Phase 2; CI run 48854295325 on `ac7d7da` is green. Phase 3 has not been started.
