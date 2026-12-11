import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// No environment variable or secret is exposed to the bundle (envPrefix is
// unused until a phase needs a public build-time value).
export default defineConfig({
  plugins: [react()],
  envPrefix: 'JINGLE_PUBLIC_',
  server: { host: '127.0.0.1', port: 5174, strictPort: true },
});
