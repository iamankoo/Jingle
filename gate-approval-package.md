# Jingle Mingle — Gate Approval Package (G0 and G1)

> **Status: resolved.** The owner approved G0 and G1 on 2026-12-11 (G1 by option A, with the owner's wording for requirement 3.2). The approvals are recorded in [architecture.md](architecture.md) and [Phases.md](Phases.md). This document is kept as the record of what was asked.

## 1. Gate status, verified from the repository

| Gate | Evidence in the repository (2026-12-11) | Status |
|---|---|---|
| G0 Architecture | [architecture.md](architecture.md) line 5: "The architecture baseline itself awaits owner approval". [Phases.md](Phases.md) §2: G0 "Pending". No approval record exists. | **Not approved** |
| G1 Product requirements | `PRD.md` does not exist. The requirements live in the requirements baseline of [architecture.md](architecture.md) (3.1–3.13). [Phases.md](Phases.md) §2 lists G1 as "recommended", but the owner's instruction of 2026-12-11 requires G0 **and** G1 to be formally approved before implementation. | **Not approved** |
| G2 Technology stack | Approval record at the top of [techstack.md](techstack.md). | Approved (2026-12-11) |
| G3 Database design | [database-decisions.md](database-decisions.md) §11; corrections in §4.1. | Approved (2026-12-11), corrections incorporated |

**Result:** Phase 1 is **not authorized**. Nothing was implemented.

## 2. G0 — what the owner is asked to approve

**Scope:** [architecture.md](architecture.md) (requirements baseline, AD-01 … AD-26, review findings F-01 … F-25) and the 22 documents in [system-design/](system-design/README.md).

Approving G0 means accepting the architecture as the baseline for implementation. It does **not**:

- close any open decision (OD-01 … OD-42 stay as recorded in [open-decisions.md](system-design/open-decisions.md));
- change any finalized product requirement;
- approve any provider, cost or deployment.

**Known caveats the owner should accept with G0:**

1. Some component documents still describe the earlier store split (reservations, calls and an evidence buffer in the ephemeral store). The approved G3 documents take precedence for all data design. These documents are listed in [database-decisions.md §8](database-decisions.md#8-conflicts-found-and-how-they-were-reconciled) (C-3, C-4, C-5, C-9) and are corrected in the phase that implements each component, before that phase starts.
2. The body of [techstack.md](techstack.md) and [deployment-and-scalability.md](system-design/deployment-and-scalability.md) still describe single-VPS hosting. The G2 approval record prevails; rewriting them needs the owner's instruction.

**Statement to approve G0 (copy, edit or reject):**

> I approve the Jingle Mingle architecture baseline (G0): architecture.md and the system-design documents, including AD-01 … AD-26. Open decisions stay open. Where a component document conflicts with the approved G3 database documents, the G3 documents prevail until the component document is corrected.

## 3. G1 — product requirements

The requirements already exist as the finalized requirements baseline (3.1–3.13 in [architecture.md](architecture.md)). Two choices, either of which is sufficient:

| Option | What happens | Effort |
|---|---|---|
| **A. Adopt the existing baseline as the PRD of record (smallest)** | The owner approves the requirements baseline in [architecture.md](architecture.md) as the G1 output. [Phases.md](Phases.md) §2 is updated so that G1's output reads "requirements baseline in architecture.md, approved", instead of a separate `PRD.md`. | One statement |
| B. Create `PRD.md` first | The baseline is copied into a standalone `PRD.md` without changing any requirement, then the owner approves that file. | One documentation session, then one statement |

**One conflict must be acknowledged with either option.** Requirement 3.2 includes "password recovery by a time-limited, single-use reset". The owner's decision AD-25 (2026-12-11) disables email-based reset and recovery while email is unverified, and OD-34 (account recovery) is open. The PRD of record must show 3.2's recovery item as **deferred by AD-25**, not as an active requirement. This records the owner's existing decision; it does not invent a recovery method.

**Statement to approve G1 with option A (copy, edit or reject):**

> I approve the requirements baseline in architecture.md (3.1–3.13) as the product requirements of record (G1). The password-recovery item in 3.2 is deferred by AD-25 until OD-34 is decided.

## 4. After approval

When both statements are given, the next session will:

1. Record G0 in [architecture.md](architecture.md) and [Phases.md](Phases.md), and G1 as chosen (option A: update the G1 row; option B: create `PRD.md` and record the approval).
2. Re-verify all four gates from the repository.
3. Start Phase 1 within its documented scope. Phase 1 task 1.1 initializes git and connects the remote; that still needs the owner's explicit permission at that time, because no git initialization, commit or push happens without it.

Phase 1 also lists OD-40 (connection pooling and pool sizes) as a blocking decision. It must be decided or given an interim development setting with the owner's agreement before the tasks that set connection configuration.
