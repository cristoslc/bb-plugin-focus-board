/**
 * Deterministic evidence checks for the release screenshots
 * (scripts/uat/release-shots.mjs).
 *
 * The screenshots used to get their functional verdict from a vision model's
 * SHOT-OK / SHOT-BROKEN judgment. That mixed two things: taste and appearance
 * (non-deterministic, non-blocking) with structural failures a deterministic
 * test can catch (a missing file, a collapsed capture, a pane that did not
 * open, a modal outside the viewport, an empty board). These checks are the
 * safety half; the vision pass stays a non-blocking style report.
 */
import { existsSync, readFileSync, statSync } from "node:fs";

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** A real captured page is never this small; a stub or blank capture is. */
export const MIN_SHOT_BYTES = 1024;

/**
 * Read width and height from a PNG buffer's IHDR chunk. Returns null for a
 * buffer that is not a PNG (or is truncated before IHDR).
 */
export function pngDimensions(buffer) {
  if (!buffer || buffer.length < 24) return null;
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
    if (buffer[index] !== PNG_SIGNATURE[index]) return null;
  }
  if (buffer.toString("ascii", 12, 16) !== "IHDR") return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/**
 * Check one captured screenshot file: present, a real PNG, at least the
 * minimum sustained size, and pixel dimensions matching its viewport times
 * the device scale factor.
 */
export function checkShotEvidence({
  name,
  path,
  viewport,
  exists = existsSync,
  stat = statSync,
  readFile = readFileSync,
}) {
  const problems = [];
  if (!exists(path)) {
    return { ok: false, problems: [`${name}: ${path} was not written`] };
  }
  const bytes = stat(path).size;
  if (bytes < MIN_SHOT_BYTES) {
    problems.push(`${name}: ${path} is only ${bytes} bytes (under ${MIN_SHOT_BYTES})`);
  }
  const buffer = readFile(path);
  const dimensions = pngDimensions(buffer);
  if (dimensions === null) {
    problems.push(`${name}: ${path} is not a readable PNG`);
    return { ok: false, problems };
  }
  const scale = viewport.deviceScaleFactor ?? 1;
  const expectedWidth = Math.round(viewport.width * scale);
  const expectedHeight = Math.round(viewport.height * scale);
  if (dimensions.width !== expectedWidth || dimensions.height !== expectedHeight) {
    problems.push(
      `${name}: ${dimensions.width}x${dimensions.height} does not match the viewport's ${expectedWidth}x${expectedHeight}`,
    );
  }
  return { ok: problems.length === 0, problems };
}

function boxIsPositive(box) {
  return box !== null && box !== undefined && box.w > 0 && box.h > 0;
}

function boxInsideViewport(box, viewport, allowTolerance = 1) {
  return (
    box.x >= -allowTolerance &&
    box.y >= -allowTolerance &&
    box.right <= viewport.w + allowTolerance &&
    box.bottom <= viewport.h + allowTolerance
  );
}

/**
 * Deterministic DOM evidence captured in the page before each screenshot:
 * the structural facts the visual judgment used to be the only check for.
 *
 * `expect` names the shot's shape (`empty`, `pane`, `palette`, `modal`), and
 * `metrics` is what release-shots.mjs reads from the page. Each departure is
 * a named problem, never a silent pass.
 */
export function checkShotDom({ name, expect = {}, metrics }) {
  const problems = [];
  if (expect.empty) {
    if (!boxIsPositive(metrics.statusBox)) {
      problems.push(`${name}: the empty-state status region is missing or has no box`);
    }
  } else {
    if (!(metrics.sections > 0)) {
      problems.push(`${name}: the board rendered no lane section`);
    }
    if (!(metrics.cards > 0)) {
      problems.push(`${name}: the board rendered no thread card`);
    }
  }
  if (expect.pane) {
    if (!boxIsPositive(metrics.paneBox)) {
      problems.push(`${name}: the in-panel thread pane is missing or collapsed`);
    } else if (!boxInsideViewport(metrics.paneBox, metrics.viewport)) {
      problems.push(`${name}: the thread pane sits outside the viewport`);
    }
  }
  if (expect.palette) {
    if (!boxIsPositive(metrics.ribbonBox)) {
      problems.push(`${name}: the filter ribbon is missing or collapsed`);
    }
  }
  if (expect.modal) {
    if (!boxIsPositive(metrics.dialogBox)) {
      problems.push(`${name}: the modal dialog is missing or collapsed`);
    } else if (!boxInsideViewport(metrics.dialogBox, metrics.viewport)) {
      problems.push(`${name}: the modal dialog sits outside the viewport`);
    }
  }
  return { ok: problems.length === 0, problems };
}

/** The page-side read release-shots.mjs runs for checkShotDom. */
export const READ_SHOT_METRICS = `(function () {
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
  return {
    sections: document.querySelectorAll("section[aria-label]").length,
    cards: document.querySelectorAll("[data-thread-card]").length,
    statusBox: rect(document.querySelector('div[role="status"]')),
    paneBox: rect(document.querySelector('aside[role="complementary"][aria-label^="Thread:"]')),
    ribbonBox: rect(document.querySelector("#focus-board-filter-ribbon")),
    dialogBox: rect(document.querySelector('[role="dialog"]')),
    viewport: { w: window.innerWidth, h: window.innerHeight },
  };
})()`;
