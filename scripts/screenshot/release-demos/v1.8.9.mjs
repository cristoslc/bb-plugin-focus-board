/**
 * v1.8.9 demo storyboard (2026-12-11).
 *
 * All five bullets this release ships are the search redesign's second pass —
 * what a nested row matches on, what a family renders under a query, the fold
 * toggle's mid-search click, the underline on the matched run, and the
 * fuzzy-with-a-floor matcher — and the demo board stages every one without a
 * new fixture:
 *
 * - Family A (`thr_demo_work`, "Cut the 1.0.0 release branch") carries the
 *   branch string `release/1.0.0` on the parent and all four children, and no
 *   child title contains it — typing `1.0.0` is the branch-name query the
 *   scoping bullet talks about.
 * - The three-tier family (`thr_demo_gutter`) folded hides c0/c1 and the
 *   grandchild; a query on the grandchild's title is the hits-plus-ancestor
 *   frame.
 * - Family A stored OPEN, filtered to its one "marketplace" child, is the
 *   stage where the fold toggle's mid-search click writes a fold the clear
 *   then shows.
 * - Family B (`thr_demo_needs`) holds three rows of which two carry
 *   "ledger" — the underline stage with a visible miss.
 * - "marktplce" (a typo-sized gap) fuzzy-matches only "Smoke the marketplace
 *   install range", and the standalone errored card's id `thr_deploy_fail`
 *   matches by id alone.
 *
 * The toolbar search box is live, so the typing itself plays; the board's
 * reaction between keystrokes is the feature.
 *
 *   npm run build
 *   npx vite --config scripts/screenshot/vite.config.ts
 *   node scripts/screenshot/capture-release-demos.mjs v1.8.9
 */

export const baseParams = "demo=1&groupBy=status";

const SEARCH_BOX = 'input[aria-label="Search threads"]';
const CLEAR_BUTTON = 'button[aria-label="Clear search"]';
const FAMILY_A = '[data-thread-card="thr_demo_work"]';
const FAMILY_GUTTER = '[data-thread-card="thr_demo_gutter"]';
const FAMILY_NEEDS = '[data-thread-card="thr_demo_needs"]';
const DEPLOY_CARD = '[data-thread-card="thr_deploy_fail"]';

/** A row id rendered as a card/row on the board right now. */
function rowOnBoard(g, id) {
  return g.page.evaluate((threadId) => document.querySelector(`[data-thread-card="${threadId}"]`) !== null, id);
}

/**
 * The family card's search facts, read from the shipped DOM: whether it is on
 * the board, folded (dot strip) or open (rows), which of the given child row
 * ids render inside it, and what its fold toggle reads.
 */
function familySnapshot(g, familySelector, rowIds) {
  return g.page.evaluate(
    ({ family, ids }) => {
      const card = document.querySelector(family);
      if (!(card instanceof HTMLElement)) return { onBoard: false };
      const toggle = card.querySelector("[data-child-threads-toggle]");
      return {
        onBoard: true,
        folded: card.querySelector("[data-child-thread-dots]") !== null,
        rowsInside: ids.filter((id) => {
          const row = document.querySelector(`[data-thread-card="${id}"]`);
          return row instanceof HTMLElement && row.closest(family) !== null;
        }),
        toggleLabel: toggle instanceof HTMLElement ? toggle.getAttribute("aria-label") : null,
        marks: card.querySelectorAll("mark[data-search-hit]").length,
      };
    },
    { family: familySelector, ids: rowIds },
  );
}

function assertSnapshot(state, what, expectations) {
  if (!state.onBoard) throw new Error(`${what}: the family card left the board`);
  for (const [key, expected] of Object.entries(expectations)) {
    if (JSON.stringify(state[key]) !== JSON.stringify(expected)) {
      throw new Error(
        `${what}: ${key} is ${JSON.stringify(state[key])}, expected ${JSON.stringify(expected)} (card state ${JSON.stringify(state)})`,
      );
    }
  }
}

/**
 * Wait until the page function holds, polling the live DOM. The board
 * re-renders per keystroke, so the final state of a typed query is what the
 * wait pins. `pageFn` runs inside the page and takes `arg` as its only
 * input; it must not close over anything from this module.
 */
async function waitFor(g, what, pageFn, arg) {
  try {
    await g.page.waitForFunction(pageFn, { timeout: 10_000 }, arg);
  } catch (error) {
    throw new Error(`${what}: timed out (${error.message.split("\n")[0]})`);
  }
}

/** Type a query into the toolbar search box and wait for the board to take it. */
async function search(g, query) {
  await g.click(SEARCH_BOX, { settle: 0.4 });
  await g.typeText(query, { settle: 0.8 });
}

/**
 * The board re-locks a lane and shifts the lanes after a programmatic scroll
 * (the v1.8.5/v1.8.6 captures' setup comments: "the pan settles and
 * corrects"), so a click right after scrollIntoView can land on whatever
 * drifts there. Poll until the target's center stops moving between two
 * reads, then return the settled point.
 */
async function settledPoint(g, selector) {
  const centerOf = (sel) =>
    g.page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!(el instanceof HTMLElement)) throw new Error(`no element for ${s}`);
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, selector);
  await g.page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!(el instanceof HTMLElement)) throw new Error(`no element for ${s}`);
    el.scrollIntoView({ block: "center", behavior: "instant" });
  }, selector);
  await g.sleep(400);
  let previous = await centerOf(selector);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await g.sleep(350);
    const current = await centerOf(selector);
    if (Math.abs(current.x - previous.x) < 2 && Math.abs(current.y - previous.y) < 2) {
      return current;
    }
    previous = current;
  }
  throw new Error(`${selector} never settled after scrolling (last at ${JSON.stringify(previous)})`);
}

export const demos = [
  {
    // Changed — a nested child row searches its own title, not its parent's
    // project, branch, group, or chips. Family A stored folded: the branch
    // string `release/1.0.0` runs through the parent card and all four
    // children, and no child title carries it, so typing `1.0.0` matches the
    // family's card alone. The reveal stays shut (no real child hit) and the
    // dot strip goes with it — the card reads as a leaf for the duration.
    id: "branch-scopes-to-card",
    params: "&collapsed=thr_demo_work",
    viewport: { width: 1920, height: 1080, deviceScaleFactor: 2 },
    ready: FAMILY_A,
    steps: async (g) => {
      const rows = ["thr_demo_work_c0", "thr_demo_work_c1", "thr_demo_work_c2", "thr_demo_work_c3"];
      await g.scrollInto(FAMILY_A, { hold: 1.0 });
      const atRest = await familySnapshot(g, FAMILY_A, rows);
      assertSnapshot(atRest, "the stored-fold board at rest", {
        folded: true,
        rowsInside: [],
        toggleLabel: "Expand subthreads",
      });
      await g.shot("family-folded-at-rest", { hold: 1.5 });

      await search(g, "1.0.0");
      await waitFor(
        g,
        "the branch query's leaf card",
        ({ family, ids }) => {
          const card = document.querySelector(family);
          if (!(card instanceof HTMLElement)) return false;
          const dots = card.querySelector("[data-child-thread-dots]") !== null;
          const rowsRendered = ids.some(
            (id) => document.querySelector(`[data-thread-card="${id}"]`) !== null,
          );
          const marked = card.querySelectorAll("mark[data-search-hit]").length > 0;
          return !dots && !rowsRendered && marked;
        },
        { family: FAMILY_A, ids: rows },
      );
      const leaf = await familySnapshot(g, FAMILY_A, rows);
      assertSnapshot(leaf, "the branch query's card alone", {
        folded: false,
        rowsInside: [],
        marks: 1,
      });
      await g.shot("branch-matches-card-alone", { hold: 2.4 });

      await g.click(CLEAR_BUTTON, { settle: 0.6 });
      await waitFor(
        g,
        "the cleared box",
        ({ family }) => {
          const card = document.querySelector(family);
          return (
            card instanceof HTMLElement &&
            card.querySelector("[data-child-thread-dots]") !== null
          );
        },
        { family: FAMILY_A },
      );
      const cleared = await familySnapshot(g, FAMILY_A, rows);
      assertSnapshot(cleared, "the cleared box", {
        folded: true,
        rowsInside: [],
        marks: 0,
      });
      await g.shot("fold-and-dots-return", { hold: 2.0 });
    },
  },

  {
    // Changed — a search shows the matching rows and nothing else. The
    // three-tier family stored folded: a query on the grandchild's title
    // opens exactly two rows — the hit and the ancestor row it hangs under —
    // while the non-matching sibling row stays hidden and the dot strip goes.
    id: "rows-and-nothing-else",
    params: "&collapsed=thr_demo_gutter",
    viewport: { width: 1920, height: 1080, deviceScaleFactor: 2 },
    ready: FAMILY_GUTTER,
    steps: async (g) => {
      const rows = ["thr_demo_gutter_c0", "thr_demo_gutter_c1", "thr_demo_gutter_c1_gc0"];
      await g.scrollInto(FAMILY_GUTTER, { hold: 1.0 });
      const atRest = await familySnapshot(g, FAMILY_GUTTER, rows);
      assertSnapshot(atRest, "the stored-fold board at rest", {
        folded: true,
        rowsInside: [],
        toggleLabel: "Expand subthreads",
      });
      await g.shot("three-tier-family-folded", { hold: 1.5 });

      await search(g, "grandchild");
      await waitFor(
        g,
        "the hits-only reveal",
        ({ family, ids }) => {
          const card = document.querySelector(family);
          if (!(card instanceof HTMLElement)) return false;
          const inside = ids.filter((id) => {
            const row = document.querySelector(`[data-thread-card="${id}"]`);
            return row instanceof HTMLElement && row.closest(family) !== null;
          });
          const marked = card.querySelectorAll("mark[data-search-hit]").length > 0;
          return (
            inside.join(",") === "thr_demo_gutter_c1,thr_demo_gutter_c1_gc0" && marked
          );
        },
        { family: FAMILY_GUTTER, ids: rows },
      );
      const revealed = await familySnapshot(g, FAMILY_GUTTER, rows);
      assertSnapshot(revealed, "the hits-only reveal", {
        folded: false,
        rowsInside: ["thr_demo_gutter_c1", "thr_demo_gutter_c1_gc0"],
        marks: 1,
      });
      await g.shot("hit-and-its-ancestor-row", { hold: 2.6 });

      await g.click(CLEAR_BUTTON, { settle: 0.6 });
      await waitFor(
        g,
        "the cleared box",
        ({ family }) => {
          const card = document.querySelector(family);
          return (
            card instanceof HTMLElement &&
            card.querySelector("[data-child-thread-dots]") !== null
          );
        },
        { family: FAMILY_GUTTER },
      );
      const cleared = await familySnapshot(g, FAMILY_GUTTER, rows);
      assertSnapshot(cleared, "the cleared box", {
        folded: true,
        rowsInside: [],
        marks: 0,
      });
      await g.shot("family-folds-back", { hold: 2.0 });
    },
  },

  {
    // Changed — the fold toggle works during a search and never moves a fold
    // you did not touch. Family A stored OPEN: the query filters its four
    // rows to the one hit, the toggle's click collapses that row at once
    // mid-search, and clearing the box shows the click's write — the family
    // lands folded where it started open — while every untouched card sits
    // where its before-query fold put it. The two tall neighbour families
    // above it in the lane are stored folded so Family A sits on camera at
    // 1080p, and they double as the untouched folds: the query drops them
    // off the board and the clear brings them back exactly as they were.
    id: "fold-toggle-acts-mid-search",
    params: "&collapsed=thr_demo_big,thr_demo_gutter",
    viewport: { width: 1920, height: 1080, deviceScaleFactor: 2 },
    ready: FAMILY_A,
    steps: async (g) => {
      const rows = ["thr_demo_work_c0", "thr_demo_work_c1", "thr_demo_work_c2", "thr_demo_work_c3"];
      const toggleInFamily = `${FAMILY_A} [data-child-threads-toggle]`;
      await g.scrollInto(FAMILY_A, { hold: 1.0 });
      const atRest = await familySnapshot(g, FAMILY_A, rows);
      assertSnapshot(atRest, "the open family at rest", {
        folded: false,
        rowsInside: rows,
        toggleLabel: "Collapse subthreads",
      });
      await g.shot("family-open-at-rest", { hold: 1.5 });

      await search(g, "marketplace");
      await waitFor(
        g,
        "the filtered family",
        ({ family, ids }) => {
          const card = document.querySelector(family);
          if (!(card instanceof HTMLElement)) return false;
          const inside = ids.filter((id) => {
            const row = document.querySelector(`[data-thread-card="${id}"]`);
            return row instanceof HTMLElement && row.closest(family) !== null;
          });
          return inside.join(",") === "thr_demo_work_c1";
        },
        { family: FAMILY_A, ids: rows },
      );
      const filtered = await familySnapshot(g, FAMILY_A, rows);
      assertSnapshot(filtered, "the query-filtered family", {
        folded: false,
        rowsInside: ["thr_demo_work_c1"],
        toggleLabel: "Collapse subthreads",
      });
      await g.shot("query-narrows-to-the-hit-row", { hold: 1.8 });

      // Press the toggle mid-search: the click's own result lands inside the
      // reveal — the row folds at once, before the box ever clears.
      const point = await settledPoint(g, toggleInFamily);
      await g.glide(point, { frames: 4 });
      await g.page.mouse.click(point.x, point.y);
      await waitFor(
        g,
        "the mid-search collapse",
        ({ family, id }) => {
          const card = document.querySelector(family);
          const toggle = card?.querySelector("[data-child-threads-toggle]");
          const row = document.querySelector(`[data-thread-card="${id}"]`);
          return (
            card instanceof HTMLElement &&
            row === null &&
            toggle?.getAttribute("aria-label") === "Expand subthreads"
          );
        },
        { family: FAMILY_A, id: "thr_demo_work_c1" },
      );
      const collapsed = await familySnapshot(g, FAMILY_A, rows);
      assertSnapshot(collapsed, "the mid-search collapse", {
        folded: true,
        rowsInside: [],
        toggleLabel: "Expand subthreads",
      });
      await g.shot("collapsed-mid-search", { hold: 2.0 });

      await g.click(CLEAR_BUTTON, { settle: 0.6 });
      await waitFor(
        g,
        "the cleared box after the click's write",
        ({ family }) => {
          const card = document.querySelector(family);
          return (
            card instanceof HTMLElement &&
            card.querySelector("[data-child-thread-dots]") !== null
          );
        },
        { family: FAMILY_A },
      );
      const cleared = await familySnapshot(g, FAMILY_A, rows);
      assertSnapshot(cleared, "the cleared box after the click's write", {
        folded: true,
        rowsInside: [],
        toggleLabel: "Expand subthreads",
      });
      await g.shot("click-wrote-the-fold", { hold: 2.4 });
    },
  },

  {
    // Changed — search underlines the characters it matched. Family B holds
    // three rows of which two carry "ledger": typing it marks the run on the
    // parent's title and on each matching row's title, from the same match
    // that decided the hit, while the non-matching row stays hidden.
    id: "underline-marks-the-run",
    viewport: { width: 1920, height: 1080, deviceScaleFactor: 2 },
    ready: FAMILY_NEEDS,
    steps: async (g) => {
      const rows = ["thr_demo_needs_c0", "thr_demo_needs_c1", "thr_demo_needs_c2"];
      await g.scrollInto(FAMILY_NEEDS, { hold: 1.0 });
      const atRest = await familySnapshot(g, FAMILY_NEEDS, rows);
      assertSnapshot(atRest, "the family at rest", {
        folded: false,
        rowsInside: rows,
        marks: 0,
      });
      await g.shot("family-at-rest", { hold: 1.5 });

      await search(g, "ledger");
      await waitFor(
        g,
        "the marked titles",
        ({ family, ids }) => {
          const card = document.querySelector(family);
          if (!(card instanceof HTMLElement)) return false;
          const inside = ids.filter((id) => {
            const row = document.querySelector(`[data-thread-card="${id}"]`);
            return row instanceof HTMLElement && row.closest(family) !== null;
          });
          const marks = [...card.querySelectorAll("mark[data-search-hit]")];
          return (
            inside.join(",") === "thr_demo_needs_c0,thr_demo_needs_c1" &&
            marks.length >= 3 &&
            marks.every((mark) => mark.textContent === "ledger")
          );
        },
        { family: FAMILY_NEEDS, ids: rows },
      );
      const marked = await familySnapshot(g, FAMILY_NEEDS, rows);
      assertSnapshot(marked, "the marked titles", {
        folded: false,
        rowsInside: ["thr_demo_needs_c0", "thr_demo_needs_c1"],
        marks: 3,
      });
      await g.shot("runs-marked-on-title", { hold: 2.6 });

      await g.click(CLEAR_BUTTON, { settle: 0.6 });
      await waitFor(
        g,
        "the cleared box",
        (family) => {
          const card = document.querySelector(family);
          return (
            card instanceof HTMLElement &&
            card.querySelectorAll("mark[data-search-hit]").length === 0 &&
            document.querySelector('[data-thread-card="thr_demo_needs_c2"]') !== null
          );
        },
        FAMILY_NEEDS,
      );
      const cleared = await familySnapshot(g, FAMILY_NEEDS, rows);
      assertSnapshot(cleared, "the cleared box", {
        folded: false,
        rowsInside: rows,
        marks: 0,
      });
      await g.shot("marks-clear", { hold: 1.8 });
    },
  },

  {
    // Changed — search is fuzzy on text and still literal on ids. Family A
    // stored folded: "marktplce" (a typo-sized gap) fuzzy-matches the one
    // child whose title carries "marketplace", and the reveal opens its row;
    // then "thr_deploy_fail" matches the errored card by id alone — a pasted
    // id is a paste, so nothing fuzzy strays into the frame.
    id: "fuzzy-text-literal-ids",
    params: "&collapsed=thr_demo_work",
    viewport: { width: 1920, height: 1080, deviceScaleFactor: 2 },
    ready: FAMILY_A,
    steps: async (g) => {
      const rows = ["thr_demo_work_c0", "thr_demo_work_c1", "thr_demo_work_c2", "thr_demo_work_c3"];
      await g.scrollInto(FAMILY_A, { hold: 1.0 });
      const atRest = await familySnapshot(g, FAMILY_A, rows);
      assertSnapshot(atRest, "the stored-fold board at rest", {
        folded: true,
        rowsInside: [],
        toggleLabel: "Expand subthreads",
      });
      await g.shot("family-folded-at-rest", { hold: 1.2 });

      await search(g, "marktplce");
      await waitFor(
        g,
        "the fuzzy reveal",
        ({ family, id }) => {
          const card = document.querySelector(family);
          const row = document.querySelector(`[data-thread-card="${id}"]`);
          const mark = row?.querySelector("mark[data-search-hit]");
          return (
            card instanceof HTMLElement &&
            row instanceof HTMLElement &&
            row.closest(family) !== null &&
            mark instanceof HTMLElement
          );
        },
        { family: FAMILY_A, id: "thr_demo_work_c1" },
      );
      const fuzzy = await familySnapshot(g, FAMILY_A, rows);
      assertSnapshot(fuzzy, "the fuzzy reveal", {
        folded: false,
        rowsInside: ["thr_demo_work_c1"],
        marks: 1,
      });
      await g.shot("typo-still-finds-the-row", { hold: 2.4 });

      await g.click(CLEAR_BUTTON, { settle: 0.6 });
      await waitFor(
        g,
        "the fold between beats",
        ({ family }) => {
          const card = document.querySelector(family);
          return (
            card instanceof HTMLElement &&
            card.querySelector("[data-child-thread-dots]") !== null
          );
        },
        { family: FAMILY_A },
      );

      await search(g, "thr_deploy_fail");
      await waitFor(
        g,
        "the pasted id's card",
        ({ deploy, family }) => {
          const card = document.querySelector(deploy);
          const familyCard = document.querySelector(family);
          return card instanceof HTMLElement && familyCard === null;
        },
        { deploy: DEPLOY_CARD, family: FAMILY_A },
      );
      if (await rowOnBoard(g, "thr_demo_work_c1")) {
        throw new Error("the pasted id's frame: the marketplace row is still rendered");
      }
      await g.scrollInto(DEPLOY_CARD, { hold: 0.6 });
      await g.shot("id-matches-literally", { hold: 2.4 });

      await g.click(CLEAR_BUTTON, { settle: 0.6 });
      await waitFor(
        g,
        "the board at rest again",
        ({ family }) => {
          const card = document.querySelector(family);
          return card instanceof HTMLElement;
        },
        { family: FAMILY_A },
      );
    },
  },
];
