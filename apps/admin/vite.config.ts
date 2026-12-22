import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// A separate build and origin from the Web Client (AD-20). No environment variable or
// secret is exposed to the bundle.
/** The staff API runs on its own local port; the console reaches it on its own origin. */
const proxy = { '/admin/v1': { target: 'http://127.0.0.1:3010' } };

export default defineConfig({
  plugins: [react(), tailwindcss()],
  envPrefix: 'JINGLE_PUBLIC_',
  server: { host: '127.0.0.1', port: 5174, strictPort: true, proxy },
  preview: { host: '127.0.0.1', port: 5174, strictPort: true, proxy },
});
