/**
 * v1.8.8 demo storyboard (2026-12-09).
 *
 * Both bullets this release ships are search's new behavior around folded
 * families, and the demo board stages both without a new fixture: Family A
 * (thr_demo_work) stored folded through `?collapsed=` hides a child whose
 * title carries the query word — "marketplace" matches only
 * thr_demo_work_c1, "Smoke the marketplace install range", on the demo
 * board. The toolbar search box is live, so the typing itself plays.
 *
 * - search-reveals-child (the Changed bullet): the folded family's dot
 *   strip is the before-picture; typing the query narrows the board to the
 *   family and opens the matching child's row inside the card; clearing the
 *   box brings the rest of the board back and the family folds again.
 * - fold-toggle-truth (the Fixed bullet): with the reveal holding, the
 *   family's "Collapse subthreads" toggle is pressed. The reveal keeps the
 *   rows on screen through the press — the pre-fix click wrote the opposite
 *   of its label, so nothing moved and clearing the query left the family
 *   open — and the payoff lands at the clear: the family comes to rest on
 *   the fold the label named.
 *
 *   npm run build
 *   npx vite --config scripts/screenshot/vite.config.ts
 *   node scripts/screenshot/capture-release-demos.mjs v1.8.8
 */

export const baseParams = "demo=1&groupBy=status&collapsed=thr_demo_work";

const FAMILY = '[data-thread-card="thr_demo_work"]';
const CHILD_ROW = '[data-thread-card="thr_demo_work_c1"]';
const TOGGLE_IN_FAMILY = `${FAMILY} [data-child-threads-toggle]`;
const SEARCH_BOX = 'input[aria-label="Search threads"]';
const CLEAR_BUTTON = 'button[aria-label="Clear search"]';
const QUERY = "marketplace";

/**
 * The family card's fold facts, read from the shipped DOM: a folded card
 * renders the dot strip and no child rows (the board test pins that shape),
 * a revealed one renders the matching child's row with the toggle still
 * reading "Collapse subthreads".
 */
async function familyState(g) {
  return g.page.evaluate((family) => {
    const card = document.querySelector(family);
    if (!(card instanceof HTMLElement)) return null;
    const toggle = card.querySelector("[data-child-threads-toggle]");
    const childRow = document.querySelector('[data-thread-card="thr_demo_work_c1"]');
    return {
      onBoard: true,
      folded: card.querySelector("[data-child-thread-dots]") !== null,
      childInsideFamily:
        childRow instanceof HTMLElement && childRow.closest(family) !== null,
      toggleLabel: toggle instanceof HTMLElement ? toggle.getAttribute("aria-label") : null,
    };
  }, FAMILY);
}

function assertState(state, what, expectations) {
  if (state === null) throw new Error(`${what}: the family card left the board`);
  for (const [key, expected] of Object.entries(expectations)) {
    if (state[key] !== expected) {
      throw new Error(`${what}: ${key} is ${JSON.stringify(state[key])}, expected ${JSON.stringify(expected)} (card state ${JSON.stringify(state)})`);
    }
  }
}

/** True when the element's box sits fully inside the viewport. */
async function onCamera(g, selector) {
  return g.page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!(el instanceof HTMLElement)) return false;
    const r = el.getBoundingClientRect();
    return (
      r.width > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth
    );
  }, selector);
}

/**
 * The board re-locks a lane and shifts the lanes after a programmatic scroll
 * (the v1.8.5/v1.8.6 captures' setup comments: "the pan settles and
 * corrects"), so a center read immediately after scrollIntoView can describe
 * a layout that then moves and a click at those coordinates lands on
 * whatever drifts there. Poll until the target's center stops moving between
 * two reads, then return the settled point.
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

/**
 * The two clips share the staged opening: the stored-fold board at rest,
 * then the query typed into the live search box until the reveal holds.
 * Returns with the pointer resting on the toolbar search box.
 */
async function stageReveal(g, atRestShot) {
  await g.scrollInto(FAMILY, { hold: 1.0 });
  const atRest = await familyState(g);
  assertState(atRest, "the stored-fold board at rest", {
    folded: true,
    childInsideFamily: false,
    toggleLabel: "Expand subthreads",
  });
  await g.shot(atRestShot, { hold: 1.5 });

  await g.click(SEARCH_BOX, { settle: 0.4 });
  await g.typeText(QUERY, { settle: 0.8 });
  await g.page.waitForFunction(
    (family) => {
      const card = document.querySelector(family);
      const childRow = document.querySelector('[data-thread-card="thr_demo_work_c1"]');
      const toggle = card?.querySelector("[data-child-threads-toggle]");
      return (
        card instanceof HTMLElement &&
        childRow instanceof HTMLElement &&
        childRow.closest(family) !== null &&
        toggle?.getAttribute("aria-label") === "Collapse subthreads"
      );
    },
    { timeout: 10_000 },
    FAMILY,
  );
  if (!(await onCamera(g, CHILD_ROW))) await g.alignTo(CHILD_ROW);
}

export const demos = [
  {
    id: "search-reveals-child",
    viewport: { width: 1920, height: 1080, deviceScaleFactor: 2 },
    ready: FAMILY,
    steps: async (g) => {
      await stageReveal(g, "family-folded-at-rest");
      const revealed = await familyState(g);
      assertState(revealed, "the typed query's reveal", {
        folded: false,
        childInsideFamily: true,
        toggleLabel: "Collapse subthreads",
      });
      await g.shot("match-inside-family-card", { hold: 2.4 });

      // Clear the box: the rest of the board returns and the family comes
      // back to the fold it was stored with — the hit hides again.
      await g.click(CLEAR_BUTTON, { settle: 0.6 });
      await g.page.waitForFunction(
        (family) => {
          const card = document.querySelector(family);
          return (
            card instanceof HTMLElement &&
            card.querySelector("[data-child-thread-dots]") !== null &&
            document.querySelector('[data-thread-card="thr_demo_work_c1"]') === null
          );
        },
        { timeout: 10_000 },
        FAMILY,
      );
      const cleared = await familyState(g);
      assertState(cleared, "the cleared box", {
        folded: true,
        childInsideFamily: false,
        toggleLabel: "Expand subthreads",
      });
      await g.shot("fold-comes-back", { hold: 2.4 });
    },
  },
  {
    id: "fold-toggle-truth",
    viewport: { width: 1920, height: 1080, deviceScaleFactor: 2 },
    ready: FAMILY,
    steps: async (g) => {
      await stageReveal(g, "revealed-family-folded-at-rest");
      await g.shot("revealed-by-search", { hold: 1.8 });

      // Press the toggle the label names: the reveal keeps the rows on
      // screen through the press (the fold is recorded, not rendered away),
      // so the still-open card is the honest frame for this beat.
      const point = await settledPoint(g, TOGGLE_IN_FAMILY);
      await g.glide(point, { frames: 4 });
      await g.page.mouse.click(point.x, point.y);
      await g.shot("toggle-records-the-fold", { hold: 2.0 });
      const pressed = await familyState(g);
      assertState(pressed, "the pressed toggle under the reveal", {
        folded: false,
        childInsideFamily: true,
        toggleLabel: "Collapse subthreads",
      });

      // Clear the query: the family lands on the fold the label named — the
      // pre-fix build cleared into a permanently unfolded family.
      await g.click(CLEAR_BUTTON, { settle: 0.6 });
      await g.page.waitForFunction(
        (family) => {
          const card = document.querySelector(family);
          return (
            card instanceof HTMLElement &&
            card.querySelector("[data-child-thread-dots]") !== null &&
            document.querySelector('[data-thread-card="thr_demo_work_c1"]') === null
          );
        },
        { timeout: 10_000 },
        FAMILY,
      );
      const cleared = await familyState(g);
      assertState(cleared, "the cleared query after the recorded fold", {
        folded: true,
        childInsideFamily: false,
        toggleLabel: "Expand subthreads",
      });
      await g.shot("fold-the-label-named", { hold: 2.4 });
    },
  },
];
