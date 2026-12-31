/**
 * Rotating wallpaper: the pure, deterministic model behind the Appearance
 * controls and the on-load plugin-update roll.
 *
 * Meaning and cadence:
 * - A rotation picks ONE curated royalty-free photo at random from the chosen
 *   color family (components/wallpaper-photos.ts); gradient presets are never
 *   a rotation source.
 * - The cadence is the plugin version, not the calendar: a user keeps the
 *   same photo while `pickedVersion` matches the running version, and a new
 *   Focus Board update (APP_VERSION differs) rolls a fresh photo from the
 *   family. The roll also applies immediately when rotation is enabled,
 *   re-rolled by hand, or when the chosen family changes while rotation is on.
 * - A pick prefers a different catalog photo than the current one when the
 *   family has more than one choice, and the random source and version are
 *   injected (`RotationEnv`), so the pick is fully deterministic in tests.
 * - Legacy gradient rotation documents (`presetId`/`pickedOn`, no `photoId`)
 *   migrate on the next load even on the same day/version: the gradient is
 *   replaced by a photo from the same family and its stale `darkUrl` is
 *   dropped. Rotation off stays untouched.
 * - A rotation only swaps the image (url, no darkUrl); the existing active
 *   layer's dim, fit, zoom, and focal point are carried over unchanged. A
 *   fresh profile with no active layer takes the photo's own default dim.
 * - The sampled letterbox canvas color is deliberately dropped on a rotation
 *   because it was sampled from the previous image's edge.
 */
import {
  wallpaperPhotoById,
  wallpaperPhotosInFamily,
  type WallpaperPhoto,
} from "../components/wallpaper-photos";
import type { WallpaperColorFamily } from "../components/wallpaper-presets";
import type {
  WallpaperLayer,
  WallpaperRotation,
  WallpaperSettings,
} from "../components/preferences";

export type WallpaperRandom = () => number;

export interface RotationEnv {
  /** Random source in [0, 1); inject a deterministic stub in tests. */
  rng: WallpaperRandom;
  /** The running plugin version; a changed version rolls a fresh photo. */
  version: string;
}

/** The local calendar day key (kept for legacy `pickedOn` document handling). */
export function localDayKey(now: Date | number): string {
  const date = typeof now === "number" ? new Date(now) : now;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Pick one curated photo from a color family using the injected random
 * source, preferring a different photo than `excludePhotoId` while the family
 * has another choice.
 */
export function pickWallpaperFromFamily(
  family: WallpaperColorFamily,
  rng: WallpaperRandom,
  excludePhotoId?: string,
): WallpaperPhoto {
  const all = wallpaperPhotosInFamily(family);
  if (all.length === 0) {
    // Fail loud: a family with no catalog photos is a wiring bug, not a
    // reason to silently paint nothing.
    throw new Error(`wallpaper rotation: no photos in family ${family}`);
  }
  const different = excludePhotoId === undefined ? all : all.filter((photo) => photo.id !== excludePhotoId);
  const candidates = different.length > 0 ? different : all;
  const sample = rng();
  const index = Number.isFinite(sample)
    ? Math.min(candidates.length - 1, Math.max(0, Math.floor(sample * candidates.length)))
    : 0;
  const photo = candidates[index];
  if (photo === undefined) {
    throw new Error(`wallpaper rotation: pick index ${index} out of range for ${family}`);
  }
  return photo;
}

/**
 * The next wallpaper layer for a picked photo: the new image while the
 * existing dim/fit/zoom/focus survive untouched. No darkUrl and no letterbox
 * canvas are carried over.
 */
export function rotationPhotoLayer(
  active: WallpaperLayer | null,
  photo: WallpaperPhoto,
): WallpaperLayer {
  const layer: WallpaperLayer = {
    url: photo.url,
    dim: active === null ? photo.dim : active.dim,
  };
  if (active !== null) {
    if (active.fit !== undefined) layer.fit = active.fit;
    if (active.zoom !== undefined) layer.zoom = active.zoom;
    if (active.focusX !== undefined) layer.focusX = active.focusX;
    if (active.focusY !== undefined) layer.focusY = active.focusY;
  }
  return layer;
}

function rotationWithPick(
  family: WallpaperColorFamily,
  photo: WallpaperPhoto,
  version: string,
): WallpaperRotation {
  return {
    enabled: true,
    family,
    photoId: photo.id,
    pickedVersion: version,
  };
}

/** Apply one random photo pick from `family`, enabling rotation and preserving crop settings. */
export function applyRotationPick(
  settings: WallpaperSettings,
  family: WallpaperColorFamily,
  env: RotationEnv,
): { settings: WallpaperSettings; photo: WallpaperPhoto } {
  const previousPhotoId = settings.rotation?.photoId;
  const photo = pickWallpaperFromFamily(family, env.rng, previousPhotoId);
  return {
    settings: {
      version: 1,
      global: rotationPhotoLayer(settings.global, photo),
      rotation: rotationWithPick(family, photo, env.version),
    },
    photo,
  };
}

export interface RotationResolution {
  settings: WallpaperSettings;
  photo: WallpaperPhoto | null;
  changed: boolean;
}

/**
 * The on-load roll: when rotation is enabled and the stored pick's version is
 * not the running plugin version (or the pick is a legacy gradient/unknown
 * photo), pick a fresh photo from the chosen family and stamp the version;
 * otherwise return the settings untouched.
 */
export function resolveWallpaperRotationOnLoad(
  settings: WallpaperSettings,
  env: RotationEnv,
): RotationResolution {
  const rotation = settings.rotation;
  if (rotation === undefined || !rotation.enabled) {
    return { settings, photo: null, changed: false };
  }
  const currentPhoto =
    rotation.photoId === undefined ? null : wallpaperPhotoById(rotation.photoId);
  if (
    rotation.pickedVersion === env.version &&
    rotation.pickedVersion !== undefined &&
    rotation.photoId !== undefined &&
    currentPhoto !== null
  ) {
    return { settings, photo: null, changed: false };
  }
  const applied = applyRotationPick(settings, rotation.family, env);
  return { settings: applied.settings, photo: applied.photo, changed: true };
}

/** Turn rotation on with a first pick from the chosen family. */
export function enableWallpaperRotation(
  settings: WallpaperSettings,
  family: WallpaperColorFamily,
  env: RotationEnv,
): { settings: WallpaperSettings; photo: WallpaperPhoto } {
  return applyRotationPick(settings, family, env);
}

/** Turn rotation off, preserving the active wallpaper and the chosen family. */
export function disableWallpaperRotation(settings: WallpaperSettings): WallpaperSettings {
  if (settings.rotation === undefined) return settings;
  return {
    ...settings,
    rotation: { ...settings.rotation, enabled: false },
  };
}

/**
 * Change the color family: while rotation is on, immediately pick from the
 * new family; while off, only remember the family and leave the wallpaper
 * alone.
 */
export function setWallpaperRotationFamily(
  settings: WallpaperSettings,
  family: WallpaperColorFamily,
  env: RotationEnv,
): { settings: WallpaperSettings; photo: WallpaperPhoto | null } {
  if (settings.rotation?.enabled === true) {
    const applied = applyRotationPick(settings, family, env);
    return { settings: applied.settings, photo: applied.photo };
  }
  const previous = settings.rotation;
  const rotation: WallpaperRotation =
    previous === undefined
      ? { enabled: false, family }
      : { ...previous, enabled: false, family };
  return {
    settings: { ...settings, rotation },
    photo: null,
  };
}

/** Re-roll the current rotation immediately from its chosen family. */
export function rerollWallpaperRotation(
  settings: WallpaperSettings,
  env: RotationEnv,
): { settings: WallpaperSettings; photo: WallpaperPhoto } {
  const rotation = settings.rotation;
  if (rotation === undefined || !rotation.enabled) {
    throw new Error("wallpaper rotation: cannot re-roll while rotation is off");
  }
  return applyRotationPick(settings, rotation.family, env);
}

/**
 * The curated rotation photo actually painted as the active wallpaper, or
 * null. Attribution is tied to the real active image, not merely to rotation
 * being enabled: a custom wallpaper or a removed wallpaper renders no credit.
 */
export function activeRotationPhoto(settings: WallpaperSettings): WallpaperPhoto | null {
  const layer = settings.global;
  const rotation = settings.rotation;
  if (layer === null || rotation === undefined || rotation.photoId === undefined) return null;
  const photo = wallpaperPhotoById(rotation.photoId);
  if (photo === null) return null;
  if (layer.url !== photo.url) return null;
  if (layer.darkUrl !== undefined && layer.darkUrl !== photo.url) return null;
  return photo;
}
