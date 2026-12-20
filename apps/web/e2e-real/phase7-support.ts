import { expect, type Browser, type Page } from '@playwright/test';

/** Shared helpers for the Phase 7 real-backend browser tests (not a test file). */
const PASSWORD = 'a very long passphrase 42';
export const RELAY = process.env['JINGLE_E2E_RELAY'] === 'true';
const run = Date.now().toString(36);
let counter = 0;
export const unique = () => `${run}${++counter}`;

/** Records every RTCPeerConnection and getUserMedia call the page makes, so tests can inspect them. */
export const INSPECT = () => {
  const w = window as unknown as {
    __pcs: RTCPeerConnection[];
    __gum: number;
  };
  w.__pcs = [];
  w.__gum = 0;
  // Every canvas that is turned into a stream: the enhancer's canvas feeds the sender (used by the context-loss test).
  const canvases: HTMLCanvasElement[] = [];
  (w as unknown as { __canvases: HTMLCanvasElement[] }).__canvases = canvases;
  const capture = HTMLCanvasElement.prototype.captureStream;
  // The tracks themselves too: only Chromium gives canvas tracks a class of their own.
  const canvasTracks: MediaStreamTrack[] = [];
  (w as unknown as { __canvasTracks: MediaStreamTrack[] }).__canvasTracks = canvasTracks;
  HTMLCanvasElement.prototype.captureStream = function (this: HTMLCanvasElement, fps?: number) {
    canvases.push(this);
    const stream = capture.call(this, fps);
    canvasTracks.push(...stream.getVideoTracks());
    return stream;
  };
  const Native = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Native {
    constructor(config?: RTCConfiguration) {
      super(config);
      w.__pcs.push(this);
    }
  } as typeof RTCPeerConnection;
  // Every captured device track, so a test can see whether the hardware was let go.
  const captured: MediaStreamTrack[] = [];
  (w as unknown as { __captured: MediaStreamTrack[] }).__captured = captured;
  const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
  navigator.mediaDevices.getUserMedia = async (c) => {
    w.__gum += 1;
    const stream = await gum(c);
    captured.push(...stream.getTracks());
    return stream;
  };
};

export async function registered(page: Page, label: string) {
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

export async function startFinding(page: Page, keyword: string) {
  await page.goto('/find');
  await page.getByLabel('Add a keyword').fill(keyword);
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Start finding people' }).click();
  await page.getByRole('button', { name: 'Allow camera and microphone' }).click();
}

/** Two matched users in a call whose media is flowing in both directions. */
export async function matchedPair(browser: Browser) {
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
export async function expectPlaying(page: Page) {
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

export const pcCount = (page: Page) => page.evaluate(() => (window as unknown as { __pcs: unknown[] }).__pcs.length);
export const gumCount = (page: Page) => page.evaluate(() => (window as unknown as { __gum: number }).__gum);

/** The kinds of the devices this page still holds open. */
export const openDevices = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __captured: MediaStreamTrack[] }).__captured
      .filter((t) => t.readyState === 'live')
      .map((t) => t.kind)
      .sort(),
  );

/** Puts the page in the background, or brings it back, as a browser reports it. */
export const setPageHidden = (page: Page, hidden: boolean) =>
  page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => (value ? 'hidden' : 'visible'),
    });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

/** The type of the local candidate of the selected pair: host, srflx or relay. */
export async function selectedPath(page: Page): Promise<string> {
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
