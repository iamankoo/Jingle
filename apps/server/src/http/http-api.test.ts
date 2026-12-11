import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import type { ReadinessReport } from '@jingle/contracts';
import { createLogger } from '../observability/logger.js';
import { buildHttpApi } from './app.js';
import { clientAddress, isAllowedOrigin } from './request-context.js';

const ORIGIN = 'https://jingle.example';
const logLines: string[] = [];
const logger = createLogger(
  { level: 'info', role: 'http-api', instanceId: 't' },
  new Writable({
    write(chunk: Buffer, _e, cb) {
      logLines.push(chunk.toString());
      cb();
    },
  }),
);

let report: ReadinessReport = { role: 'http-api', status: 'ready', checks: [] };

async function app(position = 1) {
  const instance = await buildHttpApi({
    config: { PUBLIC_ORIGINS: [ORIGIN], CLIENT_IP_XFF_POSITION: position },
    logger,
    readiness: { report: async () => report },
  });
  // Test-only routes exposing what the API decided.
  instance.get('/test/ip', async (request) => ({ ip: request.clientIp }));
  instance.post('/test/write', async () => ({ ok: true }));
  return instance;
}

afterEach(() => {
  report = { role: 'http-api', status: 'ready', checks: [] };
  logLines.length = 0;
});

describe('clientAddress (fixed X-Forwarded-For position)', () => {
  it('reads the entry proxy position behind Caddy then EdgeFlow ("client, caddy")', () => {
    expect(clientAddress('198.51.100.9, 10.0.0.2', '10.0.0.3', 1)).toBe('198.51.100.9');
  });

  it('ignores client-supplied entries further left (forged chain)', () => {
    expect(clientAddress('1.2.3.4, 198.51.100.9, 10.0.0.2', '10.0.0.3', 1)).toBe('198.51.100.9');
  });

  it('is unknown when the chain is too short or not an IP', () => {
    expect(clientAddress('10.0.0.2', '10.0.0.3', 1)).toBeNull();
    expect(clientAddress('not-an-ip, 10.0.0.2', '10.0.0.3', 1)).toBeNull();
  });

  it('uses the socket address only when no header is present', () => {
    expect(clientAddress(undefined, '127.0.0.1', 0)).toBe('127.0.0.1');
  });
});

describe('isAllowedOrigin', () => {
  it('accepts only exact configured origins', () => {
    expect(isAllowedOrigin(ORIGIN, [ORIGIN])).toBe(true);
    expect(isAllowedOrigin(`${ORIGIN}.evil.example`, [ORIGIN])).toBe(false);
    expect(isAllowedOrigin('null', [ORIGIN])).toBe(false);
    expect(isAllowedOrigin(undefined, [ORIGIN])).toBe(false);
  });
});

describe('HTTP API', () => {
  it('serves readiness on /readyz: 200 when ready, 503 when not or draining', async () => {
    const api = await app();
    expect((await api.inject({ url: '/readyz' })).statusCode).toBe(200);
    report = { role: 'http-api', status: 'draining', checks: [] };
    expect((await api.inject({ url: '/readyz' })).statusCode).toBe(503);
    report = {
      role: 'http-api',
      status: 'not_ready',
      checks: [{ name: 'postgresql', ok: false, error: 'StoreUnavailableError' }],
    };
    expect((await api.inject({ url: '/readyz' })).statusCode).toBe(503);
    await api.close();
  });

  it('serves routes without the gateway prefix', async () => {
    const api = await app();
    expect((await api.inject({ url: '/v1/meta' })).json()).toEqual({ service: 'jingle-http-api', api: 'v1' });
    expect((await api.inject({ url: '/proxy/api/v1/meta' })).statusCode).toBe(404);
    await api.close();
  });

  it('preserves a well-formed X-Request-Id, echoes it, and logs it', async () => {
    const api = await app();
    const res = await api.inject({ url: '/v1/meta', headers: { 'x-request-id': 'edge-req-0001' } });
    expect(res.headers['x-request-id']).toBe('edge-req-0001');
    expect(logLines.join('')).toContain('"correlationId":"edge-req-0001"');
    await api.close();
  });

  it('replaces a malformed X-Request-Id', async () => {
    const api = await app();
    const res = await api.inject({ url: '/v1/meta', headers: { 'x-request-id': 'bad id\n' } });
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    await api.close();
  });

  it('ignores forged Host and X-Forwarded-Proto for the origin decision', async () => {
    const api = await app();
    const forged = await api.inject({
      method: 'POST',
      url: '/test/write',
      headers: {
        host: 'evil.example',
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'jingle.example',
        origin: 'https://evil.example',
      },
    });
    expect(forged.statusCode).toBe(403);
    const noOrigin = await api.inject({
      method: 'POST',
      url: '/test/write',
      headers: { host: 'jingle.example', 'x-forwarded-proto': 'https' },
    });
    expect(noOrigin.statusCode).toBe(403);
    const good = await api.inject({
      method: 'POST',
      url: '/test/write',
      headers: { host: 'anything', origin: ORIGIN },
    });
    expect(good.statusCode).toBe(200);
    await api.close();
  });

  it('takes the client address from the configured X-Forwarded-For position', async () => {
    const api = await app(1);
    const res = await api.inject({
      url: '/test/ip',
      headers: { 'x-forwarded-for': '6.6.6.6, 198.51.100.9, 10.0.0.2' },
    });
    expect(res.json()).toEqual({ ip: '198.51.100.9' });
    await api.close();
  });
});
