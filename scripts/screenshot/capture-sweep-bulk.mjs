// Mid-run and after-state harness captures for the bulk-sweep animation gate.
//
// Two bulk runs are captured against the real app in the screenshot harness:
// - idle-50: the idle arm moving 49 cards to Done over a dense 1,300-card
//   Done column (`?scale=200&done=1300&rpcLatency=15&cardTransport=zoom`);
// - done-50: archiving 52 cards from that dense Done column
//   (`?done=1300&doneEligible=50&rpcLatency=15&cardTransport=zoom`).
//
// Each run yields a MID frame (taken while the running pill is live) and an
// AFTER frame (pill gone and tail drained), plus the in-page census of WAAPI
// animations/transport nodes that proves the bulk gate suppressed the
// per-card dissolves. Artifacts land under docs/uat/.
//
// Usage:
//   npm run build
//   npx vite --config scripts/screenshot/vite.config.ts &    # or a preview server
//   HARNESS_URL=http://localhost:5173/ node scripts/screenshot/capture-sweep-bulk.mjs
//
// Env: CHROME_PATH, HARNESS_URL (default http://localhost:5173/), OUT_DIR
// (default docs/uat).
import { mkdir, writeFile } from "node:fs/promises";
import puppeteer from "puppeteer-core";

const CHROME =
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = process.env.HARNESS_URL ?? "http://localhost:5173/";
const OUT_DIR = process.env.OUT_DIR ?? "docs/uat";
const VIEWPORT = { width: 2600, height: 1080, deviceScaleFactor: 1 };

const CASES = [
  {
    id: "sweep-bulk-idle-50",
    lane: "idle-awhile",
    query: "scale=200&done=1300&rpcLatency=15&cardTransport=zoom",
    fixture: "SIM_BULK_THREADS(200) + SIM_BULK_DONE_THREADS(1300)",
    midAfterDone: 18,
  },
  {
    id: "sweep-bulk-done-50",
    lane: "done",
    query: "done=1300&doneEligible=50&rpcLatency=15&cardTransport=zoom",
    fixture: "SIM_BULK_DONE_THREADS(1300), 50 past the archive threshold",
    midAfterDone: 18,
  },
];

function installCensus() {
  const census = { animations: [] };
  window.__sweepCaptureCensus = census;
  const origAnimate = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    try {
      census.animations.push({
        t: Math.round(performance.now()),
        duration: typeof options === "number" ? options : (options?.duration ?? 0),
      });
    } catch {
      /* never break the app's own call */
    }
    return origAnimate.call(this, keyframes, options);
  };
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  defaultViewport: VIEWPORT,
  args: ["--hide-scrollbars"],
});
const evidence = { base: BASE, viewport: VIEWPORT, cases: [] };

try {
  await mkdir(OUT_DIR, { recursive: true });
  for (const item of CASES) {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(installCensus);
    const url = `${BASE}?${item.query}`;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await page.waitForSelector(`[data-column-id="${item.lane}"]`, { timeout: 90_000 });
    // Quiet gate before the gesture.
    await page.evaluate(async () => {
      const startedAt = performance.now();
      let lastActivity = performance.now();
      const observer = new MutationObserver(() => {
        lastActivity = performance.now();
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });
      let lastCount = -1;
      while (performance.now() - startedAt < 40_000) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const count = document.querySelectorAll("[data-thread-card]").length;
        if (count !== lastCount) {
          lastCount = count;
          lastActivity = performance.now();
        }
        if (performance.now() - startedAt >= 2500 && performance.now() - lastActivity >= 1000) {
          break;
        }
      }
      observer.disconnect();
    });

    const armed = await page.evaluate((laneId) => {
      const lane = document.querySelector(`[data-column-id="${laneId}"]`);
      const button = lane?.querySelector("[data-sweep-button]");
      const eligible = Number(
        /(\d+)\s+eligible/.exec(button?.getAttribute("aria-label") ?? "")?.[1] ?? "0",
      );
      button?.click();
      return { eligible, label: button?.getAttribute("aria-label") ?? null };
    }, item.lane);

    const before = await page.evaluate((laneId) => ({
      laneCards: document.querySelectorAll(`[data-column-id="${laneId}"] [data-thread-card]`).length,
      totalCards: document.querySelectorAll("[data-thread-card]").length,
      animations: window.__sweepCaptureCensus.animations.length,
    }), item.lane);

    await page.evaluate(() => {
      const button = document.querySelector("[data-sweep-button][aria-pressed='true']");
      if (button === null) throw new Error("no armed sweep button");
      window.__sweepCaptureStart = performance.now();
      button.click();
    });

    // Wait for the running pill to report some progress, then photograph.
    const mid = await page.evaluate(async (targetDone) => {
      const pill = () => document.querySelector("[data-sweep-button][aria-label^='Sweeping']");
      const read = () => {
        const node = pill();
        if (node === null) return null;
        const label = node.getAttribute("aria-label") ?? "";
        const match = /^Sweeping: (\d+) of (\d+)/.exec(label);
        return match === null ? null : { done: Number(match[1]), total: Number(match[2]), label };
      };
      const deadline = performance.now() + 60_000;
      while (performance.now() < deadline) {
        const state = read();
        if (state !== null && state.done >= targetDone) return state;
        if (state === null && pill() === null) break;
        await new Promise((resolve) => requestAnimationFrame(resolve));
      }
      return read();
    }, item.midAfterDone);
    const midPath = `${OUT_DIR}/${item.id}-mid.png`;
    await page.screenshot({ path: midPath });
    const midState = await page.evaluate((laneId) => ({
      tMs: Math.round(performance.now() - window.__sweepCaptureStart),
      ghosts: document.querySelectorAll("[data-transport-ghost]").length,
      arrivals: document.querySelectorAll("[data-transport-arrival]").length,
      laneCards: document.querySelectorAll(`[data-column-id="${laneId}"] [data-thread-card]`).length,
      animations: window.__sweepCaptureCensus.animations.length,
      pillLabel: document.querySelector("[data-sweep-button][aria-label^='Sweeping']")?.getAttribute("aria-label") ?? null,
    }), item.lane);

    // Wait for the run to finish and the tail to settle.
    await page.evaluate(async () => {
      const pill = () => document.querySelector("[data-sweep-button][aria-label^='Sweeping']");
      const deadline = performance.now() + 180_000;
      while (pill() !== null && performance.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 40));
      }
      await new Promise((resolve) => setTimeout(resolve, 1100));
    });
    const afterPath = `${OUT_DIR}/${item.id}-after.png`;
    await page.screenshot({ path: afterPath });
    const after = await page.evaluate((laneId) => ({
      tMs: Math.round(performance.now() - window.__sweepCaptureStart),
      ghosts: document.querySelectorAll("[data-transport-ghost]").length,
      arrivals: document.querySelectorAll("[data-transport-arrival]").length,
      laneCards: document.querySelectorAll(`[data-column-id="${laneId}"] [data-thread-card]`).length,
      totalCards: document.querySelectorAll("[data-thread-card]").length,
      animations: window.__sweepCaptureCensus.animations.length,
      pillLabel: document.querySelector("[data-sweep-button][aria-label^='Sweeping']")?.getAttribute("aria-label") ?? null,
      notice: document.querySelector("[data-sweep-notice], [role='status']")?.textContent ?? null,
    }), item.lane);
    await page.close();

    const record = {
      id: item.id,
      query: item.query,
      url,
      fixture: item.fixture,
      armed,
      before,
      mid: { ...mid, screenshot: midPath, state: midState },
      after: { screenshot: afterPath, ...after },
    };
    evidence.cases.push(record);
    console.log(JSON.stringify(record));
  }
} finally {
  await browser.close();
}

await writeFile(`${OUT_DIR}/sweep-bulk-evidence.json`, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(`evidence: ${OUT_DIR}/sweep-bulk-evidence.json`);
