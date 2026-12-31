/**
 * Rotating wallpaper: the pure, deterministic model behind the Appearance
 * controls and the on-load daily roll.
 *
 * Meaning and cadence:
 * - A rotation picks ONE bundled gradient preset at random from the chosen
 *   color family (components/wallpaper-presets.ts).
 * - The cadence is one pick per LOCAL calendar day (`YYYY-MM-DD` from the
 *   injected clock). Opening the board on a new day rolls a fresh pick; a
 *   second load on the same day leaves the wallpaper alone. The roll is also
 *   applied immediately when rotation is enabled, re-rolled by hand, or when
 *   the chosen family changes while rotation is on.
 * - Both the random source and the clock are injected (`RotationEnv`), so the
 *   pick is fully deterministic in tests.
 * - A rotation only swaps the image (url + darkUrl); the existing active
 *   layer's dim, fit, zoom, and focal point are carried over unchanged. A
 *   fresh profile with no active layer takes the picked preset's own dim.
 * - The sampled letterbox canvas color is deliberately dropped on a rotation
 *   because it was sampled from the previous image's edge, matching how the
 *   picker applies a preset.
 */
import {
  wallpaperPresetsInFamily,
  type WallpaperColorFamily,
  type WallpaperPreset,
} from "../components/wallpaper-presets";
import type {
  WallpaperLayer,
  WallpaperRotation,
  WallpaperSettings,
} from "../components/preferences";

export type WallpaperRandom = () => number;

export interface RotationEnv {
  /** Random source in [0, 1); inject a deterministic stub in tests. */
  rng: WallpaperRandom;
  /** The current clock; inject a fixed Date in tests. */
  now: Date | number;
}

/** The local calendar day key that makes the daily cadence deterministic. */
export function localDayKey(now: Date | number): string {
  const date = typeof now === "number" ? new Date(now) : now;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** Pick one preset from a color family using the injected random source. */
export function pickWallpaperFromFamily(
  family: WallpaperColorFamily,
  rng: WallpaperRandom,
): WallpaperPreset {
  const candidates = wallpaperPresetsInFamily(family);
  if (candidates.length === 0) {
    // Fail loud: a family with no bundled presets is a wiring bug, not a
    // reason to silently paint nothing.
    throw new Error(`wallpaper rotation: no bundled presets in family ${family}`);
  }
  const sample = rng();
  const index = Number.isFinite(sample)
    ? Math.min(candidates.length - 1, Math.max(0, Math.floor(sample * candidates.length)))
    : 0;
  const preset = candidates[index];
  if (preset === undefined) {
    throw new Error(`wallpaper rotation: pick index ${index} out of range for ${family}`);
  }
  return preset;
}

/**
 * The next wallpaper layer for a picked preset: the new image variant while
 * the existing dim/fit/zoom/focus survive untouched.
 */
export function rotationPresetLayer(
  active: WallpaperLayer | null,
  preset: WallpaperPreset,
): WallpaperLayer {
  const layer: WallpaperLayer = {
    url: preset.url,
    darkUrl: preset.darkUrl,
    dim: active === null ? preset.dim : active.dim,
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
  preset: WallpaperPreset,
  today: string,
): WallpaperRotation {
  return {
    enabled: true,
    family,
    presetId: preset.id,
    pickedOn: today,
  };
}

/** Apply one random pick from `family`, enabling rotation and preserving crop settings. */
export function applyRotationPick(
  settings: WallpaperSettings,
  family: WallpaperColorFamily,
  env: RotationEnv,
): { settings: WallpaperSettings; preset: WallpaperPreset } {
  const preset = pickWallpaperFromFamily(family, env.rng);
  const today = localDayKey(env.now);
  return {
    settings: {
      version: 1,
      global: rotationPresetLayer(settings.global, preset),
      rotation: rotationWithPick(family, preset, today),
    },
    preset,
  };
}

export interface RotationResolution {
  settings: WallpaperSettings;
  preset: WallpaperPreset | null;
  changed: boolean;
}

/**
 * The on-load roll: when rotation is enabled and the stored pick day is not
 * today, pick a fresh preset from the chosen family and stamp today's date;
 * otherwise return the settings untouched.
 */
export function resolveWallpaperRotationOnLoad(
  settings: WallpaperSettings,
  env: RotationEnv,
): RotationResolution {
  const rotation = settings.rotation;
  if (rotation === undefined || !rotation.enabled) {
    return { settings, preset: null, changed: false };
  }
  const today = localDayKey(env.now);
  if (rotation.pickedOn === today && rotation.presetId !== undefined) {
    return { settings, preset: null, changed: false };
  }
  const applied = applyRotationPick(settings, rotation.family, env);
  return { settings: applied.settings, preset: applied.preset, changed: true };
}

/** Turn rotation on with a first pick from the chosen family. */
export function enableWallpaperRotation(
  settings: WallpaperSettings,
  family: WallpaperColorFamily,
  env: RotationEnv,
): { settings: WallpaperSettings; preset: WallpaperPreset } {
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
): { settings: WallpaperSettings; preset: WallpaperPreset | null } {
  if (settings.rotation?.enabled === true) {
    const applied = applyRotationPick(settings, family, env);
    return { settings: applied.settings, preset: applied.preset };
  }
  const previous = settings.rotation;
  const rotation: WallpaperRotation =
    previous === undefined
      ? { enabled: false, family }
      : { ...previous, enabled: false, family };
  return {
    settings: { ...settings, rotation },
    preset: null,
  };
}

/** Re-roll the current rotation immediately from its chosen family. */
export function rerollWallpaperRotation(
  settings: WallpaperSettings,
  env: RotationEnv,
): { settings: WallpaperSettings; preset: WallpaperPreset } {
  const rotation = settings.rotation;
  if (rotation === undefined || !rotation.enabled) {
    throw new Error("wallpaper rotation: cannot re-roll while rotation is off");
  }
  return applyRotationPick(settings, rotation.family, env);
}
