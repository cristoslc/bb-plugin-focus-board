/**
 * v1.8.10 demo storyboard (2026-12-21).
 *
 * One bullet ships, filmed without a new fixture: the bulk sweep that drops
 * its per-card animations past the 12-card cap (TRANSPORT_BATCH_CAP) and lets
 * the progress pill carry the run. The scale fixture (?scale=200, issue #186)
 * fattens the Idle · A while ago lane with the perf evidence's dense case —
 * 49 eligible threads, nine six-card batches — so the pill counts a real bulk
 * run while the cards leave with no dissolve, slot slide, or row height
 * transition. Sweeps of 12 or fewer keep their animation; that preserved side
 * is the behavior 1.8.6's Done-lane gif already films, so this release carries
 * only the changed case.
 *
 *   npm run build
 *   npx vite --config scripts/screenshot/vite.config.ts
 *   node scripts/screenshot/capture-release-demos.mjs v1.8.10
 */

export const baseParams = "demo=1&groupBy=status";

const IDLE_LANE = '[data-column-id="idle-awhile"]';
const SWEEP_PILL = `${IDLE_LANE} [data-sweep-button]`;

/** Click a selector inside a scope with the real pointer, after gliding. */
async function clickScoped(g, scope, selector, { settle = 0.8 } = {}) {
  const point = await g.page.evaluate(
    ({ scope, selector }) => {
      const root = document.querySelector(scope);
      const el = root === null ? null : root.querySelector(selector);
      if (el === null) return null;
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const box = el.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    },
    { scope, selector },
  );
  if (point === null) throw new Error(`no ${selector} inside ${scope}`);
  await g.glide(point, { frames: 4 });
  await g.page.mouse.click(point.x, point.y);
  await g.sleep(settle * 1000);
  return point;
}

export const demos = [
  {
    id: "bulk-sweep-pill-carries-the-run",
    viewport: { width: 1280, height: 800, deviceScaleFactor: 2 },
    ready: `${IDLE_LANE} [data-thread-card]`,
    params: "&scale=200",
    steps: async (g) => {
      // The dense lane at rest: the bulk population the sweep is about to
      // move, the before-picture the pill counts against.
      await g.scrollInto(IDLE_LANE);
      await g.sleep(600);
      await g.shot("lane-at-rest", { hold: 1.4 });
      // Arm: the pill turns amber and names the bulk set and destination.
      await clickScoped(g, IDLE_LANE, "[data-sweep-button]", { settle: 0.9 });
      const armed = await g.page.evaluate((sel) => {
        const pill = document.querySelector(sel);
        if (!(pill instanceof HTMLElement)) return null;
        return {
          pressed: pill.getAttribute("aria-pressed"),
          label: pill.getAttribute("aria-label") ?? "",
        };
      }, SWEEP_PILL);
      const match = /^Confirm sweep of (\d+) threads from this column to Done/.exec(armed?.label ?? "");
      if (armed?.pressed !== "true" || match === null) {
        throw new Error(`the idle pill is not the armed confirm (got ${JSON.stringify(armed)})`);
      }
      const total = Number(match[1]);
      if (!(total > 12)) {
        throw new Error(`the armed sweep is ${total} threads — not past the 12-card bulk cap, so this films nothing`);
      }
      await g.shot("sweep-armed", { hold: 1.8 });
      // Confirm: the run suppresses the per-card transports and slot reflow,
      // so the cards leave six at a time with no dissolve or slide while the
      // amber pill counts "N of <total>" to the end. The ~0.6s run fits
      // inside one screenshot's latency, so a single post-confirm shot films
      // only the settled lane (first capture, 2026-12-21: the gif jumped from
      // armed to swept). The DOM click fires the confirm without a puppeteer
      // round-trip and the burst's back-to-back frames catch the counting
      // pill through the batches instead.
      await g.page.evaluate((sel) => document.querySelector(sel)?.click(), SWEEP_PILL);
      await g.burst("sweep-run", { frames: 12, hold: 0.12 });
      // The run ends with the pill gone (nothing left to propose) and the
      // final notice on the board.
      let swept = false;
      for (let attempt = 0; attempt < 40 && !swept; attempt += 1) {
        swept = await g.page.evaluate((sel) => document.querySelector(sel) === null, SWEEP_PILL);
        if (!swept) await g.sleep(250);
      }
      if (!swept) throw new Error("the bulk sweep never settled: the pill kept proposing");
      await g.shot("lane-swept", { hold: 2.6 });
    },
  },
];
