import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { buildCsp } from './src/security/csp.ts';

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

// No environment variable or secret is exposed to the bundle except values with
// the JINGLE_PUBLIC_ prefix.
export default defineConfig({
  plugins: [react(), tailwindcss(), cspMeta()],
  envPrefix: 'JINGLE_PUBLIC_',
  server: { host: '127.0.0.1', port: 5173, strictPort: true },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
});
