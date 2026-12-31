// The rotating-wallpaper feature's pure model: color families over the
// bundled presets, a deterministic random pick with an injected RNG, a
// deterministic daily clock, and the setting-preserving document transforms.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_WALLPAPER_COLOR_FAMILY,
  WALLPAPER_COLOR_FAMILIES,
  WALLPAPER_PRESETS,
  isWallpaperColorFamily,
  wallpaperPresetById,
  wallpaperPresetsInFamily,
  type WallpaperColorFamily,
} from "../components/wallpaper-presets";
import type { WallpaperLayer, WallpaperSettings } from "../components/preferences";
import {
  applyRotationPick,
  disableWallpaperRotation,
  enableWallpaperRotation,
  localDayKey,
  pickWallpaperFromFamily,
  rerollWallpaperRotation,
  resolveWallpaperRotationOnLoad,
  rotationPresetLayer,
  setWallpaperRotationFamily,
} from "../lib/wallpaper-rotation";

const rngOf = (value: number) => () => value;

const CUSTOM_LAYER: WallpaperLayer = {
  url: "https://example.com/custom.png",
  darkUrl: "https://example.com/custom-dark.png",
  dim: 0.6,
  fit: "cover",
  zoom: 2,
  focusX: 25,
  focusY: 75,
  canvas: "#112233",
};

describe("bundled preset color families", () => {
  it("documents blue, red, green, brown, grey, and orange families with both presets each", () => {
    expect(WALLPAPER_COLOR_FAMILIES.map((family) => family.id)).toEqual([
      "blue",
      "red",
      "green",
      "brown",
      "grey",
      "orange",
    ]);
    expect(WALLPAPER_COLOR_FAMILIES.map((family) => family.label)).toEqual([
      "Blue",
      "Red",
      "Green",
      "Brown",
      "Grey",
      "Orange",
    ]);
    expect(DEFAULT_WALLPAPER_COLOR_FAMILY).toBe("blue");
    for (const family of WALLPAPER_COLOR_FAMILIES) {
      const members = wallpaperPresetsInFamily(family.id);
      expect(members.length).toBeGreaterThanOrEqual(2);
      for (const preset of members) expect(preset.family).toBe(family.id);
    }
  });

  it("assigns every preset to exactly one family from its actual colors", () => {
    const expected: Record<string, WallpaperColorFamily> = {
      acadia: "grey",
      blueberry: "blue",
      lobster: "red",
      pine: "green",
      fog: "grey",
      tide: "blue",
      dawn: "orange",
      foliage: "orange",
      cranberry: "red",
      moss: "green",
      cedar: "brown",
      bog: "brown",
    };
    expect(WALLPAPER_PRESETS.map((preset) => preset.id)).toEqual(Object.keys(expected));
    for (const preset of WALLPAPER_PRESETS) {
      expect(preset.family).toBe(expected[preset.id]);
      expect(wallpaperPresetsInFamily(preset.family)).toContain(preset);
    }
  });

  it("validates family tokens and looks presets up by id", () => {
    expect(isWallpaperColorFamily("blue")).toBe(true);
    expect(isWallpaperColorFamily("grey")).toBe(true);
    expect(isWallpaperColorFamily("purple")).toBe(false);
    expect(isWallpaperColorFamily(null)).toBe(false);
    expect(isWallpaperColorFamily(3)).toBe(false);
    expect(wallpaperPresetById("tide")?.label).toBe("Tide");
    expect(wallpaperPresetById("nope")).toBeNull();
  });
});

describe("deterministic random pick from a family (injected RNG)", () => {
  it("picks only presets in the chosen family, indexed by the rng result", () => {
    const blue = wallpaperPresetsInFamily("blue");
    expect(blue.map((preset) => preset.id)).toEqual(["blueberry", "tide"]);
    expect(pickWallpaperFromFamily("blue", rngOf(0)).id).toBe("blueberry");
    expect(pickWallpaperFromFamily("blue", rngOf(0.499)).id).toBe("blueberry");
    expect(pickWallpaperFromFamily("blue", rngOf(0.5)).id).toBe("tide");
    expect(pickWallpaperFromFamily("blue", rngOf(0.999)).id).toBe("tide");

    const red = wallpaperPresetsInFamily("red");
    expect(red.map((preset) => preset.id)).toEqual(["lobster", "cranberry"]);
    expect(pickWallpaperFromFamily("red", rngOf(0)).id).toBe("lobster");
    expect(pickWallpaperFromFamily("red", rngOf(0.5)).id).toBe("cranberry");

    for (const family of WALLPAPER_COLOR_FAMILIES) {
      for (const r of [0, 0.1, 0.49, 0.5, 0.9, 0.9999]) {
        expect(pickWallpaperFromFamily(family.id, rngOf(r)).family).toBe(family.id);
      }
    }
  });

  it("clamps an rng result of 1 to the last family member instead of falling off the list", () => {
    expect(pickWallpaperFromFamily("blue", rngOf(1)).id).toBe("tide");
  });
});

describe("daily rotation cadence (injected clock)", () => {
  it("formats the local calendar day deterministically", () => {
    expect(localDayKey(new Date(2026, 11, 30, 23, 59, 59))).toBe("2026-12-30");
    expect(localDayKey(new Date(2026, 0, 5, 0, 0, 0))).toBe("2026-01-05");
    expect(localDayKey(new Date(2026, 11, 30, 0, 0, 0).getTime())).toBe("2026-12-30");
  });

  it("leaves settings untouched when rotation is absent or off", () => {
    const legacy: WallpaperSettings = { version: 1, global: CUSTOM_LAYER };
    const env = { rng: rngOf(0), now: new Date(2026, 11, 30, 12) };
    const noRotation = resolveWallpaperRotationOnLoad(legacy, env);
    expect(noRotation.changed).toBe(false);
    expect(noRotation.preset).toBeNull();
    expect(noRotation.settings).toBe(legacy);

    const off: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: false, family: "blue" },
    };
    const disabled = resolveWallpaperRotationOnLoad(off, env);
    expect(disabled.changed).toBe(false);
    expect(disabled.settings).toBe(off);
  });

  it("picks once per local day, preserving dim, fit, zoom, and focus from the active layer", () => {
    const settings: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: true, family: "blue", presetId: "tide", pickedOn: "2026-12-29" },
    };
    const resolved = resolveWallpaperRotationOnLoad(settings, {
      rng: rngOf(0),
      now: new Date(2026, 11, 30, 8),
    });
    expect(resolved.changed).toBe(true);
    expect(resolved.preset?.id).toBe("blueberry");
    expect(resolved.settings.rotation).toEqual({
      enabled: true,
      family: "blue",
      presetId: "blueberry",
      pickedOn: "2026-12-30",
    });
    expect(resolved.settings.global).toEqual({
      url: resolved.preset?.url,
      darkUrl: resolved.preset?.darkUrl,
      dim: 0.6,
      fit: "cover",
      zoom: 2,
      focusX: 25,
      focusY: 75,
    });
  });

  it("does not re-pick on a second load on the same local day (rng never called)", () => {
    const settings: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: true, family: "blue", presetId: "tide", pickedOn: "2026-12-30" },
    };
    const resolved = resolveWallpaperRotationOnLoad(settings, {
      rng: () => {
        throw new Error("rng should not be called on the same day");
      },
      now: new Date(2026, 11, 30, 23, 59),
    });
    expect(resolved.changed).toBe(false);
    expect(resolved.settings).toBe(settings);
    expect(resolved.preset).toBeNull();
  });

  it("uses the preset's own dim and dark variant when no layer was active", () => {
    const settings: WallpaperSettings = {
      version: 1,
      global: null,
      rotation: { enabled: true, family: "green" },
    };
    const resolved = resolveWallpaperRotationOnLoad(settings, {
      rng: rngOf(0),
      now: new Date(2026, 11, 30, 8),
    });
    const preset = wallpaperPresetsInFamily("green")[0];
    expect(resolved.preset?.id).toBe(preset.id);
    expect(resolved.settings.global).toEqual({
      url: preset.url,
      darkUrl: preset.darkUrl,
      dim: preset.dim,
    });
  });
});

describe("rotation document transforms", () => {
  const env = { rng: rngOf(0), now: new Date(2026, 11, 30, 12) };

  it("rotationPresetLayer swaps the image and keeps only the crop settings that existed", () => {
    const preset = wallpaperPresetsInFamily("red")[0];
    expect(rotationPresetLayer(null, preset)).toEqual({
      url: preset.url,
      darkUrl: preset.darkUrl,
      dim: preset.dim,
    });
    expect(rotationPresetLayer(CUSTOM_LAYER, preset)).toEqual({
      url: preset.url,
      darkUrl: preset.darkUrl,
      dim: 0.6,
      fit: "cover",
      zoom: 2,
      focusX: 25,
      focusY: 75,
    });
    expect(rotationPresetLayer({ url: "https://a/w.png", dim: 0.4 }, preset)).toEqual({
      url: preset.url,
      darkUrl: preset.darkUrl,
      dim: 0.4,
    });
  });

  it("applyRotationPick enables rotation and stamps today's pick", () => {
    const settings: WallpaperSettings = { version: 1, global: CUSTOM_LAYER };
    const applied = applyRotationPick(settings, "brown", env);
    const preset = wallpaperPresetsInFamily("brown")[0];
    expect(applied.preset.id).toBe(preset.id);
    expect(applied.settings).toEqual({
      version: 1,
      global: {
        url: preset.url,
        darkUrl: preset.darkUrl,
        dim: 0.6,
        fit: "cover",
        zoom: 2,
        focusX: 25,
        focusY: 75,
      },
      rotation: {
        enabled: true,
        family: "brown",
        presetId: preset.id,
        pickedOn: "2026-12-30",
      },
    });
  });

  it("enableWallpaperRotation always makes a first random pick from the chosen family", () => {
    const settings: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: false, family: "grey", presetId: "fog", pickedOn: "2026-12-30" },
    };
    const enabled = enableWallpaperRotation(settings, "green", {
      rng: rngOf(0.5),
      now: new Date(2026, 11, 30, 12),
    });
    const preset = wallpaperPresetsInFamily("green")[1];
    expect(enabled.preset.id).toBe(preset.id);
    expect(enabled.settings.rotation).toEqual({
      enabled: true,
      family: "green",
      presetId: preset.id,
      pickedOn: "2026-12-30",
    });
    expect((enabled.settings.global as WallpaperLayer).dim).toBe(0.6);
    expect((enabled.settings.global as WallpaperLayer).fit).toBe("cover");
  });

  it("disableWallpaperRotation keeps the active layer and the chosen family intact", () => {
    const settings: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: true, family: "blue", presetId: "tide", pickedOn: "2026-12-30" },
    };
    expect(disableWallpaperRotation(settings)).toEqual({
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: false, family: "blue", presetId: "tide", pickedOn: "2026-12-30" },
    });
    const legacy: WallpaperSettings = { version: 1, global: CUSTOM_LAYER };
    expect(disableWallpaperRotation(legacy)).toBe(legacy);
  });

  it("setWallpaperRotationFamily updates the family only while off, and re-picks while on", () => {
    const off: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: false, family: "blue" },
    };
    const changedOff = setWallpaperRotationFamily(off, "red", {
      rng: () => {
        throw new Error("rng should not be called while rotation is off");
      },
      now: new Date(2026, 11, 30, 12),
    });
    expect(changedOff.preset).toBeNull();
    expect(changedOff.settings.global).toBe(CUSTOM_LAYER);
    expect(changedOff.settings.rotation).toEqual({ enabled: false, family: "red" });

    const on: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: true, family: "blue", presetId: "tide", pickedOn: "2026-12-30" },
    };
    const changedOn = setWallpaperRotationFamily(on, "red", env);
    expect(changedOn.preset?.id).toBe("lobster");
    expect(changedOn.settings.rotation).toEqual({
      enabled: true,
      family: "red",
      presetId: "lobster",
      pickedOn: "2026-12-30",
    });
    expect((changedOn.settings.global as WallpaperLayer).dim).toBe(0.6);
  });

  it("rerollWallpaperRotation picks a fresh wallpaper from the current family and refuses while off", () => {
    const on: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: true, family: "blue", presetId: "blueberry", pickedOn: "2026-12-30" },
    };
    const rerolled = rerollWallpaperRotation(on, { rng: rngOf(0.9), now: new Date(2026, 11, 30, 15) });
    expect(rerolled.preset?.id).toBe("tide");
    expect(rerolled.settings.rotation).toEqual({
      enabled: true,
      family: "blue",
      presetId: "tide",
      pickedOn: "2026-12-30",
    });
    expect((rerolled.settings.global as WallpaperLayer).fit).toBe("cover");
    expect((rerolled.settings.global as WallpaperLayer).zoom).toBe(2);
    expect(() => rerollWallpaperRotation({ version: 1, global: null }, env)).toThrow();
  });
});
