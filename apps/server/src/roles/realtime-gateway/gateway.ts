/**
 * Realtime Gateway skeleton (AD-01; techstack.md §5 "WebSocket"). Reached
 * directly from the entry proxy, never through EdgeFlow (AD-26).
 *
 * Phase 1 scope: accept, track and drain connections. There is no handshake
 * authentication and no message handling yet (Phases 3 and 5), so outside
 * development and test every upgrade is refused with 503. In development and
 * test an upgrade is accepted only from a configured public Origin, and any
 * message closes the connection (1003): no message is processed.
 */
import { createServer, type Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { AppEnv } from '../../config/config.js';
import { isAllowedOrigin } from '../../http/request-context.js';

export const CLOSE_SERVICE_RESTART = 1012;
const MAX_PAYLOAD_BYTES = 16 * 1024;

export interface GatewaySettings {
  readonly host: string;
  readonly port: number;
  readonly appEnv: AppEnv;
  readonly publicOrigins: readonly string[];
  readonly onConnectionCountChange?: (count: number) => void;
}

export interface Gateway {
  readonly server: Server;
  readonly connectionCount: () => number;
  /** Stops accepting, asks every client to reconnect elsewhere (1012), waits, then terminates. */
  drain(graceMs: number): Promise<void>;
}

const refuse = (socket: Duplex, status: number, text: string) => {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
};

export async function startGateway(settings: GatewaySettings): Promise<Gateway> {
  const server = createServer((_req, res) => res.writeHead(426, { connection: 'close' }).end());
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES });
  const clients = new Set<WebSocket>();
  let accepting = true;
  const skeletonAllowed = settings.appEnv === 'development' || settings.appEnv === 'test';

  server.on('upgrade', (req, socket, head) => {
    if (!accepting) return refuse(socket, 503, 'Service Unavailable');
    if (!skeletonAllowed) return refuse(socket, 503, 'Service Unavailable');
    if (!isAllowedOrigin(req.headers.origin, settings.publicOrigins)) return refuse(socket, 403, 'Forbidden');
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.add(ws);
      settings.onConnectionCountChange?.(clients.size);
      ws.on('message', () => ws.close(1003, 'not supported yet'));
      ws.on('close', () => {
        clients.delete(ws);
        settings.onConnectionCountChange?.(clients.size);
      });
      ws.on('error', () => ws.terminate());
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(settings.port, settings.host, () => resolve());
  });

  return {
    server,
    connectionCount: () => clients.size,
    async drain(graceMs) {
      accepting = false;
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      for (const ws of clients) ws.close(CLOSE_SERVICE_RESTART, 'server restarting');
      const deadline = Date.now() + graceMs;
      while (clients.size > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
      for (const ws of clients) ws.terminate();
      wss.close();
      server.closeAllConnections();
      await closed;
    },
  };
}
