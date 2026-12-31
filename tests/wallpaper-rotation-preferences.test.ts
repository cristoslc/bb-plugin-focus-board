// Stored wallpaper-document tolerance for the optional rotation field: legacy
// version-1 documents round-trip byte-identically, rotation defaults OFF, and
// a corrupt rotation degrades by dropping only that field.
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

  it("round-trips an enabled rotation next to the global layer", () => {
    const settings: WallpaperSettings = {
      version: 1,
      global: { url: "https://example.com/w.png", dim: 0.4, darkUrl: "https://example.com/d.png" },
      rotation: {
        enabled: true,
        family: "red",
        presetId: "lobster",
        pickedOn: "2026-12-30",
      },
    };
    const raw = wallpaperStoredValue(settings);
    expect(raw).toBe(
      '{"version":1,"global":{"url":"https://example.com/w.png","dim":0.4,"darkUrl":"https://example.com/d.png"},"rotation":{"enabled":true,"family":"red","presetId":"lobster","pickedOn":"2026-12-30"}}',
    );
    expect(parseWallpaperStored(raw)).toEqual(settings);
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

  it("sanitizes rotation fields: unknown family -> default blue, bad presetId/pickedOn dropped", () => {
    expect(
      parseWallpaperStored(
        JSON.stringify({
          version: 1,
          global: null,
          rotation: { enabled: true, family: "chartreuse", presetId: 7, pickedOn: "yesterday" },
        }),
      ).rotation,
    ).toEqual({ enabled: true, family: "blue" });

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
          rotation: { enabled: true, family: "blue" },
        }),
      ),
    ).toEqual({ version: 1, global: null });
  });
});
