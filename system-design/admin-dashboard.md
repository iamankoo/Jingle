# Administration and RBAC

> **Implementation status: Implemented in Phase 8 (built and tested in CI; Phase 8 is not formally closed). Nothing is deployed; see section 14 and [Phases.md](../Phases.md).**

## 1. Overview and Purpose

The **Admin Console** and the **Admin module** give Jingle Mingle's staff platform oversight, moderation, configuration and audit capabilities, with role-based access control (RBAC). The initial leadership:

| Role | Person |
|---|---|
| Super Admin | Aniket Raj (Founder) |
| Admin | Lakshya Singh (Co-founder) |
| Admin | Rishi Raj (Co-founder) |

**Decided 2026-12-22 (OD-18):** the Super Admin and both co-founder Admins have full platform access and every permission; no department limits them. Departments give default responsibilities and a default dashboard focus only. Staff created later start with a least-privilege default. See [../docs/permission-matrix.md](../docs/permission-matrix.md). These people are **provisioned as data** through a secure bootstrap procedure (OD-18). They are not hard-coded, and no credential appears in code or documentation.

The broader **ARIL Workspace** (Support, Business Development, HR, Social Media, Planning, Full-stack/AI/Web Design, Backend Engineering and System Design) is **future scope**. This architecture only keeps the RBAC model extensible enough to add those roles later. It does not design them.

## 2. Responsibilities

- Provide the eleven administration modules listed in 3.1.
- Enforce RBAC on the server for every staff operation (AD-20).
- Record every staff action in an append-only audit log.
- Keep monitoring at the **metadata level only**. There is no access to media or to ordinary chat (AD-12).
- Own runtime configuration (matchmaking parameters, rate limits, feature flags) with validation, versioning and audit.

## 3. Main Components

### 3.1 Administration modules

| Admin module | Purpose | Data source | Access type |
|---|---|---|---|
| Platform overview | Key health and usage indicators | Metrics aggregates | Read |
| User management | Find accounts (by username, email, or ARIL ID for staff), view status, sanctions and reports; restore or delete accounts | Identity, Profile, Safety Policy, Account Lifecycle | Read and write |
| Live monitoring | Online counts, connection counts, regional distribution | Presence aggregates | Read |
| Matchmaking monitoring | Queue depth, time-to-match, relaxation rate, reservation conflicts, achieved and target gender shares (aggregates only) | Matchmaking metrics | Read |
| Active-call monitoring | Number of active calls, durations, connection success, relay share, end reasons. **No media and no chat content.** | Call Orchestrator metrics | Read |
| Reports and moderation | Review queues, report detail, decisions | Moderation | Read and write |
| Safety controls | Apply and lift sanctions, emergency controls (for example pause matchmaking in a region), keyword blocklist (OD-32) | Safety Policy | Write |
| Analytics | Aggregated, non-identifying totals and daily, weekly and monthly trends (OD-29, decided 2026-12-22) | `administration.metrics_hourly` and aggregate counts of the owning modules | Read |
| Notifications | Staff-to-user system announcements (scope not specified; interim: in-app banners) | Notifications | Write |
| Configuration | Runtime parameters and feature flags | Admin configuration store | Write |
| Audit logs | Searchable, immutable audit trail | Audit Log | Read |

To avoid duplicate responsibilities (F-25): **Configuration** owns tunable parameters, **Safety controls** owns restrictions on people, keywords and regions, and the **monitoring** modules are read-only.

### 3.2 RBAC model

```mermaid
flowchart LR
    STAFF["Staff principal"] -->|"assigned"| ROLE["Role"]
    ROLE -->|"grants"| PERM["Permission"]
    PERM -->|"on"| RES["Resource and action"]
    ROLE --- SA["Super Admin"]
    ROLE --- AD["Admin"]
    ROLE -.- FUT["Future roles, for example Moderator or ARIL Workspace roles"]
```

| Permission group | Super Admin | Admin |
|---|---|---|
| View overview, monitoring, analytics | Yes | Yes |
| Moderate reports, apply and lift sanctions | Yes | Yes |
| User management: view and restore | Yes | Yes |
| User management: force permanent deletion | Yes | To be decided (OD-18) |
| Configuration: non-safety parameters | Yes | Yes |
| Configuration: safety-critical parameters and emergency controls | Yes | To be decided (OD-18) |
| Manage staff accounts and role assignments | Yes | No |
| View audit logs | Yes | Yes (possibly limited, OD-18) |
| Modify audit logs | **No one** | **No one** |
| Delete audit logs | **No one**; only the database retention function removes entries older than 2 years | **No one** |

**Superseded 2026-12-22:** in this table the "Admin" column describes an **ordinary staff** member; the two co-founder Admins hold every permission like the Super Admin. Only the last two rows are fixed: audit logs cannot be edited through the application or the Admin Console by anyone (the table owner or a superuser could still switch the database trigger off; the hash chain makes that detectable, not impossible). The rest follows "broad access below Super Admin", with the exact split in OD-18.

## 4. Inputs and Outputs

- **Inputs:** staff actions; metrics aggregates; module read models.
- **Outputs:** commands to modules (sanctions, restorations, configuration), audit records, `config.changed` events.

## 5. Interactions with Other Components

- Calls the public interfaces of lower-layer modules only (AD-02). It never reads their storage directly.
- Reads metrics from the observability pipeline ([observability-and-recovery.md](observability-and-recovery.md)).
- `config.changed` events let modules reload parameters without a redeploy.

## 6. Data Flow

```mermaid
sequenceDiagram
    participant S as Staff
    participant AC as Admin Console
    participant ADM as Admin API
    participant RB as RBAC
    participant M as Target module
    participant AUD as Audit Log
    S->>AC: Action, for example change configuration
    AC->>ADM: Request with staff session
    ADM->>RB: Check permission
    alt Allowed
        ADM->>M: Validated command
        M-->>ADM: Result
        ADM->>AUD: Append actor, action, target, before, after, reason, time
        ADM-->>AC: Success
    else Denied
        ADM->>AUD: Append denied attempt
        ADM-->>AC: Forbidden
    end
```

## 7. API / Event Boundaries

- A separate admin API surface (separate origin, separate session cookie) serving only the Admin Console.
- Logical operations: `GetOverview`, `SearchUsers`, `GetUserDetail`, `RestoreAccount`, `ForceDeleteAccount`, `ListReportQueue`, `GetReport`, `DecideReport`, `ApplySanction`, `LiftSanction`, `GetMonitoring(scope)`, `GetAnalytics`, `SendAnnouncement`, `GetConfig`, `UpdateConfig`, `ListAuditLog`, `ManageStaff`.
- Event: `config.changed`.

## 8. Authentication and Authorization

- Staff authenticate on the admin surface. Separate staff identities and mandatory multi-factor authentication are **recommended** and recorded in OD-18.
- Every operation checks permissions on the server. The console's own UI restrictions are a convenience only.
- Staff sessions are short-lived, with re-authentication for destructive actions.
- Network-level restriction of the admin surface (for example an access proxy or allow-list) is recommended, and the mechanism is part of OD-31.

## 9. Security and Privacy Considerations

- **No media, no chat:** monitoring is aggregate metadata only. A report holds a category and a written description (OD-10); it is viewed only inside report review, and that viewing is audited.
- **Least privilege:** personal data (email, network data) is shown only where needed, per role (OD-18).
- **Unverified email:** user emails are unverified (AD-25). Staff must not treat an email address, or someone's claim to control it, as proof of account ownership. No staff-assisted account recovery is defined (OD-34).
- **Audit integrity:** append-only storage, with hash chaining or an equivalent tamper-evidence technique recommended. Retention: audit entries are kept 2 years and then deleted only by the database retention function (OD-20, owner, 2026-12-22).
- **Configuration safety:** finalized product values (the 45-second window and the gender targets) are configuration defaults. Changing them is a product decision, enforced by permission and audited.
- **Insider risk:** user search is logged, and bulk exports need the Super Admin.

## 10. Failure Handling

- If the admin API is unavailable, user-facing services are unaffected, because the surfaces are separate.
- If the audit log write fails, the staff action fails: actions are not performed unaudited.
- An invalid configuration is rejected by validation. The previous version stays active, and versioned configuration allows rollback.

## 11. Scalability Considerations

- Low traffic. The design priority is security and correctness, not scale.
- Monitoring reads aggregates, never live per-user streams, so admin dashboards cannot overload real-time paths.

## 12. Architectural Decisions

AD-02, AD-12, AD-20. In addition:

- Leadership is provisioned as data.
- Audit logs are immutable for all roles.
- Ownership is split clearly between Configuration, Safety controls and the monitoring modules.

## 13. Open Questions

OD-18 (staff identity, MFA, permission split, future roles, PII access), OD-31 (admin access mechanism). OD-29 (analytics) and OD-32 (keywords) were decided on 2026-12-22.

## 14. Implementation Status

**Built in Phase 8** (verification: [phase-8-checklist.md](../docs/phase-8-checklist.md)). The staff API runs on its own local port and origin with password and TOTP sign-in; nothing is deployed, and no access mechanism for a public environment exists (OD-31).

### 14.0 Analytics as built (OD-29, owner decision 2026-12-22)

`GET /admin/v1/analytics?period=day|week|month` (permission `analytics.view`, every view audited) returns totals and a series for the last 30 days, 26 weeks or 12 months. All of it is a count, a total or a rate; nothing is kept or returned per person, session or call.

| Metric | Source | Note |
|---|---|---|
| Registered accounts, registrations | `identity.users` (counts, grouped by day, week, month) | Registrations of 1 to 4 in a period are withheld |
| Searches, people matched | Matchmaking counters, copied hourly into `administration.metrics_hourly` | |
| Calls started, completed, ended before connecting | Call Orchestrator counters, same path | A call is completed when it had connected |
| Average call duration | Total connected seconds divided by completed calls | |
| Peak online | The most people connected in an hour, sampled every 5 minutes | **This is "active users"**: a peak, not a count of different people (that would need a per-person record, which the decision excludes) |
| Reports, moderation actions, sanctions issued | `moderation` tables (counts only) | 1 to 4 withheld |
| Rates | Calls connected = calls not ended before connecting / calls started. Searches that matched = people matched / searches | The second is **approximate**: a search can also end because the person stopped waiting |

Rules: a count about people from 1 to 4 is shown as "fewer than 5" (`MIN_GROUP = 5`); zero is shown as zero; totals of events that are not about a person (calls, searches) are exact. The data is called aggregate, not "anonymous". Hourly rows are deleted after 12 months. Counters begin at deployment: earlier activity is not back-filled. The Admin Console has no user-level analytics page, and none of the response fields can hold a user, address or content (a test checks the exact field list).

### 14.1 Permissions as built

**Decided 2026-12-22 (OD-18):** the Super Admin and the co-founder Admins hold all 20 permissions (the bootstrap grants them). The "Admin by default" column below is the default for **ordinary staff** a founder creates later. A founder can change a person's permissions, but `staff.manage` can only be recorded by the bootstrap (it can not be granted through the console).

| Permission | Super Admin | Admin by default |
|---|---|---|
| `overview.view`, `monitoring.view`, `analytics.view` | Yes | Yes |
| `reports.view`, `reports.decide`, `sanctions.apply`, `sanctions.lift` | Yes | Yes |
| `users.view`, `users.restore` | Yes | Yes |
| `users.view_contact`, `users.delete` | Yes | No |
| `config.view`, `config.update`, `announcements.send` | Yes | Yes |
| `config.update_safety` | Yes | No |
| `safety.view` | Yes | Yes |
| `safety.emergency`, `safety.keywords` | Yes | No |
| `audit.view` | Yes | Yes |
| `staff.manage` | Yes | No |
| Modify audit entries | No one | No one |
| Delete audit entries | No one; only the retention function, after 2 years | No one |
