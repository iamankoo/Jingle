/**
 * Layout Manager (product requirement 3.6; AD-13). Presentation state only.
 *
 * It never creates, stops or replaces a media stream: the call screen keeps both video
 * elements mounted and bound to the same stream objects, and only changes where they are placed.
 *
 * The layout is automatic (UI corrections round 1), there are no manual layout controls:
 *  - matching: the local camera alone, as a 50/50 card (the other half is the searching panel).
 *  - matched, chat closed: 50/50, both videos with equal weight.
 *  - matched, chat open: picture-in-picture, the other person's video is the main one and
 *    the person's own video is a small floating preview. Closing the chat returns to 50/50.
 */
export type CallPhase = 'matching' | 'matched';
export type LayoutMode = 'split' | 'pip';
export type VideoId = 'local' | 'remote';
/** How a video is placed right now. */
export type Placement = 'half' | 'full' | 'pip' | 'hidden';

export interface LayoutState {
  readonly phase: CallPhase;
  readonly mode: LayoutMode;
  /** The video that fills the stage in `pip` mode: always the other person's. */
  readonly primary: VideoId;
}

export function layoutFor(phase: CallPhase, chatOpen: boolean): LayoutState {
  if (phase === 'matching') return { phase, mode: 'split', primary: 'local' };
  return { phase, mode: chatOpen ? 'pip' : 'split', primary: 'remote' };
}

export function placementOf(state: LayoutState, video: VideoId): Placement {
  if (state.phase === 'matching') return video === 'local' ? 'half' : 'hidden';
  if (state.mode === 'split') return 'half';
  return state.primary === video ? 'full' : 'pip';
}
