import { Writable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { withCorrelation } from './correlation.js';
import { createLogger } from './logger.js';
import { REDACTED, redact } from './redact.js';

const SDP = 'v=0\r\no=- 4611731400430051336 2 IN IP4 127.0.0.1\r\ns=-\r\n';
const ICE = 'candidate:842163049 1 udp 1677729535 203.0.113.7 46154 typ srflx';
const SENSITIVE = {
  password: 'hunter2-password',
  sessionToken: 'tok_abcdefghijklmnop',
  headers: { authorization: 'Bearer abc.def.ghi', cookie: 'sid=secret-cookie' },
  chat: { text: 'private chat words' },
  signal: { sdp: SDP, candidate: ICE },
  link: 'https://jingle.example/reset?token=reset-token-value',
  anotherKey: SDP,
  contact: 'person@example.com',
};
const SECRET_STRINGS = [
  'hunter2-password',
  'tok_abcdefghijklmnop',
  'abc.def.ghi',
  'secret-cookie',
  'private chat words',
  '4611731400430051336',
  '203.0.113.7',
  'reset-token-value',
  'person@example.com',
];

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _enc, cb) {
      lines.push(chunk.toString());
      cb();
    },
  });
  return { lines, logger: createLogger({ level: 'info', role: 'test', instanceId: 't1' }, stream) };
}

describe('redact', () => {
  it('redacts sensitive keys at any depth and known sensitive value shapes', () => {
    const out = JSON.stringify(redact(SENSITIVE));
    for (const s of SECRET_STRINGS) expect(out).not.toContain(s);
    expect(out).toContain(REDACTED);
  });

  it('keeps harmless fields and does not mutate its input', () => {
    const input = { userId: 42, route: '/v1/meta', nested: { status: 'ok' } };
    expect(redact(input)).toEqual(input);
    const copy = structuredClone(SENSITIVE);
    redact(SENSITIVE);
    expect(SENSITIVE).toEqual(copy);
  });

  it('reduces errors to class and code (messages may carry data)', () => {
    const error = Object.assign(new TypeError('user person@example.com failed'), { code: 'E_X' });
    expect(redact({ err: error })).toEqual({ err: { type: 'TypeError', code: 'E_X' } });
  });

  it('handles cycles', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a.self = a;
    expect(redact(a)).toEqual({ name: 'a', self: '[Circular]' });
  });
});

describe('logger', () => {
  it('never writes sensitive fields to the log stream', () => {
    const { lines, logger } = capture();
    logger.info(SENSITIVE, 'signal relayed');
    logger.info({ request: SENSITIVE }, 'nested');
    logger.warn(`reset link https://jingle.example/r?token=reset-token-value`);
    logger.error({ err: new Error('chat: private chat words') }, 'failed');
    const output = lines.join('');
    expect(lines).toHaveLength(4);
    for (const s of SECRET_STRINGS) expect(output).not.toContain(s);
  });

  it('attaches the correlation id and role', () => {
    const { lines, logger } = capture();
    withCorrelation('req-12345678', () => logger.info('hello'));
    const record = JSON.parse(lines[0] as string) as Record<string, unknown>;
    expect(record).toMatchObject({ correlationId: 'req-12345678', role: 'test', instance: 't1', msg: 'hello' });
  });
});
