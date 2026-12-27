import { describe, expect, it } from 'vitest';
import { findLeaks } from '../support/identifier-scan.js';

const seeded = { arilIds: ['ARIL00000042'], userIds: [42] };

describe('identifier scanner: positive controls (it must detect a deliberately seeded leak)', () => {
  it.each([
    ['an ARIL ID in a body', '{"username":"sam","note":"ARIL00000007"}', 'aril-id'],
    ['a seeded ARIL ID that has an unusual form', 'peer=ARIL00000042 online', 'seeded-aril-id'],
    ['a user_id key', '{"user_id": 9}', 'internal-id-key'],
    ['a userId key', '{"userId":9}', 'internal-id-key'],
    ['a seeded numeric user id under a person-like key', '{"peerUser":42}', 'seeded-user-id'],
    ['a seeded numeric id given as a string', '{"ownerRef":"42"}', 'seeded-user-id'],
    ['a token hash column', '{"token_hash":"abc"}', 'hash'],
    ['an argon2 hash', '{"x":"$argon2id$v=19$m=65536"}', 'hash'],
  ])('detects %s', (_name, text, kind) => {
    expect(findLeaks(text, seeded).map((l) => l.kind)).toContain(kind);
  });
});

describe('identifier scanner: negative controls (permitted output is not flagged)', () => {
  it.each([
    ['the public username', '{"username":"Sam","identity":{"kind":"guest"}}'],
    ['an opaque reference', '{"recent":{"ref":"Kq8x2mZpL0aYt7vNcR3wBg","username":"Sam"}}'],
    [
      'a call id and a match id',
      '{"callId":"7c9e6679-7425-40de-944b-e07fc1f90ae7","matchId":"0f8fad5b-d9cb-469f-a165-70867728950e"}',
    ],
    ['a number that is not a seeded user id', '{"userCount":43,"onlineCount":420}'],
    ['a longer number that starts with a seeded id', '{"peerUser":4200}'],
    ['a page-session id', '{"ps":"page-123-4"}'],
  ])('does not flag %s', (_name, text) => {
    expect(findLeaks(text, seeded)).toEqual([]);
  });
});
