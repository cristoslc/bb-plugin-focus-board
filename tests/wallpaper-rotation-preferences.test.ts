// Stored wallpaper-document tolerance for the optional rotation field: legacy
// version-1 documents round-trip byte-identically, rotation defaults OFF,
// photoId and legacy presetId parse deterministically, and a corrupt rotation
// degrades by dropping only that field.
import { describe, expect, it } from "vitest";
import {
  parseWallpaperStored,
  wallpaperStoredValue,
  type WallpaperSettings,
} from "../components/preferences";

describe("wallpaper settings version-1 rotation tolerance", () => {
  it("defaults rotation to off: a legacy document has no rotation field and round-trips byte-identically", () => {
    const raw = '{"version":1,"global":{"url":"https://example.com/w.png","dim":0.4,"fit":"cover","zoom":2,"focusX":25,"focusY":75}}';
    const parsed = parseWallpaperStored(raw);
    expect(parsed).toEqual({
      version: 1,
      global: {
        url: "https://example.com/w.png",
        dim: 0.4,
        fit: "cover",
        zoom: 2,
        focusX: 25,
        focusY: 75,
      },
    });
    expect(parsed.rotation).toBeUndefined();
    expect(wallpaperStoredValue(parsed)).toBe(raw);
  });

  it("round-trips an enabled photo rotation next to the global layer", () => {
    const settings: WallpaperSettings = {
      version: 1,
      global: { url: "https://example.com/w.png", dim: 0.4 },
      rotation: {
        enabled: true,
        family: "red",
        photoId: "red-canyon",
        pickedVersion: "1.8.15-dev",
      },
    };
    const raw = wallpaperStoredValue(settings);
    expect(raw).toBe(
      '{"version":1,"global":{"url":"https://example.com/w.png","dim":0.4},"rotation":{"enabled":true,"family":"red","photoId":"red-canyon","pickedVersion":"1.8.15-dev"}}',
    );
    expect(parseWallpaperStored(raw)).toEqual(settings);
  });

  it("parses legacy gradient rotation documents safely and round-trips them unchanged when untouched", () => {
    const legacyRaw =
      '{"version":1,"global":{"url":"data:image/svg+xml;utf8,grad","dim":0.25,"darkUrl":"data:image/svg+xml;utf8,grad-dark"},"rotation":{"enabled":true,"family":"red","presetId":"lobster","pickedOn":"2026-12-30"}}';
    const parsed = parseWallpaperStored(legacyRaw);
    expect(parsed.rotation).toEqual({
      enabled: true,
      family: "red",
      presetId: "lobster",
      pickedOn: "2026-12-30",
    });
    expect(parsed.rotation?.photoId).toBeUndefined();
    expect(wallpaperStoredValue(parsed)).toBe(legacyRaw);
  });

  it("keeps a disabled rotation preference (chosen family) round-tripping", () => {
    const settings: WallpaperSettings = {
      version: 1,
      global: null,
      rotation: { enabled: false, family: "green" },
    };
    expect(parseWallpaperStored(wallpaperStoredValue(settings))).toEqual(settings);
  });

  it("keeps rotation when the global layer is null, and legacy no-wallpaper documents stay unchanged", () => {
    const legacy = parseWallpaperStored(JSON.stringify({ version: 1, global: null }));
    expect(legacy).toEqual({ version: 1, global: null });
    expect(wallpaperStoredValue(legacy)).toBe('{"version":1,"global":null}');

    const rotationOnly = parseWallpaperStored(
      JSON.stringify({ version: 1, global: null, rotation: { enabled: true, family: "blue" } }),
    );
    expect(rotationOnly).toEqual({
      version: 1,
      global: null,
      rotation: { enabled: true, family: "blue" },
    });
  });

  it("drops a malformed rotation field without losing the existing wallpaper layer", () => {
    const layer = { url: "https://a/w.png", dim: 0.3, fit: "cover" };
    for (const rotation of [
      "on",
      7,
      null,
      [],
      { enabled: "yes", family: "blue" },
      { family: "blue" },
    ]) {
      const parsed = parseWallpaperStored(
        JSON.stringify({ version: 1, global: layer, rotation }),
      );
      expect(parsed).toEqual({ version: 1, global: layer });
    }
  });

  it("sanitizes rotation fields: unknown family -> default blue, bad photoId/presetId/pickedVersion/pickedOn dropped", () => {
    expect(
      parseWallpaperStored(
        JSON.stringify({
          version: 1,
          global: null,
          rotation: {
            enabled: true,
            family: "chartreuse",
            photoId: 7,
            pickedVersion: 7,
            presetId: 7,
            pickedOn: "yesterday",
          },
        }),
      ).rotation,
    ).toEqual({ enabled: true, family: "blue" });

    expect(
      parseWallpaperStored(
        JSON.stringify({
          version: 1,
          global: null,
          rotation: {
            enabled: false,
            family: "brown",
            photoId: "  brown-wood  ",
            pickedVersion: "  1.8.15-dev  ",
          },
        }),
      ).rotation,
    ).toEqual({
      enabled: false,
      family: "brown",
      photoId: "brown-wood",
      pickedVersion: "1.8.15-dev",
    });

    expect(
      parseWallpaperStored(
        JSON.stringify({
          version: 1,
          global: null,
          rotation: { enabled: false, family: "brown", presetId: "  cedar  ", pickedOn: "2026-12-30" },
        }),
      ).rotation,
    ).toEqual({
      enabled: false,
      family: "brown",
      presetId: "cedar",
      pickedOn: "2026-12-30",
    });
  });

  it("still rejects a foreign document version even when rotation is present", () => {
    expect(
      parseWallpaperStored(
        JSON.stringify({
          version: 2,
          global: { url: "https://a", dim: 0 },
          rotation: { enabled: true, family: "blue", photoId: "blue-ocean", pickedVersion: "1.8.15-dev" },
        }),
      ),
    ).toEqual({ version: 1, global: null });
  });
});
