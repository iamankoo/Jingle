# Security Architecture

> **Implementation status: this is a design document; what is built so far is recorded in [Phases.md](../Phases.md).**

## 1. Overview and Purpose

This document brings together the security architecture of Jingle Mingle: the threat model, trust boundaries, and the controls applied across components. Jingle Mingle connects anonymous strangers through live video, so safety, privacy and abuse resistance are first-class requirements, alongside conventional application security.

## 2. Responsibilities

- Define trust boundaries and the controls at each one.
- Protect accounts, sessions, identifiers, presence, media and chat.
- Prevent the authorization failures listed in the architecture quality review: signaling hijacking, unauthorized chat, presence leaks, block bypasses, TURN abuse.
- Protect staff access and keep it accountable.
- Manage secrets and keys.

## 3. Main Components

### 3.1 Trust boundaries

```mermaid
flowchart LR
    subgraph Untrusted["Untrusted"]
        U["Web Client and its user"]
        P["Peer Web Client, a stranger"]
    end
    subgraph Edge["Edge boundary"]
        EG["Edge Gateway: TLS, rate limits"]
    end
    subgraph App["Application boundary"]
        API["HTTP API"]
        RTG["Realtime Gateway"]
        BW["Background Workers"]
    end
    subgraph Data["Data boundary"]
        DS[("Durable Store")]
        ES[("Ephemeral State Store")]
        SEC["Secrets management"]
    end
    subgraph Staff["Staff boundary"]
        AC["Admin Console"]
    end
    U --> EG
    AC --> EG
    EG --> API
    EG --> RTG
    API --> DS
    RTG --> ES
    BW --> DS
    API --> SEC
    U <-.->|"media, encrypted"| P
```

The peer is **untrusted**: it is a stranger. Anything that reaches the peer (media, network addresses through ICE, username, chat) is treated as disclosed to an untrusted party.

### 3.2 Threat model and controls

| Threat | Control | Detail |
|---|---|---|
| Underage access | Server-enforced age-gate flag (AD-19); a 24-hour browser-scoped cookie deters retry after an under-18 declaration (DBD-71); the gate is a self-attestation and is never called verification; third-party age assurance is deferred to a pre-launch review (OD-12, 2026-12-22); underage reports reviewed first, and a suspension or ban needs a credible finding recorded by staff | [authentication.md](authentication.md) |
| Account takeover (credential stuffing, brute force) | Memory-hard password hashing, per-account and per-source progressive backoff without hard lockout, a local common-password list (DBD-70), session rotation | [authentication.md](authentication.md) |
| Email squatting through no verification | Emails stored as unverified and never treated as proof of ownership. No email is sent, and email-based reset and recovery are disabled (AD-25), so a squatted address cannot be used to reach an account. Remaining effects (the real owner cannot register; no recovery) are accepted for the initial release (DBD-70) and OD-34. | [authentication.md](authentication.md) |
| Account takeover through account recovery | No recovery path exists in the initial release (AD-25). Any future method needs a security review and owner approval (OD-34). | [authentication.md](authentication.md) |
| Session hijacking or fixation | Secure, HTTP-only, same-site cookies; rotation on privilege change; revocation propagated to all connections | [authentication.md](authentication.md) |
| Cross-site request forgery | Same-site cookies plus CSRF tokens on state-changing HTTP; WebSocket origin check | [realtime-communication.md](realtime-communication.md) |
| Cross-site scripting through usernames, chat or keywords | Text-only rendering, output encoding, strict content security policy, no user-controlled markup | [live-chat.md](live-chat.md) |
| Identifier enumeration | ARIL IDs never exposed; opaque, viewer-bound references (AD-04) | [identity-and-aril-id.md](identity-and-aril-id.md) |
| Signaling hijack or injection | Call-scoped routing, server-derived recipient, membership and state checks (AD-09) | [webrtc-and-media.md](webrtc-and-media.md) |
| Unauthorized chat | Same routing checks plus rate limits (AD-09, AD-10) | [live-chat.md](live-chat.md) |
| TURN abuse as an open relay | Short-lived per-call credentials (AD-11); no relaying to private ranges; usage quotas | [webrtc-and-media.md](webrtc-and-media.md) |
| IP address disclosure to peers | Relay-only at launch (OD-08, owner 2026-12-20); enforced by the staging and production configuration checks | [webrtc-and-media.md](webrtc-and-media.md) |
| Presence stalking or leaks | Invisible is indistinguishable from offline (AD-14); eligibility rules (OD-14); uniform responses | [presence-and-notifications.md](presence-and-notifications.md) |
| Block bypass | Enforcement at every edge, plus a re-check inside the atomic reservation (AD-08, AD-17) | [reporting-and-moderation.md](reporting-and-moderation.md) |
| Harassment through repeated requests | One pending request per pair, rate limits, decline cooldown (AD-18, OD-16) | [saved-and-recent-users.md](saved-and-recent-users.md) |
| Ban evasion | Account-level sanctions; guest sanctions on the original identity with rate limits, **no address or device linkage, accepted evasion limitation** (OD-11, 2026-12-22) | [reporting-and-moderation.md](reporting-and-moderation.md) |
| Spam or flooding (queue, chat, reports) | Layered rate limiting (edge, gateway, module) | This document, 3.3 |
| Staff privilege abuse | RBAC, MFA recommended, immutable audit log, separate admin surface (AD-20) | [admin-dashboard.md](admin-dashboard.md) |
| Data leakage through logs | No chat text, passwords, tokens, SDP or ICE in logs; access-controlled logs | [observability-and-recovery.md](observability-and-recovery.md) |
| Secret compromise | Central secrets management, rotation with overlap, least-privilege access | This document, 3.4 |
| Denial of service | Edge rate limiting and connection caps; graceful degradation | [deployment-and-scalability.md](deployment-and-scalability.md) |
| API gateway registry abuse (re-pointing traffic to arbitrary addresses, SSRF-like) | Mandatory registry admin token, held only by deploy tooling; the registry path is never publicly routed; the gateway has no public port (AD-26) | [../techstack.md](../techstack.md) §5A |
| Exposure of API gateway internals | `/services`, `/metrics`, `/health` and `/echo` are blocked at the entry proxy; metrics are scraped internally only (EdgeFlow's metrics are unauthenticated) | [deployment-and-scalability.md](deployment-and-scalability.md) |
| Forged forwarding headers (client IP, scheme, host) | The entry proxy overwrites `X-Forwarded-For`. The HTTP API reads the client address at a fixed position and never trusts `X-Forwarded-Proto` or `Host`. Runtime roles accept traffic only from private networks | [backend-architecture.md](backend-architecture.md) |
| Plaintext traffic behind the entry proxy | TLS ends at the entry proxy, because the API gateway has no TLS. Hops behind it stay on private networks inside one host. Splitting across hosts needs an encrypted private network first | [deployment-and-scalability.md](deployment-and-scalability.md) |
| Unpatched API gateway | Image pinned by digest and scanned; its test suite run in the pipeline; maintenance responsibility open (OD-38) | [../techstack.md](../techstack.md) §5A |

### 3.3 Layered rate limiting

| Layer | Scope | Examples |
|---|---|---|
| Edge (entry proxy) | Per source | Request and connection rate caps, enforced by the entry proxy (OD-35), which sees the real client address. The HTTP API gateway's per-IP limiting stays **disabled**: it sees only the entry proxy's address (OD-36) |
| HTTP API | Per session and per operation | Login, register, report, request, save |
| Realtime Gateway | Per connection and per event type | Signaling, chat, typing, `match.join` cycles |
| Module | Per identity and per pair | Connection requests per pair, chat per call |

Counters live in the Ephemeral State Store so the limits hold across instances.

### 3.4 Secrets and keys

- Secrets include: the TURN shared secret, session signing material (if used), database credentials, email-provider credentials (only if an email provider is approved later; none in the initial release, AD-25), the HTTP API gateway's registry admin token and its registry database password (AD-26), and the audit-chain key (if used).
- They are held in a secrets-management facility (product not selected, OD-31), never in source control, environment files committed to the repository, or client bundles.
- Rotation happens with an overlap window. Access is least-privilege per runtime role.

## 4. Inputs and Outputs

- **Inputs:** every external request, connection and staff action.
- **Outputs:** allow or deny decisions, security metrics and alerts, audit records.

## 5. Interactions with Other Components

Security controls live inside the components listed in 3.2. This document is the cross-cutting reference.

## 6. Data Flow

All client traffic uses TLS (HTTPS, secure WebSocket). Media is encrypted by WebRTC (mandatory). Internal service-to-store traffic is encrypted in transit, and stores are encrypted at rest.

## 7. API / Event Boundaries

Security-relevant rules for every boundary:

- allow-listed response serialization (no internal identifiers);
- schema validation and size limits on every input;
- idempotency keys for retried writes;
- generic error messages.

## 8. Authentication and Authorization

- **Users:** session-based, with three session kinds ([authentication.md](authentication.md)).
- **Staff:** a separate surface and session, with RBAC ([admin-dashboard.md](admin-dashboard.md)).
- **Services:** runtime roles authenticate to stores and to the bus with role-specific credentials.
- **Authorization lives in modules**, not only at the edges ([backend-architecture.md](backend-architecture.md)).

## 9. Security and Privacy Considerations

- **Privacy by design:** minimal data collection, ephemeral real-time data, no recording, no permanent chat, internal-only identifiers.
- **Sensitive data:** self-declared gender, languages and location (OD-04, OD-05), report content and evidence, network addresses. Each is classified in [data-lifecycle.md](data-lifecycle.md).
- **Compliance:** jurisdiction, residency and mandatory reporting obligations are OD-26.
- **No external AI APIs:** all AI-like processing (for example face-aware enhancement, OD-23) runs on the device.

## 10. Failure Handling

- **Fail closed:** if blocks, sanctions or session state cannot be verified, the action is denied (for example, reservation fails rather than risking a blocked pair).
- A security event (for example a spike in failed signaling authorization) triggers alerts ([observability-and-recovery.md](observability-and-recovery.md)).
- Incident response includes a key-rotation runbook and mass session revocation.

## 11. Scalability Considerations

Security checks on hot paths (block sets, sanctions, sessions) use cached, event-invalidated data in the ephemeral store, with a fail-closed fallback to the durable store.

## 12. Architectural Decisions

AD-04, AD-08, AD-09, AD-10, AD-11, AD-12, AD-14, AD-17, AD-18, AD-19, AD-20, AD-25, AD-26. In addition:

- Layered rate limiting with shared counters.
- Fail-closed authorization on hot paths.

## 13. Open Questions

OD-08, OD-14, OD-18, OD-21 (future email verification only), OD-26, OD-31, OD-34, OD-35, OD-36, OD-38.

## 14. Implementation Status

See [Phases.md](../Phases.md) for the current implementation status.
