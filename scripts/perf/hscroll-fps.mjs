/**
 * Horizontal-scroll FPS pass for the Parent (ruler+wrap) board.
 *
 * The operator's report: "horizontal scrolling remains extremely janky" in
 * Parent thread view. This probe answers three questions with numbers, and
 * changes no app behavior:
 *
 *   1. Is the pan smooth, frame by frame? (rAF frame census, long tasks)
 *   2. Where in the pan does it break? Ten stops along the board's horizontal
 *      travel, each split into its MOVING window and its REST window, so the
 *      gesture and the settle/re-lock machinery that follows it are priced
 *      separately.
 *   3. Which shipped feature pays for it? An ablation ladder — the sticky row
 *      rail, the sticky lane headers, the 200ms band-height/width transitions,
 *      offscreen lane containment the board does not ship, and paint effects —
 *      each switched off in CSS and re-measured against the same ten stops.
 *
 * Driving is real browser input at one wheel event per animation frame, with
 * the step sized by elapsed frame time and a chosen velocity: that is what a
 * trackpad sends, as opposed to one synthetic jump to a target offset. Touch
 * cases drive CDP touch events the same way.
 *
 * Measurement is read-only: a rAF sampler (frame time, scrollLeft, locked
 * lane), a long-task observer, a layout-shift observer, a mutation census,
 * React commit timestamps, and Chrome's own cumulative Performance metrics
 * (Layout / RecalcStyle / Script / Task) delta'd per window.
 *
 * Usage:
 *   npm run build                     # the harness loads dist/app.css
 *   node scripts/perf/hscroll-fps.mjs
 *   HS_CASES=desktop HS_STOPS=10 node scripts/perf/hscroll-fps.mjs
 *   HS_ABLATIONS=baseline node scripts/perf/hscroll-fps.mjs      # pan only
 *
 * Env: CHROME_PATH, HARNESS_PORT (5495), OUT_DIR (docs/perf),
 *      HS_CASES (desktop), HS_STOPS (10), HS_ABLATIONS (all),
 *      HS_VELOCITY (900 px/s), HS_REST_MS (1600), HS_IDLE_MS (900),
 *      HS_REPEATS (1), HS_CPU_THROTTLE (1).
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import puppeteer from "puppeteer-core";
import { startHarness } from "../uat/harness.mjs";

const CHROME =
  process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = Number(process.env.HARNESS_PORT ?? "5495");
const OUT_DIR = process.env.OUT_DIR ?? "docs/perf";
const STOPS = Math.max(2, Number(process.env.HS_STOPS ?? "10"));
const VELOCITY = Number(process.env.HS_VELOCITY ?? "900");
const REST_MS = Number(process.env.HS_REST_MS ?? "1600");
const IDLE_MS = Number(process.env.HS_IDLE_MS ?? "900");
const REPEATS = Math.max(1, Number(process.env.HS_REPEATS ?? "1"));
const CPU_THROTTLE = Math.max(1, Number(process.env.HS_CPU_THROTTLE ?? "1"));
/** Also drive small in-lane nibbles (+/-150px) at every stop: the same-lane
 *  settle path, where no re-lock happens and only the re-pin correction runs. */
/** Where the cursor rests for the whole pass: "center" hovers a card, "rail"
 *  parks over the sticky row rail, where no card can be hovered. */
const POINTER = process.env.HS_POINTER ?? "center";
const NIBBLE = process.env.HS_NIBBLE === "1";
const NIBBLE_PX = Number(process.env.HS_NIBBLE_PX ?? "150");
/** Run the Chrome-trace attribution pass (one full sweep per case/ablation). */
const TRACE = process.env.HS_TRACE === "1";

/** The CSS-only feature ablations: each is a shipped implementation detail
 *  switched off at runtime, so the board, the fixtures and the gesture are
 *  identical between a baseline run and its ablated twin. */
const ABLATIONS = {
  baseline: null,
  /** The row rail is `position: sticky; left: 0` inside the scroller, so every
   *  frame of a horizontal pan repaints a pinned 104px column. */
  "rail-unsticky": "[data-rail]{position:static!important}",
  /** Each lane's header is `position: sticky; top: 0` — 55 of them on the
   *  scaled board, each a paint layer riding over the wrapped bands. */
  "headers-unsticky": "[data-lane-header]{position:static!important}",
  /** The recut animates every size: rail rows, all 440 bands, the spacer. */
  "no-transitions": "*{transition-duration:0s!important}",
  /** Keyframe animations off only (the working/attention dot pulses). */
  "no-animations": "*{animation:none!important}",
  /** Both, the original blunt ablation. */
  "no-motion-css": "*{transition-duration:0s!important;animation:none!important}",
  /** The 200ms height transition on every band and rail row (the recut's
   *  board-wide reflow animation). */
  "no-band-transition": "[data-band],[data-rail-row]{transition:none!important}",
  /** The 200ms width transition on the trailing spacer. */
  "no-spacer-transition": "[data-parent-board] > div > div:last-child{transition:none!important}",
  /** Card-level transitions (surface, tone, chip colours). */
  "no-card-transition": "[data-thread-card],[data-thread-card] *{transition:none!important}",
  /** Section-level transitions (lane shading, header border). */
  "no-section-transition": "section[data-lane-id],[data-lane-header]{transition:none!important}",
  /** Offscreen lanes stop rendering (containment the board does not ship):
   *  prices the per-frame cost of the whole lane DOM. */
  "lanes-contained":
    "section[data-lane-id]{content-visibility:auto;contain-intrinsic-size:auto 144px}",
  /** Paint-lite: card shadows and backdrop blur dropped. */
  "no-paint-fx": "*{box-shadow:none!important;backdrop-filter:none!important}",
};

const CASE_SPECS = {
  desktop: {
    drive: "wheel",
    viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
    query: "groupBy=parent&scale=300",
  },
  laptop: {
    drive: "wheel",
    viewport: { width: 1280, height: 700, deviceScaleFactor: 1 },
    query: "groupBy=parent&scale=300",
  },
  phone: {
    drive: "touch",
    viewport: { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
    query: "groupBy=parent&scale=300",
  },
  /** The UAT fixture size: five lanes, 2.2k of travel. The control that shows
   *  whether the cost is per-lane or per-frame. */
  small: {
    drive: "wheel",
    viewport: { width: 1440, height: 900, deviceScaleFactor: 1 },
    query: "groupBy=parent",
  },
  /** The width/height isolation cells for the laptop regression. */
  w1280h900: {
    drive: "wheel",
    viewport: { width: 1280, height: 900, deviceScaleFactor: 1 },
    query: "groupBy=parent&scale=300",
  },
  w1440h700: {
    drive: "wheel",
    viewport: { width: 1440, height: 700, deviceScaleFactor: 1 },
    query: "groupBy=parent&scale=300",
  },
  w1600h900: {
    drive: "wheel",
    viewport: { width: 1600, height: 900, deviceScaleFactor: 1 },
    query: "groupBy=parent&scale=300",
  },
};

const caseNames = (process.env.HS_CASES ?? "desktop").split(",").map((s) => s.trim()).filter(Boolean);
const ablationNames = (process.env.HS_ABLATIONS ?? Object.keys(ABLATIONS).join(","))
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
for (const name of ablationNames) {
  if (!(name in ABLATIONS)) {
    throw new Error(`unknown ablation "${name}" — one of ${Object.keys(ABLATIONS).join(", ")}`);
  }
}
for (const name of caseNames) {
  if (!(name in CASE_SPECS)) throw new Error(`unknown case "${name}" — one of ${Object.keys(CASE_SPECS).join(", ")}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const round = (value, digits = 1) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/**
 * The in-page instrument, installed before any document script so React's
 * module init finds the DevTools hook. Deliberately cheap: a fiber walk per
 * commit would tax the frames being measured, so commits are timestamps only
 * and the attribution leans on Chrome's own Layout/Style/Script counters.
 */
function installInstrument() {
  const w = window;
  w.__hs = { frames: [], long: [], shifts: [], commits: [], mut: [], marks: [], errors: [], scrollEvents: [] };
  const noteError = (where, error) => {
    if (w.__hs.errors.length < 20) {
      w.__hs.errors.push(`${where}: ${String(error && error.message ? error.message : error)}`);
    }
  };
  try {
    const hook = {
      renderers: new Map(),
      supportsFiber: true,
      inject(renderer) {
        const id = hook.renderers.size + 1;
        hook.renderers.set(id, renderer);
        return id;
      },
      onCommitFiberRoot() {
        w.__hs.commits.push(performance.now());
      },
      onCommitFiberUnmount() {},
      checkDCE() {},
    };
    w.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook;
  } catch (error) {
    noteError("devtools-hook", error);
  }
  try {
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) w.__hs.long.push([entry.startTime, entry.duration]);
    }).observe({ entryTypes: ["longtask"] });
  } catch (error) {
    noteError("longtask", error);
  }
  try {
    // Layout instability: the API that scores content moving where the
    // operator did not ask it to.
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (typeof entry.value !== "number") continue;
        w.__hs.shifts.push([entry.startTime, entry.value, entry.hadRecentInput === true]);
      }
    }).observe({ type: "layout-shift", buffered: true });
  } catch (error) {
    noteError("layout-shift", error);
  }
  const board = () => document.querySelector("[data-parent-board]");
  const lockedLane = (el) => {
    if (el === null) return null;
    const locked = el.querySelector("section[data-locked]");
    return locked === null ? null : locked.getAttribute("data-lane-id");
  };
  // Forced-layout census: every getBoundingClientRect / offset* read an app
  // handler performs costs a synchronous layout when the tree is dirty. The
  // wrapper only counts, so it cannot change behavior beyond its own call.
  try {
    const rect = Element.prototype.getBoundingClientRect;
    w.__hs.rectReads = [];
    Element.prototype.getBoundingClientRect = function wrapped() {
      w.__hs.rectReads.push(performance.now());
      return rect.call(this);
    };
  } catch (error) {
    noteError("rect-wrapper", error);
  }
  try {
    const offsets = ["offsetTop", "offsetLeft", "offsetWidth", "offsetHeight", "scrollWidth", "scrollHeight"];
    w.__hs.offsetReads = [];
    for (const key of offsets) {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, key);
      if (descriptor?.get === undefined) continue;
      Object.defineProperty(HTMLElement.prototype, key, {
        configurable: true,
        get() {
          w.__hs.offsetReads.push(performance.now());
          return descriptor.get.call(this);
        },
      });
    }
  } catch (error) {
    noteError("offset-wrapper", error);
  }
  // Pointer traffic under a stationary cursor: Blink rebuilds hover state
  // after a scroll, which lands in the board's mousemove handler.
  w.__hs.pointer = [];
  for (const kind of ["mousemove", "mouseover", "pointermove"]) {
    document.addEventListener(
      kind,
      (event) => {
        w.__hs.pointer.push([event.timeStamp, kind, event.clientX, event.clientY]);
      },
      { capture: true, passive: true },
    );
  }
  const tick = (ts) => {
    try {
      const el = board();
      w.__hs.frames.push([ts, el === null ? -1 : el.scrollLeft, lockedLane(el)]);
    } catch (error) {
      noteError("frame", error);
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  try {
    new MutationObserver((records) => {
      const t = performance.now();
      const el = board();
      const lane = lockedLane(el);
      for (const record of records) {
        const kind =
          record.type === "childList" ? "child" : record.type === "attributes" ? "attr" : "text";
        w.__hs.mut.push([t, kind, record.attributeName ?? "", lane]);
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["data-locked", "style", "class"],
    });
  } catch (error) {
    noteError("mutation-observer", error);
  }
  const attach = () => {
    const el = board();
    if (el === null) {
      requestAnimationFrame(attach);
      return;
    }
    el.addEventListener("scroll", () => w.__hs.scrollEvents.push([performance.now(), el.scrollLeft]), {
      passive: true,
    });
  };
  attach();
  w.__hs.mark = (name) => {
    w.__hs.marks.push([name, performance.now()]);
    return w.__hs.marks.length;
  };
}

// ── Node-side math ────────────────────────────────────────────────────────

const NOMINAL_FRAME_MS = 1000 / 60;
const droppedFor = (gapMs) => Math.max(0, Math.round(gapMs / NOMINAL_FRAME_MS) - 1);

function frameStats(frames) {
  const gaps = [];
  for (let i = 1; i < frames.length; i += 1) {
    gaps.push({ t: frames[i][0], gap: frames[i][0] - frames[i - 1][0], sl: frames[i][1] });
  }
  if (gaps.length === 0) {
    return { frames: frames.length, fps: null, p50: null, p95: null, worst: null, dropped: 0, over33: 0, over50: 0 };
  }
  const sorted = gaps.map((entry) => entry.gap).sort((a, b) => a - b);
  const pct = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)))];
  const worst = gaps.reduce((best, entry) => (entry.gap > best.gap ? entry : best), gaps[0]);
  const total = gaps.reduce((sum, entry) => sum + entry.gap, 0);
  return {
    frames: frames.length,
    fps: round((gaps.length / total) * 1000),
    p50: round(pct(0.5)),
    p95: round(pct(0.95)),
    worst: { gap: round(worst.gap), at: round(worst.t), scrollLeft: round(worst.sl, 0) },
    dropped: gaps.reduce((sum, entry) => sum + droppedFor(entry.gap), 0),
    over33: gaps.filter((entry) => entry.gap > 33).length,
    over50: gaps.filter((entry) => entry.gap > 50).length,
  };
}

/** Motion the gesture did NOT ask for: per-frame scrollLeft deltas of 8px or
 *  more. In a moving window these are the driver's own steps; in a rest window
 *  nothing is driving the scroller, so every one is the app moving the board
 *  under the operator. */
function motionEvents(frames, t0, thresholdPx = 8) {
  const events = [];
  for (let i = 1; i < frames.length; i += 1) {
    const delta = frames[i][1] - frames[i - 1][1];
    if (Math.abs(delta) >= thresholdPx) {
      events.push({
        t: round(frames[i][0]),
        atMs: t0 === null ? null : round(frames[i][0] - t0),
        delta: round(delta, 0),
        scrollLeft: round(frames[i][1], 0),
      });
    }
  }
  return {
    count: events.length,
    totalPx: round(events.reduce((sum, entry) => sum + Math.abs(entry.delta), 0), 0),
    netPx: round(events.reduce((sum, entry) => sum + entry.delta, 0), 0),
    firstAtMs: events.length === 0 ? null : events[0].atMs,
    lastAtMs: events.length === 0 ? null : events[events.length - 1].atMs,
    biggest: events.length === 0 ? null : events.reduce((a, b) => (Math.abs(b.delta) > Math.abs(a.delta) ? b : a)),
    events: events.slice(0, 12),
  };
}

function metricsDelta(before, after) {
  const pick = (snapshot) => new Map(snapshot.metrics.map((entry) => [entry.name, entry.value]));
  const a = pick(before);
  const b = pick(after);
  const delta = (name) => {
    const from = a.get(name);
    const to = b.get(name);
    return typeof from === "number" && typeof to === "number" ? to - from : null;
  };
  const ms = (name) => {
    const value = delta(name);
    return value === null ? null : round(value * 1000);
  };
  return {
    taskMs: ms("TaskDuration"),
    scriptMs: ms("ScriptDuration"),
    layoutMs: ms("LayoutDuration"),
    styleMs: ms("RecalcStyleDuration"),
    layoutCount: delta("LayoutCount"),
    styleCount: delta("RecalcStyleCount"),
    nodes: delta("Nodes"),
  };
}

function windowSlice(payload, t0, t1) {
  const frames = payload.frames.filter((frame) => frame[0] >= t0 && frame[0] <= t1);
  const long = payload.long.filter((entry) => entry[0] >= t0 && entry[0] + entry[1] <= t1);
  const commits = payload.commits.filter((t) => t >= t0 && t <= t1);
  const muts = payload.mut.filter((entry) => entry[0] >= t0 && entry[0] <= t1);
  const scrolls = payload.scrollEvents.filter((entry) => entry[0] >= t0 && entry[0] <= t1);
  const shifts = payload.shifts.filter((entry) => entry[0] >= t0 && entry[0] <= t1);
  const locks = [];
  let previous = null;
  for (const frame of frames) {
    if (frame[2] !== previous) {
      locks.push({ t: round(frame[0]), lane: frame[2] });
      previous = frame[2];
    }
  }
  const pointer = (payload.pointer ?? []).filter((entry) => entry[0] >= t0 && entry[0] <= t1);
  const rectReads = (payload.rectReads ?? []).filter((t) => t >= t0 && t <= t1).length;
  const offsetReads = (payload.offsetReads ?? []).filter((t) => t >= t0 && t <= t1).length;
  return {
    ...frameStats(frames),
    pointerEvents: {
      total: pointer.length,
      move: pointer.filter((entry) => entry[1] === "mousemove").length,
      over: pointer.filter((entry) => entry[1] === "mouseover").length,
    },
    forcedLayoutReads: { rect: rectReads, offset: offsetReads },
    longTasks: {
      count: long.length,
      totalMs: round(long.reduce((sum, entry) => sum + entry[1], 0)),
      worstMs: long.length === 0 ? null : round(Math.max(...long.map((entry) => entry[1]))),
    },
    layoutShifts: {
      count: shifts.length,
      score: round(shifts.reduce((sum, entry) => sum + entry[1], 0), 4),
      unrequestedCount: shifts.filter((entry) => entry[2] === false).length,
      unrequestedScore: round(
        shifts.filter((entry) => entry[2] === false).reduce((sum, entry) => sum + entry[1], 0),
        4,
      ),
    },
    commits: commits.length,
    mutations: {
      total: muts.length,
      child: muts.filter((entry) => entry[1] === "child").length,
      attr: muts.filter((entry) => entry[1] === "attr").length,
      text: muts.filter((entry) => entry[1] === "text").length,
    },
    scrollEvents: scrolls.length,
    lockChanges: locks.length > 0 ? locks.length - 1 : 0,
    lockSequence: locks.map((entry) => entry.lane),
    travelled: frames.length === 0 ? 0 : round(frames[frames.length - 1][1] - frames[0][1], 0),
    frozenFrames: (() => {
      let frozen = 0;
      for (let i = 1; i < frames.length; i += 1) {
        if (Math.abs(frames[i][1] - frames[i - 1][1]) < 0.5) frozen += 1;
      }
      return frozen;
    })(),
    motion: motionEvents(frames, t0),
  };
}

// ── Drivers ───────────────────────────────────────────────────────────────

/** Wheel cadence. A trackpad delivers ~120Hz; at 60Hz paints two events land per
 *  frame and coalesce, which is exactly the smooth motion a pan should show. */
const WHEEL_INTERVAL_MS = Number(process.env.HS_WHEEL_MS ?? "8");

/**
 * Emit wheel steps at a fixed cadence, sized by `VELOCITY`, so the content
 * moves at a constant speed. The step is fire-and-forget: awaiting each CDP
 * round trip would drag the cadence to ~30ms and carve the pan into visible
 * 30px bites that the app never produced.
 */
async function panWheel(page, client, point, fromLeft, toLeft) {
  const distance = toLeft - fromLeft;
  if (Math.abs(distance) < 1) return { events: 0, sent: 0 };
  const direction = Math.sign(distance);
  const step = (VELOCITY * WHEEL_INTERVAL_MS) / 1000;
  const count = Math.ceil(Math.abs(distance) / step);
  const started = Date.now();
  for (let i = 1; i <= count; i += 1) {
    const due = i * WHEEL_INTERVAL_MS;
    const wait = due - (Date.now() - started);
    if (wait > 0) await sleep(wait);
    const remaining = Math.abs(distance) - step * (i - 1);
    void client
      .send("Input.dispatchMouseEvent", {
        type: "mouseWheel",
        x: point.x,
        y: point.y,
        deltaX: direction * Math.min(step, remaining),
        deltaY: 0,
        pointerType: "mouse",
      })
      .catch(() => {});
    if (i % 24 === 0) await sleep(0); // let the channel drain
  }
  return { events: count, sent: round(Math.min(step * count, Math.abs(distance)), 0) };
}

/** The same velocity law as a finger drag: one touchstart, one touchMove per
 *  step, one touchend. */
async function panTouch(page, client, point, fromLeft, toLeft) {
  const distance = toLeft - fromLeft;
  if (Math.abs(distance) < 1) return { events: 0, sent: 0 };
  const direction = Math.sign(distance);
  const step = (VELOCITY * WHEEL_INTERVAL_MS) / 1000;
  const count = Math.ceil(Math.abs(distance) / step);
  const emit = (type, x) =>
    void client
      .send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x, y: point.y }],
      })
      .catch(() => {});
  emit("touchStart", point.x);
  const started = Date.now();
  for (let i = 1; i <= count; i += 1) {
    const due = i * WHEEL_INTERVAL_MS;
    const wait = due - (Date.now() - started);
    if (wait > 0) await sleep(wait);
    const travelled = Math.min(step * i, Math.abs(distance));
    // A finger moving left reveals content to the right: opposite sign.
    emit("touchMove", point.x - direction * travelled);
    if (i % 24 === 0) await sleep(0);
  }
  emit("touchEnd", point.x - direction * Math.abs(distance));
  return { events: count, sent: round(Math.min(step * count, Math.abs(distance)), 0) };
}

async function waitForQuiet(page, quietMs = 600, timeoutMs = 20000) {
  const started = Date.now();
  let lastMutations = await page.evaluate(() => window.__hs.mut.length);
  let lastChange = Date.now();
  while (Date.now() - started < timeoutMs) {
    await sleep(120);
    const now = await page.evaluate(() => window.__hs.mut.length);
    if (now !== lastMutations) {
      lastMutations = now;
      lastChange = Date.now();
    } else if (Date.now() - lastChange >= quietMs) {
      return true;
    }
  }
  return false;
}

async function boardGeometry(page) {
  return page.evaluate(() => {
    const el = document.querySelector("[data-parent-board]");
    if (el === null) return null;
    const sections = [...document.querySelectorAll("section[data-lane-id]")];
    const locked = sections.find((s) => s.hasAttribute("data-locked"));
    const ruler = document.querySelector('[data-variant="ruler"]');
    const mini = document.querySelector('[data-variant="mini"]');
    const rect = el.getBoundingClientRect();
    return {
      maxScroll: Math.round(el.scrollWidth - el.clientWidth),
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      lanes: sections.length,
      cards: document.querySelectorAll("[data-thread-card]").length,
      nodes: document.getElementsByTagName("*").length,
      bands: document.querySelectorAll("[data-band]").length,
      rulers: document.querySelectorAll('[data-variant="ruler"]').length,
      minis: document.querySelectorAll('[data-variant="mini"]').length,
      runningAnimations: typeof document.getAnimations === "function" ? document.getAnimations().length : null,
      pulsingElements: document.querySelectorAll("[data-pulse], [data-working-dot], [data-attention]").length,
      lockedLane: locked === undefined ? null : locked.getAttribute("data-lane-id"),
      lockedWidth: locked === undefined ? null : Math.round(locked.getBoundingClientRect().width),
      rulerWidth: ruler === null ? null : Math.round(ruler.getBoundingClientRect().width),
      miniWidth: mini === null ? null : Math.round(mini.getBoundingClientRect().width),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
    };
  });
}

/** Where the wheel is aimed. "center" hovers a card (the operator's own
 *  cursor); "rail" rests on the sticky rail, where nothing can be hovered. */
function pointerPoint(geometry) {
  const x =
    POINTER === "rail"
      ? Math.round(geometry.rect.x + 40)
      : Math.round(geometry.rect.x + geometry.rect.width * 0.55);
  return { x, y: Math.round(geometry.rect.y + geometry.rect.height * 0.5) };
}

async function runCase(browser, base, caseName, ablationName) {
  const spec = CASE_SPECS[caseName];
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(installInstrument);
  await page.setViewport(spec.viewport);
  const client = await page.createCDPSession();
  await client.send("Performance.enable");
  if (CPU_THROTTLE > 1) await client.send("Emulation.setCPUThrottlingRate", { rate: CPU_THROTTLE });
  const url = new URL(base);
  url.search = `?${spec.query}&theme=dark`;
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () =>
      document.querySelector("[data-parent-board]") !== null &&
      document.querySelectorAll("section[data-lane-id]").length > 0,
    { timeout: 30000 },
  );
  await waitForQuiet(page);
  const css = ABLATIONS[ablationName];
  if (css !== null) {
    await page.addStyleTag({ content: css });
    await sleep(250);
  }
  const geometry = await boardGeometry(page);
  if (geometry === null) throw new Error(`${caseName}/${ablationName}: the parent board never rendered`);
  const point = pointerPoint(geometry);
  await page.mouse.move(point.x, point.y);

  // Calibration: how fast this browser ticks a frame with nothing moving.
  // Without it a low fps reading cannot be told from a throttled headless.
  await page.evaluate(() => window.__hs.mark("idle0"));
  await sleep(IDLE_MS);
  await page.evaluate(() => window.__hs.mark("idle1"));
  const idle = await page.evaluate(() => ({
    frames: window.__hs.frames.slice(),
    marks: window.__hs.marks.slice(),
  }));
  const idleStats = frameStats(
    idle.frames.filter((frame) => frame[0] >= idle.marks[0][1] && frame[0] <= idle.marks[1][1]),
  );

  const stopTargets = Array.from({ length: STOPS }, (_, index) =>
    Math.round((geometry.maxScroll * index) / (STOPS - 1)),
  );
  const stops = [];
  for (let index = 0; index < stopTargets.length; index += 1) {
    const target = stopTargets[index];
    const current = await page.evaluate(() => {
      const el = document.querySelector("[data-parent-board]");
      return el === null ? -1 : Math.round(el.scrollLeft);
    });
    const before = await client.send("Performance.getMetrics");
    const geometryBefore = await boardGeometry(page);
    await page.evaluate((n) => window.__hs.mark(`move0:${n}`), index);
    const driven =
      spec.drive === "touch"
        ? await panTouch(page, client, point, current, target)
        : await panWheel(page, client, point, current, target);
    await page.evaluate((n) => window.__hs.mark(`move1:${n}`), index);
    // Mid-gesture reflow snapshot: the board re-cuts on the FIRST scroll event
    // (the lock releases), so this is the layout the finger is dragging over.
    await sleep(40);
    const geometryDuring = await boardGeometry(page);
    await sleep(Math.max(0, REST_MS - 40));
    await page.evaluate((n) => window.__hs.mark(`rest1:${n}`), index);
    const after = await client.send("Performance.getMetrics");
    const geometryAfter = await boardGeometry(page);
    const payload = await page.evaluate(() => ({
      frames: window.__hs.frames.slice(),
      long: window.__hs.long.slice(),
      shifts: window.__hs.shifts.slice(),
      commits: window.__hs.commits.slice(),
      mut: window.__hs.mut.slice(),
      scrollEvents: window.__hs.scrollEvents.slice(),
      pointer: window.__hs.pointer.slice(),
      rectReads: window.__hs.rectReads.slice(),
      offsetReads: window.__hs.offsetReads.slice(),
      marks: window.__hs.marks.slice(),
    }));
    const at = (name) => {
      const mark = payload.marks.find((entry) => entry[0] === name);
      return mark === undefined ? null : mark[1];
    };
    const reached = await page.evaluate(() => {
      const el = document.querySelector("[data-parent-board]");
      return el === null ? null : Math.round(el.scrollLeft);
    });
    stops.push({
      index,
      target,
      reached,
      direction: target >= current ? "right" : "left",
      gesture: driven,
      reflow: {
        before: geometryBefore,
        during: geometryDuring,
        after: geometryAfter,
        scrollWidthDelta: geometryAfter.scrollWidth - geometryBefore.scrollWidth,
        lockedWidthBefore: geometryBefore.lockedWidth,
        lockedWidthAfter: geometryAfter.lockedWidth,
      },
      moving: windowSlice(payload, at(`move0:${index}`), at(`move1:${index}`)),
      rest: windowSlice(payload, at(`move1:${index}`), at(`rest1:${index}`)),
      metrics: metricsDelta(before, after),
    });
  }

  const errors = await page.evaluate(() => window.__hs.errors.slice());
  await page.close();
  return {
    case: caseName,
    ablation: ablationName,
    drive: spec.drive,
    query: spec.query,
    viewport: spec.viewport,
    geometry,
    idle: idleStats,
    stopTargets,
    travelPerStop: round(geometry.maxScroll / (STOPS - 1), 0),
    rulersPerStop: round(geometry.maxScroll / (STOPS - 1) / (geometry.rulerWidth || 216), 2),
    stops,
    errors,
  };
}

/**
 * The in-lane nibble pass: at each of the ten stops, pan `NIBBLE_PX` right and
 * then `NIBBLE_PX` back, resting after each. Nothing crosses a lane boundary,
 * so the board never re-cuts; only the settle's re-pin correction can move it.
 */
async function runNibbles(browser, base, caseName, ablationName) {
  const spec = CASE_SPECS[caseName];
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(installInstrument);
  await page.setViewport(spec.viewport);
  const client = await page.createCDPSession();
  const url = new URL(base);
  url.search = `?${spec.query}&theme=dark`;
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () =>
      document.querySelector("[data-parent-board]") !== null &&
      document.querySelectorAll("section[data-lane-id]").length > 0,
    { timeout: 30000 },
  );
  await waitForQuiet(page);
  const css = ABLATIONS[ablationName];
  if (css !== null) {
    await page.addStyleTag({ content: css });
    await sleep(250);
  }
  const geometry = await boardGeometry(page);
  const point = pointerPoint(geometry);
  await page.mouse.move(point.x, point.y);
  const stops = [];
  const targets = Array.from({ length: STOPS }, (_, index) =>
    Math.round((geometry.maxScroll * index) / (STOPS - 1)),
  );
  for (let index = 0; index < targets.length; index += 1) {
    // Land near the stop first (the cross-lane pan), then nibble in place.
    const current = await page.evaluate(() => {
      const el = document.querySelector("[data-parent-board]");
      return el === null ? -1 : Math.round(el.scrollLeft);
    });
    if (Math.abs(targets[index] - current) > 4) {
      if (spec.drive === "touch") await panTouch(page, client, point, current, targets[index]);
      else await panWheel(page, client, point, current, targets[index]);
      await sleep(REST_MS);
    }
    const nibbles = [];
    for (const sign of [1, -1]) {
      const start = await page.evaluate(() => {
        const el = document.querySelector("[data-parent-board]");
        return el === null ? -1 : Math.round(el.scrollLeft);
      });
      await page.evaluate((n) => window.__hs.mark(`n0:${n}`), `${index}:${sign}`);
      if (spec.drive === "touch") {
        await panTouch(page, client, point, start, start + sign * NIBBLE_PX);
      } else {
        await panWheel(page, client, point, start, start + sign * NIBBLE_PX);
      }
      await page.evaluate((n) => window.__hs.mark(`n1:${n}`), `${index}:${sign}`);
      await sleep(REST_MS);
      await page.evaluate((n) => window.__hs.mark(`n2:${n}`), `${index}:${sign}`);
      const payload = await page.evaluate(() => ({
        frames: window.__hs.frames.slice(),
        long: window.__hs.long.slice(),
        shifts: window.__hs.shifts.slice(),
        commits: window.__hs.commits.slice(),
        mut: window.__hs.mut.slice(),
        scrollEvents: window.__hs.scrollEvents.slice(),
        pointer: window.__hs.pointer.slice(),
        rectReads: window.__hs.rectReads.slice(),
        offsetReads: window.__hs.offsetReads.slice(),
        marks: window.__hs.marks.slice(),
      }));
      const at = (name) => payload.marks.find((entry) => entry[0] === name)?.[1] ?? null;
      const after = await page.evaluate(() => {
        const el = document.querySelector("[data-parent-board]");
        return el === null ? null : Math.round(el.scrollLeft);
      });
      nibbles.push({
        sign,
        start,
        expectedEnd: start + sign * NIBBLE_PX,
        actualEnd: after,
        moving: windowSlice(payload, at(`n0:${index}:${sign}`), at(`n1:${index}:${sign}`)),
        rest: windowSlice(payload, at(`n1:${index}:${sign}`), at(`n2:${index}:${sign}`)),
      });
    }
    stops.push({ index, target: targets[index], nibbles });
  }
  await page.close();
  return {
    case: caseName,
    ablation: ablationName,
    drive: spec.drive,
    geometry,
    nibblePx: NIBBLE_PX,
    stops,
  };
}

// ── Trace pass: what the main thread was doing during one full sweep ──────

const TRACE_CATEGORIES = [
  "toplevel",
  "devtools.timeline",
  "disabled-by-default-devtools.timeline",
  "blink.user_timing",
];

/** Aggregate a Chrome trace by event name on the renderer main thread. Nested
 *  event durations overlap, so the table is "who was on the stack how long",
 *  not a partition of wall time; the top-level task sum is the busy total. */
function summarizeTrace(trace) {
  const events = trace.traceEvents ?? trace;
  const mainThreads = new Set();
  for (const event of events) {
    if (event.name === "thread_name" && event.args?.name === "CrRendererMain") {
      mainThreads.add(`${event.pid}:${event.tid}`);
    }
  }
  const byName = new Map();
  let busyMs = 0;
  let spanMs = 0;
  let first = Infinity;
  let last = -Infinity;
  for (const event of events) {
    if (!mainThreads.has(`${event.pid}:${event.tid}`)) continue;
    if (event.ph !== "X" || typeof event.dur !== "number") continue;
    if (event.dur <= 0) continue;
    first = Math.min(first, event.ts);
    last = Math.max(last, event.ts + event.dur);
    const entry = byName.get(event.name) ?? { count: 0, ms: 0, worstMs: 0 };
    entry.count += 1;
    entry.ms += event.dur / 1000;
    entry.worstMs = Math.max(entry.worstMs, event.dur / 1000);
    byName.set(event.name, entry);
    if (event.name === "ThreadControllerImpl::RunTask" || event.name === "RunTask") {
      busyMs += event.dur / 1000;
    }
  }
  if (Number.isFinite(first) && Number.isFinite(last)) spanMs = (last - first) / 1000;
  const rows = [...byName.entries()]
    .filter(([, value]) => value.ms >= 0.5)
    .sort((a, b) => b[1].ms - a[1].ms)
    .slice(0, 24)
    .map(([name, value]) => ({
      name,
      count: value.count,
      totalMs: round(value.ms),
      worstMs: round(value.worstMs, 2),
    }));
  return {
    spanMs: round(spanMs),
    busyMs: round(busyMs),
    busyShare: spanMs > 0 ? round((busyMs / spanMs) * 100) : null,
    rows,
  };
}

async function runTrace(browser, base, caseName, ablationName) {
  const spec = CASE_SPECS[caseName];
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(installInstrument);
  await page.setViewport(spec.viewport);
  const client = await page.createCDPSession();
  const url = new URL(base);
  url.search = `?${spec.query}&theme=dark`;
  await page.goto(url.href, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(
    () =>
      document.querySelector("[data-parent-board]") !== null &&
      document.querySelectorAll("section[data-lane-id]").length > 0,
    { timeout: 30000 },
  );
  await waitForQuiet(page);
  const css = ABLATIONS[ablationName];
  if (css !== null) {
    await page.addStyleTag({ content: css });
    await sleep(250);
  }
  const geometry = await boardGeometry(page);
  const point = pointerPoint(geometry);
  await page.mouse.move(point.x, point.y);
  // The raw trace is tens of megabytes per sweep and holds nothing the
  // summary does not, so it lives in the OS temp dir and is deleted once
  // summarized: only the per-event table is kept as evidence.
  const path = `${tmpdir()}/hscroll-trace-${caseName}-${ablationName}-${stamp}.json`;
  await page.tracing.start({ path, categories: TRACE_CATEGORIES });
  const driven =
    spec.drive === "touch"
      ? await panTouch(page, client, point, 0, geometry.maxScroll)
      : await panWheel(page, client, point, 0, geometry.maxScroll);
  await sleep(REST_MS);
  await page.tracing.stop();
  await page.close();
  const raw = JSON.parse(await readFile(path, "utf8"));
  const summary = summarizeTrace(raw);
  await rm(path, { force: true });
  return { case: caseName, ablation: ablationName, gesture: driven, summary };
}

// ── Main ──────────────────────────────────────────────────────────────────

const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const { child, base } = await startHarness(PORT);
const runs = [];
const nibbleRuns = [];
const traces = [];
let renderer = null;
try {
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ["--hide-scrollbars"],
  });
  try {
    const probe = await browser.newPage();
    renderer = await probe
      .evaluate(() => {
        const canvas = document.createElement("canvas");
        const gl = canvas.getContext("webgl");
        if (gl === null) return "no-webgl";
        const extension = gl.getExtension("WEBGL_debug_renderer_info");
        return extension === null ? "webgl" : gl.getParameter(extension.UNMASKED_RENDERER_WEBGL);
      })
      .catch(() => null);
    await probe.close();
    for (const caseName of caseNames) {
      for (const ablationName of ablationNames) {
        for (let repeat = 0; repeat < REPEATS; repeat += 1) {
          process.stdout.write(`\n▸ ${caseName} / ${ablationName} / run ${repeat + 1}\n`);
          const result = await runCase(browser, base, caseName, ablationName);
          runs.push(result);
          const movingDropped = result.stops.reduce((sum, stop) => sum + stop.moving.dropped, 0);
          const restDropped = result.stops.reduce((sum, stop) => sum + stop.rest.dropped, 0);
          const snap = result.stops.reduce((sum, stop) => sum + stop.rest.motion.totalPx, 0);
          const shift = result.stops.reduce((sum, stop) => sum + stop.rest.layoutShifts.unrequestedScore, 0);
          process.stdout.write(
            `  idle ${result.idle.fps}fps · moving fps ${result.stops.map((s) => s.moving.fps).join("/")} · ` +
              `dropped m${movingDropped} r${restDropped} · post-gesture ${snap}px · CLS ${round(shift, 3)}\n`,
          );
        }
        if (TRACE) {
          process.stdout.write(`  tracing ${caseName} / ${ablationName} …\n`);
          const trace = await runTrace(browser, base, caseName, ablationName);
          traces.push(trace);
          process.stdout.write(
            `  main thread busy ${trace.summary.busyMs}ms of ${trace.summary.spanMs}ms (${trace.summary.busyShare}%) — ` +
              trace.summary.rows
                .slice(0, 5)
                .map((row) => `${row.name} ${row.totalMs}ms`)
                .join(", ") +
              "\n",
          );
        }
      }
    }
    if (NIBBLE) {
      for (const caseName of caseNames) {
        process.stdout.write(`\n▸ nibbles ${caseName}\n`);
        const result = await runNibbles(browser, base, caseName, "baseline");
        nibbleRuns.push(result);
        const values = result.stops.flatMap((stop) =>
          stop.nibbles.map((nibble) => ({
            drift: nibble.rest.motion.netPx,
            total: nibble.rest.motion.totalPx,
          })),
        );
        const drifting = values.filter((value) => Math.abs(value.drift) >= 8);
        process.stdout.write(
          `  nibble ${result.nibblePx}px × ${values.length}: ${drifting.length} moved after rest, ` +
            `worst drift ${values.reduce((worst, value) => (Math.abs(value.drift) > Math.abs(worst) ? value.drift : worst), 0)}px\n`,
        );
      }
    }
  } finally {
    await browser.close();
  }
} finally {
  child.kill();
}

await mkdir(OUT_DIR, { recursive: true });
const file = `${OUT_DIR}/hscroll-fps-${stamp}.json`;
await writeFile(
  file,
  JSON.stringify(
    {
      generatedAt: new Date().toISOString(),
      nominalFrameMs: NOMINAL_FRAME_MS,
      velocity: VELOCITY,
      restMs: REST_MS,
      idleMs: IDLE_MS,
      cpuThrottle: CPU_THROTTLE,
      pointer: POINTER,
      stops: STOPS,
      renderer,
      ablations: Object.fromEntries(ablationNames.map((name) => [name, ABLATIONS[name]])),
      runs,
      nibbleRuns,
      traces,
    },
    null,
    2,
  ),
);
process.stdout.write(`\nwrote ${file}\n`);
