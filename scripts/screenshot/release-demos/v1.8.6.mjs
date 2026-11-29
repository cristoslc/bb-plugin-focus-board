/**
 * v1.8.6 demo storyboard (2026-11-29).
 *
 * One demonstrable bullet ships in this release; one skip is named in the
 * manifest (the sweep CLI's batching fix is a CLI, and the harness renders no
 * terminal). The filmed bullet changes what an armed Done sweep paints and
 * what Done cards say about themselves:
 *
 * - done-arm-will-archive: the base board's Done lane holds only cards past
 *   the sweep threshold, so arming it painted every card and the "only the
 *   cards it will archive" half of the bullet had no contrast to show. The
 *   `?doneyoung=1` fixture (data.ts SIM_DONE_YOUNG_THREADS) adds the missing
 *   shape: a thread marked Done six hours ago whose last write is thirty-
 *   three minutes old — the pre-fix card labelled that fresh write ("33m
 *   ago") and, armed, wore the amber as if it were already selected. The
 *   gif arms the Done lane's sweep (amber lands on the two archivable cards
 *   only, the pill reads 2 → Archive), hovers the young card so its join
 *   affordance reveals, then confirms: the two past-threshold cards leave,
 *   the young card stays Done, still labelled "Done 6h ago".
 *
 *   node scripts/screenshot/capture-release-demos.mjs v1.8.6
 */
export const baseParams = "demo=1&doneyoung=1";

const DONE_LANE = '[data-column-id="done"]';
const DONE_PILL = `${DONE_LANE} [data-sweep-button]`;
// The sweep's wipe-out ghosts keep the departing card's identity alive in
// the old lane for a moment (data-transport-ghost), so every post-sweep
// lookup must exclude them.
const YOUNG_CARD = '[data-thread-card="thr_doneyoung"]:not([data-transport-ghost])';

/**
 * The board re-locks a lane and shifts the lanes after a programmatic scroll
 * (the v1.8.5 capture's setup comment: "the pan settles and corrects") — a
 * rect read immediately after scrollIntoView can describe a layout that then
 * moves, so a click at those coordinates lands on whatever drifts there (the
 * first take armed Idle · Earlier instead of Done). Poll until the target's
 * center stops moving between two reads, then return the settled point.
 */
async function settledPoint(g, selector) {
  const centerOf = (sel) =>
    g.page.evaluate((s) => {
      const el = document.querySelector(s);
      if (!(el instanceof HTMLElement)) throw new Error(`no element for ${s}`);
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, selector);
  // Scroll once; the board's settle dance then re-locks the lanes, so poll
  // the center with READ-ONLY reads — every re-scroll restarts the shift.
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
 * Click a scoped control at its own coordinates: the pointer glides there so
 * the gesture is visible, then the click lands as a real pointer event. The
 * Idle lanes also propose exactly two threads on this board, so the arm and
 * confirm clicks must reach the DONE lane's pill, not the first button in
 * the document that carries the sentence — and must land where the layout
 * actually settles.
 */
async function clickScoped(g, selector, shotName, { settle = 0.9, frames = 4 } = {}) {
  const point = await settledPoint(g, selector);
  await g.glide(point, { frames });
  await g.page.mouse.click(point.x, point.y);
  await g.shot(shotName, { hold: settle });
  return point;
}

export const demos = [
  {
    id: "done-arm-will-archive",
    viewport: { width: 1280, height: 800, deviceScaleFactor: 2 },
    // The pill only renders while the lane proposes something, so the ready
    // wait doubles as the assertion that the Done arm is live: the young
    // fixture is inside the threshold and must never join its count.
    ready: DONE_PILL,
    steps: async (g) => {
      // At rest: the lane labels every Done card with its stamp. The young
      // card reads the Done clock ("Done 6h ago"), not its thirty-minute
      // write — the pre-fix chip said "33m ago", and the same arm selected
      // the card.
      await g.scrollInto(DONE_LANE, { hold: 1.0 });
      const young = await g.page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!(el instanceof HTMLElement)) throw new Error(`no element for ${sel}`);
        const age = el.querySelector("[data-age]");
        return {
          source: age?.getAttribute("data-age-source") ?? null,
          text: age?.textContent?.trim() ?? null,
        };
      }, YOUNG_CARD);
      if (young.source !== "done" || !(young.text ?? "").startsWith("Done ")) {
        throw new Error(`the young card labels ${young.source} "${young.text}"; the chip must carry the Done stamp`);
      }
      await g.shot("done-lane-at-rest", { hold: 1.7 });
      // Arm: the amber lands on the archivable two per the preselect, and
      // the young card stays unselected at rest — clickable into the
      // selection, never painted. Assert the membership the bullet names
      // rather than film it unverified.
      await clickScoped(g, DONE_PILL, "armed-only-will-archive", { settle: 1.5 });
      const armed = await g.page.evaluate(() => {
        const lane = document.querySelector('[data-column-id="done"]');
        if (!lane) throw new Error("no Done lane");
        return [...lane.querySelectorAll("[data-thread-card]")]
          .filter((el) => !el.hasAttribute("data-transport-ghost"))
          .map((el) => ({
            id: el.getAttribute("data-thread-card"),
            highlighted: el.hasAttribute("data-sweep-highlighted"),
            selectable: el.hasAttribute("data-sweep-selectable"),
          }));
      });
      const byId = new Map(armed.map((row) => [row.id, row]));
      const failures = [];
      if (byId.get("thr_pane_padding")?.highlighted !== true) {
        failures.push("thr_pane_padding must carry the amber preselect when armed");
      }
      if (byId.get("thr_license")?.highlighted !== true) {
        failures.push("thr_license must carry the amber preselect when armed");
      }
      const youngArmed = byId.get("thr_doneyoung");
      if (!youngArmed) failures.push("the young Done card must stay on the board");
      if (youngArmed && (youngArmed.highlighted !== false || youngArmed.selectable !== true)) {
        failures.push(`the young Done card must be selectable and unhighlighted, got ${JSON.stringify(youngArmed)}`);
      }
      const stray = armed
        .filter((row) => row.highlighted && row.id !== "thr_pane_padding" && row.id !== "thr_license")
        .map((row) => row.id);
      if (stray.length > 0) failures.push(`the armed set leaked onto ${stray.join(", ")}`);
      if (failures.length > 0) throw new Error(failures.join("; "));
      await g.shot("armed-only-will-archive", { hold: 1.9 });
      // Hover the young card: its join affordance reveals on hover/focus
      // only — the pointer parks on the card and the shot holds on the
      // revealed ring. The reveal itself is CSS :hover, so the frames are
      // the evidence; this check only pins that the affordance is present.
      const reveal = await g.page.evaluate((sel) => {
        const el = document.querySelector(sel);
        return el?.getAttribute("class")?.includes("hover:ring-amber-500/40") ?? false;
      }, YOUNG_CARD);
      if (reveal !== true) throw new Error("the young card carries no hover join affordance to reveal");
      await g.hover(YOUNG_CARD, { settle: 1.8 });
      // Confirm: the two armed cards archive out; the young Done card stays
      // in the lane, still labelled with its stamp. Assert the pill is the
      // armed Done pill (not some other lane's arm) before clicking, then
      // poll past the wiping ghosts before the closing shot.
      const pillState = await g.page.evaluate((sel) => {
        const pill = document.querySelector(sel);
        if (!(pill instanceof HTMLElement)) return null;
        return {
          pressed: pill.getAttribute("aria-pressed"),
          label: pill.getAttribute("aria-label") ?? "",
        };
      }, DONE_PILL);
      if (pillState?.pressed !== "true" || !pillState.label.startsWith("Confirm sweep of 2 threads from this column to Archive")) {
        throw new Error(`the Done pill is not the armed confirm (got ${JSON.stringify(pillState)})`);
      }
      await clickScoped(g, DONE_PILL, "confirm-swept", { settle: 1.3 });
      let settled = false;
      for (let attempt = 0; attempt < 20 && !settled; attempt += 1) {
        settled = await g.page.evaluate(
          () =>
            document.querySelector('[data-thread-card="thr_pane_padding"]:not([data-transport-ghost])') === null &&
            document.querySelector('[data-thread-card="thr_license"]:not([data-transport-ghost])') === null,
        );
        if (!settled) await g.sleep(250);
      }
      if (!settled) throw new Error("the confirm did not clear the armed pair or keep the young card");
      const youngKept = await g.page.evaluate((sel) => {
        const el = document.querySelector(sel);
        if (!(el instanceof HTMLElement)) return null;
        const age = el.querySelector("[data-age]");
        return {
          inDoneLane: el.closest('[data-column-id="done"]') !== null,
          text: age?.textContent?.trim() ?? null,
        };
      }, YOUNG_CARD);
      if (youngKept === null || youngKept.inDoneLane !== true || !(youngKept.text ?? "").startsWith("Done ")) {
        throw new Error(`the young card did not stay Done in the lane (got ${JSON.stringify(youngKept)})`);
      }
      const pillGone = await g.page.evaluate(
        (sel) => document.querySelector(sel) === null,
        DONE_PILL,
      );
      if (pillGone !== true) throw new Error("the Done lane still proposes a sweep after the confirm");
      await g.shot("young-stays-done", { hold: 2.4 });
    },
  },
];
