/**
 * The hover census: what a horizontal pan does to the pointer's target and to
 * the number of running CSS transitions.
 *
 * The hscroll-fps pass found frame drops only while the cursor rests over a
 * card, and only with card transitions enabled. This script states the causal
 * chain directly: pan the board with the cursor parked, and poll
 *   - which card is under the pointer (`[data-thread-card]:hover`),
 *   - how many CSS transitions are running (`document.getAnimations()`),
 *   - how many belong to card elements.
 *
 * Usage: npm run build && node scripts/perf/hscroll-hover-census.mjs
 * Env: CHROME_PATH, HARNESS_PORT (5497), OUT_DIR (docs/perf), HC_MS (50).
 */
import { mkdir, writeFile } from "node:fs/promises";
import puppeteer from "puppeteer-core";
import { startHarness } from "../uat/harness.mjs";

const CHROME =
  process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = Number(process.env.HARNESS_PORT ?? "5497");
const OUT_DIR = process.env.OUT_DIR ?? "docs/perf";
const SAMPLE_MS = Number(process.env.HC_MS ?? "50");
const VELOCITY = 900;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const installCensus = () => {
  const w = window;
  w.__hc = { frames: [], samples: [] };
  const tick = (ts) => {
    const el = document.querySelector("[data-parent-board]");
    w.__hc.frames.push([ts, el === null ? -1 : el.scrollLeft]);
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  w.__hc.sample = () => {
    const hovered = document.querySelector("[data-thread-card]:hover");
    const animations = typeof document.getAnimations === "function" ? document.getAnimations() : [];
    const cardAnimations = animations.filter((animation) => {
      const target = animation.effect?.target;
      return target instanceof Element && target.closest("[data-thread-card]") !== null;
    });
    return {
      t: performance.now(),
      scrollLeft: Math.round(document.querySelector("[data-parent-board]")?.scrollLeft ?? -1),
      hovered: hovered === null ? null : hovered.getAttribute("data-thread-card"),
      runningTransitions: animations.length,
      cardTransitions: cardAnimations.length,
    };
  };
};

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const { child, base } = await startHarness(PORT);
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--hide-scrollbars"],
});
let result = null;
try {
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(installCensus);
  await page.setViewport({ width: 1440, height: 700, deviceScaleFactor: 1 });
  const client = await page.createCDPSession();
  const url = new URL(base);
  url.search = "?groupBy=parent&scale=300&theme=dark";
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () => document.querySelector("[data-parent-board]") !== null && document.querySelectorAll("section[data-lane-id]").length > 0,
    { timeout: 30000 },
  );
  await sleep(2500);
  const geometry = await page.evaluate(() => {
    const el = document.querySelector("[data-parent-board]");
    const rect = el.getBoundingClientRect();
    return { rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, maxScroll: el.scrollWidth - el.clientWidth };
  });
  const point = {
    x: Math.round(geometry.rect.x + geometry.rect.width * 0.55),
    y: Math.round(geometry.rect.y + geometry.rect.height * 0.5),
  };
  await page.mouse.move(point.x, point.y);
  await sleep(300);
  const polling = (async () => {
    for (let i = 0; i < 80; i += 1) {
      await page.evaluate(() => window.__hc.samples.push(window.__hc.sample()));
      await sleep(SAMPLE_MS);
    }
  })();
  // Pan ~1800px at 900px/s with one wheel event per 8ms.
  const step = (VELOCITY * 8) / 1000;
  const count = Math.ceil(1800 / step);
  const started = Date.now();
  for (let i = 1; i <= count; i += 1) {
    const wait = i * 8 - (Date.now() - started);
    if (wait > 0) await sleep(wait);
    void client
      .send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: point.x,
        y: point.y,
        deltaX: step,
        deltaY: 0,
        pointerType: "mouse",
      })
      .catch(() => {});
  }
  await polling;
  const payload = await page.evaluate(() => ({ frames: window.__hc.frames.slice(), samples: window.__hc.samples.slice() }));
  const hoveredSequence = [];
  for (const sample of payload.samples) {
    if (hoveredSequence.at(-1)?.hovered !== sample.hovered) hoveredSequence.push(sample);
  }
  const withTransitions = payload.samples.filter((sample) => sample.cardTransitions > 0);
  result = {
    blank: false,
    viewport: { width: 1440, height: 700 },
    geometry,
    sampled: payload.samples.length,
    samples: payload.samples,
    hoverChanges: hoveredSequence.length - 1,
    hoverSequence: hoveredSequence.map((sample) => sample.hovered),
    samplesWithCardTransitions: withTransitions.length,
    maxCardTransitions: payload.samples.reduce((max, sample) => Math.max(max, sample.cardTransitions), 0),
    maxRunningTransitions: payload.samples.reduce((max, sample) => Math.max(max, sample.runningTransitions), 0),
    frameCount: payload.frames.length,
  };
} finally {
  await browser.close();
  child.kill();
}

await mkdir(OUT_DIR, { recursive: true });
const file = `${OUT_DIR}/hscroll-hover-census-${stamp}.json`;
await writeFile(file, JSON.stringify({ generatedAt: new Date().toISOString(), sampleMs: SAMPLE_MS, ...result }, null, 2));
process.stdout.write(
  `\nhovered card changed ${result.hoverChanges}× in ${result.sampled} samples · ` +
    `card transitions running in ${result.samplesWithCardTransitions} samples (max ${result.maxCardTransitions}) · ` +
    `${result.frameCount} frames\nwrote ${file}\n`,
);
