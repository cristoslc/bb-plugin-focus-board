// @vitest-environment jsdom
// The Appearance tab's rotating-wallpaper controls: toggle, color-family
// select, current-pick readout, and re-roll button, with deterministic clock
// and RNG injection and the existing crop/dim edits preserving rotation.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WallpaperPicker } from "../components/wallpaper-picker";
import {
  wallpaperPresetById,
  wallpaperPresetsInFamily,
  type WallpaperColorFamily,
} from "../components/wallpaper-presets";
import type { WallpaperLayer, WallpaperSettings } from "../components/preferences";

const TODAY = "2026-12-30";
const CUSTOM_LAYER: WallpaperLayer = {
  url: "https://example.com/custom.png",
  dim: 0.6,
  fit: "cover",
  zoom: 2,
  focusX: 25,
  focusY: 75,
};

function renderPicker(wallpaper: WallpaperSettings) {
  const onWallpaperChange = vi.fn();
  const view = render(
    <WallpaperPicker wallpaper={wallpaper} onWallpaperChange={onWallpaperChange} />,
  );
  return { onWallpaperChange, view };
}

function presetOf(family: WallpaperColorFamily, index: number) {
  const preset = wallpaperPresetsInFamily(family)[index];
  if (preset === undefined) throw new Error(`missing preset ${family}[${index}]`);
  return preset;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 30, 10, 0, 0));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("rotating wallpaper controls in the picker", () => {
  it("renders the toggle off by default with a labeled family select, disabled re-roll, and current pick", () => {
    renderPicker({ version: 1, global: CUSTOM_LAYER });
    const toggle = screen.getByRole("button", { name: "Rotating wallpaper enabled" });
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    const select = screen.getByRole("combobox", { name: "Rotating wallpaper color family" });
    expect((select as HTMLSelectElement).value).toBe("blue");
    expect([...(select as HTMLSelectElement).options].map((option) => option.value)).toEqual([
      "blue",
      "red",
      "green",
      "brown",
      "grey",
      "orange",
    ]);
    const reroll = screen.getByRole("button", { name: "Re-roll rotating wallpaper" });
    expect((reroll as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Current pick: Custom image")).toBeTruthy();
    expect(document.body.textContent).toContain("once a day");
  });

  it("shows the active bundled preset as the current pick before rotation is enabled", () => {
    const pine = presetOf("green", 0);
    renderPicker({
      version: 1,
      global: { url: pine.url, darkUrl: pine.darkUrl, dim: 0.25 },
    });
    expect(screen.getByText("Current pick: Pine")).toBeTruthy();
  });

  it("toggling on enables rotation, applies a deterministic first pick, and preserves dim/fit/zoom/focus", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { onWallpaperChange } = renderPicker({ version: 1, global: CUSTOM_LAYER });
    fireEvent.click(screen.getByRole("button", { name: "Rotating wallpaper enabled" }));
    const expected = presetOf("blue", 0);
    expect(onWallpaperChange).toHaveBeenCalledWith({
      version: 1,
      global: {
        url: expected.url,
        darkUrl: expected.darkUrl,
        dim: 0.6,
        fit: "cover",
        zoom: 2,
        focusX: 25,
        focusY: 75,
      },
      rotation: {
        enabled: true,
        family: "blue",
        presetId: expected.id,
        pickedOn: TODAY,
      },
    });
  });

  it("toggling on with no active wallpaper uses the picked preset's own dim and dark variant", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { onWallpaperChange } = renderPicker({ version: 1, global: null });
    fireEvent.click(screen.getByRole("button", { name: "Rotating wallpaper enabled" }));
    const expected = presetOf("blue", 0);
    expect(onWallpaperChange).toHaveBeenCalledWith({
      version: 1,
      global: { url: expected.url, darkUrl: expected.darkUrl, dim: expected.dim },
      rotation: {
        enabled: true,
        family: "blue",
        presetId: expected.id,
        pickedOn: TODAY,
      },
    });
  });

  it("an enabled picker shows its current pick, enables re-roll, and re-rolls deterministically", () => {
    const blueberry = presetOf("blue", 0);
    const tide = presetOf("blue", 1);
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    const settings: WallpaperSettings = {
      version: 1,
      global: { url: blueberry.url, darkUrl: blueberry.darkUrl, dim: 0.6, fit: "cover", zoom: 2 },
      rotation: { enabled: true, family: "blue", presetId: blueberry.id, pickedOn: TODAY },
    };
    const { onWallpaperChange } = renderPicker(settings);
    expect(screen.getByRole("button", { name: "Rotating wallpaper enabled" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Current pick: Blueberry")).toBeTruthy();
    const reroll = screen.getByRole("button", { name: "Re-roll rotating wallpaper" });
    expect((reroll as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(reroll);
    expect(onWallpaperChange).toHaveBeenCalledWith({
      version: 1,
      global: { url: tide.url, darkUrl: tide.darkUrl, dim: 0.6, fit: "cover", zoom: 2 },
      rotation: { enabled: true, family: "blue", presetId: tide.id, pickedOn: TODAY },
    });
  });

  it("changing the family while enabled immediately picks from the new family, preserving crop settings", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const settings: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: true, family: "blue", presetId: "blueberry", pickedOn: TODAY },
    };
    const { onWallpaperChange } = renderPicker(settings);
    fireEvent.change(screen.getByRole("combobox", { name: "Rotating wallpaper color family" }), {
      target: { value: "red" },
    });
    const lobster = presetOf("red", 0);
    expect(onWallpaperChange).toHaveBeenCalledWith({
      version: 1,
      global: {
        url: lobster.url,
        darkUrl: lobster.darkUrl,
        dim: 0.6,
        fit: "cover",
        zoom: 2,
        focusX: 25,
        focusY: 75,
      },
      rotation: { enabled: true, family: "red", presetId: lobster.id, pickedOn: TODAY },
    });
  });

  it("changing the family while off stores the family preference without touching the wallpaper", () => {
    const settings: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: false, family: "blue" },
    };
    const { onWallpaperChange } = renderPicker(settings);
    fireEvent.change(screen.getByRole("combobox", { name: "Rotating wallpaper color family" }), {
      target: { value: "green" },
    });
    expect(onWallpaperChange).toHaveBeenCalledWith({
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: false, family: "green" },
    });
  });

  it("toggling off keeps the active wallpaper and the family/pick memory, only flipping enabled", () => {
    const tide = presetOf("blue", 1);
    const settings: WallpaperSettings = {
      version: 1,
      global: { url: tide.url, darkUrl: tide.darkUrl, dim: 0.4, fit: "contain" },
      rotation: { enabled: true, family: "blue", presetId: tide.id, pickedOn: TODAY },
    };
    const { onWallpaperChange } = renderPicker(settings);
    fireEvent.click(screen.getByRole("button", { name: "Rotating wallpaper enabled" }));
    expect(onWallpaperChange).toHaveBeenCalledWith({
      version: 1,
      global: settings.global,
      rotation: { enabled: false, family: "blue", presetId: tide.id, pickedOn: TODAY },
    });
  });

  it("keeps the rotation field through dim/fit/preset edits and disables rotation on Remove wallpaper", () => {
    const rotation = {
      enabled: true,
      family: "red" as const,
      presetId: "lobster",
      pickedOn: TODAY,
    };
    const withRotation: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation,
    };
    const dimView = renderPicker(withRotation);
    fireEvent.change(screen.getByRole("slider", { name: "Wallpaper dim" }), {
      target: { value: "0.5" },
    });
    expect(dimView.onWallpaperChange).toHaveBeenLastCalledWith({
      version: 1,
      global: { ...CUSTOM_LAYER, dim: 0.5 },
      rotation,
    });
    cleanup();

    const removeView = renderPicker(withRotation);
    fireEvent.click(screen.getByRole("button", { name: "Remove wallpaper" }));
    expect(removeView.onWallpaperChange).toHaveBeenCalledWith({
      version: 1,
      global: null,
      rotation: { ...rotation, enabled: false },
    });
  });

  it("exposes keyboard-focusable native controls with accessible names", () => {
    const tide = presetOf("blue", 1);
    renderPicker({
      version: 1,
      global: { url: tide.url, darkUrl: tide.darkUrl, dim: 0.25 },
      rotation: { enabled: true, family: "blue", presetId: tide.id, pickedOn: TODAY },
    });
    for (const control of [
      screen.getByRole("button", { name: "Rotating wallpaper enabled" }),
      screen.getByRole("combobox", { name: "Rotating wallpaper color family" }),
      screen.getByRole("button", { name: "Re-roll rotating wallpaper" }),
    ]) {
      expect(control.tagName).toMatch(/^(BUTTON|SELECT)$/);
      expect(control.getAttribute("aria-hidden")).not.toBe("true");
      expect((control as HTMLElement).tabIndex).toBeGreaterThanOrEqual(0);
      (control as HTMLElement).focus();
      expect(document.activeElement).toBe(control);
    }
    // The current pick label resolves through the preset table.
    expect(screen.getByText("Current pick: Tide")).toBeTruthy();
    expect(wallpaperPresetById(tide.id)?.label).toBe("Tide");
  });
});
