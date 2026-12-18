import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { buildCsp } from './src/security/csp.ts';
import { parseTunables } from './src/tunables.ts';

/** Injects the strict CSP into the production HTML only (the dev server needs inline HMR scripts). */
function cspMeta(): Plugin {
  return {
    name: 'jingle-csp-meta',
    apply: 'build',
    transformIndexHtml: () => [
      {
        tag: 'meta',
        attrs: { 'http-equiv': 'Content-Security-Policy', content: buildCsp() },
        injectTo: 'head-prepend',
      },
    ],
  };
}

// Real-account mode: the browser calls same-origin /v1/..., and this proxy forwards it to EdgeFlow's
// /proxy/api/... route (AD-26). The Origin header is kept, so the server's Origin check sees the page origin.
const api = {
  '/v1': {
    target: process.env['JINGLE_DEV_API_ORIGIN'] ?? 'http://127.0.0.1:8080',
    changeOrigin: false,
    rewrite: (path: string) => `/proxy/api${path}`,
  },
};

// The WebSocket goes straight to the Realtime Gateway, never through EdgeFlow (AD-26): in production the entry proxy routes
// /ws to the gateway pool (Phase 9, OD-35); this proxy stands in for it. The Origin header is kept for the gateway's check.
const ws = {
  '/ws': { target: process.env['JINGLE_DEV_WS_ORIGIN'] ?? 'http://127.0.0.1:3001', ws: true, changeOrigin: false },
};
const proxy = { ...api, ...ws };

// No environment variable or secret is exposed to the bundle except values with
// the JINGLE_PUBLIC_ prefix.
export default defineConfig(({ mode }) => {
  parseTunables(loadEnv(mode, fileURLToPath(new URL('.', import.meta.url)), 'JINGLE_PUBLIC_')); // an invalid provisional value fails the build (D8)
  return {
    plugins: [react(), tailwindcss(), cspMeta()],
    envPrefix: 'JINGLE_PUBLIC_',
    server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy },
    preview: { host: '127.0.0.1', port: 4173, strictPort: true, proxy },
  };
});
