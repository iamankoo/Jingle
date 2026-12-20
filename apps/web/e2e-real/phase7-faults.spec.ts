import { execFileSync } from 'node:child_process';
import { expect, test, type Page } from '@playwright/test';
import { RELAY, expectPlaying, matchedPair } from './phase7-support';

/**
 * Phase 7 fault tests against the real backend: what the call does when the network or a dependency breaks. They need
 * a Linux host where the test user may run `sudo iptables` / `docker` (Codespaces), so each one is switched on by its own
 * variable and is skipped everywhere else:
 *   JINGLE_E2E_NETFAULT=true  blackhole the media path (UDP on the loopback device) for a few seconds;
 *   JINGLE_E2E_TURN_DOWN=true with JINGLE_E2E_RELAY=true and the server running with ICE_RELAY_ONLY=true: stop coturn.
 * The reload and canvas-context tests run in every real-backend run.
 */
const NETFAULT = process.env['JINGLE_E2E_NETFAULT'] === 'true';
const TURN_DOWN = process.env['JINGLE_E2E_TURN_DOWN'] === 'true';
const TURN_CONTAINER = process.env['JINGLE_TURN_CONTAINER'] ?? 'jingle-local-turn-1';

/** Frames received and decoded from the peer. WebRTC statistics: Firefox counts none on the video element. */
const decodedFrames = (page: Page) =>
  page.evaluate(async () => {
    const pc = (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs.at(-1);
    let frames = 0;
    (await pc?.getStats())?.forEach((r: { type: string; kind?: string; framesDecoded?: number }) => {
      if (r.type === 'inbound-rtp' && r.kind === 'video') frames += r.framesDecoded ?? 0;
    });
    return frames;
  });

test('an interruption of the media path is repaired by an ICE restart from the offerer, inside the same call', async ({
  browser,
}) => {
  test.skip(!NETFAULT || RELAY, 'needs JINGLE_E2E_NETFAULT=true and the direct path');
  test.setTimeout(120_000);
  // Two browsers on one host talk over the loopback device (even to the host's own address): drop UDP there, except DNS and
  // STUN. TCP (the signaling socket) is untouched.
  const rule = ['OUTPUT', '-o', 'lo', '-p', 'udp', '-m', 'multiport', '!', '--dports', '53,3478', '-j', 'DROP'];
  const { ca, cb, a, b, frames } = await matchedPair(browser);
  await expectPlaying(a);
  await expectPlaying(b);
  const before = await decodedFrames(a);
  const restarted = () => frames.some((f) => f.includes('"signal.offer"') && f.includes('"restart":true'));
  expect(restarted()).toBe(false);
  execFileSync('sudo', ['-n', 'iptables', '-I', ...rule]);
  try {
    // The blackhole really stops the media (otherwise this test would prove nothing).
    await expect
      .poll(
        async () => {
          const n = await decodedFrames(a);
          await a.waitForTimeout(1500);
          return (await decodedFrames(a)) - n;
        },
        { timeout: 20_000 },
      )
      .toBe(0);
    // Keep the path down until the offerer has asked for a restart: how soon the browser reports "disconnected" varies.
    await expect.poll(restarted, { timeout: 25_000 }).toBe(true);
  } finally {
    execFileSync('sudo', ['-n', 'iptables', '-D', ...rule]);
  }
  await expect.poll(() => decodedFrames(a), { timeout: 60_000 }).toBeGreaterThan(before + 30);
  await expectPlaying(a);
  await expectPlaying(b);
  // The offerer restarted ICE over signaling (seen above); the call was never ended.
  expect(frames.some((f) => f.includes('"call.ended"'))).toBe(false);
  await ca.close();
  await cb.close();
});

test('media that stays down for 30 seconds ends the call for both, with a neutral message', async ({ browser }) => {
  test.skip(!NETFAULT || RELAY, 'needs JINGLE_E2E_NETFAULT=true and the direct path');
  test.setTimeout(150_000);
  const rule = ['OUTPUT', '-o', 'lo', '-p', 'udp', '-m', 'multiport', '!', '--dports', '53,3478', '-j', 'DROP'];
  const { ca, cb, a, b, frames } = await matchedPair(browser);
  await expectPlaying(a);
  await expectPlaying(b);
  execFileSync('sudo', ['-n', 'iptables', '-I', ...rule]);
  const since = Date.now();
  try {
    await expect(a.getByText('Connection lost')).toBeVisible({ timeout: 70_000 });
    await expect(b.getByText('Connection lost')).toBeVisible({ timeout: 30_000 });
  } finally {
    execFileSync('sudo', ['-n', 'iptables', '-D', ...rule]);
  }
  // Not before the 30 seconds of the window (the browser needs a few more to notice that the media stopped).
  expect(Date.now() - since).toBeGreaterThan(30_000);
  expect(frames.some((f) => f.includes('"call.ended"') && f.includes('"media_failed"'))).toBe(true);
  await ca.close();
  await cb.close();
});

test('with TURN stopped and relay forced, the call ends with the connection timeout and nobody is stuck', async ({
  browser,
}) => {
  test.skip(!TURN_DOWN || !RELAY, 'needs JINGLE_E2E_TURN_DOWN=true with the forced-relay configuration');
  test.setTimeout(120_000);
  execFileSync('docker', ['stop', TURN_CONTAINER]);
  try {
    const { ca, cb, a, b, frames } = await matchedPair(browser);
    await expect.poll(() => frames.some((f) => f.includes('connect_timeout')), { timeout: 60_000 }).toBe(true);
    await expect(a.getByRole('heading', { name: /left the call|Call ended|could not connect/i })).toBeVisible({
      timeout: 15_000,
    });
    await expect(b.getByRole('heading', { name: /left the call|Call ended|could not connect/i })).toBeVisible({
      timeout: 15_000,
    });
    await ca.close();
    await cb.close();
  } finally {
    execFileSync('docker', ['start', TURN_CONTAINER]);
  }
});

test('reloading the page during a call ends it for the partner within a bounded time', async ({ browser }) => {
  test.skip(RELAY, 'covered by the direct run');
  test.setTimeout(150_000);
  const { ca, cb, a, b, frames } = await matchedPair(browser);
  await expectPlaying(a);
  await expectPlaying(b);
  const started = Date.now();
  await a.reload();
  await expect
    .poll(() => frames.some((f) => f.includes('"call.ended"') && f.includes('peer_left')), {
      timeout: 100_000,
      intervals: [500, 1000],
    })
    .toBe(true);
  const seconds = Math.round((Date.now() - started) / 1000);
  test.info().annotations.push({ type: 'partner notified after (s)', description: String(seconds) });
  console.log(`reload mid-call: the partner was told after ${seconds} s`);
  await expect(b.getByRole('heading', { name: /left the call|Call ended/ })).toBeVisible({ timeout: 15_000 });
  await ca.close();
  await cb.close();
});

test('a lost and restored canvas context does not end the call and sending resumes', async ({ browser }) => {
  test.skip(RELAY, 'covered by the direct run');
  const { ca, cb, a, b } = await matchedPair(browser);
  await expectPlaying(a);
  await expectPlaying(b);
  // The enhancer's canvas is not in the page; find it through captureStream (the one canvas that feeds the sender).
  const found = await a.evaluate(() => {
    const w = window as unknown as { __canvases?: HTMLCanvasElement[] };
    return (w.__canvases ?? []).length;
  });
  expect(found).toBeGreaterThan(0);
  // Whether the video being SENT comes from the canvas (processed) or straight from the camera.
  const sendsCanvas = () =>
    a.evaluate(() => {
      const pcs = (window as unknown as { __pcs: RTCPeerConnection[] }).__pcs;
      const sender = pcs[pcs.length - 1]?.getSenders().find((s) => s.track?.kind === 'video');
      const canvas = (window as unknown as { __canvasTracks: MediaStreamTrack[] }).__canvasTracks;
      return sender?.track ? canvas.includes(sender.track) : false;
    });
  expect(await sendsCanvas()).toBe(true);
  await a.evaluate(() => {
    for (const c of (window as unknown as { __canvases: HTMLCanvasElement[] }).__canvases) {
      c.dispatchEvent(new Event('contextlost', { cancelable: true }));
    }
  });
  await expect.poll(sendsCanvas).toBe(false);
  // The raw camera keeps flowing to the peer while the canvas is lost.
  const framesWhileLost = await decodedFrames(b);
  await expect.poll(() => decodedFrames(b), { timeout: 20_000 }).toBeGreaterThan(framesWhileLost + 15);
  await a.evaluate(() => {
    for (const c of (window as unknown as { __canvases: HTMLCanvasElement[] }).__canvases) {
      c.dispatchEvent(new Event('contextrestored'));
    }
  });
  const framesAtRestore = await decodedFrames(b);
  await expect.poll(() => decodedFrames(b), { timeout: 20_000 }).toBeGreaterThan(framesAtRestore + 15);
  await expectPlaying(b);
  await expect.poll(sendsCanvas).toBe(true);
  await expect(a.getByTestId('video-remote')).toBeVisible();
  await ca.close();
  await cb.close();
});
