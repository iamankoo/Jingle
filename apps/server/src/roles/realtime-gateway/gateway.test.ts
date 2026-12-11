import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { CLOSE_SERVICE_RESTART, startGateway, type Gateway } from './gateway.js';

const ORIGIN = 'http://localhost:5173';
let gateway: Gateway | undefined;

afterEach(async () => {
  await gateway?.drain(100).catch(() => undefined);
  gateway = undefined;
});

const url = (g: Gateway) => `ws://127.0.0.1:${(g.server.address() as AddressInfo).port}`;

function connect(target: string, origin?: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(target, origin ? { origin } : {});
    ws.once('open', () => resolve(ws));
    ws.once('unexpected-response', (_req, res) => reject(new Error(`status ${res.statusCode}`)));
    ws.once('error', reject);
  });
}

describe('Realtime Gateway skeleton', () => {
  it('accepts a configured Origin in development and counts the connection', async () => {
    gateway = await startGateway({ host: '127.0.0.1', port: 0, appEnv: 'development', publicOrigins: [ORIGIN] });
    const ws = await connect(url(gateway), ORIGIN);
    expect(gateway.connectionCount()).toBe(1);
    ws.close();
  });

  it('refuses a foreign or missing Origin with 403', async () => {
    gateway = await startGateway({ host: '127.0.0.1', port: 0, appEnv: 'development', publicOrigins: [ORIGIN] });
    await expect(connect(url(gateway), 'https://evil.example')).rejects.toThrow('status 403');
    await expect(connect(url(gateway))).rejects.toThrow('status 403');
  });

  it('refuses every upgrade outside development and test until authentication exists', async () => {
    gateway = await startGateway({ host: '127.0.0.1', port: 0, appEnv: 'production', publicOrigins: [ORIGIN] });
    await expect(connect(url(gateway), ORIGIN)).rejects.toThrow('status 503');
  });

  it('processes no message: any message closes with 1003', async () => {
    gateway = await startGateway({ host: '127.0.0.1', port: 0, appEnv: 'test', publicOrigins: [ORIGIN] });
    const ws = await connect(url(gateway), ORIGIN);
    const code = new Promise<number>((r) => ws.once('close', (c) => r(c)));
    ws.send('{"type":"anything"}');
    expect(await code).toBe(1003);
  });

  it('drains: stops accepting, sends 1012 to clients, and closes', async () => {
    const g = await startGateway({ host: '127.0.0.1', port: 0, appEnv: 'development', publicOrigins: [ORIGIN] });
    const target = url(g);
    const clients = await Promise.all([connect(target, ORIGIN), connect(target, ORIGIN)]);
    const codes = clients.map((ws) => new Promise<number>((r) => ws.once('close', (c) => r(c))));
    await g.drain(2000);
    expect(await Promise.all(codes)).toEqual([CLOSE_SERVICE_RESTART, CLOSE_SERVICE_RESTART]);
    expect(g.connectionCount()).toBe(0);
    await expect(connect(target, ORIGIN)).rejects.toThrow();
  });
});
