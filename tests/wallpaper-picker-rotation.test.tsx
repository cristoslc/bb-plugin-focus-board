// @vitest-environment jsdom
// The Appearance tab's rotating-wallpaper controls: toggle, color-family
// select, current-pick attribution link, and re-roll button, with
// deterministic RNG injection and the existing crop/dim edits preserving
// rotation. Rotation picks bundled royalty-free photos, never gradients.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WallpaperPicker } from "../components/wallpaper-picker";
import { APP_VERSION } from "../lib/whats-new";
import {
  WALLPAPER_PRESETS,
  type WallpaperColorFamily,
} from "../components/wallpaper-presets";
import { wallpaperPhotosInFamily } from "../components/wallpaper-photos";
import type { WallpaperLayer, WallpaperSettings } from "../components/preferences";

const VERSION = APP_VERSION;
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

function photoOf(family: WallpaperColorFamily, index: number) {
  const photo = wallpaperPhotosInFamily(family)[index];
  if (photo === undefined) throw new Error(`missing ${family} photo[${index}]`);
  return photo;
}

afterEach(() => {
  cleanup();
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
    expect(document.body.textContent).toContain("royalty-free photo");
    expect(document.body.textContent).toContain("when Focus Board updates");
    expect(document.body.textContent).not.toContain("once a day");
    expect(document.body.textContent).not.toContain("bundled wallpaper");
  });

  it("shows the active manual gradient preset as the current pick before rotation is enabled", () => {
    const preset = WALLPAPER_PRESETS.find((candidate) => candidate.label === "Pine");
    if (preset === undefined) throw new Error("missing Pine gradient preset");
    renderPicker({ version: 1, global: { url: preset.url, darkUrl: preset.darkUrl, dim: 0.25 } });
    expect(screen.getByText("Current pick: Pine")).toBeTruthy();
    expect(photoOf("blue", 0).url).not.toContain("image/svg+xml");
  });

  it("toggling on enables rotation, applies a deterministic first photo pick, and preserves dim/fit/zoom/focus", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { onWallpaperChange } = renderPicker({ version: 1, global: CUSTOM_LAYER });
    fireEvent.click(screen.getByRole("button", { name: "Rotating wallpaper enabled" }));
    const expected = photoOf("blue", 0);
    expect(onWallpaperChange).toHaveBeenCalledWith({
      version: 1,
      global: {
        url: expected.url,
        dim: 0.6,
        fit: "cover",
        zoom: 2,
        focusX: 25,
        focusY: 75,
      },
      rotation: {
        enabled: true,
        family: "blue",
        photoId: expected.id,
        pickedVersion: VERSION,
      },
    });
  });

  it("toggling on with no active wallpaper uses the picked photo's own dim and no dark variant", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const { onWallpaperChange } = renderPicker({ version: 1, global: null });
    fireEvent.click(screen.getByRole("button", { name: "Rotating wallpaper enabled" }));
    const expected = photoOf("blue", 0);
    expect(onWallpaperChange).toHaveBeenCalledWith({
      version: 1,
      global: { url: expected.url, dim: expected.dim },
      rotation: {
        enabled: true,
        family: "blue",
        photoId: expected.id,
        pickedVersion: VERSION,
      },
    });
  });

  it("an enabled picker shows its current pick with attribution and source link, enables re-roll, and re-rolls to a different photo", () => {
    const first = photoOf("blue", 0);
    const last = photoOf("blue", 2);
    vi.spyOn(Math, "random").mockReturnValue(0.999);
    const settings: WallpaperSettings = {
      version: 1,
      global: { url: first.url, dim: 0.6, fit: "cover", zoom: 2 },
      rotation: { enabled: true, family: "blue", photoId: first.id, pickedVersion: VERSION },
    };
    const { onWallpaperChange } = renderPicker(settings);
    expect(screen.getByRole("button", { name: "Rotating wallpaper enabled" }).getAttribute("aria-pressed")).toBe("true");
    const current = document.querySelector("[data-wallpaper-rotation-current]");
    expect(current?.textContent).toContain(`Current pick: ${first.title} by ${first.creator} (${first.license})`);
    const source = screen.getByRole("link", { name: "Rotating wallpaper photo source" });
    expect(source.getAttribute("href")).toBe(first.sourceUrl);
    expect(source.getAttribute("target")).toBe("_blank");
    expect(source.getAttribute("rel")).toBe("noopener noreferrer");
    const reroll = screen.getByRole("button", { name: "Re-roll rotating wallpaper" });
    expect((reroll as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(reroll);
    const next = onWallpaperChange.mock.calls[0]?.[0] as WallpaperSettings;
    expect(next.rotation).toEqual({
      enabled: true,
      family: "blue",
      photoId: last.id,
      pickedVersion: VERSION,
    });
    expect(next.global).toEqual({
      url: last.url,
      dim: 0.6,
      fit: "cover",
      zoom: 2,
    });
  });

  it("changing the family while enabled immediately picks from the new family, preserving crop settings", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);
    const settings: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: {
        enabled: true,
        family: "blue",
        photoId: photoOf("blue", 0).id,
        pickedVersion: VERSION,
      },
    };
    const { onWallpaperChange } = renderPicker(settings);
    fireEvent.change(screen.getByRole("combobox", { name: "Rotating wallpaper color family" }), {
      target: { value: "red" },
    });
    const first = photoOf("red", 0);
    expect(onWallpaperChange).toHaveBeenCalledWith({
      version: 1,
      global: {
        url: first.url,
        dim: 0.6,
        fit: "cover",
        zoom: 2,
        focusX: 25,
        focusY: 75,
      },
      rotation: {
        enabled: true,
        family: "red",
        photoId: first.id,
        pickedVersion: VERSION,
      },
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

  it("toggling off keeps the active photo and the family/pick memory, only flipping enabled", () => {
    const photo = photoOf("blue", 2);
    const settings: WallpaperSettings = {
      version: 1,
      global: { url: photo.url, dim: 0.4, fit: "contain" },
      rotation: { enabled: true, family: "blue", photoId: photo.id, pickedVersion: VERSION },
    };
    const { onWallpaperChange } = renderPicker(settings);
    fireEvent.click(screen.getByRole("button", { name: "Rotating wallpaper enabled" }));
    expect(onWallpaperChange).toHaveBeenCalledWith({
      version: 1,
      global: settings.global,
      rotation: { enabled: false, family: "blue", photoId: photo.id, pickedVersion: VERSION },
    });
  });

  it("keeps the rotation field through dim/fit/preset edits and disables rotation on Remove wallpaper", () => {
    const rotation = {
      enabled: true,
      family: "red" as const,
      photoId: photoOf("red", 0).id,
      pickedVersion: VERSION,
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
    const photo = photoOf("blue", 2);
    renderPicker({
      version: 1,
      global: { url: photo.url, dim: photo.dim },
      rotation: { enabled: true, family: "blue", photoId: photo.id, pickedVersion: VERSION },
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
    const current = document.querySelector("[data-wallpaper-rotation-current]");
    expect(current?.textContent).toContain(`Current pick: ${photo.title}`);
  });
});
