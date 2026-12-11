/**
 * Layout Manager state (Phase 2, task 2.5; product requirement 3.6; AD-13).
 *
 * This is presentation state only. It never creates, stops or replaces a media
 * stream: the call screen keeps both video elements mounted and bound to the same
 * stream objects, and only changes where they are placed.
 *
 *  - matching: 50/50, local camera first (side by side from 1024px wide, stacked below).
 *  - matched (default): remote video full-screen, local picture-in-picture bottom-right.
 *  - the user may switch to 50/50 ("split"), picture-in-picture, or an expanded
 *    selected video at any time after the match (there is no remote video before it).
 */
export type CallPhase = 'matching' | 'matched';
export type LayoutMode = 'split' | 'pip' | 'expanded';
export type VideoId = 'local' | 'remote';
/** How a video is placed right now. */
export type Placement = 'half' | 'full' | 'pip' | 'hidden';

export interface LayoutState {
  readonly phase: CallPhase;
  readonly mode: LayoutMode;
  /** The video that fills the stage in `pip` and `expanded` modes. */
  readonly primary: VideoId;
}

export type LayoutAction =
  | { readonly type: 'searching' }
  | { readonly type: 'matched' }
  | { readonly type: 'show-split' }
  | { readonly type: 'show-pip' }
  | { readonly type: 'expand'; readonly target: VideoId }
  | { readonly type: 'swap-primary' };

export const INITIAL_LAYOUT: LayoutState = { phase: 'matching', mode: 'split', primary: 'local' };

export function layoutReducer(state: LayoutState, action: LayoutAction): LayoutState {
  switch (action.type) {
    case 'searching':
      return INITIAL_LAYOUT;
    case 'matched':
      // Default after a match: remote full-screen, local in the bottom-right.
      return { phase: 'matched', mode: 'pip', primary: 'remote' };
    case 'show-split':
      return state.phase === 'matched' ? { ...state, mode: 'split' } : state;
    case 'show-pip':
      return state.phase === 'matched' ? { ...state, mode: 'pip' } : state;
    case 'expand':
      return state.phase === 'matched' ? { ...state, mode: 'expanded', primary: action.target } : state;
    case 'swap-primary':
      return state.phase === 'matched' && state.mode !== 'split'
        ? { ...state, primary: state.primary === 'remote' ? 'local' : 'remote' }
        : state;
  }
}

export function placementOf(state: LayoutState, video: VideoId): Placement {
  if (state.phase === 'matching') return video === 'local' ? 'half' : 'hidden';
  switch (state.mode) {
    case 'split':
      return 'half';
    case 'pip':
      return state.primary === video ? 'full' : 'pip';
    case 'expanded':
      return state.primary === video ? 'full' : 'hidden';
  }
}
