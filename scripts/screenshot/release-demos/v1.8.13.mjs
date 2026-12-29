/**
 * v1.8.13 demo storyboard (2026-12-28).
 *
 * One bullet is filmed, the other is a named skip in the manifest.
 *
 * - model-view: the View menu's new Model pick re-lays the board by the model
 *   each thread runs. The menu row sits beside Provider; the pick splits the
 *   board into provider/model lanes, and the same model id on two providers
 *   stays in two lanes (the provider/model pair is the lane key, not the model
 *   string alone). The harness answers the Model view's
 *   `threads.defaultExecutionOptions` read from `MOCK_MODEL_BY_PROVIDER`, one
 *   model per provider, so each lane reads as its bare model.
 *
 * The split-button bullet is skipped: its subject is bb's own chrome, which
 * this harness draws as a replica (see the manifest's skip reason).
 *
 *   npm run build
 *   npx vite --config scripts/screenshot/vite.config.ts
 *   node scripts/screenshot/capture-release-demos.mjs v1.8.13
 */

export const baseParams = "demo=1";

const VIEW_MENU = '[role="listbox"][aria-label="View"]';
/** One lane a resolved provider/model pair owns: the lane id carries both
 *  halves, so two providers sharing a model id stay apart. */
const RESOLVED_LANE = '[data-column-id^="model:"][data-column-id$="claude-code%2Fclaude-sonnet-4-5"], [data-column-id="model:claude-code/claude-sonnet-4-5"]';

/** Every resolved model lane, read as its column id. */
function laneIds(g) {
  return g.page.evaluate(() =>
    [...document.querySelectorAll("[data-column-id]")]
      .map((column) => column.getAttribute("data-column-id"))
      .filter((id) => id !== null && id.startsWith("model:")),
  );
}

export const demos = [
  {
    id: "model-view",
    viewport: { width: 1280, height: 800, deviceScaleFactor: 2 },
    ready: "[data-thread-card]",
    steps: async (g) => {
      // The grouped board at rest: the before-picture the pick replaces.
      await g.shot("board-at-rest", { hold: 1.4 });
      // The View menu open: the Model row sits beside Provider.
      await g.clickAria("View");
      await g.waitFor(VIEW_MENU, 8_000);
      await g.sleep(500);
      await g.shot("menu-model-row", { hold: 2.2 });
      // The pick: the board re-lays by provider/model pair.
      await g.clickButton("Model");
      await g.waitFor(RESOLVED_LANE, 10_000).catch(() =>
        g.waitFor('[data-column-id^="model:"]', 10_000),
      );
      await g.sleep(900);
      const lanes = await laneIds(g);
      if (lanes.length === 0) {
        throw new Error("the Model view rendered no model lane after the pick");
      }
      // The lane key is the provider/model pair: every resolved lane carries a
      // "/" between its two encoded halves. A lane keyed by the bare model
      // would carry neither, and the two-provider split the bullet promises
      // would be impossible.
      const resolved = lanes.filter((id) => id !== "model:pending" && id !== "model:unknown");
      if (resolved.length === 0 || resolved.some((id) => !/[%2F]|\//u.test(id.slice(6)))) {
        throw new Error(`the model lanes are not keyed by provider/model pair: ${lanes.join(", ")}`);
      }
      await g.shot("board-by-provider-model", { hold: 3.0 });
      // Scroll the lanes along their flow, so a second provider/model lane is
      // on camera. The pick closes the menu, so nothing hides the board here:
      // a second View click would REOPEN it, not close it (measured
      // 2026-12-28 — the first capture ended on the open menu because of it).
      await g.page.evaluate(() => {
        const board = document.querySelector("[data-parent-board], [data-columns-board]");
        if (board !== null) board.scrollBy({ left: 700, behavior: "instant" });
      });
      await g.sleep(700);
      await g.shot("lanes-further-right", { hold: 2.6 });
      await g.sleep(400);
      await g.shot("board-settled", { hold: 2.2 });
    },
  },
];
