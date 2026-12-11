/**
 * Content Security Policy for the production Web Client build (Phase 2, task 2.1).
 *
 * The policy is strict: no inline script or style, no eval, no third-party
 * origin. It is injected as a <meta> tag by the build (vite.config.ts) so a
 * static host enforces it with no extra configuration. A deployment that can set
 * response headers should send the same policy as a header and add
 * `frame-ancestors 'none'`, which a <meta> tag cannot express (Phases 9 and 10).
 *
 * `connect-src` gains the API and WebSocket origins when Phases 3 and 5 add them.
 * Camera and microphone use needs no CSP entry; `media-src blob:` allows local
 * streams rendered in <video> elements.
 */
/**
 * Radix Dialog (via react-remove-scroll-bar) injects one fixed <style> element to lock page
 * scroll while a modal is open. It is allowed by its content hash, not by 'unsafe-inline',
 * so arbitrary inline styles stay blocked. If a dependency upgrade changes that CSS, the
 * Playwright "no CSP violation" test fails and this hash must be recomputed.
 */
export const RADIX_SCROLL_LOCK_STYLE_HASH = "'sha256-nzTgYzXYDNe6BAHiiI7NNlfK8n/auuOAhh2t92YvuXo='";

export const CSP_DIRECTIVES: Readonly<Record<string, readonly string[]>> = {
  'default-src': ["'none'"],
  'script-src': ["'self'"],
  'style-src': ["'self'", RADIX_SCROLL_LOCK_STYLE_HASH],
  'img-src': ["'self'", 'data:'],
  'font-src': ["'self'"],
  'connect-src': ["'self'"],
  'media-src': ["'self'", 'blob:'],
  'worker-src': ["'self'", 'blob:'],
  'manifest-src': ["'self'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
};

export function buildCsp(directives: Readonly<Record<string, readonly string[]>> = CSP_DIRECTIVES): string {
  return Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');
}
