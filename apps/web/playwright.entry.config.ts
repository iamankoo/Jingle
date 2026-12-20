/**
 * The real-backend specs through the entry proxy (infra/caddy/Caddyfile) instead of `vite preview`. Caddy must already be
 * serving the built app on 127.0.0.1:4173 (infra/caddy/README.md).
 */
import { defineConfig } from '@playwright/test';
import real from './playwright.real.config';

const { webServer: _unused, ...rest } = real;

export default defineConfig(rest);
