# Camera Enhancements

> **Implementation status: Not implemented.**

## 1. Overview and Purpose

Automatic camera enhancement is on by default for everyone. It smooths skin and corrects lighting (under- and over-exposure, exposure and white balance) while preserving natural skin tones. All processing happens **locally in the browser, before WebRTC transmission** (AD-13). This document defines the processing pipeline, the adaptive quality tiers for weaker devices, the user controls, and the ethical constraints.

## 2. Responsibilities

- Produce a processed outgoing video track from the raw camera track.
- Apply the defaults: Smooth Skin on, automatic lighting correction on, exposure and white-balance correction on. Beauty mode is optional and off by default.
- Let users change intensity or turn enhancements off.
- Preserve natural skin tones. **Never** lighten skin tone (no whitening) and **never** apply identity-altering transforms (no face reshaping, feature morphing or face replacement).
- Adapt processing to device capability, and fall back gracefully down to passthrough.
- Evaluate face-aware processing and WebGL/GPU acceleration (OD-23).

## 3. Main Components

```mermaid
flowchart LR
    CAM["Camera capture track"] --> SRC["Frame source"]
    SRC --> AN["Analysis: luminance histogram, white point estimate, optional face regions"]
    AN --> LC["Lighting correction: exposure, tone curve, white balance"]
    LC --> SS["Skin smoothing: edge-preserving, face-masked when available"]
    SS --> BM["Beauty mode, optional, non-identity-altering"]
    BM --> OUT["Processed output track"]
    OUT --> PREV["Local preview"]
    OUT --> SND["WebRTC sender"]
    AC["Adaptive Controller"] -.->|"selects tier"| AN
    AC -.->|"selects tier"| LC
    AC -.->|"selects tier"| SS
    UP["User preferences"] -.-> AC
```

| Component | Responsibility |
|---|---|
| Frame source | Pulls frames from the camera track at the target resolution and frame rate |
| Analysis stage | Computes exposure statistics and a white-point estimate per frame (or every N frames). Optionally finds face regions with an **on-device** method (OD-23). |
| Lighting correction | Adjusts exposure and gamma, applies a tone curve for under- and over-exposure, and white-balance gain. Changes are smoothed over time to avoid flicker. |
| Skin smoothing | Edge-preserving smoothing. Restricted to face and skin regions when face-aware processing is available, otherwise applied gently to the whole frame. |
| Beauty mode | An optional, stronger smoothing profile. Never alters geometry or skin tone. |
| Adaptive Controller | Measures per-frame processing time and selects a tier. Changes tier with hysteresis. |
| Output | A processed stream: one track feeds the local preview and the WebRTC sender. |

### 3.1 Adaptive tiers

| Tier | Processing | Typical use |
|---|---|---|
| 3 | GPU-accelerated full pipeline with face-aware smoothing | Capable desktops and laptops |
| 2 | GPU-accelerated lighting correction plus whole-frame light smoothing | Mid-range devices |
| 1 | Reduced-resolution lighting correction only (GPU or CPU) | Weak devices |
| 0 | Passthrough (no processing) | Very weak devices, unsupported browsers, or user has disabled enhancement |

The controller starts at the highest tier the device supports and moves down when frame processing exceeds its budget (keeping the target frame rate). It moves up cautiously after sustained headroom.

## 4. Inputs and Outputs

- **Inputs:** the raw camera track; user preferences (on/off, intensity, beauty mode); device capability signals; per-frame timing.
- **Outputs:** the processed video track; the current tier (for an optional UI indicator and anonymous metrics).

## 5. Interactions with Other Components

- **Peer Connection Manager** ([webrtc-and-media.md](webrtc-and-media.md)): consumes the processed track. Enhancement changes and tier changes never renegotiate.
- **Layout Manager** ([video-call.md](video-call.md)): displays the processed preview. Layout changes do not restart the pipeline.
- **Profile & Preferences** ([user-profile.md](user-profile.md)): stores enhancement preferences (in the guest session for guests, in the profile for registered users).

## 6. Data Flow

Frames never leave the device except as the encoded WebRTC stream sent to the peer. No frame, model input or analysis result is sent to any server. Any processing model is bundled with the client and runs on the device. **No external AI APIs** are used.

## 7. API / Event Boundaries

- There is no server API for processing.
- Preferences are read and written through `GetProfile` and `UpdateProfile` ([backend-architecture.md](backend-architecture.md)).
- Optional anonymous metrics (tier distribution, processing time) through the client telemetry channel ([observability-and-recovery.md](observability-and-recovery.md)).

## 8. Authentication and Authorization

Not applicable to processing. Preferences follow the profile rules.

## 9. Security and Privacy Considerations

- Processing is local only. There is no server-side or third-party processing.
- **Ethical constraints:**
  - White balance and tone corrections are constrained so that skin-region hue and chroma are preserved. Corrections target the illumination, not the person's skin tone.
  - No skin lightening, no whitening, no geometric changes, and no altering of facial features or identity.
  - These constraints are acceptance criteria for any chosen technique (OD-23).
- The peer sees processed video. Users can see what is sent through the local preview (whether the preview shows the processed output is OD-23; the recommended answer is yes, for transparency).

## 10. Failure Handling

| Failure | Handling |
|---|---|
| GPU context lost | Rebuild the pipeline; meanwhile drop to tier 1 or 0 without stopping the outgoing track. |
| Processing too slow | The Adaptive Controller steps down a tier. |
| Pipeline error | Fall back to tier 0 (passthrough) so the call continues. |
| Camera switch | The new capture feeds the same pipeline, and the sender track is replaced. |

## 11. Scalability Considerations

The cost is entirely on the client, so it scales with users at no server cost. Tiering protects call quality on low-end devices.

## 12. Architectural Decisions

AD-13. In addition:

- Four adaptive tiers, with passthrough as the guaranteed floor.
- One processed output feeds both the preview and the sender.

## 13. Open Questions

OD-23 (techniques, face-aware method, tiers, defaults, preview).

## 14. Implementation Status

**Not implemented.**
