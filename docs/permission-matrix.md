# Admin Console permission matrix (OD-18 review)

**Status: prepared for the owner's sign-off. Not signed off.** Automated tests passing is evidence, not approval.

Source of truth: `apps/server/src/modules/admin/permissions.ts` (catalogue and role defaults), the checks in `modules/admin/service.ts` and the routes in `http/admin-app.ts`. Every route is authorized on the server before anything is read or written; the Admin Console only hides what the server would refuse. A route with no staff session answers 401; a denied attempt is recorded in the audit log (outcome `denied`).

**Roles.** *Super Admin* holds all 20 permissions. *Admin* holds 14: all except `users.view_contact`, `users.delete`, `config.update_safety`, `safety.emergency`, `safety.keywords` and `staff.manage`. A Super Admin can change one Admin's permissions, but can never grant `staff.manage`, and cannot disable the Super Admin account.

**Step-up** means the person must confirm password and code again within the last 5 minutes (`ADMIN_STEP_UP_S`).

**Verification tests** (all in `apps/server/test/integration/phase8.test.ts`): **RBAC** = "permissions and audit"; **matrix-1** = "refuses every operation to staff who hold only the overview permission" (every route below, 403); **matrix-2** = "keeps the Super Admin operations from an Admin" (403, and e-mail withheld); **anon** = "refuses every staff route without a staff session" (401); **step-up** = the step-up cases in "review and decisions".

| Endpoint | Required permission | Admin | Super Admin | Step-up | Verified by |
|---|---|---|---|---|---|
| `POST/GET/DELETE /admin/v1/session`, `POST .../session/step-up` | none (own session) | yes | yes | - | staff sign-in tests |
| `GET /overview` | `overview.view` | yes | yes | no | RBAC, anon |
| `GET /monitoring` | `monitoring.view` | yes | yes | no | matrix-1, anon |
| `GET /analytics?period=` | `analytics.view` | yes | yes | no | matrix-1, anon, OD-29 tests |
| `GET /reports` | `reports.view` | yes | yes | no | matrix-1, RBAC |
| `GET /reports/:id` | `reports.view` (audited view) | yes | yes | no | matrix-1, "puts a suspected underage user first" |
| `POST /reports/:id/claim` | `reports.decide` | yes | yes | no | matrix-1 |
| `POST /reports/:id/decision` dismiss, escalate | `reports.decide` | yes | yes | no | matrix-1 |
| `POST /reports/:id/decision` warning, restriction | `reports.decide` and `sanctions.apply` | yes | yes | no | matrix-1 |
| `POST /reports/:id/decision` suspension, ban | `reports.decide` and `sanctions.apply`; a suspected-underage report also needs a credible finding | yes | yes | **yes** | matrix-1, OD-12 tests, step-up |
| `POST /users/:id/sanctions` warning, restriction | `sanctions.apply` | yes | yes | no | matrix-1 |
| `POST /users/:id/sanctions` suspension, ban | `sanctions.apply` | yes | yes | **yes** | matrix-1, step-up |
| `GET /sanctions` | `safety.view` | yes | yes | no | matrix-1 |
| `POST /sanctions/:id/lift` | `sanctions.lift` | yes | yes | no | matrix-1 |
| `GET /users?q=` | `users.view` | yes | yes | no | matrix-1 |
| `GET /users/:id` | `users.view`; the e-mail field needs `users.view_contact` | yes, **no e-mail** | yes, with e-mail | no | matrix-1, matrix-2 |
| `POST /users/:id/restore` | `users.restore` | yes | yes | no | matrix-1 |
| `POST /users/:id/delete` (permanent) | `users.delete` | **no** | yes | **yes** | matrix-1, matrix-2 |
| `GET /config`, `GET /config/:key/history` | `config.view` | yes | yes | no | matrix-1 |
| `PUT /config/matching`, `/config/features` | `config.update` | yes | yes | no | matrix-1 |
| `PUT /config/product`, `/config/limits` | `config.update_safety` | **no** | yes | **yes** | matrix-1, matrix-2 |
| `PUT /config/safety` (emergency pause) | `safety.emergency` | **no** | yes | **yes** | matrix-1, matrix-2 |
| `PUT /config/keywords` (blocklist) | `safety.keywords` | **no** | yes | no | matrix-1, matrix-2 |
| `PUT /config/announcement` | `announcements.send` | yes | yes | no | matrix-1 |
| `GET /audit`, `GET /audit/verify` | `audit.view` | yes | yes | no | matrix-1, audit tests |
| `GET /staff` | `staff.manage` | **no** | yes | no | matrix-1, matrix-2 |
| `POST /staff` (creates an Admin only) | `staff.manage` | **no** | yes | **yes** | matrix-1, matrix-2 |
| `PATCH /staff/:id` (status, permissions, password) | `staff.manage` | **no** | yes | **yes** | matrix-1, matrix-2, "grants and withdraws single permissions" |
| Modify any audit entry | nobody | no | no | - | audit tests |
| Delete an audit entry | nobody; only the database retention function, for entries over 2 years | no | no | - | OD-20 tests |

## Results of the review

- All 20 permissions are used; every route above has exactly one permission rule, checked before the read or write. No route is open to a signed-in member of staff without a permission check except the session routes and the overview/me data.
- Default deny holds: a staff member with only `overview.view` gets 403 on every other route (matrix-1), and an unknown permission cannot be granted (`staff.manage` and unknown names are refused with 400).
- Sensitive fields: the e-mail address is returned only with `users.view_contact`. Reports show usernames, never e-mail, and no ARIL ID reaches a user client.
- **Questions for the owner (OD-18):** (1) Should an Admin be able to see contact details, permanently delete accounts, or edit the `keywords` blocklist? The build says no, until the owner decides. (2) Should `PUT /config/keywords` (blocklist) require step-up like the other safety keys? It does not today. (3) Should a future "moderator" role below Admin exist (reports only)? None exists.
- **Known and accepted:** a staff member with `sanctions.apply` can sanction a user directly, without a report, with a written reason (and step-up for suspension or ban); the credible-finding rule binds the report path.

Owner sign-off: ______________________ date: ____________
