# Pre-launch gates

These must be passed **before the first public user**. They are not code. Documenting a policy does not make the platform legally compliant, and nothing here is legal advice.

| # | Gate | Source | Status (2026-12-22) |
|---|---|---|---|
| G-1 | **Legal review is mandatory before public launch** | OD-26, owner 2026-12-22 | Not started |
| G-2 | **Hosting jurisdiction and data region** are chosen after reviewing them against the target launch countries and the selected hosting provider. **None is approved. The owner has not chosen one, and the project does not choose one for them.** | OD-26, OD-41 | Not decided |
| G-3 | **Age-assurance review** (self-attestation is the only mechanism; no third-party provider, no documents) | OD-12 | Revisit within G-1 |
| G-4 | **Provider and backup capability and cost review** | OD-41, OD-42 | Not started |
| G-5 | **Backup restore test** passes on a separate database | OD-42 | Not run |
| G-6 | **RPO and RTO validated** against the selected provider's real capabilities. RPO and RTO objectives were provisionally approved under OD-27 on 2026-12-23 (RPO ≤ 15 minutes; RTO ≤ 4 hours) ([phase-9-od27-decision.md](phase-9-od27-decision.md)). They are not validated: OD-41 and OD-42 remain open, no backup infrastructure exists, and a successful restore drill is still required | OD-27, OD-41, OD-42 | **OPEN.** Objectives provisionally approved 2026-12-23; not validated |
| G-7 | **Founder bootstrap run by the owner**, with the passwords chosen by each person | OD-18 | Not done |
| G-8 | **Permission matrix signed by the owner** ([permission-matrix.md](permission-matrix.md)) | OD-18 | Not signed |
| G-9 | **External ARIL ledger location** chosen, before the first production identity | OD-42, DBD-62 | Not chosen |
| G-10 | Production staff access mechanism for the admin host | OD-31 | Not designed |

## Policy statements (OD-26)

- **Legal hold:** the platform does **not** promise a legal-hold capability. None exists. It may be promised only after a documented, access-controlled process exists, and counsel has defined what must be held.
- **Separate legal-record store:** none is created, and **no retention period is extended** without a defined legal requirement. Retention stays as set by OD-20 (reports and reviews 1 year after resolution, sanctions 1 year after they end, audit log 2 years, resolved connection requests 90 days, analytics hours 12 months, backups 30 days).
- **Questions for counsel (OD-26):** which countries to launch in; whether the reporting duty for child sexual abuse material or other illegal content applies and what it would require of a service that stores no media; how to answer lawful requests with the little the platform holds; whether a 1-year report retention and a 2-year audit retention are acceptable; whether self-attestation is enough where you launch (G-3); whether the 30 + 30 day backup tail (see [backup-and-restore-policy.md](backup-and-restore-policy.md)) is acceptable.

## Age policy (OD-12), as implemented

The entry page asks whether the visitor is 18 or older. **Yes** lets them in; **No** shows an age-restriction message and blocks that browser for 24 hours without storing an identifier. It is a **self-declaration**: the platform does not verify age and never says it does. No document is collected, no provider is used. A report of a suspected underage user is reviewed first; a suspension or ban on it needs a recorded credible finding, so nobody is permanently banned on an unverified allegation.
