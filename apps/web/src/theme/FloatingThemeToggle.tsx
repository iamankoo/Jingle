import { ThemeToggle } from './ThemeToggle';

/**
 * The theme switch, a compact floating button at the bottom-right corner of the screen (UI corrections round 1).
 * While the call grid is on screen the bottom-right belongs to the controls, so the stylesheet hides this one and the call
 * screen shows its own switch in a corner of the video stage instead (see `.floating-theme-toggle` in index.css).
 */
export function FloatingThemeToggle() {
  return (
    <ThemeToggle className="floating-theme-toggle fixed bottom-[max(0.75rem,env(safe-area-inset-bottom))] right-[max(0.75rem,env(safe-area-inset-right))] z-40 bg-surface-raised shadow-pop" />
  );
}
