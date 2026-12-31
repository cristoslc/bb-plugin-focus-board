/**
 * The one-time rotating-wallpaper offer:
 * - Existing users get the offer on their next load after upgrading. The
 *   signal is the stored board state that predates the offer marker — the
 *   whats-new `focus-board:lastSeenVersion` key (presence means an earlier
 *   version loaded) or any other focus-board preference.
 * - Fresh profiles (no stored board state and no version marker yet) get the
 *   same offer on first launch.
 * - Answering persists `focus-board:wallpaperRotateOffer` as `accepted` or
 *   `declined`, so the offer never appears again; declining writes nothing
 *   else, leaving every wallpaper setting untouched.
 * - Accepting turns on royalty-free photo rotation (picked again when the
 *   plugin version updates), with attribution credit in settings and on the
 *   board.
 */

export const WALLPAPER_ROTATE_OFFER_KEY = "focus-board:wallpaperRotateOffer";

export type WallpaperRotateOfferAnswer = "accepted" | "declined";

/** Parse the stored answer; anything absent or foreign is unanswered (null). */
export function parseWallpaperRotateOffer(raw: string | null): WallpaperRotateOfferAnswer | null {
  return raw === "accepted" || raw === "declined" ? raw : null;
}

/** The stored form of an answered offer. */
export function wallpaperRotateOfferStoredValue(
  answer: WallpaperRotateOfferAnswer,
): WallpaperRotateOfferAnswer {
  return answer;
}

/** True when the stored keys carry any board state besides the offer marker. */
export function hasStoredBoardState(storedKeys: readonly string[]): boolean {
  return storedKeys.some(
    (key) => key.startsWith("focus-board:") && key !== WALLPAPER_ROTATE_OFFER_KEY,
  );
}

export type WallpaperRotateOfferScene = "fresh" | "upgrade";

export interface WallpaperRotateOfferInput {
  /** The raw stored offer marker, or null when nothing is stored. */
  storedOffer: string | null;
  /** Every localStorage key currently stored (state detection). */
  storedKeys: readonly string[];
  /** The stored last-seen plugin version (null on a fresh profile). */
  lastSeenVersion: string | null;
}

/**
 * Which offer scene to show on this load, or null when the offer is already
 * answered or must not appear. Any unanswered profile with prior board state
 * is an upgrade/existing profile; a profile with no board state and no
 * version marker is a fresh install.
 */
export function wallpaperRotateOfferScene(
  input: WallpaperRotateOfferInput,
): WallpaperRotateOfferScene | null {
  if (parseWallpaperRotateOffer(input.storedOffer) !== null) return null;
  if (input.lastSeenVersion !== null) return "upgrade";
  return hasStoredBoardState(input.storedKeys) ? "upgrade" : "fresh";
}
