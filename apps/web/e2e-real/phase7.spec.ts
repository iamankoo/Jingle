import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';

/**
 * Phase 7 against the real backend: two real browser contexts, synthetic camera and microphone, real signaling over the
 * Realtime Gateway, real WebRTC (direct, or through the local coturn when JINGLE_E2E_RELAY=true and the server runs with
 * ICE_RELAY_ONLY=true), live chat, Next, and Recent Users. Runs in Codespaces/CI only.
 */
const PASSWORD = 'a very long passphrase 42';
const RELAY = process.env['JINGLE_E2E_RELAY'] === 'true';
const run = Date.now().toString(36);
let counter = 0;
const unique = () => `${run}${++counter}`;

/** Records every RTCPeerConnection and getUserMedia call the page makes, so tests can inspect them. */
const INSPECT = () => {
  const w = window as unknown as {
    __pcs: RTCPeerConnection[];
    __gum: number;
  };
  w.__pcs = [];
  w.__gum = 0;
  const Native = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Native {
    constructor(config?: RTCConfiguration) {
      super(config);
      w.__pcs.push(this);
    }
  } as typeof RTCPeerConnection;
  const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = (c) => {
    w.__gum += 1;
    return gum(c);
  };
};

async function registered(page: Page, label: string) {
  const name = `P7 ${label} ${unique()}`;
  await page.goto('/');
  await page.getByRole('button', { name: 'I am 18 or older' }).click();
  await expect(page.getByRole('heading', { name: 'Connect with World...' })).toBeVisible();
  await page.goto('/register');
  await page.getByLabel('Username', { exact: true }).fill(name);
  await page.getByLabel('Email').fill(`p7.${unique()}@example.com`);
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  await page.getByLabel('Confirm password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Register' }).click();
  await expect(page.getByText('Signed in as')).toBeVisible();
  return name;
}

async function startFinding(page: Page, keyword: string) {
  await page.goto('/find');
  await page.getByLabel('Add a keyword').fill(keyword);
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Start finding people' }).click();
  await page.getByRole('button', { name: 'Allow camera and microphone' }).click();
}

/** Two matched users in a call whose media is flowing in both directions. */
async function matchedPair(browser: Browser) {
  const ca = await browser.newContext();
  const cb = await browser.newContext();
  const a = await ca.newPage();
  const b = await cb.newPage();
  for (const p of [a, b]) await p.addInitScript(INSPECT);
  const frames: string[] = [];
  for (const p of [a, b]) {
    p.on('websocket', (ws) => {
      ws.on('framereceived', (f) => frames.push(String(f.payload)));
      ws.on('framesent', (f) => frames.push(String(f.payload)));
    });
  }
  const nameA = await registered(a, 'alpha');
  const nameB = await registered(b, 'beta');
  const keyword = `kw${unique()}`;
  await startFinding(a, keyword);
  await startFinding(b, keyword);
  await expect(a.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'full', { timeout: 30_000 });
  await expect(b.getByTestId('tile-remote')).toHaveAttribute('data-placement', 'full', { timeout: 30_000 });
  return { ca, cb, a, b, nameA, nameB, frames };
}

/** The remote video is decoding frames: it has a size and its clock advances. */
async function expectPlaying(page: Page) {
  const video = page.getByTestId('video-remote');
  await expect
    .poll(async () => video.evaluate((v: HTMLVideoElement) => v.videoWidth > 0 && v.readyState >= 2), {
      timeout: 30_000,
    })
    .toBe(true);
  const t0 = await video.evaluate((v: HTMLVideoElement) => v.currentTime);
  await expect
    .poll(async () => video.evaluate((v: HTMLVideoElement) => v.currentTime), { timeout: 10_000 })
    .toBeGreaterThan(t0);
}

const pcCount = (page: Page) => page.evaluate(() => (window as unknown as { __pcs: unknown[] }).__pcs.length);
const gumCount = (page: Page) => page.evaluate(() => (window as unknown as { __gum: number }).__gum);

/** The type of the local candidate of the selected pair: host, srflx or relay. */
async function selectedPath(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const pc = (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs[0];
    if (!pc) return 'none';
    const stats = await pc.getStats();
    const byId = new Map<string, Record<string, unknown>>();
    stats.forEach((r) => byId.set((r as { id: string }).id, r as Record<string, unknown>));
    for (const r of byId.values()) {
      if (r['type'] === 'candidate-pair' && r['state'] === 'succeeded' && r['nominated']) {
        const local = byId.get(String(r['localCandidateId']));
        return String(local?.['candidateType'] ?? 'unknown');
      }
    }
    return 'none';
  });
}

test('two users connect with live video and audio; the path is direct, or relayed when relay is forced', async ({
  browser,
}) => {
  const { ca, cb, a, b, nameA, nameB, frames } = await matchedPair(browser);
  await expectPlaying(a);
  await expectPlaying(b);
  await expect(a.getByText(nameB, { exact: true }).first()).toBeVisible();
  await expect(b.getByText(nameA, { exact: true }).first()).toBeVisible();
  // Audio really arrives too: the remote stream has a live audio track.
  expect(
    await a.getByTestId('video-remote').evaluate((v: HTMLVideoElement) => {
      const s = v.srcObject as MediaStream;
      return s.getAudioTracks().some((t) => t.readyState === 'live') && s.getVideoTracks().length > 0;
    }),
  ).toBe(true);
  // The server was told the media connected, from both sides, and moved the call to ACTIVE.
  await expect
    .poll(() => frames.filter((f) => f.includes('"call.active"')).length, { timeout: 15_000 })
    .toBeGreaterThanOrEqual(2);
  const path = await selectedPath(a);
  if (RELAY) expect(path).toBe('relay');
  else expect(['host', 'srflx', 'prflx']).toContain(path);
  // Media never passes through the application: the only page-to-server socket carries signaling, never a frame of media.
  expect(frames.every((f) => f.length < 20_000)).toBe(true);
  expect(frames.join('\n')).not.toMatch(/ARIL|user_?id|password/i);
  await ca.close();
  await cb.close();
});

test('layout switching, camera off and mute never touch the connection or capture', async ({ browser }) => {
  const { ca, cb, a, b } = await matchedPair(browser);
  await expectPlaying(a);
  await expectPlaying(b);
  const pcs = await pcCount(a);
  const gum = await gumCount(a);
  for (const name of ['Picture-in-picture', '50/50', 'Expand my video', 'Expand their video', 'Swap videos']) {
    const button = a.getByRole('button', { name, exact: true });
    if (await button.isEnabled()) await button.click();
    await expectPlaying(a);
  }
  await a.getByRole('button', { name: 'Turn camera off' }).click();
  await expect(b.getByText('Camera is off')).toBeVisible({ timeout: 10_000 });
  await a.getByRole('button', { name: 'Mute microphone' }).click();
  await expect(b.getByText('Muted', { exact: true })).toBeVisible({ timeout: 10_000 });
  await a.getByRole('button', { name: 'Turn camera on' }).click();
  await expect(b.getByText('Camera is off')).toBeHidden({ timeout: 10_000 });
  await expectPlaying(b);
  expect(await pcCount(a)).toBe(pcs); // no new peer connection
  expect(await gumCount(a)).toBe(gum); // no new capture
  await ca.close();
  await cb.close();
});

test('live chat is relayed between the two participants and cleared at the end of the call', async ({ browser }) => {
  const { ca, cb, a, b } = await matchedPair(browser);
  await expectPlaying(a);
  await a.getByRole('textbox', { name: 'Message', exact: true }).fill('hello from alpha <b>not markup</b>');
  await a.getByRole('button', { name: 'Send' }).click();
  await expect(b.getByText('hello from alpha <b>not markup</b>')).toBeVisible({ timeout: 10_000 });
  await expect(a.getByText('Sent', { exact: true })).toBeVisible({ timeout: 10_000 });
  await b.getByRole('textbox', { name: 'Message', exact: true }).fill('and back');
  await b.getByRole('button', { name: 'Send' }).click();
  await expect(a.getByText('and back')).toBeVisible({ timeout: 10_000 });
  await a.getByRole('button', { name: 'End Call' }).click();
  await expect(b.getByText(/left the call/)).toBeVisible({ timeout: 15_000 });
  await expect(a.getByText('hello from alpha')).toHaveCount(0);
  await expect(b.getByText('and back')).toHaveCount(0);
  await ca.close();
  await cb.close();
});

test('Recent Users: a finished call is listed for the page session and cleared by a refresh; Next searches again', async ({
  browser,
}) => {
  const { ca, cb, a, b, nameA, nameB } = await matchedPair(browser);
  await expectPlaying(a);
  await expectPlaying(b);
  await b.getByRole('button', { name: 'Next', exact: true }).click();
  await expect(a.getByText(`${nameB} left the call`)).toBeVisible({ timeout: 15_000 });
  await expect(b.getByTestId('searching-panel')).toBeVisible({ timeout: 15_000 }); // Next searched again
  await b.getByRole('toolbar').getByRole('button', { name: 'Cancel' }).click(); // leave no queued search behind for the next test
  // The call was ACTIVE, so each side has the other in Recent Users (client-side navigation keeps the page session).
  await a.getByRole('button', { name: 'Home' }).click();
  await a.getByRole('link', { name: 'Recent', exact: true }).click();
  await expect(a.getByText(nameB, { exact: true })).toBeVisible();
  // Saving from a recent entry works through the real, viewer-bound reference.
  await a.getByRole('button', { name: `Save ${nameB}` }).click();
  await expect(a.getByText(`${nameB} was saved.`)).toBeVisible({ timeout: 10_000 });
  await a.reload(); // refresh clears the list; the saved entry is unaffected
  await a.goto('/recent');
  await expect(a.getByText('No recent users')).toBeVisible();
  await a.goto('/saved');
  await expect(a.getByText(nameB, { exact: true })).toBeVisible();
  void nameA;
  await ca.close();
  await cb.close();
});

test('blocking from inside the call ends it for both people', async ({ browser }) => {
  const { ca, cb, a, b, nameB } = await matchedPair(browser);
  await expectPlaying(a);
  await a.getByRole('button', { name: 'Block', exact: true }).click();
  await a.getByRole('button', { name: 'Block user' }).click();
  // The server ends the call at once, for both sides, with the neutral reason.
  await expect(a.getByRole('heading', { name: /left the call|Call ended/ })).toBeVisible({ timeout: 15_000 });
  await expect(b.getByRole('heading', { name: /left the call|Call ended/ })).toBeVisible({ timeout: 15_000 });
  await a.getByRole('button', { name: 'Home' }).click();
  await a.getByRole('link', { name: 'Blocked', exact: true }).click();
  await expect(a.getByText(nameB, { exact: true })).toBeVisible({ timeout: 10_000 });
  await ca.close();
  await cb.close();
});

test('the media stays up while the signaling socket drops and returns', async ({ browser }) => {
  test.skip(RELAY, 'covered by the direct run');
  const { ca, cb, a, b } = await matchedPair(browser);
  await expectPlaying(a);
  await expectPlaying(b);
  await cb.setOffline(true);
  await b.waitForTimeout(3000); // the WebSocket is down; the media path is separate
  await cb.setOffline(false);
  await expectPlaying(a);
  await expectPlaying(b);
  // After the socket reconnects, chat works again inside the same call.
  await expect(async () => {
    await b.getByRole('textbox', { name: 'Message', exact: true }).fill('back online');
    await b.getByRole('button', { name: 'Send' }).click();
    await expect(a.getByText('back online')).toBeVisible({ timeout: 3000 });
  }).toPass({ timeout: 40_000, intervals: [1000, 2000, 4000] });
  await ca.close();
  await cb.close();
});

test('a denied camera or microphone shows the blocked screen and never searches', async ({ browser }) => {
  const ctx: BrowserContext = await browser.newContext();
  const page = await ctx.newPage();
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('denied', 'NotAllowedError'));
  });
  const sent: string[] = [];
  page.on('websocket', (ws) => ws.on('framesent', (f) => sent.push(String(f.payload))));
  await registered(page, 'denied');
  await page.goto('/find');
  await page.getByLabel('Add a keyword').fill(`kw${unique()}`);
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Start finding people' }).click();
  await page.getByRole('button', { name: 'Allow camera and microphone' }).click();
  await expect(page.getByText('Camera and microphone access is blocked')).toBeVisible();
  expect(sent.some((f) => f.includes('match.join'))).toBe(false);
  await ctx.close();
});
