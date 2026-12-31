/**
 * The curated royalty-free photo catalog that feeds the rotating wallpaper.
 *
 * Source and curation:
 * - Every photo comes from Picsum's Unsplash collection, the same photo
 *   backdrop source the picker already offers. Author and source page come
 *   from Picsum's `/id/<id>/info` metadata (curated 2026-12-30); the source
 *   page is the Unsplash photo page and the license is the Unsplash License.
 * - Each photo was downloaded once from `https://picsum.photos/id/<id>/1440/810`,
 *   re-encoded as a compact landscape WebP in `assets/wallpapers/`, and
 *   committed with the plugin. Rotation never hotlinks a remote image and
 *   makes no runtime photo API call: `scripts/generate-wallpaper-photo-data.mjs`
 *   turns the committed WebPs into data urls in
 *   `components/wallpaper-photo-data.generated.ts` (run by pretest, prebuild,
 *   and preuat), so `bb plugin build` embeds every photo in `dist/app.js`.
 * - The catalog is grouped by the six color families the rotation controls
 *   expose. Each photo's dominant colors were measured on the final bundled
 *   asset and match its assigned family (Blue, Red, Green, Brown, Grey,
 *   Orange), three photos per family so a re-roll or a new plugin version can
 *   prefer a different photo.
 * - Manual gradient presets stay in the picker gallery only and are never a
 *   rotation source.
 */
import type { WallpaperColorFamily } from "./wallpaper-presets";
import { WALLPAPER_PHOTO_DATA } from "./wallpaper-photo-data.generated";

/** The required attribution metadata for a rotation photo. */
export interface WallpaperPhotoAttribution {
  /** Descriptive title shown in the current-pick line and credit title. */
  title: string;
  /** Photographer credited on the board and in settings. */
  creator: string;
  /** License label/version, e.g. "Unsplash License" or "CC BY 4.0". */
  license: string;
  /** License terms url. */
  licenseUrl: string;
  /** Source/landing page url for the photo. */
  sourceUrl: string;
}

export interface WallpaperPhoto extends WallpaperPhotoAttribution {
  /** Stable id recorded in the rotation document. */
  id: string;
  family: WallpaperColorFamily;
  /** Bundled image data url, usable directly as a full-screen wallpaper. */
  url: string;
  /** Source provider label. */
  provider: string;
  /** Overlay dim applied when rotation lands on a fresh profile (no layer). */
  dim: number;
}

/** A sensible readable dim for a fresh profile whose first rotation pick lands on a photo. */
export const DEFAULT_ROTATION_PHOTO_DIM = 0.35;

const UNSPLASH_LICENSE = "Unsplash License";
const UNSPLASH_LICENSE_URL = "https://unsplash.com/license";
const UNSPLASH_PROVIDER = "Picsum / Unsplash";

function photo(
  id: string,
  family: WallpaperColorFamily,
  title: string,
  creator: string,
  sourceUrl: string,
): WallpaperPhoto {
  const url = WALLPAPER_PHOTO_DATA[id];
  if (url === undefined) {
    throw new Error(`wallpaper photos: missing bundled asset data for ${id}`);
  }
  return {
    id,
    family,
    title,
    url,
    creator,
    license: UNSPLASH_LICENSE,
    licenseUrl: UNSPLASH_LICENSE_URL,
    sourceUrl,
    provider: UNSPLASH_PROVIDER,
    dim: DEFAULT_ROTATION_PHOTO_DIM,
  };
}

export const WALLPAPER_PHOTOS: readonly WallpaperPhoto[] = [
  photo(
    "picsum-700",
    "blue",
    "Deep Blue Ocean Waves",
    "John Cobb",
    "https://unsplash.com/photos/6btEyS3AJrI",
  ),
  photo(
    "picsum-774",
    "blue",
    "Blue Sea Horizon at Dusk",
    "Alex Wigan",
    "https://unsplash.com/photos/5qlegaTwZpM",
  ),
  photo(
    "picsum-830",
    "blue",
    "Blue Mountain Ridges in Haze",
    "Luca Zanon",
    "https://unsplash.com/photos/X0OoHrPvgXE",
  ),
  photo(
    "picsum-63",
    "red",
    "Red Table with Coffee Cup",
    "Justin Leibow",
    "https://unsplash.com/photos/ZJsseAxEcqM",
  ),
  photo(
    "picsum-1080",
    "red",
    "Fresh Strawberries in a Crate",
    "veeterzy",
    "https://unsplash.com/photos/OJJIaFZOeX4",
  ),
  photo(
    "picsum-21",
    "red",
    "White Heels on a Red Wall",
    "Alejandro Escamilla",
    "https://unsplash.com/photos/jVb0mSn0LbE",
  ),
  photo(
    "picsum-915",
    "green",
    "Green Tea Terraces",
    "McDobbie Hu",
    "https://unsplash.com/photos/24tsXm7qGQE",
  ),
  photo(
    "picsum-666",
    "green",
    "Sunlit Forest Canopy",
    "Jason Ortego",
    "https://unsplash.com/photos/buF62ewDLcQ",
  ),
  photo(
    "picsum-844",
    "green",
    "Green Bamboo Grove",
    "kazuend",
    "https://unsplash.com/photos/LVdiXyu2eTc",
  ),
  photo(
    "picsum-568",
    "brown",
    "Brown Pines in the Forest",
    "Dakota Roos",
    "https://unsplash.com/photos/Ok7BPF_XcN4",
  ),
  photo(
    "picsum-557",
    "brown",
    "Brown River Rocks",
    "Daniel Beilinson",
    "https://unsplash.com/photos/eiqJBh7eHDU",
  ),
  photo(
    "picsum-137",
    "brown",
    "Brown Spiral Tunnel Light",
    "Vladimir Kramer",
    "https://unsplash.com/photos/xzZtV9ED5Bs",
  ),
  photo(
    "picsum-47",
    "grey",
    "Grey Pier Over Water",
    "Christopher Sardegna",
    "https://unsplash.com/photos/uDUiRS8YroY",
  ),
  photo(
    "picsum-620",
    "grey",
    "Grey Bridge Over Water",
    "Matthew Wiebe",
    "https://unsplash.com/photos/HeVd38MWnw4",
  ),
  photo(
    "picsum-928",
    "grey",
    "Grey Waterfall",
    "Jose Murillo",
    "https://unsplash.com/photos/7x4dOkulU9E",
  ),
  photo(
    "picsum-943",
    "orange",
    "Orange Mist and Deer",
    "Paul Earle",
    "https://unsplash.com/photos/l98YXp1X8dA",
  ),
  photo(
    "picsum-392",
    "orange",
    "Golden Gate in Orange Light",
    "Chris Brignola",
    "https://unsplash.com/photos/n7n-nkadHRM",
  ),
  photo(
    "picsum-129",
    "orange",
    "Orange Bench at Sunset",
    "Charlie Foster",
    "https://unsplash.com/photos/A88emaZe7d8",
  ),
];

/** The curated photos in one color family, in catalog order. */
export function wallpaperPhotosInFamily(family: WallpaperColorFamily): readonly WallpaperPhoto[] {
  return WALLPAPER_PHOTOS.filter((entry) => entry.family === family);
}

/** The curated photo with an id, or null when the id is unknown/retired. */
export function wallpaperPhotoById(id: string): WallpaperPhoto | null {
  return WALLPAPER_PHOTOS.find((entry) => entry.id === id) ?? null;
}

/** The curated photo painting a url, or null for any other wallpaper source. */
export function wallpaperPhotoByUrl(url: string): WallpaperPhoto | null {
  return WALLPAPER_PHOTOS.find((entry) => entry.url === url) ?? null;
}
