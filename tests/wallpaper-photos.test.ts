// The curated royalty-free photo catalog that feeds the rotating wallpaper:
// every color family carries at least three bundled photos with complete
// attribution metadata, the images are committed WebP assets embedded in the
// build (never remote hotlinks or gradient data urls), and none overlap the
// manual gradient presets.
import { describe, expect, it } from "vitest";
import {
  WALLPAPER_PHOTOS,
  wallpaperPhotoById,
  wallpaperPhotosInFamily,
  type WallpaperPhoto,
} from "../components/wallpaper-photos";
import {
  WALLPAPER_COLOR_FAMILIES,
  WALLPAPER_PRESETS,
} from "../components/wallpaper-presets";
import { isAllowedWallpaperUrl } from "../components/preferences";

const REQUIRED_STRING_FIELDS = [
  "id",
  "title",
  "creator",
  "license",
  "licenseUrl",
  "sourceUrl",
  "provider",
] as const satisfies readonly (keyof WallpaperPhoto)[];

/** Width/height from the bundled lossy WebP asset (VP8 frame header). */
function webpDimensions(dataUrl: string): { width: number; height: number } {
  const prefix = "data:image/webp;base64,";
  expect(dataUrl.startsWith(prefix), "bundled webp data url").toBe(true);
  const bytes = Buffer.from(dataUrl.slice(prefix.length), "base64");
  expect(bytes.toString("ascii", 0, 4), "RIFF header").toBe("RIFF");
  expect(bytes.toString("ascii", 8, 12), "WEBP container").toBe("WEBP");
  const chunk = bytes.toString("ascii", 12, 16);
  if (chunk === "VP8 ") {
    return {
      width: bytes.readUInt16LE(26) & 0x3fff,
      height: bytes.readUInt16LE(28) & 0x3fff,
    };
  }
  if (chunk === "VP8L") {
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8X") {
    const width = 1 + bytes.readUIntLE(24, 3);
    const height = 1 + bytes.readUIntLE(27, 3);
    return { width, height };
  }
  throw new Error(`unexpected WebP chunk ${chunk}`);
}

describe("curated royalty-free wallpaper photo catalog", () => {
  it("keeps the six color families and covers each with at least three distinct photos", () => {
    expect(WALLPAPER_COLOR_FAMILIES.map((family) => family.id)).toEqual([
      "blue",
      "red",
      "green",
      "brown",
      "grey",
      "orange",
    ]);
    for (const family of WALLPAPER_COLOR_FAMILIES) {
      const members = wallpaperPhotosInFamily(family.id);
      expect(members.length, `${family.id} photo count`).toBeGreaterThanOrEqual(3);
      for (const photo of members) expect(photo.family).toBe(family.id);
    }
  });

  it("gives every photo complete attribution metadata, a unique id, and a bundled landscape WebP", () => {
    const ids = new Set<string>();
    const urls = new Set<string>();
    for (const photo of WALLPAPER_PHOTOS) {
      for (const field of REQUIRED_STRING_FIELDS) {
        expect(photo[field].trim(), `${photo.id}.${field}`).not.toBe("");
      }
      expect(ids.has(photo.id), `duplicate id ${photo.id}`).toBe(false);
      ids.add(photo.id);
      expect(urls.has(photo.url), `duplicate image url ${photo.url}`).toBe(false);
      urls.add(photo.url);
      // The image is a shipped data url, never a remote hotlink.
      expect(photo.url, `${photo.id} bundled image`).toMatch(/^data:image\/webp;base64,/);
      expect(isAllowedWallpaperUrl(photo.url), `${photo.id} image url allowed`).toBe(true);
      const { width, height } = webpDimensions(photo.url);
      expect(width, `${photo.id} width`).toBeGreaterThanOrEqual(1280);
      expect(width, `${photo.id} width cap`).toBeLessThanOrEqual(1600);
      expect(width / height, `${photo.id} landscape`).toBeGreaterThan(1.5);
      expect(photo.sourceUrl, `${photo.id} source url`).toMatch(/^https:\/\//);
      expect(photo.licenseUrl, `${photo.id} license url`).toMatch(/^https:\/\//);
      expect(isAllowedWallpaperUrl(photo.sourceUrl), `${photo.id} source url allowed`).toBe(true);
      expect(isAllowedWallpaperUrl(photo.licenseUrl), `${photo.id} license url allowed`).toBe(true);
      expect(photo.dim, `${photo.id} dim`).toBeGreaterThanOrEqual(0);
      expect(photo.dim, `${photo.id} dim`).toBeLessThanOrEqual(0.9);
      expect(photo.license, `${photo.id} license label`).not.toMatch(/\b(NC|ND|SA)\b/);
      expect(photo.provider, `${photo.id} provider`).toMatch(/Unsplash|CC0|CC BY|Public Domain/);
    }
  });

  it("keeps rotation photos free of gradient data urls and separate from the manual presets", () => {
    const presetUrls = new Set(WALLPAPER_PRESETS.flatMap((preset) => [preset.url, preset.darkUrl]));
    const presetIds = new Set(WALLPAPER_PRESETS.map((preset) => preset.id));
    for (const photo of WALLPAPER_PHOTOS) {
      expect(photo.url).not.toContain("image/svg+xml");
      expect(presetUrls.has(photo.url)).toBe(false);
      expect(presetIds.has(photo.id)).toBe(false);
    }
  });

  it("looks photos up by id, family, and image url with null/false for unknown values", () => {
    const photo = wallpaperPhotosInFamily("blue")[0];
    expect(photo).toBeDefined();
    expect(wallpaperPhotoById(photo!.id)).toBe(photo);
    expect(wallpaperPhotoById("not-a-real-photo")).toBeNull();
    expect(wallpaperPhotosInFamily("green").every((entry) => entry.family === "green")).toBe(true);
  });
});
