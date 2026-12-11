import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// A separate build and origin from the Web Client (AD-20). No environment variable or
// secret is exposed to the bundle.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  envPrefix: 'JINGLE_PUBLIC_',
  server: { host: '127.0.0.1', port: 5174, strictPort: true },
  preview: { host: '127.0.0.1', port: 5174, strictPort: true },
});
