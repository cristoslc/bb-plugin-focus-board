/**
 * The sweep-animation probe: does the per-card transport storm during a bulk
 * sweep cost measurably, and what does the board actually play?
 *
 * Two sweep arms are measured because they animate differently:
 *
 * - `idle`: the Idle · A while ago lane's broom marks 20-60 long-idle cards
 *   Done (`destination === "done"`, batched six per state write). Every card
 *   relocates from the idle lane to Done, so the board plans lane transports
 *   per batch — six ghosts, six arrivals, and the slot grow/collapse reflow.
 * - `done`: the Done column's broom archives its cards (`destination ===
 *   "archive"`, strictly one at a time because it drives the host sidebar's
 *   single-slot action). Cards vanish from Done rather than relocate; any
 *   animation cost that shows up here is NOT the transport dissolve.
 *
 * Per cell the probe records:
 * - rAF frame intervals during the run (click -> running pill gone) and the
 *   post-run drain (ghost/arrival tail);
 * - long tasks;
 * - wall time from the confirm click to the pill's disappearance;
 * - the WAAPI animation census (every `Element.animate` call, classified:
 *   wipe-out / wipe-in / collapse / grow / spark, with properties);
 * - CSS transition events (the Parent view's `transition-[height]` rows);
 * - CDP Performance metrics delta (layout, recalc-style, script, task);
 * - the lane timeline (cards/ghosts/arrivals sampled once per rAF frame),
 *   so batch waves and the dissolve tail are visible.
 *
 * Configs: `zoom` (the shipped default), `teleport` (the dissolve),
 * `none` (`cardTransport: "none"`), `reduced` (`prefers-reduced-motion:
 * reduce` through CDP). The config is seeded through the harness's
 * `?cardTransport=` query (main.tsx) or CDP media emulation.
 *
 * Usage (production build is the profile that counts, like sweep-latency):
 *   npm run build
 *   npx vite build --config scripts/screenshot/vite.probe.config.ts
 *   npx vite preview --config scripts/screenshot/vite.probe.config.ts &
 *   HARNESS_URL=http://localhost:5174/ node scripts/perf/sweep-animations.mjs
 *
 * Env: CHROME_PATH, HARNESS_PORT (default 5489), HARNESS_URL, OUT_DIR
 * (default docs/perf/), SWEEP_ANIM_REPEATS (3), SWEEP_ANIM_WARMUP (1).
 */
import { mkdir, writeFile } from "node:fs/promises";
import puppeteer from "puppeteer-core";
import { startHarness } from "../uat/harness.mjs";

const CHROME =
  process.env.CHROME_PATH ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = Number(process.env.HARNESS_PORT ?? "5489");
const OUT_DIR = process.env.OUT_DIR ?? "docs/perf";
const HARNESS_URL = process.env.HARNESS_URL ?? "";
const REPEATS = Math.max(1, Number(process.env.SWEEP_ANIM_REPEATS ?? "3"));
const WARMUPS = Math.max(0, Number(process.env.SWEEP_ANIM_WARMUP ?? "1"));
const LATENCY = Number(process.env.SWEEP_ANIM_LATENCY ?? "15");
const META_SCAN = Number(process.env.SWEEP_ANIM_METASCAN ?? "1.5");

function flag(name, fallback) {
  const at = process.argv.indexOf(`--${name}`);
  return at >= 0 ? process.argv[at + 1] : fallback;
}

const ONLY = flag("only", "");
const ARM_FILTER = flag("arm", "");

/** The battery: each cell names its board fixture and the lane it sweeps. */
function buildCells() {
  const cells = [
    // 24-ish and 50-ish idle lanes (the `?scale=` mix puts ~28% in idle-awhile).
    { id: "idle-24", arm: "idle", lane: "idle-awhile", query: "scale=90&done=0", configs: ["zoom", "teleport", "none", "reduced"] },
    { id: "idle-50", arm: "idle", lane: "idle-awhile", query: "scale=200&done=0", configs: ["zoom", "teleport", "none", "reduced"] },
    // The operator's dense shape: a long-lived workspace's Done column beside
    // the idle sweep, so the board pass each batch pays is the real one.
    { id: "idle-24-dense", arm: "idle", lane: "idle-awhile", query: "scale=90&done=1300", configs: ["zoom", "none"] },
    { id: "idle-50-dense", arm: "idle", lane: "idle-awhile", query: "scale=200&done=1300", configs: ["zoom", "teleport", "none", "reduced"] },
    // 50+ Done cards, each past the 2-day archive threshold (plus the 3 base done fixtures).
    { id: "done-50", arm: "done", lane: "done", query: "done=50", configs: ["zoom", "teleport", "none", "reduced"] },
    // The operator's dense shape: archiving 50+ from a 1,300-card Done column
    // (only 50 past the archive threshold, the rest recently retired).
    { id: "done-dense", arm: "done", lane: "done", query: "done=1300&doneEligible=50", configs: ["zoom", "none"] },
  ];
  return cells
    .filter((cell) => ONLY === "" || ONLY.split(",").includes(cell.id))
    .filter((cell) => ARM_FILTER === "" || cell.arm === ARM_FILTER);
}

/** Page-side, before any document script: the census + clocks. */
function installPageInstruments() {
  // React commit count through the DevTools hook contract (production counts
  // commits; render wall is zero there).
  const commits = [];
  window.__animCommits = commits;
  let seq = 0;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject(internals) {
      this.renderers.set(1, internals ?? null);
      return 1;
    },
    onCommitFiberRoot() {
      commits.push({ idx: seq++, t: performance.now() });
    },
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
  };

  const state = {
    startedAt: 0,
    animations: [],
    transitions: [],
    frames: [],
    longTasks: [],
    timeline: [],
    sampling: false,
    rafId: 0,
    pillGoneAt: 0,
    finalCards: null,
  };
  window.__animProbe = state;

  // WAAPI census: every Element.animate call the board makes.
  const origAnimate = Element.prototype.animate;
  Element.prototype.animate = function (keyframes, options) {
    try {
      const list = Array.isArray(keyframes) ? keyframes : [keyframes];
      const props = new Set();
      for (const frame of list) {
        if (frame !== null && typeof frame === "object") {
          for (const key of Object.keys(frame)) {
            if (key !== "offset" && key !== "easing" && key !== "composite") props.add(key);
          }
        }
      }
      const el = this;
      const outside = el.closest?.("[data-transport-out]") ?? null;
      const arrival = el.closest?.("[data-transport-arrival]") ?? null;
      const spark = el.hasAttribute?.("data-transport-spark") || el.closest?.("[data-transport-sparks]") !== null;
      const propList = [...props];
      const layout = propList.some((p) => /^(max|min)?(height|width)$/i.test(p) || /height|width/i.test(p));
      let kind = "other";
      if (spark) kind = "spark";
      else if (outside !== null) {
        kind = layout ? "collapse" : "wipe-out";
      } else if (arrival !== null) {
        kind = layout ? "grow" : "wipe-in";
      }
      const duration = typeof options === "number" ? options : (options?.duration ?? 0);
      state.animations.push({
        t: Math.round(performance.now() * 10) / 10,
        kind,
        layout,
        props: propList,
        duration: Math.round(duration),
        tag: el.tagName,
        out: outside?.getAttribute?.("data-transport-out") ?? null,
        arrival: arrival?.getAttribute?.("data-transport-arrival") ?? null,
      });
    } catch {
      /* an instrument failure must never break the app's own call */
    }
    return origAnimate.call(this, keyframes, options);
  };

  document.addEventListener(
    "transitionrun",
    (event) => {
      state.transitions.push({
        t: Math.round(performance.now() * 10) / 10,
        type: "transitionrun",
        property: event.propertyName,
        target: event.target?.tagName ?? "?",
      });
    },
    { capture: true, passive: true },
  );
  document.addEventListener(
    "animationstart",
    (event) => {
      state.transitions.push({
        t: Math.round(performance.now() * 10) / 10,
        type: "animationstart",
        property: event.animationName ?? "",
        target: event.target?.tagName ?? "?",
      });
    },
    { capture: true, passive: true },
  );

  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        state.longTasks.push({
          t: Math.round(entry.startTime * 10) / 10,
          d: Math.round(entry.duration),
        });
      }
    }).observe({ entryTypes: ["longtask"] });
  } catch {
    /* longtask unsupported: the report says so by the empty array */
  }

  window.__animReset = (startAt) => {
    state.startedAt = startAt;
    state.animations.length = 0;
    state.transitions.length = 0;
    state.frames.length = 0;
    state.longTasks.length = 0;
    state.timeline.length = 0;
    state.pillGoneAt = 0;
    state.finalCards = null;
    commits.length = 0;
    state.sampling = true;
  };
  window.__animStop = () => {
    state.sampling = false;
  };

  // The raf sampler: frame timestamps and the lane timeline in one loop.
  const snapshot = (t) => {
    const laneId = window.__animLane ?? null;
    if (laneId === null) return;
    const lane = document.querySelector(`[data-column-id="${laneId}"]`);
    const ghost = document.querySelectorAll("[data-transport-ghost]").length;
    const arrival = document.querySelectorAll("[data-transport-arrival]").length;
    const doneLane = document.querySelector('[data-column-id="done"]');
    const cardsIn = (el) =>
      el === null
        ? 0
        : [...el.querySelectorAll("[data-thread-card]")].filter(
            (node) => node.closest("[data-transport-ghost]") === null,
          ).length;
    const entry = {
      t: Math.round((t - state.startedAt) * 10) / 10,
      laneCards: cardsIn(lane),
      doneCards: cardsIn(doneLane),
      ghosts: ghost,
      arrivals: arrival,
    };
    const prev = state.timeline[state.timeline.length - 1];
    if (
      prev === undefined ||
      prev.laneCards !== entry.laneCards ||
      prev.doneCards !== entry.doneCards ||
      prev.ghosts !== entry.ghosts ||
      prev.arrivals !== entry.arrivals
    ) {
      state.timeline.push(entry);
    }
  };
  const loop = () => {
    if (!state.sampling) return;
    const now = performance.now();
    state.frames.push(now);
    snapshot(now);
    state.rafId = requestAnimationFrame(loop);
  };
  window.__animStartLoop = () => {
    if (state.rafId !== 0) cancelAnimationFrame(state.rafId);
    state.rafId = requestAnimationFrame(loop);
  };
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  defaultViewport: { width: 1920, height: 1080, deviceScaleFactor: 1 },
  args: ["--hide-scrollbars"],
});

const harness = HARNESS_URL === "" ? await startHarness(PORT) : { base: HARNESS_URL, child: null };
const report = { latency: LATENCY, metaScanMs: META_SCAN, cells: [] };

try {
  for (const cell of buildCells()) {
    for (const config of cell.configs) {
      for (let iteration = 0; iteration < WARMUPS + REPEATS; iteration += 1) {
        const page = await browser.newPage();
        const client = await page.createCDPSession();
        await client.send("Performance.enable");
        if (config === "reduced") {
          await client.send("Emulation.setEmulatedMedia", {
            features: [{ name: "prefers-reduced-motion", value: "reduce" }],
          });
        }
        await page.evaluateOnNewDocument(installPageInstruments);
        await page.evaluateOnNewDocument((lane) => {
          window.__animLane = lane;
        }, cell.lane);
        const params = new URLSearchParams(cell.query);
        params.set("rpcLatency", String(LATENCY));
        params.set("metaScanMs", String(META_SCAN));
        if (config === "zoom" || config === "teleport" || config === "none") {
          params.set("cardTransport", config);
        } else {
          params.set("cardTransport", "zoom");
        }
        const url = `${harness.base}?${params.toString()}`;
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 120_000 });
        await page.waitForSelector(`[data-column-id="${cell.lane}"]`, { timeout: 90_000 });
        // Quiet gate: same law as sweep-latency — a mounting board is not a gesture.
        await page.evaluate(async () => {
          const floor = 2500;
          const ceiling = 40_000;
          const startedAt = performance.now();
          let lastActivity = performance.now();
          const observer = new MutationObserver(() => {
            lastActivity = performance.now();
          });
          observer.observe(document.body, { childList: true, subtree: true, attributes: true });
          let lastCount = -1;
          while (performance.now() - startedAt < ceiling) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            const count = document.querySelectorAll("[data-thread-card]").length;
            if (count !== lastCount) {
              lastCount = count;
              lastActivity = performance.now();
            }
            if (performance.now() - startedAt >= floor && performance.now() - lastActivity >= 1000) {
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
        }, cell.lane);

        const beforeMetrics = await client.send("Performance.getMetrics");

        const measured = await page.evaluate(async (laneId) => {
          const probe = window.__animProbe;
          const button = document.querySelector("[data-sweep-button][aria-pressed='true']");
          if (button === null) throw new Error("no armed sweep button to confirm");
          const start = performance.now();
          window.__animReset(start);
          window.__animStartLoop();
          button.click();
          const pill = () => document.querySelector("[data-sweep-button][aria-label^='Sweeping']");
          await new Promise((resolve) => requestAnimationFrame(() => resolve(undefined)));
          const appearedAt = performance.now();
          // Some arms (a tiny confirm) can finish before the pill paints; only
          // wait for it when it is there at the first frame.
          const pillAppeared = pill() !== null;
          if (pillAppeared) {
            await new Promise((resolve, reject) => {
              const deadline = performance.now() + 180_000;
              const tick = () => {
                if (pill() === null) {
                  requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)));
                } else if (performance.now() > deadline) {
                  reject(new Error("the sweep never finished within 180s"));
                } else {
                  requestAnimationFrame(tick);
                }
              };
              tick();
            });
          }
          const end = performance.now();
          probe.pillGoneAt = end;
          // Drain the coalescer's trailing pass and the transports' tail
          // (~600ms dissolve / collapse past the landing).
          await new Promise((resolve) => setTimeout(resolve, 1100));
          window.__animStop();
          const finalCounts = {
            lane: document.querySelectorAll(`[data-column-id="${laneId}"] [data-thread-card]`).length,
            ghosts: document.querySelectorAll("[data-transport-ghost]").length,
            arrivals: document.querySelectorAll("[data-transport-arrival]").length,
            total: document.querySelectorAll("[data-thread-card]").length,
          };
          probe.finalCards = finalCounts;
          return {
            start,
            appearedAt,
            pillAppeared,
            end,
            frames: probe.frames.slice(),
            animations: probe.animations.slice(),
            transitions: probe.transitions.slice(),
            longTasks: probe.longTasks.slice(),
            timeline: probe.timeline.slice(),
            commits: window.__animCommits.slice(),
            finalCounts,
          };
        }, cell.lane);

        const afterMetrics = await client.send("Performance.getMetrics");
        const metric = (payload, name) =>
          payload.metrics.find((entry) => entry.name === name)?.value ?? 0;
        const deltas = {};
        for (const name of [
          "LayoutCount",
          "RecalcStyleCount",
          "LayoutDuration",
          "RecalcStyleDuration",
          "ScriptDuration",
          "TaskDuration",
        ]) {
          deltas[name] = Math.round((metric(afterMetrics, name) - metric(beforeMetrics, name)) * 10000) / 10000;
        }
        await page.close();

        const cellResult = summarize({
          cell,
          config,
          iteration,
          armed,
          measured,
          deltas,
        });
        report.cells.push(cellResult);
        if (iteration < WARMUPS) continue;
        console.log(lineOf(cellResult));
      }
    }
  }
} finally {
  await browser.close();
  harness.child?.kill();
}

await mkdir(OUT_DIR, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outPath = `${OUT_DIR}/sweep-animations-${stamp}.json`;
await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\nreport: ${outPath}`);

function summarize({ cell, config, iteration, armed, measured, deltas }) {
  const start = measured.start;
  const end = measured.end;
  const relative = (t) => Math.round((t - start) * 10) / 10;
  const frames = measured.frames;
  const runFrames = frames.filter((t) => t <= end);
  const drainFrames = frames.filter((t) => t > end);
  const intervals = (list) => {
    const out = [];
    for (let i = 1; i < list.length; i += 1) out.push(list[i] - list[i - 1]);
    return out;
  };
  const frameStats = (list) => {
    const gaps = intervals(list);
    const span = list.length > 1 ? list[list.length - 1] - list[0] : 0;
    const sorted = [...gaps].sort((a, b) => a - b);
    return {
      frames: list.length,
      spanMs: Math.round(span),
      fps: span > 0 ? Math.round(((list.length - 1) / span) * 10000) / 10 : null,
      meanGapMs: gaps.length > 0 ? Math.round((gaps.reduce((s, v) => s + v, 0) / gaps.length) * 10) / 10 : null,
      p95GapMs: sorted.length > 0 ? Math.round(sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] * 10) / 10 : null,
      maxGapMs: sorted.length > 0 ? Math.round(sorted[sorted.length - 1] * 10) / 10 : null,
      over50Ms: gaps.filter((gap) => gap > 50).length,
    };
  };
  const longTasks = measured.longTasks;
  const animKinds = {};
  for (const animation of measured.animations) {
    const entry = (animKinds[animation.kind] ??= { count: 0, durationMs: 0, layout: animation.layout, firstAt: relative(animation.t), lastAt: relative(animation.t) });
    entry.count += 1;
    entry.durationMs += animation.duration;
    entry.lastAt = Math.max(entry.lastAt, relative(animation.t));
  }
  const transitions = {};
  for (const event of measured.transitions) {
    const key = `${event.type}:${event.property}`;
    const entry = (transitions[key] ??= { count: 0, firstAt: relative(event.t), lastAt: relative(event.t), target: event.target });
    entry.count += 1;
    entry.lastAt = Math.max(entry.lastAt, relative(event.t));
  }
  const timeline = measured.timeline.map((entry) => ({ ...entry }));
  // Batch waves: done-lane card rises (idle arm) or lane card drops (archive arm).
  const waves = [];
  let prevDone = cell.arm === "idle" ? (timeline[0]?.doneCards ?? 0) : null;
  let prevLane = timeline[0]?.laneCards ?? null;
  for (const entry of timeline) {
    if (cell.arm === "idle") {
      if (prevDone !== null && entry.doneCards > prevDone) {
        waves.push({ at: entry.t, delta: entry.doneCards - prevDone, doneCards: entry.doneCards });
      }
      prevDone = entry.doneCards;
    } else {
      if (prevLane !== null && entry.laneCards < prevLane) {
        waves.push({ at: entry.t, delta: prevLane - entry.laneCards, laneCards: entry.laneCards });
      }
      prevLane = entry.laneCards;
    }
  }
  return {
    cell: cell.id,
    arm: cell.arm,
    lane: cell.lane,
    config,
    iteration,
    eligible: armed.eligible,
    armedLabel: armed.label,
    query: cell.query,
    wallMs: Math.round((end - start) * 10) / 10,
    pillAppearedMs: Math.round((measured.appearedAt - start) * 10) / 10,
    pillAppeared: measured.pillAppeared,
    finalCounts: measured.finalCounts,
    runFrames: frameStats(runFrames),
    allFrames: frameStats(frames),
    drainFrames: frameStats(drainFrames),
    longTaskCount: longTasks.length,
    longTaskMs: longTasks.reduce((sum, task) => sum + task.d, 0),
    longTaskMaxMs: longTasks.reduce((max, task) => Math.max(max, task.d), 0),
    animationCount: measured.animations.length,
    layoutAnimationCount: measured.animations.filter((a) => a.layout).length,
    animationKinds: animKinds,
    transitions,
    commits: measured.commits.length,
    cdp: deltas,
    waveCount: waves.length,
    waves,
    timeline: timeline.slice(0, 400),
  };
}

function lineOf(result) {
  return [
    `${result.cell}/${result.config} run ${result.iteration}`,
    `eligible ${result.eligible}`,
    `wall ${result.wallMs}ms`,
    `run fps ${result.runFrames.fps} (p95 gap ${result.runFrames.p95GapMs}ms, >50ms ${result.runFrames.over50Ms})`,
    `all fps ${result.allFrames.fps}`,
    `long tasks ${result.longTaskCount}/${result.longTaskMs}ms max ${result.longTaskMaxMs}`,
    `anims ${result.animationCount} (layout ${result.layoutAnimationCount})`,
    `transitions ${Object.keys(result.transitions).length === 0 ? "none" : JSON.stringify(result.transitions)}`,
    `commits ${result.commits}`,
    `layout ${result.cdp.LayoutDuration}s/${result.cdp.LayoutCount} style ${result.cdp.RecalcStyleDuration}s`,
    `waves ${result.waveCount}`,
  ].join(" | ");
}
