/**
 * v1.8.12 demo storyboard (2026-12-28).
 *
 * One bullet ships, filmed without a new fixture: a family card stays in its
 * lane while a finished child's report reaches its parent. Family A
 * (thr_demo_work) is the demo board's own working family — an idle parent
 * lifted into Working by two active children — so the clip stages the whole
 * settle window on it, driven by the harness's __uat.pushThreadUpdate (the
 * v1.7.11 family-lane clip's driver):
 *
 *   1. the family at rest in Working;
 *   2. one child's turn ends unread — the natural lane is Unread now, but the
 *      five-second settle window holds the card in Working (the fix; the
 *      pre-fix build dropped it to Unread for ~2s until the report woke the
 *      parent, then bounced it back);
 *   3. the completion report reaches the parent mid-window — the parent's
 *      turn starts, and the card never moved;
 *   4. the report turn ends read and the reply is read; the remaining
 *      running child keeps the family in Working;
 *   5. that child's turn then ends unread and NO report follows — the hold
 *      keeps the card in Working once more, and when the window closes with
 *      the report never coming, the card lands in Unread. The landing needs
 *      a board build to render (the settle window is render-time math), so a
 *      benign parent touch rides in as the realtime signal the moment rides
 *      in on; the parent is the root, excluded from the hold's member scan,
 *      so the touch cannot re-arm the window it wakes.
 *
 *   npm run build
 *   npx vite --config scripts/screenshot/vite.config.ts
 *   node scripts/screenshot/capture-release-demos.mjs v1.8.12
 */

export const baseParams = "groupBy=status&demo=1";

const FAMILY = '[data-thread-card="thr_demo_work"]';
const PARENT = "thr_demo_work";
const REPORT_CHILD = "thr_demo_work_c1";
const LAST_CHILD = "thr_demo_work_c0";

/** Push a thread patch through the harness's realtime driver. */
function pushPatch(g) {
  return (threadId, patch) =>
    g.page.evaluate(
      ({ threadId, patch }) => {
        const harness = globalThis.__uat;
        if (!harness || typeof harness.pushThreadUpdate !== "function") {
          throw new Error("the harness exposes no __uat.pushThreadUpdate");
        }
        harness.pushThreadUpdate(threadId, patch);
      },
      { threadId, patch },
    );
}

/** Which lane the family card renders in right now ("working", "unread", …). */
function familyLane(g) {
  return g.page.evaluate((selector) => {
    const card = document.querySelector(selector);
    if (!(card instanceof HTMLElement)) return null;
    const column = card.closest("[data-column-id]");
    return column === null ? null : column.getAttribute("data-column-id");
  }, FAMILY);
}

async function expectLane(g, lane, label) {
  const actual = await familyLane(g);
  if (actual !== lane) {
    throw new Error(`${label}: the family card reads lane "${actual}", expected "${lane}"`);
  }
}

export const demos = [
  {
    id: "family-lane-settle-window",
    viewport: { width: 1920, height: 1080, deviceScaleFactor: 2 },
    ready: FAMILY,
    steps: async (g) => {
      const push = pushPatch(g);

      // The family at rest in Working: the before-picture the report lands
      // against. Park the pointer on bare lane background so no card hover
      // rides in the story's frames.
      await expectLane(g, "working", "the staged family at rest");
      await g.park(140, 700);
      await g.sleep(500);
      await g.shot("family-working-at-rest", { hold: 1.4 });

      // One child's turn ends into an unread reply. The family's natural
      // lane is Unread now — the settle window holds the card in Working.
      await push(REPORT_CHILD, {
        status: "idle",
        runtimeStatus: "idle",
        isUnread: true,
        updatedAt: Date.now(),
        lastReadAt: Date.now() - 6 * 60 * 1000,
      });
      await g.sleep(1_000);
      await expectLane(g, "working", "the unread finish inside the settle window");
      await g.shot("child-finishes-unread-family-holds", { hold: 2.2 });

      // The completion report reaches the parent mid-window: the parent's
      // turn starts, and the card never moved.
      await push(PARENT, {
        status: "active",
        runtimeStatus: "active",
        updatedAt: Date.now(),
      });
      await g.sleep(1_000);
      await expectLane(g, "working", "the report reaching the parent");
      await g.shot("report-reaches-parent-still-working", { hold: 1.8 });

      // The report turn ends read and the reply is read; the remaining
      // running child keeps the family in Working.
      await push(PARENT, { status: "idle", runtimeStatus: "idle" });
      await push(REPORT_CHILD, { isUnread: false, lastReadAt: Date.now() });
      await g.sleep(1_000);
      await expectLane(g, "working", "the settled report with a child still running");
      await g.shot("report-settled-read", { hold: 1.2 });

      // The last child's turn ends unread and NO report follows: the hold
      // keeps the card in Working while the window runs.
      await push(LAST_CHILD, {
        status: "idle",
        runtimeStatus: "idle",
        isUnread: true,
        updatedAt: Date.now(),
        lastReadAt: Date.now() - 6 * 60 * 1000,
      });
      await g.sleep(1_000);
      await expectLane(g, "working", "the silent finish inside its settle window");
      await g.shot("no-report-holds-working", { hold: 1.4 });

      // The window closes with no report ever coming. The settle window is
      // render-time math, so the landing needs a board build: a benign
      // parent touch rides in as the realtime signal the moment lands on.
      // The parent is the family root, which the hold's member scan skips,
      // so the touch cannot re-arm the window — only wake the board that
      // renders its expiry.
      await g.sleep(5_400);
      await push(PARENT, { updatedAt: Date.now() });
      await g.sleep(1_200);
      await expectLane(g, "unread", "the expired window with no report");
      await g.shot("window-closes-unread-lands", { hold: 2.6 });
    },
  },
];
