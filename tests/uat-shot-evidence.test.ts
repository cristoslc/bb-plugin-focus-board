/**
 * Deterministic release-screenshot evidence checks
 * (scripts/uat/shot-evidence.mjs): the functional safety half of the release
 * shots that used to depend on a vision judgment.
 */
import { describe, expect, it } from "vitest";
import {
  MIN_SHOT_BYTES,
  checkShotDom,
  checkShotEvidence,
  pngDimensions,
} from "../scripts/uat/shot-evidence.mjs";

function fakePng(width: number, height: number, size = 2048) {
  const buffer = Buffer.alloc(Math.max(size, 32));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

describe("pngDimensions", () => {
  it("reads the IHDR dimensions and rejects non-PNG buffers", () => {
    expect(pngDimensions(fakePng(3840, 2160))).toEqual({ width: 3840, height: 2160 });
    expect(pngDimensions(Buffer.from("not a png at all"))).toBeNull();
    expect(pngDimensions(Buffer.alloc(8))).toBeNull();
    const truncated = fakePng(10, 10);
    truncated.write("XXXX", 12, "ascii");
    expect(pngDimensions(truncated)).toBeNull();
  });
});

describe("checkShotEvidence", () => {
  const viewport = { width: 1920, height: 1080, deviceScaleFactor: 2 };

  function evidenceFor(buffer: Buffer, exists = true) {
    return checkShotEvidence({
      name: "board-desktop",
      path: "/shots/board-desktop.png",
      viewport,
      exists: () => exists,
      stat: () => ({ size: buffer.length }),
      readFile: () => buffer,
    });
  }

  it("passes a real PNG whose dimensions match viewport times device scale", () => {
    expect(evidenceFor(fakePng(3840, 2160)).ok).toBe(true);
  });

  it("fails a missing, tiny, corrupt or wrong-sized shot by name", () => {
    expect(evidenceFor(fakePng(3840, 2160), false).problems[0]).toContain("was not written");
    const tiny = Buffer.alloc(64);
    fakePng(3840, 2160, 64).copy(tiny);
    expect(evidenceFor(tiny).problems.join(" ")).toContain(`under ${MIN_SHOT_BYTES}`);
    const corrupt = Buffer.from("broken bytes but long enough".padEnd(MIN_SHOT_BYTES, "x"));
    expect(evidenceFor(corrupt).problems.join(" ")).toContain("not a readable PNG");
    const wrong = evidenceFor(fakePng(1920, 1080));
    expect(wrong.ok).toBe(false);
    expect(wrong.problems[0]).toContain("1920x1080");
    expect(wrong.problems[0]).toContain("3840x2160");
  });
});

describe("checkShotDom", () => {
  const viewport = { w: 1600, h: 1200 };
  const base = {
    sections: 3,
    cards: 12,
    statusBox: null,
    paneBox: null,
    ribbonBox: null,
    dialogBox: null,
    viewport,
  };

  it("passes the normal board, empty state, pane, palette and modal shapes", () => {
    expect(checkShotDom({ name: "board", metrics: base }).ok).toBe(true);
    expect(
      checkShotDom({
        name: "empty",
        expect: { empty: true },
        metrics: { ...base, sections: 0, cards: 0, statusBox: { x: 100, y: 100, w: 400, h: 200, right: 500, bottom: 300 } },
      }).ok,
    ).toBe(true);
    expect(
      checkShotDom({
        name: "pane",
        expect: { pane: true },
        metrics: { ...base, paneBox: { x: 800, y: 0, w: 800, h: 1200, right: 1600, bottom: 1200 } },
      }).ok,
    ).toBe(true);
    expect(
      checkShotDom({
        name: "palette",
        expect: { palette: true },
        metrics: { ...base, ribbonBox: { x: 0, y: 0, w: 390, h: 64, right: 390, bottom: 64 } },
      }).ok,
    ).toBe(true);
    expect(
      checkShotDom({
        name: "modal",
        expect: { modal: true },
        metrics: { ...base, dialogBox: { x: 400, y: 100, w: 600, h: 500, right: 1000, bottom: 600 } },
      }).ok,
    ).toBe(true);
  });

  it("fails missing board sections, collapsed panes, off-screen modals and missing empty state", () => {
    expect(checkShotDom({ name: "board", metrics: { ...base, sections: 0 } }).problems[0]).toContain("no lane section");
    expect(checkShotDom({ name: "board", metrics: { ...base, cards: 0 } }).problems[0]).toContain("no thread card");
    expect(
      checkShotDom({ name: "pane", expect: { pane: true }, metrics: base }).problems[0],
    ).toContain("pane is missing or collapsed");
    expect(
      checkShotDom({
        name: "pane",
        expect: { pane: true },
        metrics: { ...base, paneBox: { x: 2000, y: 0, w: 500, h: 100, right: 2500, bottom: 100 } },
      }).problems[0],
    ).toContain("outside the viewport");
    expect(
      checkShotDom({
        name: "modal",
        expect: { modal: true },
        metrics: { ...base, dialogBox: { x: -400, y: 0, w: 500, h: 500, right: 100, bottom: 500 } },
      }).problems[0],
    ).toContain("outside the viewport");
    expect(
      checkShotDom({ name: "empty", expect: { empty: true }, metrics: { ...base, sections: 0, cards: 0 } }).problems[0],
    ).toContain("empty-state status region");
  });
});
