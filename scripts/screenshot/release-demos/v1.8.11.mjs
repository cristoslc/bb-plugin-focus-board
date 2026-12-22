/**
 * v1.8.11 demo storyboard (2026-12-22).
 *
 * One bullet ships, filmed without a new fixture: the toolbar thread count
 * reads only the threads that matched the active filters, never the dimmed
 * family context the family-aware filter keeps on the board. The demo board's
 * sweep family stages the shape on its own: its parent and archive child idle
 * 12-14 days (the "A while ago" bucket) while its six workers stay active, so
 * checking the State filter's "Idle · A while ago" keeps the family whole,
 * dims the workers as context, and drops the toolbar count to the matched
 * idle threads — the count no longer reports the dimmed six.
 *
 *   npm run build
 *   npx vite --config scripts/screenshot/vite.config.ts
 *   node scripts/screenshot/capture-release-demos.mjs v1.8.11
 */

export const baseParams = "demo=1&groupBy=status";

const SWEEP_FAMILY = '[data-thread-card="thr_sweep_parent"]';

/** The toolbar's live count span ("N threads"), read from its own element so
 *  a family fold's "3 child threads" can never masquerade as the count. */
function readCount(page) {
  return page.evaluate(() => {
    const span = [...document.querySelectorAll("span")].find((el) =>
      /^\d+ threads?$/.test((el.textContent ?? "").trim()),
    );
    if (!span) return null;
    return Number((span.textContent ?? "").replace(/\D+/g, ""));
  });
}

export const demos = [
  {
    id: "toolbar-count-matches-filters",
    viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    ready: SWEEP_FAMILY,
    steps: async (g) => {
      // The board at rest: the toolbar counts every live thread and the sweep
      // family rides whole in the Working lane — the before-picture.
      const before = await readCount(g.page);
      if (before === null || before < 40) {
        throw new Error(`the unfiltered board reads ${before} threads — too small a count for the story`);
      }
      await g.shot("board-at-rest", { hold: 1.4 });

      // Open the State filter and check the oldest idle bucket.
      await g.clickButton("State:", { settle: 1.0 });
      await g.waitFor('[role="listbox"]', 8_000);
      const option = await g.page.evaluate(() => {
        const row = [...document.querySelectorAll('[role="option"]')].find((el) =>
          (el.textContent ?? "").includes("A while ago"),
        );
        if (!row) return null;
        const box = row.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      });
      if (option === null) throw new Error('the State menu has no "Idle · A while ago" row');
      await g.glide(option, { frames: 5 });
      await g.shot("state-menu", { hold: 1.2 });
      await g.page.mouse.click(option.x, option.y);
      await g.shot("bucket-checked", { hold: 0.9 });
      await g.pressKey("Escape", { settle: 1.4 });

      // The count narrowed to the matched set; the sweep family is still on
      // the board with its workers dimmed as context.
      const after = await readCount(g.page);
      if (after === null || after >= before) {
        throw new Error(`the filtered board reads ${after} threads — the count never narrowed from ${before}`);
      }
      const dimmed = await g.page.evaluate((selector) => {
        const card = document.querySelector(selector);
        if (!(card instanceof HTMLElement)) return null;
        const rows = [...card.querySelectorAll("[data-thread-card]")];
        return {
          onBoard: true,
          rows: rows.length,
          dimmedRows: rows.filter((row) => row.className.includes("opacity-50")).length,
        };
      }, SWEEP_FAMILY);
      if (dimmed === null || dimmed.dimmedRows === 0) {
        throw new Error(`the sweep family shows no dimmed context rows (${JSON.stringify(dimmed)})`);
      }
      await g.scrollInto(SWEEP_FAMILY, { hold: 0.6 });
      await g.shot("count-excludes-dimmed-context", { hold: 2.6 });
    },
  },
];
