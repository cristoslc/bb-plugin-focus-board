/**
 * The wallpaper-settings-on-a-phone repro (issue filed 2026-11-29): at phone
 * width, picking a photo-shuffle wallpaper paints the crop preview's window
 * on top of the rest of the Appearance form instead of inside the preview's
 * own box.
 *
 * The operator's screenshot showed a tall preview block over the URL field,
 * the Dim slider, the Fit control and the close row. The crop window's size
 * comes from `cropWindowOf`, which measures the *window's* aspect (412/915 on
 * a phone) against the image's, so a landscape wallpaper at "contain" needs a
 * window about three times the image's height. Nothing clips that overhang:
 * the image box has no `overflow`, and the preview box only reserves a 24px
 * rim, so the window paints over its siblings.
 *
 * This script drives the real app in the screenshot harness at 412x915 (the
 * operator's CSS viewport), picks the same Picsum seed their preview showed,
 * and measures the geometry from the DOM: the preview, image box and crop
 * window boxes; each form control's box and whether its own center still
 * answers a hit test; the sheet's content scroll width against the viewport;
 * and the same readings at 1280x800 as a control, where the dialog branch is
 * expected to contain the window.
 *
 * It exits 0 when the phone width reproduces the overlap and the desktop
 * control does not. A non-zero exit means the reported state could not be
 * reproduced (or has been fixed), and the printed readings say which.
 *
 *   npm run build
 *   npx vite --config scripts/screenshot/vite.config.ts
 *   node scripts/screenshot/repro-wallpaper-phone-overlap.mjs
 *
 * Honors CHROME_PATH, HARNESS_URL (default http://localhost:5173/) and OUT_DIR.
 * Frames and evidence land under
 * docs/screenshots/issue-wallpaper-phone-20261129/.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";

const CHROME =
  process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = process.env.HARNESS_URL ?? "http://localhost:5173/";
const OUT =
  process.env.OUT_DIR ??
  new URL("../../docs/screenshots/issue-wallpaper-phone-20261129/", import.meta.url).pathname;
const SEED = "focus-board-8";
/** The preview's own reserved rim (`VIEWPORT_RIM` in wallpaper-viewport). */
const RIM = 24;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: "new",
  args: ["--no-first-run", "--disable-extensions"],
});

/** Open the toolbar gear, then the Appearance tab, and wait for the picker. */
async function openAppearance(page) {
  await page.evaluate(() => {
    const gear = document.querySelector('button[aria-label="Focus Board settings"]');
    if (gear === null) throw new Error("no settings gear in the toolbar");
    gear.click();
  });
  await page.waitForSelector("[role='dialog'] [role='tab']", { timeout: 10_000 });
  await sleep(400);
  await page.evaluate(() => {
    const appearance = [...document.querySelectorAll("[role='tab']")].find(
      (tab) => tab.textContent?.trim() === "Appearance",
    );
    if (appearance === undefined) throw new Error("no Appearance tab in the settings rail");
    appearance.click();
  });
  await page.waitForSelector("[data-wallpaper-viewport], button[aria-label^='Picsum:']", {
    timeout: 10_000,
  });
  await sleep(600);
}

/** Click a photo-shuffle entry and wait for its full-size image to load. */
async function pickShufflePhoto(page) {
  const clicked = await page.evaluate((seed) => {
    const button = document.querySelector(`button[aria-label="Picsum: ${seed}"]`);
    if (button === null) return false;
    button.click();
    return true;
  }, SEED);
  if (!clicked) throw new Error(`no Picsum seed button for ${SEED}`);
  await page.waitForSelector("[data-wallpaper-imagebox] img", { timeout: 10_000 });
  await page
    .waitForFunction(
      () => {
        const image = document.querySelector("[data-wallpaper-imagebox] img");
        return image !== null && image.complete && image.naturalWidth > 0;
      },
      { timeout: 20_000 },
    )
    .catch(() => {});
  await sleep(900);
}

/** Every box, hit test and overflow the report hangs on, read from the DOM. */
const measure = (page, label) =>
  page.evaluate((stateLabel) => {
    const rect = (el) => {
      if (el === null || el === undefined) return null;
      const r = el.getBoundingClientRect();
      return {
        x: Math.round(r.x),
        y: Math.round(r.y),
        w: Math.round(r.width),
        h: Math.round(r.height),
        right: Math.round(r.right),
        bottom: Math.round(r.bottom),
      };
    };
    const intersection = (a, b) => {
      if (a === null || b === null) return null;
      const width = Math.min(a.right, b.right) - Math.max(a.x, b.x);
      const height = Math.min(a.bottom, b.bottom) - Math.max(a.y, b.y);
      return {
        w: Math.round(Math.max(0, width)),
        h: Math.round(Math.max(0, height)),
        area: Math.round(Math.max(0, width) * Math.max(0, height)),
      };
    };
    const q = (selector) => document.querySelector(selector);
    const byLabel = (selector, label) =>
      [...document.querySelectorAll(selector)].find(
        (el) => (el.getAttribute("aria-label") ?? "") === label,
      ) ?? null;
    const dialog = q("[role='dialog']");
    const body = q("[data-settings-body]");
    const preview = q("[data-wallpaper-viewport]");
    const imageBox = q("[data-wallpaper-imagebox]");
    const crop = q("[data-wallpaper-crop-window]");
    const picker = preview?.closest("div.rounded-md.border") ?? null;
    const url = byLabel("input", "Wallpaper image url");
    const dim = byLabel("input", "Wallpaper dim");
    const zoom = byLabel("input", "Wallpaper zoom");
    const fitButton = byLabel("button", "Wallpaper fit: letterbox");
    const fitRow = fitButton?.parentElement?.parentElement ?? null;
    const remove =
      [...document.querySelectorAll("button")].find((button) =>
        (button.textContent ?? "").includes("Remove wallpaper"),
      ) ?? null;
    const description =
      [...document.querySelectorAll("p")].find((p) =>
        (p.textContent ?? "").startsWith("The backdrop behind the board"),
      ) ?? null;
    // The settings body's own scroll surface: the nearest ancestor that
    // actually scrolls, whatever the sheet calls it.
    const scroller = (() => {
      let el = body?.parentElement ?? null;
      while (el !== null && el !== document.body) {
        const style = getComputedStyle(el);
        if (
          (style.overflowY === "auto" || style.overflowY === "scroll") &&
          el.scrollHeight > el.clientHeight + 1
        ) {
          return el;
        }
        el = el.parentElement;
      }
      return body?.parentElement ?? null;
    })();
    const box = (el) => rect(el);
    const cropBox = box(crop);
    const imageBoxBox = box(imageBox);
    const previewBox = box(preview);
    const hit = (el) => {
      if (el === null) return null;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return { hit: false, reason: "zero box" };
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      if (y < 0 || y > window.innerHeight || x < 0 || x > window.innerWidth) {
        return { hit: false, reason: "outside the window", at: { x: Math.round(x), y: Math.round(y) } };
      }
      const target = document.elementFromPoint(x, y);
      const reachable = target !== null && (target === el || el.contains(target));
      const cover = target?.closest("[data-wallpaper-crop-window]") !== null;
      return {
        hit: reachable,
        at: { x: Math.round(x), y: Math.round(y) },
        got: target === null ? null : `${target.tagName.toLowerCase()}`,
        coveredByCropWindow: cover,
      };
    };
    const control = (el) => ({
      box: box(el),
      overlapWithCropWindow: intersection(box(el), cropBox),
      hit: hit(el),
    });
    const overflowOf = (el) =>
      el === null
        ? null
        : {
            scrollWidth: el.scrollWidth,
            clientWidth: el.clientWidth,
            scrollHeight: el.scrollHeight,
            clientHeight: el.clientHeight,
            horizontalOverflow: el.scrollWidth > el.clientWidth + 1,
          };
    const descriptionRight = description?.getBoundingClientRect().right ?? null;
    const dialogContentRight = dialog?.getBoundingClientRect().right ?? null;
    return {
      label: stateLabel,
      window: { w: window.innerWidth, h: window.innerHeight },
      document: {
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      },
      sheet: {
        box: box(dialog),
        overflow: overflowOf(dialog),
        contentRight: dialogContentRight === null ? null : Math.round(dialogContentRight),
      },
      scroller: scroller === null ? null : { tag: scroller.tagName.toLowerCase(), ...overflowOf(scroller) },
      body: { box: box(body), overflow: overflowOf(body) },
      picker: { box: box(picker), overflow: overflowOf(picker) },
      description: {
        box: box(description),
        right: descriptionRight === null ? null : Math.round(descriptionRight),
        clientWidth: description?.clientWidth ?? null,
        scrollWidth: description?.scrollWidth ?? null,
        clippedBySheet:
          descriptionRight !== null &&
          dialogContentRight !== null &&
          descriptionRight > dialogContentRight + 1,
      },
      preview: { box: previewBox, overflow: overflowOf(preview) },
      imageBox: box(imageBox),
      cropWindow: cropBox,
      // How far the crop window leaves the box that is supposed to hold it.
      cropOverhang: {
        aboveImage: imageBoxBox === null || cropBox === null ? null : imageBoxBox.y - cropBox.y,
        belowImage: imageBoxBox === null || cropBox === null ? null : cropBox.bottom - imageBoxBox.bottom,
        abovePreview: previewBox === null || cropBox === null ? null : previewBox.y - cropBox.y,
        belowPreview: previewBox === null || cropBox === null ? null : cropBox.bottom - previewBox.bottom,
        heightRatioToImage:
          imageBoxBox === null || cropBox === null || imageBoxBox.h === 0
            ? null
            : Math.round((cropBox.h / imageBoxBox.h) * 100) / 100,
      },
      controls: {
        url: control(url),
        dim: control(dim),
        zoom: control(zoom),
        fitRow: control(fitRow),
        remove: control(remove),
      },
    };
  }, label);

/** Scroll the picker's own scroll surface so the preview's tail is visible. */
async function scrollTailIntoView(page) {
  await page.evaluate(() => {
    const url = document.querySelector("input[aria-label='Wallpaper image url']");
    let el = url?.parentElement ?? null;
    while (el !== null && el !== document.body) {
      const style = getComputedStyle(el);
      if (
        (style.overflowY === "auto" || style.overflowY === "scroll") &&
        el.scrollHeight > el.clientHeight + 1
      ) {
        const top = el.getBoundingClientRect().top;
        if (url !== null) {
          el.scrollTop += url.getBoundingClientRect().top - top - el.clientHeight * 0.6;
        }
        return;
      }
      el = el.parentElement;
    }
  });
  await sleep(700);
}

async function runPhone() {
  const page = await browser.newPage();
  await page.setViewport({ width: 412, height: 915, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(`[pageerror] ${error.message}`));
  await page.goto(`${BASE}?groupBy=status&lastSeenUnreleased=current`, { waitUntil: "networkidle2" });
  await sleep(1200);
  await openAppearance(page);
  const before = await measure(page, "phone-412x915-no-wallpaper");
  before.pageErrors = errors;
  await page.screenshot({ path: `${OUT}phone-before-no-wallpaper.png` });

  await pickShufflePhoto(page);
  const picked = await measure(page, "phone-412x915-photo-shuffle-picked");
  picked.pageErrors = errors;
  picked.frames = { top: "phone-after-photo-picked.png", tail: "phone-after-photo-picked-tail.png" };
  await page.screenshot({ path: `${OUT}phone-after-photo-picked.png` });

  // Bring the picker's tail (url field, Dim, Fit, Remove) into the window so
  // the overlap is measured where the operator saw it.
  await scrollTailIntoView(page);
  const tail = await measure(page, "phone-412x915-tail-in-view");
  tail.pageErrors = errors;
  await page.screenshot({ path: `${OUT}phone-after-photo-picked-tail.png` });
  // A close-up of the overlap itself: the crop window's span, bounded to the
  // window, so the form rows behind it are legible in one frame.
  const clip = await page.evaluate(() => {
    const crop = document.querySelector("[data-wallpaper-crop-window]")?.getBoundingClientRect();
    const remove =
      [...document.querySelectorAll("button")].find((button) =>
        (button.textContent ?? "").includes("Remove wallpaper"),
      )?.getBoundingClientRect() ?? null;
    if (crop === undefined) return null;
    const top = Math.max(0, Math.round(crop.top));
    const bottom = Math.min(window.innerHeight, Math.round(remove?.bottom ?? crop.bottom));
    return { x: 0, y: top, width: window.innerWidth, height: bottom - top };
  });
  if (clip !== null && clip.height > 0) {
    await page.screenshot({ path: `${OUT}phone-overlap-closeup.png`, clip });
  }
  await page.close();
  return { before, picked, tail };
}

async function runDesktop() {
  const page = await browser.newPage();
  await page.setViewport({ width: 1280, height: 800, deviceScaleFactor: 2 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(`[pageerror] ${error.message}`));
  await page.goto(`${BASE}?groupBy=status&lastSeenUnreleased=current`, { waitUntil: "networkidle2" });
  await sleep(1200);
  await openAppearance(page);
  await pickShufflePhoto(page);
  // The desktop dialog scrolls the tab panel; bring the preview and its tail
  // into the window before measuring hit tests.
  await scrollTailIntoView(page);
  const state = await measure(page, "desktop-1280x800-photo-shuffle-picked");
  state.pageErrors = errors;
  await page.screenshot({ path: `${OUT}desktop-control.png` });
  await page.close();
  return state;
}

await mkdir(OUT, { recursive: true });
const { before, picked, tail } = await runPhone();
const desktop = await runDesktop();

const covers = (state, name) => {
  const control = state.controls[name];
  return control.overlapWithCropWindow !== null && control.overlapWithCropWindow.area > 0;
};
const phoneCovers = ["url", "dim", "zoom", "fitRow", "remove"].filter((name) => covers(tail, name));
const desktopCovers = ["url", "dim", "zoom", "fitRow", "remove"].filter((name) => covers(desktop, name));
const phoneOpaque = (name) => tail.controls[name].hit?.hit === false;
const blocked = ["url", "dim", "zoom", "fitRow", "remove"].filter(phoneOpaque);

const verdict = {
  phoneOverlapReproduced: phoneCovers.length >= 2,
  desktopContained:
    desktopCovers.length === 0 &&
    Math.abs(desktop.cropOverhang.aboveImage ?? 0) <= RIM &&
    Math.abs(desktop.cropOverhang.belowImage ?? 0) <= RIM,
  overlapControls: phoneCovers,
  blockedAtOwnCenter: blocked,
  cropHeightRatioToImage: tail.cropOverhang.heightRatioToImage,
};
const ok = verdict.phoneOverlapReproduced && verdict.desktopContained;

const evidence = {
  capturedAt: new Date().toISOString(),
  harness: BASE,
  seed: SEED,
  operatorScreenshot: "operator-report.jpg",
  verdict,
  states: [before, picked, tail, desktop],
};
await writeFile(`${OUT}evidence.json`, `${JSON.stringify(evidence, null, 2)}\n`);

const line = (state, name) => {
  const control = state.controls[name];
  const box = control.box;
  if (box === null) return `- ${name}: absent`;
  return `- ${name}: box ${box.w}x${box.h} at (${box.x},${box.y}); overlap with the crop window ${control.overlapWithCropWindow.w}x${control.overlapWithCropWindow.h} (${control.overlapWithCropWindow.area}px²); center hit ${control.hit.hit ? "reaches it" : `is BLOCKED${control.hit.coveredByCropWindow ? " by the crop window" : ""}`}`;
};
const lines = [
  "# Wallpaper preview overlap on a phone (2026-11-29)",
  "",
  `- harness: ${BASE}`,
  `- photo shuffle seed: ${SEED}`,
  `- phone viewport: ${tail.window.w}x${tail.window.h}; desktop control: ${desktop.window.w}x${desktop.window.h}`,
  "",
  "## Phone 412x915, after picking the photo",
  "",
  `- preview box: ${JSON.stringify(tail.preview.box)}`,
  `- image box: ${JSON.stringify(tail.imageBox)}`,
  `- crop window: ${JSON.stringify(tail.cropWindow)}`,
  `- crop window height / image box height: ${tail.cropOverhang.heightRatioToImage}`,
  `- overhang above the image box: ${tail.cropOverhang.aboveImage}px; below: ${tail.cropOverhang.belowImage}px`,
  `- overhang above the preview box: ${tail.cropOverhang.abovePreview}px; below: ${tail.cropOverhang.belowPreview}px`,
  `- sheet content right edge ${tail.sheet.contentRight} vs description right edge ${tail.description.right} (clipped: ${tail.description.clippedBySheet})`,
  `- document scrollWidth ${tail.document.scrollWidth} vs viewport ${tail.window.w} (horizontal overflow: ${tail.document.horizontalOverflow})`,
  `- picker scrollWidth ${tail.picker.overflow.scrollWidth} vs clientWidth ${tail.picker.overflow.clientWidth}`,
  "",
  "### Form controls under the crop window",
  "",
  ...["url", "dim", "zoom", "fitRow", "remove"].map((name) => line(tail, name)),
  "",
  "## Desktop 1280x800, same wallpaper",
  "",
  `- crop window height / image box height: ${desktop.cropOverhang.heightRatioToImage}`,
  `- overhang below the image box: ${desktop.cropOverhang.belowImage}px`,
  ...["url", "dim", "zoom", "fitRow", "remove"].map((name) => line(desktop, name)),
  "",
  "## Verdict",
  "",
  `- phone overlap reproduced: ${verdict.phoneOverlapReproduced} (controls covered: ${verdict.overlapControls.join(", ") || "none"})`,
  `- desktop contained: ${verdict.desktopContained}`,
  `- controls whose own center is blocked: ${verdict.blockedAtOwnCenter.join(", ") || "none"}`,
  "",
  `Frames: ${OUT}`,
];
if (before.description) {
  lines.push(`- baseline (no wallpaper) description right edge: ${before.description.right}`);
}
console.log(lines.join("\n"));
console.log(`\n${ok ? "REPRODUCED" : "NOT REPRODUCED"}`);
await browser.close();
if (!ok) process.exitCode = 1;
