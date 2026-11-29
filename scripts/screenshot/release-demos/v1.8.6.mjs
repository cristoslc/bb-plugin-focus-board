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
      await g.clickAria("Arm sweep for this column: 2 eligible threads", { settle: 1.5 });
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
      // in the lane, still labelled with its stamp. Poll past the wiping
      // ghosts before the closing shot.
      await g.clickAria(
        "Confirm sweep of 2 threads from this column to Archive; click away to disarm",
        { settle: 1.3 },
      );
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
