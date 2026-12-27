# Camera Enhancements

> **Implementation status: Implemented in Phase 7 (classical, provisional); closed by the owner on 2026-12-20 with exceptions (Phases.md).** The raw-camera fallback on context loss was added in closure step 6.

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
| Frame source | Pulls frames from the camera track at the target resolution and frame rate (640×360 requested at 30 fps; the tiers bound the longer side, so portrait and landscape cost the same) |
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
| Camera switch | The new capture feeds the same pipeline; the sender keeps the processed track. |
| Camera off | The capture is stopped and the canvas blanked; switching on opens a new capture into the same pipeline. |

## 11. Scalability Considerations

The cost is entirely on the client, so it scales with users at no server cost. Tiering protects call quality on low-end devices.

## 12. Architectural Decisions

AD-13. In addition:

- Four adaptive tiers, with passthrough as the guaranteed floor.
- One processed output feeds both the preview and the sender.

## 13. Open Questions

OD-23 (techniques, face-aware method, tiers, defaults, preview).

## 14. Implementation Status

**Implemented in Phase 7 (2026-12-17); techniques and defaults are PROVISIONAL (OD-23).** `services/enhance`: classical, fully on-device processing of RGBA frames in YCbCr (no face-detection model and no external API, so nothing can identify a person). Lighting is a multiplicative gain judged from the scene only (non-skin pixels), with highlight protection, so the same scene is corrected the same way whatever skin tone is in it; the white-balance gains are clamped to ±3% and never estimated from skin-coloured pixels; skin smoothing blends luminance only, inside a skin-chroma mask, and leaves strong edges. Every operation keeps each pixel's Cb and Cr, so skin hue and chroma are preserved by construction. No skin lightening, whitening, geometry or identity change exists. The Adaptive Controller steps tiers 3 to 0 (full, lighter, lighting only, passthrough) after 10 consecutive over-budget frames, climbs back only after 150 cheap frames and a 300-frame cool-down, and a lost canvas context forces passthrough until restored. One processed canvas track serves both the preview and the sender; switching camera swaps the source only. Settings are the existing profile enhancement settings (default on, intensity 50, beauty mode off). **Evidence:** unit tests on seven reference skin tones (hue within 4 degrees, chroma within 6 Cb/Cr units, mean skin luminance never raised by more than rounding, dark skin never brightened less than light skin) and on the controller. **Not measured:** frame budgets on reference low, mid and high devices (the budgets in `adaptive.ts` are untested estimates).

**Closure step 6 (2026-12-18, D7):** while the canvas context is lost the raw camera track is sent in place of the processed one (`replaceTrack`, no renegotiation; camera-off stays off). The processed track returns after the canvas has drawn a frame again. Where the text above says frames pause on context loss, this applies.
