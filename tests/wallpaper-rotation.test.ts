// The rotating-wallpaper feature's pure model: color families over the
// curated royalty-free photo catalog, a deterministic random pick with an
// injected RNG, plugin-version pickup (a new photo when Focus Board updates),
// legacy gradient migration, and the setting-preserving document transforms.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_WALLPAPER_COLOR_FAMILY,
  WALLPAPER_COLOR_FAMILIES,
  isWallpaperColorFamily,
  type WallpaperColorFamily,
} from "../components/wallpaper-presets";
import {
  WALLPAPER_PHOTOS,
  wallpaperPhotoById,
  wallpaperPhotosInFamily,
} from "../components/wallpaper-photos";
import type { WallpaperLayer, WallpaperSettings } from "../components/preferences";
import {
  activeRotationPhoto,
  applyRotationPick,
  disableWallpaperRotation,
  enableWallpaperRotation,
  pickWallpaperFromFamily,
  rerollWallpaperRotation,
  resolveWallpaperRotationOnLoad,
  rotationPhotoLayer,
  setWallpaperRotationFamily,
  type RotationEnv,
} from "../lib/wallpaper-rotation";

const VERSION = "1.8.15-dev";
const envOf = (rngValue: number, version = VERSION): RotationEnv => ({
  rng: () => rngValue,
  version,
});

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

function photoOf(family: WallpaperColorFamily, index: number) {
  const photo = wallpaperPhotosInFamily(family)[index];
  if (photo === undefined) throw new Error(`missing ${family} photo[${index}]`);
  return photo;
}

describe("rotation photo color families", () => {
  it("documents blue, red, green, brown, grey, and orange families with photos each", () => {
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
      const members = wallpaperPhotosInFamily(family.id);
      expect(members.length).toBeGreaterThanOrEqual(3);
      for (const photo of members) expect(photo.family).toBe(family.id);
    }
  });

  it("validates family tokens and looks photos up by id", () => {
    expect(isWallpaperColorFamily("blue")).toBe(true);
    expect(isWallpaperColorFamily("grey")).toBe(true);
    expect(isWallpaperColorFamily("purple")).toBe(false);
    expect(isWallpaperColorFamily(null)).toBe(false);
    expect(isWallpaperColorFamily(3)).toBe(false);
    const photo = photoOf("blue", 0);
    expect(wallpaperPhotoById(photo.id)?.title).toBe(photo.title);
    expect(wallpaperPhotoById("nope")).toBeNull();
  });
});

describe("deterministic random pick from a family (injected RNG)", () => {
  it("picks only catalog photos in the chosen family, indexed by the rng result", () => {
    const blue = wallpaperPhotosInFamily("blue");
    expect(pickWallpaperFromFamily("blue", () => 0).id).toBe(blue[0].id);
    expect(pickWallpaperFromFamily("blue", () => 0.999).id).toBe(blue[blue.length - 1].id);

    for (const family of WALLPAPER_COLOR_FAMILIES) {
      for (const r of [0, 0.1, 0.49, 0.5, 0.9, 0.9999]) {
        const picked = pickWallpaperFromFamily(family.id, () => r);
        expect(picked.family).toBe(family.id);
        expect(WALLPAPER_PHOTOS).toContain(picked);
        expect(picked.url).toMatch(/^data:image\//);
      }
    }
  });

  it("prefers a different photo than the excluded one while the family has another choice", () => {
    const blue = wallpaperPhotosInFamily("blue");
    expect(blue.length).toBeGreaterThanOrEqual(3);
    expect(pickWallpaperFromFamily("blue", () => 0, blue[0].id).id).toBe(blue[1].id);
    expect(pickWallpaperFromFamily("blue", () => 0.999, blue[0].id).id).toBe(
      blue[blue.length - 1].id,
    );
    expect(pickWallpaperFromFamily("blue", () => 0, "unknown-id").id).toBe(blue[0].id);
  });

  it("clamps an rng result of 1 to the last family member instead of falling off the list", () => {
    const blue = wallpaperPhotosInFamily("blue");
    expect(pickWallpaperFromFamily("blue", () => 1).id).toBe(blue[blue.length - 1].id);
  });
});

describe("plugin-update rotation cadence (injected version)", () => {
  it("leaves settings untouched when rotation is absent or off", () => {
    const legacy: WallpaperSettings = { version: 1, global: CUSTOM_LAYER };
    const env = envOf(0);
    const noRotation = resolveWallpaperRotationOnLoad(legacy, env);
    expect(noRotation.changed).toBe(false);
    expect(noRotation.photo).toBeNull();
    expect(noRotation.settings).toBe(legacy);

    const off: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: false, family: "blue", presetId: "tide", pickedOn: "2026-12-30" },
    };
    const disabled = resolveWallpaperRotationOnLoad(off, env);
    expect(disabled.changed).toBe(false);
    expect(disabled.settings).toBe(off);
  });

  it("re-picks a different photo when the plugin version changes, preserving dim/fit/zoom/focus and dropping darkUrl", () => {
    const previous = photoOf("blue", 0);
    const settings: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: true, family: "blue", photoId: previous.id, pickedVersion: "1.8.14" },
    };
    const resolved = resolveWallpaperRotationOnLoad(settings, envOf(0, VERSION));
    const next = photoOf("blue", 1);
    expect(resolved.changed).toBe(true);
    expect(resolved.photo?.id).toBe(next.id);
    expect(resolved.settings.rotation).toEqual({
      enabled: true,
      family: "blue",
      photoId: next.id,
      pickedVersion: VERSION,
    });
    expect(resolved.settings.global).toEqual({
      url: next.url,
      dim: 0.6,
      fit: "cover",
      zoom: 2,
      focusX: 25,
      focusY: 75,
    });
    expect(resolved.settings.global?.darkUrl).toBeUndefined();
  });

  it("does not re-pick while the stored pickedVersion matches (rng never called), even on a later calendar day", () => {
    const current = photoOf("blue", 1);
    const settings: WallpaperSettings = {
      version: 1,
      global: { url: current.url, dim: 0.6 },
      rotation: { enabled: true, family: "blue", photoId: current.id, pickedVersion: VERSION },
    };
    const resolved = resolveWallpaperRotationOnLoad(settings, {
      rng: () => {
        throw new Error("rng should not be called on the same version");
      },
      version: VERSION,
    });
    expect(resolved.changed).toBe(false);
    expect(resolved.settings).toBe(settings);
    expect(resolved.photo).toBeNull();
  });

  it("re-picks an unknown or retired photo id immediately, even on the same version", () => {
    const settings: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: {
        enabled: true,
        family: "green",
        photoId: "retired-photo-id",
        pickedVersion: VERSION,
      },
    };
    const resolved = resolveWallpaperRotationOnLoad(settings, envOf(0, VERSION));
    const next = photoOf("green", 0);
    expect(resolved.changed).toBe(true);
    expect(resolved.photo?.id).toBe(next.id);
    expect(resolved.settings.rotation).toEqual({
      enabled: true,
      family: "green",
      photoId: next.id,
      pickedVersion: VERSION,
    });
  });

  it("migrates a legacy gradient rotation pick to a photo from the same family on the same day/version", () => {
    const gradient = {
      url: "data:image/svg+xml;utf8,gradient",
      darkUrl: "data:image/svg+xml;utf8,gradient-dark",
      dim: 0.55,
      fit: "contain" as const,
      zoom: 1.5,
      focusX: 30,
      focusY: 60,
    };
    const settings: WallpaperSettings = {
      version: 1,
      global: gradient,
      rotation: { enabled: true, family: "red", presetId: "lobster", pickedOn: "2026-12-30" },
    };
    const resolved = resolveWallpaperRotationOnLoad(settings, envOf(0.5, VERSION));
    const next = photoOf("red", 1);
    expect(resolved.changed).toBe(true);
    expect(resolved.photo?.id).toBe(next.id);
    expect(resolved.settings.rotation).toEqual({
      enabled: true,
      family: "red",
      photoId: next.id,
      pickedVersion: VERSION,
    });
    expect(resolved.settings.rotation?.presetId).toBeUndefined();
    expect(resolved.settings.rotation?.pickedOn).toBeUndefined();
    expect(resolved.settings.global).toEqual({
      url: next.url,
      dim: 0.55,
      fit: "contain",
      zoom: 1.5,
      focusX: 30,
      focusY: 60,
    });
    expect(resolved.settings.global?.darkUrl).toBeUndefined();
  });

  it("uses the photo's own dim and no dark url when no layer was active", () => {
    const settings: WallpaperSettings = {
      version: 1,
      global: null,
      rotation: { enabled: true, family: "green" },
    };
    const resolved = resolveWallpaperRotationOnLoad(settings, envOf(0, VERSION));
    const photo = photoOf("green", 0);
    expect(resolved.photo?.id).toBe(photo.id);
    expect(resolved.settings.global).toEqual({
      url: photo.url,
      dim: photo.dim,
    });
  });
});

describe("rotation document transforms", () => {
  const env = envOf(0);

  it("rotationPhotoLayer swaps the image and keeps only the crop settings that existed, never darkUrl", () => {
    const photo = photoOf("red", 0);
    expect(rotationPhotoLayer(null, photo)).toEqual({
      url: photo.url,
      dim: photo.dim,
    });
    expect(rotationPhotoLayer(CUSTOM_LAYER, photo)).toEqual({
      url: photo.url,
      dim: 0.6,
      fit: "cover",
      zoom: 2,
      focusX: 25,
      focusY: 75,
    });
    expect(rotationPhotoLayer({ url: "https://a/w.png", dim: 0.4 }, photo)).toEqual({
      url: photo.url,
      dim: 0.4,
    });
  });

  it("applyRotationPick enables rotation and stamps the plugin version", () => {
    const settings: WallpaperSettings = { version: 1, global: CUSTOM_LAYER };
    const applied = applyRotationPick(settings, "brown", env);
    const photo = photoOf("brown", 0);
    expect(applied.photo.id).toBe(photo.id);
    expect(applied.settings).toEqual({
      version: 1,
      global: {
        url: photo.url,
        dim: 0.6,
        fit: "cover",
        zoom: 2,
        focusX: 25,
        focusY: 75,
      },
      rotation: {
        enabled: true,
        family: "brown",
        photoId: photo.id,
        pickedVersion: VERSION,
      },
    });
  });

  it("enableWallpaperRotation always makes a first random photo pick from the chosen family", () => {
    const settings: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: {
        enabled: false,
        family: "grey",
        photoId: photoOf("grey", 1).id,
        pickedVersion: VERSION,
      },
    };
    const enabled = enableWallpaperRotation(settings, "green", envOf(0.5));
    const photo = photoOf("green", 1);
    expect(enabled.photo.id).toBe(photo.id);
    expect(enabled.settings.rotation).toEqual({
      enabled: true,
      family: "green",
      photoId: photo.id,
      pickedVersion: VERSION,
    });
    expect((enabled.settings.global as WallpaperLayer).dim).toBe(0.6);
    expect((enabled.settings.global as WallpaperLayer).fit).toBe("cover");
  });

  it("disableWallpaperRotation keeps the active layer and the chosen family intact", () => {
    const photo = photoOf("blue", 1);
    const settings: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: true, family: "blue", photoId: photo.id, pickedVersion: VERSION },
    };
    expect(disableWallpaperRotation(settings)).toEqual({
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: false, family: "blue", photoId: photo.id, pickedVersion: VERSION },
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
      version: VERSION,
    });
    expect(changedOff.photo).toBeNull();
    expect(changedOff.settings.global).toBe(CUSTOM_LAYER);
    expect(changedOff.settings.rotation).toEqual({ enabled: false, family: "red" });

    const on: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: {
        enabled: true,
        family: "blue",
        photoId: photoOf("blue", 1).id,
        pickedVersion: VERSION,
      },
    };
    const changedOn = setWallpaperRotationFamily(on, "red", env);
    const photo = photoOf("red", 0);
    expect(changedOn.photo?.id).toBe(photo.id);
    expect(changedOn.settings.rotation).toEqual({
      enabled: true,
      family: "red",
      photoId: photo.id,
      pickedVersion: VERSION,
    });
    expect((changedOn.settings.global as WallpaperLayer).dim).toBe(0.6);
  });

  it("rerollWallpaperRotation picks a fresh different photo from the current family and refuses while off", () => {
    const current = photoOf("blue", 0);
    const on: WallpaperSettings = {
      version: 1,
      global: CUSTOM_LAYER,
      rotation: { enabled: true, family: "blue", photoId: current.id, pickedVersion: VERSION },
    };
    const rerolled = rerollWallpaperRotation(on, envOf(0.999));
    const last = photoOf("blue", wallpaperPhotosInFamily("blue").length - 1);
    expect(rerolled.photo?.id).toBe(last.id);
    expect(rerolled.photo?.id).not.toBe(current.id);
    expect(rerolled.settings.rotation).toEqual({
      enabled: true,
      family: "blue",
      photoId: last.id,
      pickedVersion: VERSION,
    });
    expect((rerolled.settings.global as WallpaperLayer).fit).toBe("cover");
    expect((rerolled.settings.global as WallpaperLayer).zoom).toBe(2);
    expect(() => rerollWallpaperRotation({ version: 1, global: null }, env)).toThrow();
  });
});

describe("activeRotationPhoto (credit tied to the actually painted image)", () => {
  const photo = photoOf("orange", 0);

  it("returns the catalog photo only when it is the active wallpaper layer", () => {
    expect(
      activeRotationPhoto({
        version: 1,
        global: { url: photo.url, dim: 0.35 },
        rotation: {
          enabled: true,
          family: "orange",
          photoId: photo.id,
          pickedVersion: VERSION,
        },
      }),
    ).toBe(photo);
    // Disabling rotation keeps the photo painted, so the credit stays.
    expect(
      activeRotationPhoto({
        version: 1,
        global: { url: photo.url, dim: 0.35 },
        rotation: {
          enabled: false,
          family: "orange",
          photoId: photo.id,
          pickedVersion: VERSION,
        },
      }),
    ).toBe(photo);
  });

  it("returns null for custom wallpapers, removed wallpapers, or a mismatched rotation id", () => {
    expect(
      activeRotationPhoto({
        version: 1,
        global: { url: "https://example.com/custom.png", dim: 0.4 },
        rotation: {
          enabled: true,
          family: "orange",
          photoId: photo.id,
          pickedVersion: VERSION,
        },
      }),
    ).toBeNull();
    expect(
      activeRotationPhoto({
        version: 1,
        global: null,
        rotation: {
          enabled: true,
          family: "orange",
          photoId: photo.id,
          pickedVersion: VERSION,
        },
      }),
    ).toBeNull();
    expect(
      activeRotationPhoto({
        version: 1,
        global: { url: photo.url, dim: 0.35 },
        rotation: {
          enabled: true,
          family: "orange",
          photoId: "unknown",
          pickedVersion: VERSION,
        },
      }),
    ).toBeNull();
    expect(activeRotationPhoto({ version: 1, global: { url: photo.url, dim: 0.35 } })).toBeNull();
  });
});
