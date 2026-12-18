# Frontend Architecture

> **Implementation status: this is a design document; what is built so far is recorded in [Phases.md](../Phases.md).**

## 1. Overview and Purpose

The frontend is made of two separately delivered browser applications:

- **Web Client:** the user-facing product (age gate, homepage, Find People, call screen, chat, saved, recent and blocked users, settings, auth pages).
- **Admin Console:** the staff-facing application, described in [admin-dashboard.md](admin-dashboard.md). It is a separate build and separate origin, and it shares no session with the Web Client (AD-20).

This document covers the Web Client. It is a single-page-style application, so client-memory state (Recent Users, chat) survives in-app navigation but not a refresh. This is required by AD-15.

## 2. Responsibilities

- Show the 18+ age gate before any platform content, and keep it until the server confirms the session flag.
- Render the homepage: white background, purple/pink branding, the headline "Connect with World...", the live online counter, and the Find People and About Jingle Mingle cards.
- Collect the username, preferences and credentials, with client-side validation that mirrors (never replaces) server validation.
- Manage a single real-time connection per page session.
- Acquire camera and microphone only after explicit permission, run local enhancement, and manage the WebRTC peer connection.
- Render the call screen layouts responsively and switch them without touching the peer connection (AD-13).
- Hold Recent Users and the live chat transcript in memory only.
- Present call controls, network status, chat, reporting and blocking.

## 3. Main Components

```mermaid
flowchart TB
    subgraph Shell["App shell"]
        RT["Router and screens"]
        SB["Session bootstrap and age gate guard"]
    end
    subgraph Services["Client services"]
        APIc["HTTP client"]
        RCM["Realtime Connection Manager"]
        CC["Call Controller: call state machine"]
        PCM["Peer Connection Manager"]
        MEP["Media Capture and Enhancement Pipeline"]
        CHS["Chat Service"]
        RUS["Recent Users Store, memory only"]
        NTS["Notification Service"]
    end
    subgraph UI["Presentation"]
        HOME["Homepage"]
        FIND["Find People preferences"]
        CALL["Call screen"]
        LAY["Layout Manager"]
        CHP["Chat panel"]
        ACC["Account, saved, blocked, settings"]
    end
    SB --> APIc
    RT --> HOME
    RT --> FIND
    RT --> CALL
    RT --> ACC
    CALL --> CC
    CALL --> LAY
    CALL --> CHP
    CC --> RCM
    CC --> PCM
    PCM --> MEP
    CHP --> CHS
    CHS --> RCM
    CC --> RUS
    NTS --> RCM
    LAY --> MEP
    LAY --> PCM
```

| Component | Responsibility |
|---|---|
| Session bootstrap and age gate guard | On load, calls `GetSession`. Shows the age gate when the session lacks the flag. Generates a fresh **page-session ID** in memory. |
| Router and screens | Client-side navigation that never reloads the document, so memory state survives. Routes never contain ARIL IDs or call IDs. |
| HTTP client | Request/response operations, CSRF token handling, idempotency keys. |
| Realtime Connection Manager | One WebSocket per page session. Reconnects with backoff, resubscribes, and exposes typed events ([realtime-communication.md](realtime-communication.md)). |
| Call Controller | The client half of the call lifecycle: searching, matched, connecting, active, ended ([video-call.md](video-call.md)). Owns Next and End Call. |
| Peer Connection Manager | Creates and destroys the WebRTC peer connection, applies TURN credentials, exchanges signaling, reports connection quality ([webrtc-and-media.md](webrtc-and-media.md)). |
| Media Capture and Enhancement Pipeline | Device permission, capture, local enhancement, the processed output track, camera switching ([camera-enhancements.md](camera-enhancements.md)). |
| Layout Manager | 50/50, picture-in-picture and expanded layouts. Changes only presentation and binds existing streams to view elements. |
| Chat Service and Chat panel | Send, acknowledgement and failure states, typing indicator, timestamps, emoji, copy, auto-scroll ([live-chat.md](live-chat.md)). |
| Recent Users Store | In-memory list of completed-call partners for this page session ([saved-and-recent-users.md](saved-and-recent-users.md)). |
| Notification Service | Displays saved-user online notifications and connection requests ([presence-and-notifications.md](presence-and-notifications.md)). |

### 3.1 Screens

| Screen | Contents | Access |
|---|---|---|
| Age gate | 18+ confirmation, denial message | Everyone, first |
| Homepage | Headline, online counter, Find People card, About Jingle Mingle card | Age-confirmed |
| Username prompt | Shown on the first Find People click if there is no username | Age-confirmed guests |
| Find People | Keywords (multiple, custom), gender preference, languages (multiple), geography (All, or 1–3 continents with per-country deselection) | Age-confirmed with a username |
| Call screen | Matching layout, call layouts, controls, chat, network status, report and block | Age-confirmed with a username |
| Register, Login | Auth forms. A "Forgot password" notice explains that password recovery is not available in the initial release. There is no reset form (AD-25). | Age-confirmed |
| Saved users, Blocked users, Connection requests | Management lists | Registered |
| Recent users | Page-session timeline | Everyone with a username |
| Settings | Visibility (Online or Invisible), notifications, enhancements, account deletion | Enhancements: everyone. Other settings: registered. |
| About Jingle Mingle | Product information | Age-confirmed |

### 3.2 Responsive layout rules

- **Matching (desktop and landscape tablets):** two equal 50/50 cards side by side. The left card is the local camera and the right card is the finding-match interface.
- **Matching (phones and portrait tablets):** two equal 50/50 cards stacked. The top card is the local camera and the bottom card is the finding-match interface.
- **After a match:** the remote video is full-screen, with the local video in a bottom-right picture-in-picture by default.
- Users can switch between 50/50, picture-in-picture and expanded selected video at any time. Breakpoints are defined during design; the behaviour above is fixed.

## 4. Inputs and Outputs

- **Inputs:** user interactions, browser device permissions, camera and microphone frames, HTTP responses, real-time events, the remote media track.
- **Outputs:** HTTP requests, real-time events, the processed local media track (to the peer connection), the rendered UI.

## 5. Interactions with Other Components

- HTTP API: session, auth, profile, saved and blocked users, requests, reports.
- Realtime Gateway: presence, counter, queue, match, signaling, chat, notifications.
- STUN/TURN: through the browser's WebRTC implementation, using server-issued credentials.
- Nothing else. The client never contacts third-party AI or media-processing services.

## 6. Data Flow

```mermaid
sequenceDiagram
    participant User
    participant WC as Web Client
    participant API as HTTP API
    participant RTG as Realtime Gateway
    User->>WC: Open site
    WC->>API: GetSession
    API-->>WC: No age flag
    WC-->>User: Age gate
    User->>WC: Confirm 18+
    WC->>API: ConfirmAge
    API-->>WC: Session cookie set
    WC->>RTG: Open WebSocket with session
    RTG-->>WC: session.ready and presence.count
    User->>WC: Click Find People
    WC->>API: CreateGuestIdentity with username, if none exists
    User->>WC: Choose preferences and grant camera permission
    WC->>RTG: match.join
```

## 7. API / Event Boundaries

The Web Client uses only the operations in [backend-architecture.md](backend-architecture.md) and the events in [realtime-communication.md](realtime-communication.md). It holds only opaque references for other users (AD-04).

## 8. Authentication and Authorization

- The session lives in a secure, HTTP-only, same-site cookie. Client code never reads it.
- The client hides features the user cannot use (for example saved users for guests), but **the server enforces every rule**.
- The age-gate guard is a UX convenience. The real gate is server-side (AD-19).

## 9. Security and Privacy Considerations

- **No persistent browser storage for sensitive state.** Recent Users, chat, call IDs and opaque references are never written to persistent storage. Non-sensitive UI preferences may be persisted.
- All user-generated text (usernames, chat, keywords) is rendered as text, never interpreted as markup. A strict content security policy applies ([security.md](security.md)).
- The camera and microphone activate only after the browser permission is granted and the user has started Find People. Capture stops when the user leaves the call screen.
- Copy-message uses the clipboard only on an explicit user action.
- The development online-count placeholder (100) is present only in non-production builds and configuration (AD-22).

## 10. Failure Handling

| Failure | Behaviour |
|---|---|
| WebSocket drop | Automatic reconnect with backoff and a "reconnecting" indicator. An active call continues if media still flows, until the server grace period ends ([video-call.md](video-call.md)). |
| Camera or microphone permission denied | Explain how to grant permission. No queueing until both permissions are granted; after that each device can be switched off independently (OD-33, decided). |
| Device unplugged or switched | Re-acquire the device and replace the track on the sender without renegotiation. |
| Weak device | The enhancement pipeline degrades through its tiers ([camera-enhancements.md](camera-enhancements.md)). |
| HTTP failure | Retry idempotent operations. Show errors on the others. |
| Session revoked (`session.revoked`) | Clear memory state and return to the homepage or login. |

## 11. Scalability Considerations

- Static assets are served through a content delivery layer at the edge.
- One WebSocket per page session keeps the server's connection count predictable. Multiple tabs are governed by OD-17.
- The heaviest client-side work, enhancement, adapts to device capability.

## 12. Architectural Decisions

AD-04, AD-13, AD-15, AD-19, AD-22.

## 13. Open Questions

OD-07 (Next UX), OD-17 (multiple tabs), OD-22 (what is shown about the peer), OD-25 (continent and country data), OD-23 (enhancement defaults), OD-31 (framework).

## 14. Implementation Status

See [Phases.md](../Phases.md) for the current implementation status.
