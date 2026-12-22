# Admin Console permission matrix (OD-18, final policy of 2026-12-22)

**Status:** the policy below was **approved by the owner on 2026-12-22**. It is **implemented** and **tested** (integration tests, listed per route). **The matrix itself is not yet signed off by the owner**: a passing test is evidence, not approval. The sign-off line is at the end.

## The policy

- **Super Admin: Aniket Raj (Founder).** Full authority over the whole platform.
- **Admin: Lakshya Singh (Co-founder)**, default responsibilities Full-stack, AI, Web Design and their teams. **Admin: Rishi Raj (Co-founder)**, default responsibilities Backend Engineering, System Design and their teams. (The spelling "Lakshya Singh" was confirmed by the owner on 2026-12-23.)
- **All three founders hold every one of the 20 permissions** and are not limited by department. Departments (Full-stack, AI, Web Design, Backend Engineering, System Design, Support, Business Development, HR, Social Media, Planning) are **organisation labels**: they set a person's team and **default dashboard focus**, and nothing in any authorization check reads them. A founder can switch to and manage every department.
- **Ordinary staff** (anyone a founder creates later) start with a least-privilege default of 14 permissions, and a founder can change them. No Moderator role exists; none was approved.
- **Security is unchanged for everyone:** every route is authorized on the server; sensitive actions need a fresh password and authenticator code within the 5-minute step-up window; every action, denial and permission change is written to the hash-chained audit log, which nobody can edit or delete (only the database retention function removes entries older than 2 years).

Source of truth in code: `apps/server/src/modules/admin/permissions.ts` (`FOUNDER_PERMISSIONS`, the ordinary default), the checks in `modules/admin/service.ts`, the routes in `http/admin-app.ts`.

## How a founder gets their permissions

The bootstrap command gives each person it creates **all 20 permissions** (`FOUNDER_PERMISSIONS`). The Super Admin role implies all permissions by definition. `staff.manage` is **recorded only by the bootstrap**: no route can grant it, so a staff member can not raise themselves or a colleague into a manager. Editing a founder's other permissions never removes their `staff.manage`. A founder Admin can not disable or edit the Super Admin account (there would be nobody left to recover anything); that account is protected by design, not by department.

## Matrix (every `/admin/v1` route)

Verification tests are in `apps/server/test/integration/phase8.test.ts`: **FND** = "all three founders are unrestricted, ordinary staff are not" (founder Admin performs every operation); **M1** = "refuses every operation to staff who hold only the overview permission" (403 on every route in the list); **M2** = "keeps privileged operations from ordinary staff" (both the audit test and the matrix test of that name); **ANON** = "refuses every staff route without a staff session" (401); **DEP** = the departments tests; **RBAC** = "permissions and audit".

| Endpoint | Required permission | Super Admin | Co-founder Admins | Ordinary staff (default) | Step-up | Verified by |
|---|---|---|---|---|---|---|
| `POST/GET/DELETE /session`, `POST /session/step-up` | none (own session) | yes | yes | yes | - | sign-in tests |
| `GET /overview` | `overview.view` | yes | yes | yes | no | RBAC, ANON |
| `GET /monitoring` | `monitoring.view` | yes | yes | yes | no | M1, ANON |
| `GET /analytics?period=` | `analytics.view` | yes | yes | yes | no | M1, ANON, OD-29 tests |
| `GET /departments` | `overview.view` | yes | yes | yes | no | DEP |
| `POST /departments` | `staff.manage` | yes | yes | **no** | **yes** | DEP, M1, M2 |
| `GET /reports`, `GET /reports/:id` | `reports.view` | yes | yes | yes | no | M1, FND |
| `POST /reports/:id/claim` | `reports.decide` | yes | yes | yes | no | M1 |
| `POST /reports/:id/decision` dismiss, escalate, warning, restriction | `reports.decide` (+ `sanctions.apply` for a sanction) | yes | yes | yes | no | M1 |
| `POST /reports/:id/decision` suspension, ban | as above; a suspected-underage report needs a credible finding | yes | yes | yes | **yes** | M1, OD-12 tests |
| `POST /users/:id/sanctions` | `sanctions.apply` | yes | yes | yes | suspension, ban | M1 |
| `GET /sanctions` | `safety.view` | yes | yes | yes | no | M1 |
| `POST /sanctions/:id/lift` | `sanctions.lift` | yes | yes | yes | no | M1 |
| `GET /users?q=` | `users.view` | yes | yes | yes | no | M1 |
| `GET /users/:id` | `users.view`; e-mail needs `users.view_contact` | with e-mail | with e-mail | **no e-mail** | no | M1, FND, RBAC |
| `POST /users/:id/restore` | `users.restore` | yes | yes | yes | no | M1 |
| `POST /users/:id/delete` (permanent) | `users.delete` | yes | yes | **no** | **yes** | M1, M2, FND |
| `GET /config`, `GET /config/:key/history` | `config.view` | yes | yes | yes | no | M1 |
| `PUT /config/matching`, `/features` | `config.update` | yes | yes | yes | no | M1 |
| `PUT /config/product`, `/limits` | `config.update_safety` | yes | yes | **no** | **yes** | M1, M2, FND |
| `PUT /config/safety` (emergency pause) | `safety.emergency` | yes | yes | **no** | **yes** | M1, M2, FND |
| `PUT /config/keywords` (blocklist) | `safety.keywords` | yes | yes | **no** | no (see Q1) | M1, M2, FND |
| `PUT /config/announcement` | `announcements.send` | yes | yes | yes | no | M1 |
| `GET /audit`, `GET /audit/verify` | `audit.view` | yes | yes | yes | no | M1, FND |
| `GET /staff` | `staff.manage` | yes | yes | **no** | no | M1, M2 |
| `POST /staff` | `staff.manage` | yes | yes | **no** | **yes** | M1, M2, FND |
| `PATCH /staff/:id` (status, permissions, departments, password) | `staff.manage` | yes | yes | **no** | **yes** | M1, M2, FND, DEP |
| Modify any audit entry | nobody | no | no | no | - | audit tests |
| Delete an audit entry | nobody; only the retention function, after 2 years | no | no | no | - | OD-20 tests |

## Results of the review (2026-12-22)

- **The previous Admin-versus-Super-Admin restriction is removed** from the defaults the bootstrap applies; the six permissions that were withheld from Admins (`users.view_contact`, `users.delete`, `config.update_safety`, `safety.emergency`, `safety.keywords`, `staff.manage`) are now held by all three founders. They remain withheld from **ordinary staff** by default. The route checks themselves were never role-based (they check the permission), so no route needed to change; the earlier tests that expected the bootstrapped Admin to be refused were replaced.
- Default deny holds (M1). An unknown permission or `staff.manage` can not be granted through the console (400). Anonymous requests get 401 (ANON).
- Sensitive data: e-mail only with `users.view_contact`; reports show usernames, never e-mail; reports filed by a purged account show no reporter at all (OD-19); no ARIL ID reaches a user client.
- Step-up: refused with `step_up_required` until a fresh password and code are given (FND, DEP, step-up tests); it can not stand in for a missing permission.
- Audit: staff creation, permission and department changes, deletions, sanctions and configuration changes are audited (counts asserted in FND and DEP).

## Open questions for sign-off

1. **Q1:** should `PUT /config/keywords` need step-up like the other safety keys? It does not today. Recommendation: yes, add it (a one-line change and test).
2. **Q2:** resolved 2026-12-23: the name is "Lakshya Singh".
3. **Q3:** a founder Admin can reset the other founder's password (which issues a new authenticator link). This is part of "manage staff accounts" and is audited. Accept?
4. **Q4:** there is no Staff or Departments page in the Admin Console; these operations are API-only (the department switcher exists in the console). Is a page needed before launch?

Owner acceptance: on 2026-12-23 the owner said "Everything is good we can close phase 8 now"; recorded as acceptance of this matrix. The four questions above remain as recommendations (Q1, keyword step-up, is not yet built). No handwritten signature.

Owner sign-off: ______________________ date: ____________
