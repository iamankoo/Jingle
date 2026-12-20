/** The routing and TURN rules the owner fixed for launch (OD-30, OD-35), as written in infra/. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) =>
  readFileSync(new URL(`../../../../${path}`, import.meta.url), 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));

/** The lines inside the block opened by `opening`. */
function block(lines: string[], opening: string): string[] {
  const start = lines.indexOf(opening);
  expect(start, opening).toBeGreaterThanOrEqual(0);
  let depth = 1;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i]?.endsWith('{')) depth += 1;
    if (lines[i] === '}') depth -= 1;
    if (depth === 0) return lines.slice(start + 1, i);
  }
  throw new Error(`unclosed block ${opening}`);
}

describe('entry proxy (infra/caddy/Caddyfile)', () => {
  const caddy = read('infra/caddy/Caddyfile');

  it('sends the WebSocket straight to the Realtime Gateway, never through EdgeFlow', () => {
    const ws = block(caddy, 'handle /ws {').join('\n');
    expect(ws).toContain('JINGLE_GATEWAY_UPSTREAMS:127.0.0.1:3001');
    expect(ws).not.toMatch(/EDGEFLOW|8080|proxy\/api/);
  });

  it('sends the HTTP API, and only it, through EdgeFlow', () => {
    const api = block(caddy, 'handle /v1/* {').join('\n');
    expect(api).toContain('rewrite * /proxy/api{uri}');
    expect(api).toContain('JINGLE_EDGEFLOW_UPSTREAM:127.0.0.1:8080');
    expect(caddy.filter((l) => l.startsWith('reverse_proxy'))).toHaveLength(2);
    expect(caddy.join('\n')).not.toMatch(/handle \/(metrics|api|health|proxy)/);
  });

  it('carries no media or TURN, listens on loopback by default and has no admin endpoint', () => {
    expect(caddy.join('\n')).not.toMatch(/3478|turns?:|layer4/);
    expect(caddy).toContain('bind {$JINGLE_BIND_ADDRESS:127.0.0.1}');
    expect(caddy).toContain('admin off');
  });
});

describe('launch TURN example (infra/turn)', () => {
  const turn = read('infra/turn/turnserver.conf.example');

  it('serves TLS on 443 only, with short-lived credentials and no secret in the file', () => {
    expect(turn).toEqual(expect.arrayContaining(['tls-listening-port=443', 'no-udp', 'no-tcp', 'use-auth-secret']));
    expect(turn.join('\n')).not.toMatch(/static-auth-secret|no-tls$/m);
  });

  it('refuses to relay into private networks', () => {
    for (const range of ['10.0.0.0-', '172.16.0.0-', '192.168.0.0-', '169.254.0.0-', '127.0.0.0-']) {
      expect(turn.some((l) => l.startsWith(`denied-peer-ip=${range}`))).toBe(true);
    }
  });
});
