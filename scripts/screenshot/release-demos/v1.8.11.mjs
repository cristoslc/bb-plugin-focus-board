/**
 * v1.8.11 demo storyboard (2026-12-22).
 *
 * One bullet ships, filmed without a new fixture: the toolbar thread count
 * reads only the threads that matched the active filters, never the dimmed
 * family context the family-aware filter keeps on the board. The demo board's
 * needs-attention family stages the shape on its own: the family rides whole
 * in Needs you, and checking the State filter's "Idle · Recent" matches only
 * its idle 35-minute child — the attention parent and its working and unread
 * children miss, so the filter dim-keeps them as context and the card renders
 * dimmed while the toolbar count narrows to the matched set alone.
 *
 *   npm run build
 *   npx vite --config scripts/screenshot/vite.config.ts
 *   node scripts/screenshot/capture-release-demos.mjs v1.8.11
 */

export const baseParams = "demo=1&groupBy=status";

const NEEDS_FAMILY = '[data-thread-card="thr_demo_needs"]';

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
    ready: NEEDS_FAMILY,
    steps: async (g) => {
      // The board at rest: the toolbar counts every live thread and the
      // needs-attention family rides whole in Needs you — the before-picture.
      const before = await readCount(g.page);
      if (before === null || before < 40) {
        throw new Error(`the unfiltered board reads ${before} threads — too small a count for the story`);
      }
      // Park the pointer on bare lane background so the runner's initial
      // hover (a card's chip tooltip) never rides in the story's frames; the
      // beat lets the hover state clear before the shot races it.
      await g.park(140, 700);
      await g.sleep(500);
      await g.shot("board-at-rest", { hold: 1.4 });

      // Open the State filter and check the freshest idle bucket.
      await g.clickButton("State:", { settle: 1.0 });
      await g.waitFor('[role="listbox"]', 8_000);
      const option = await g.page.evaluate(() => {
        const row = [...document.querySelectorAll('[role="option"]')].find((el) =>
          (el.textContent ?? "").includes("Idle · Recent"),
        );
        if (!row) return null;
        const box = row.getBoundingClientRect();
        return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      });
      if (option === null) throw new Error('the State menu has no "Idle · Recent" row');
      await g.glide(option, { frames: 5 });
      await g.shot("state-menu", { hold: 1.2 });
      await g.page.mouse.click(option.x, option.y);
      await g.shot("bucket-checked", { hold: 0.9 });
      await g.pressKey("Escape", { settle: 1.4 });

      // The count narrowed to the matched set; the family card is still on
      // the board, dimmed as context, its rows riding with it.
      const after = await readCount(g.page);
      if (after === null || after >= before) {
        throw new Error(`the filtered board reads ${after} threads — the count never narrowed from ${before}`);
      }
      const dimmed = await g.page.evaluate((selector) => {
        const card = document.querySelector(selector);
        if (!(card instanceof HTMLElement)) return null;
        return {
          onBoard: true,
          dimmedCard: card.className.includes("opacity-50"),
          rows: card.querySelectorAll("[data-nested-rows] [data-thread-card]").length,
        };
      }, NEEDS_FAMILY);
      if (dimmed === null || !dimmed.dimmedCard || dimmed.rows === 0) {
        throw new Error(`the needs family is not dim-kept context on the board (${JSON.stringify(dimmed)})`);
      }
      // The menu closed under the pointer; that spot now hovers a matched
      // card's chips. Park again so the closing frame carries no tooltip.
      await g.park(140, 700);
      await g.sleep(500);
      await g.scrollInto(NEEDS_FAMILY, { hold: 0.6 });
      await g.shot("count-excludes-dimmed-context", { hold: 2.6 });
    },
  },
];
