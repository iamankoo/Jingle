import { expect, test, type BrowserContext } from '@playwright/test';
import {
  INSPECT,
  RELAY,
  expectPlaying,
  gumCount,
  matchedPair,
  openDevices,
  pcCount,
  registered,
  selectedPath,
  setPageHidden,
  startFinding,
  unique,
} from './phase7-support';
import { openChat, viaAccount } from './ui-nav';

/**
 * Phase 7 against the real backend: two real browser contexts, synthetic camera and microphone, real signaling over the
 * Realtime Gateway, real WebRTC (direct, or through the local coturn when JINGLE_E2E_RELAY=true and the server runs with
 * ICE_RELAY_ONLY=true), live chat, Next, and Recent Users. Runs in Codespaces/CI only.
 */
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
  // What each side learns about the other's network (OD-08): every candidate travels to the partner, in the SDP or alone.
  const candidates = frames.flatMap((f) => f.match(/candidate:[^"\\]+/g) ?? []).map((c) => c.split(' '));
  expect(candidates.length).toBeGreaterThan(0);
  const types = [...new Set(candidates.map((c) => c[c.indexOf('typ') + 1]))].sort();
  const related = [...new Set(candidates.flatMap((c) => (c.includes('raddr') ? [c[c.indexOf('raddr') + 1]] : [])))];
  const hidden = candidates.filter((c) => c[4]?.endsWith('.local')).length;
  console.log(
    `ICE types=${types.join(',')} candidates=${candidates.length} mdns=${hidden} relatedAddresses=${related.length}`,
  );
  if (RELAY) {
    // Relay only: the partner gets relay candidates and no related address that would give the real one away.
    expect(types).toEqual(['relay']);
    expect(related.filter((address) => address !== '0.0.0.0')).toEqual([]);
  }
  // Media never passes through the application: the only page-to-server socket carries signaling, never a frame of media.
  expect(frames.every((f) => f.length < 20_000)).toBe(true);
  expect(frames.join('\n')).not.toMatch(/ARIL|user_?id|password/i);
  await ca.close();
  await cb.close();
});

test('the automatic layout change, camera off and mute never touch the connection or capture', async ({ browser }) => {
  const { ca, cb, a, b } = await matchedPair(browser);
  await expectPlaying(a);
  await expectPlaying(b);
  const pcs = await pcCount(a);
  const gum = await gumCount(a);
  // Opening and closing the chat switches between picture-in-picture and 50/50 (there are no manual layout buttons).
  for (const name of ['Show chat', 'Hide chat', 'Show chat', 'Hide chat']) {
    await a.getByRole('button', { name, exact: true }).click();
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
  expect(await gumCount(a)).toBe(gum + 1); // the camera alone, opened again
  await ca.close();
  await cb.close();
});

test('camera and microphone chosen while searching carry into the match and switch during the call', async ({
  browser,
}) => {
  const keyword = `od33${unique()}`;
  const ca = await browser.newContext();
  const cb = await browser.newContext();
  const a = await ca.newPage();
  const b = await cb.newPage();
  await a.addInitScript(INSPECT);
  await registered(a, 'od33a');
  await registered(b, 'od33b');
  await startFinding(a, keyword);
  // Searching: both start on, and each has its own switch.
  await a.getByRole('button', { name: 'Turn camera off' }).click();
  await a.getByRole('button', { name: 'Mute microphone' }).click();
  await a.getByRole('button', { name: 'Unmute microphone' }).click();
  await expect(a.getByTestId('searching-panel')).toBeVisible(); // switching does not cancel the search
  const tracks = () =>
    a.evaluate(() =>
      (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs
        .flatMap((pc) => pc.getSenders())
        .flatMap((s) => (s.track ? [{ kind: s.track.kind, enabled: s.track.enabled, state: s.track.readyState }] : [])),
    );
  const enabled = async () => Object.fromEntries((await tracks()).map((t) => [t.kind, t.enabled]));
  await startFinding(b, keyword);
  await expectPlaying(b);
  await expect(b.getByText('Camera is off')).toBeVisible({ timeout: 10_000 });
  await expect(b.getByText('Muted', { exact: true })).toBeHidden();
  await expect(a.getByRole('button', { name: 'Turn camera on' })).toBeVisible();
  expect(await enabled()).toEqual({ video: false, audio: true });
  const pcs = await pcCount(a);
  const gum = await gumCount(a);
  await a.getByRole('button', { name: 'Mute microphone' }).click();
  await a.getByRole('button', { name: 'Turn camera on' }).click();
  await expect(b.getByText('Camera is off')).toBeHidden({ timeout: 10_000 });
  await expect(b.getByText('Muted', { exact: true })).toBeVisible({ timeout: 10_000 });
  expect(await enabled()).toEqual({ video: true, audio: false });
  expect((await tracks()).every((t) => t.state === 'live')).toBe(true);
  await a.getByRole('button', { name: 'Unmute microphone' }).click();
  await expect(b.getByText('Muted', { exact: true })).toBeHidden({ timeout: 10_000 });
  expect(await pcCount(a)).toBe(pcs);
  expect(await gumCount(a)).toBe(gum + 1); // the camera alone, opened again
  await ca.close();
  await cb.close();
});

test('camera off and the ended screen release the devices; a hidden page shows as paused to the partner', async ({
  browser,
}) => {
  const { ca, cb, a, b } = await matchedPair(browser);
  await expectPlaying(a);
  await expectPlaying(b);
  const pcs = await pcCount(a);

  await a.getByRole('button', { name: 'Turn camera off' }).click();
  await expect.poll(() => openDevices(a)).toEqual(['audio']); // the camera is closed, not merely blanked
  await a.getByRole('button', { name: 'Turn camera on' }).click();
  await expect.poll(() => openDevices(a)).toEqual(['audio', 'video']);
  await expect(b.getByText('Camera is off')).toBeHidden({ timeout: 10_000 });
  await expectPlaying(b);
  expect(await pcCount(a)).toBe(pcs);

  await setPageHidden(a, true);
  await expect(b.getByText('Video paused')).toBeVisible({ timeout: 10_000 });
  await setPageHidden(a, false);
  await expect(b.getByText('Video paused')).toBeHidden({ timeout: 10_000 });
  await expectPlaying(b);

  await a.getByRole('button', { name: 'End Call' }).click();
  await expect(a.getByText('Call ended')).toBeVisible();
  await expect.poll(() => openDevices(a)).toEqual([]);
  await expect(b.getByText(/left the call/)).toBeVisible({ timeout: 10_000 });
  await expect.poll(() => openDevices(b)).toEqual([]);
  await ca.close();
  await cb.close();
});

test('live chat is relayed between the two participants and cleared at the end of the call', async ({ browser }) => {
  const { ca, cb, a, b } = await matchedPair(browser);
  await expectPlaying(a);
  await openChat(a);
  await openChat(b);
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
  await viaAccount(a, 'Recent users');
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
  await openChat(a); // Block is in the chat header
  await a.getByRole('button', { name: 'Block', exact: true }).click();
  await a.getByRole('button', { name: 'Block user' }).click();
  // The server ends the call at once, for both sides, with the neutral reason.
  await expect(a.getByRole('heading', { name: /left the call|Call ended/ })).toBeVisible({ timeout: 15_000 });
  await expect(b.getByRole('heading', { name: /left the call|Call ended/ })).toBeVisible({ timeout: 15_000 });
  await a.getByRole('button', { name: 'Home' }).click();
  await viaAccount(a, 'Blocked users');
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
  await openChat(b);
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
  // Which of the two is shown depends on whether the browser remembers a permission decision (Firefox does not here).
  await expect(page.getByText(/Camera and microphone (access is blocked|were not allowed)/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
  expect(sent.some((f) => f.includes('match.join'))).toBe(false);
  await ctx.close();
});

test('no internal identifier (ARIL ID, numeric user id key, hash) is in any frame or in the visible page of a real call', async ({
  browser,
}) => {
  const { ca, cb, a, b, frames } = await matchedPair(browser);
  await expectPlaying(a);
  const seen: string[] = [...frames];
  for (const p of [a, b]) {
    seen.push(await p.locator('body').innerText());
    seen.push(await p.content());
  }
  const text = seen.join('\n');
  expect(frames.length).toBeGreaterThan(4);
  expect(text).not.toMatch(/ARIL\d{8}/);
  expect(text).not.toMatch(/"(?:user_?id|owner_?id|aril_?id)"\s*:/i);
  expect(text).not.toMatch(/token_?hash|password_?hash|\$argon2/i);
  await ca.close();
  await cb.close();
});
