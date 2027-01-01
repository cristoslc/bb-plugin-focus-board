/**
 * v1.8.15 demo storyboard (2026-12-31).
 *
 * Two wallpaper bullets are filmed; the Dependencies bullet is a named skip
 * in the manifest.
 *
 * - rotate-wallpaper-credit: the one-time offer (seeded with
 *   `?rotateWallpaperOffer=show`) is accepted with its chosen color family,
 *   the rotation lands its first bundled photo pick, and the board carries
 *   the creator/license credit; the Appearance tab shows the same credit
 *   beside the current pick, and a re-roll swaps in another photo from the
 *   family with the board following.
 *
 * - wallpaper-fills-any-ratio: a seeded photo wallpaper (`?wallpaper=photo`,
 *   the 1.7.0 fixture, seeded with no fit fields) fills a wide window and a
 *   tall one, because an unsaved fit paints cover; Letterbox is now an
 *   explicit choice — picking it in the Appearance tab brings the bars back.
 *
 * - whats-new-scroll: the settings modal's What's new tab over the full
 *   published feed (`lastSeenUnreleased=current` keeps the gift quiet, so
 *   the gear opens straight on Behavior, and the prerelease feed lists the
 *   whole WHATS_NEW). A very long list scrolls inside the panel: the bottom
 *   fade signals more content at the top and retires at the end, where the
 *   last line sits fully in view instead of clipping.
 *
 *   npm run build
 *   npx vite --config scripts/screenshot/vite.config.ts
 *   node scripts/screenshot/capture-release-demos.mjs v1.8.15
 */

export const baseParams = "demo=1&groupBy=status&lastSeenUnreleased=current";

const OFFER = "[data-rotate-wallpaper-offer]";
const CREDIT = "[data-wallpaper-photo-credit]";
const ROTATE_SOURCE = '[aria-label="Rotating wallpaper photo source"]';
const LETTERBOX = '[aria-label="Wallpaper fit: letterbox"]';

export const demos = [
  {
    id: "rotate-wallpaper-credit",
    params: "&rotateWallpaperOffer=show",
    viewport: { width: 1280, height: 800, deviceScaleFactor: 2 },
    ready: OFFER,
    steps: async (g) => {
      // The offer at rest: the one-time dialog with its color-family choice.
      await g.shot("offer-dialog", { hold: 2.6 });
      // Accept: the first pick lands from the chosen family and the credit
      // rides the board.
      await g.clickAria("Turn on rotating wallpaper", { settle: 1.4 });
      await g.waitFor(CREDIT, 10_000);
      await g.sleep(900);
      await g.shot("board-photo-credit", { hold: 3.0 });
      // The settings side: the same credit beside the current pick.
      await g.clickAria("Focus Board settings", { settle: 1.0 });
      await g.clickButton("Appearance", { settle: 1.0 });
      await g.waitFor('[aria-label="Rotating wallpaper enabled"]', 8_000);
      await g.scrollInto(ROTATE_SOURCE);
      await g.sleep(500);
      await g.shot("settings-current-pick", { hold: 2.6 });
      // Re-roll: another photo from the family, and the board follows it.
      await g.clickAria("Re-roll rotating wallpaper", { settle: 1.2 });
      await g.shot("settings-rerolled-pick", { hold: 2.2 });
      await g.pressKey("Escape", { settle: 1.0 });
      await g.waitFor(CREDIT, 8_000);
      await g.sleep(600);
      await g.shot("board-after-reroll", { hold: 3.0 });
    },
  },
  {
    id: "wallpaper-fills-any-ratio",
    params: "&wallpaper=photo",
    viewport: { width: 1280, height: 860, deviceScaleFactor: 2 },
    ready: "[data-thread-card]",
    steps: async (g) => {
      // Wide window: the photo fills the board — no bars, no saved fit.
      await g.sleep(600);
      await g.shot("wide-fills", { hold: 2.6 });
      // Tall window: the same layer still fills, cropped to cover.
      await g.setViewport(820, 1060);
      await g.sleep(900);
      await g.shot("tall-fills", { hold: 2.6 });
      // Back to wide, then Letterbox as the explicit choice: the bars return.
      await g.setViewport(1280, 860);
      await g.sleep(700);
      await g.clickAria("Focus Board settings", { settle: 1.0 });
      await g.clickButton("Appearance", { settle: 1.0 });
      await g.waitFor(LETTERBOX, 8_000);
      await g.scrollInto(LETTERBOX);
      await g.sleep(400);
      await g.shot("fit-controls", { hold: 2.0 });
      await g.clickAria("Wallpaper fit: letterbox", { settle: 1.0 });
      await g.pressKey("Escape", { settle: 1.0 });
      await g.sleep(700);
      await g.shot("letterbox-explicit", { hold: 3.0 });
    },
  },
  {
    id: "whats-new-scroll",
    params: "",
    viewport: { width: 1280, height: 800, deviceScaleFactor: 2 },
    ready: "[data-thread-card]",
    steps: async (g) => {
      // The quiet gear opens the settings modal straight on Behavior; the
      // What's new tab holds the feed.
      await g.clickAria("Focus Board settings", { settle: 1.0 });
      await g.clickButton("What's new", { settle: 1.0 });
      await g.waitFor("[data-whats-new-feed]", 8_000);
      await g.sleep(600);
      // Top of a very long feed: the soft fade at the panel's bottom edge
      // signals more content below.
      await g.shot("feed-top-fade", { hold: 2.6 });
      // Scroll to the end: the fade retires and the last line sits fully in
      // view instead of clipping.
      await g.scrollInto("[data-whats-new-feed] > section:last-of-type", { hold: 0.6 });
      await g.sleep(600);
      await g.shot("feed-end-no-fade", { hold: 3.0 });
    },
  },
];
