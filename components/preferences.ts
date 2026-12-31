import type { GroupBy } from "./grouping";
import { GROUP_BY_VALUES } from "./grouping";
import type { CSSProperties } from "react";
import {
  DEFAULT_GRID_SORT,
  defaultDirectionFor,
  GRID_SORT_KEYS,
  type GridSort,
} from "./grid-sort";
import {
  ARCHIVE_UNITS,
  DEFAULT_ARCHIVE_UNIT,
  DEFAULT_ARCHIVE_VALUE,
  type ArchiveUnit,
} from "../lib/duration";
import {
  DEFAULT_WALLPAPER_COLOR_FAMILY,
  isWallpaperColorFamily,
  type WallpaperColorFamily,
} from "./wallpaper-presets";

/**
 * The "Nest child threads" toggle's localStorage persistence (R3). The
 * parsing lives here — pure, unit-testable without a DOM — so app.tsx only
 * wires localStorage access around it.
 */

export const NEST_CHILDREN_KEY = "focus-board:nestChildren";

/** Stored values are `"on"`/`"off"`; anything else (or nothing) defaults to ON. */
export function parseNestStored(raw: string | null): boolean {
  return raw === "off" ? false : true;
}

export function nestStoredValue(enabled: boolean): "on" | "off" {
  return enabled ? "on" : "off";
}

/**
 * The compact (mobile) header's filter-ribbon persistence. The collapsed
 * default is the point: on a phone the palette takes most of the screen, so
 * only New thread, the search field, the ribbon toggle, and the settings
 * gear stay visible and the View chip / filter dropdowns / Clear / thread
 * count hide inside the ribbon until expanded. Stored values are
 * `"open"`/`"closed"`; anything else (or nothing) defaults to closed. The
 * choice persists across viewports but only the compact header reads it.
 */
export const TOOLBAR_FILTER_RIBBON_KEY = "focus-board:toolbarFilterRibbon";

export function parseFilterRibbonStored(raw: string | null): boolean {
  return raw === "open";
}

export function filterRibbonStoredValue(open: boolean): "open" | "closed" {
  return open ? "open" : "closed";
}

/** The Group-by dropdown's localStorage persistence (D1). */
export const GROUP_BY_KEY = "focus-board:groupBy";

const ALLOWED_GROUP_BY: readonly GroupBy[] = GROUP_BY_VALUES;

/** Validate a stored group-by value; anything stale or unknown falls back to Attention. */
export function parseGroupStored(raw: string | null): GroupBy {
  return (ALLOWED_GROUP_BY as readonly string[]).includes(raw ?? "")
    ? (raw as GroupBy)
    : "status";
}

/** The parent-lane board lane-order toggle (D5a): recency (default) or project grouping. */
export const PARENT_LANE_ORDER_KEY = "focus-board:parentLaneOrder";

export type ParentLaneOrder = "recency" | "project";

const ALLOWED_PARENT_LANE_ORDER: readonly ParentLaneOrder[] = ["recency", "project"];

/** Validate the stored lane-order value; anything stale or unknown falls back to recency. */
export function parseParentLaneOrderStored(raw: string | null): ParentLaneOrder {
  return (ALLOWED_PARENT_LANE_ORDER as readonly string[]).includes(raw ?? "")
    ? (raw as ParentLaneOrder)
    : "recency";
}

/**
 * Collapsed family cards' persistence. The stored list holds the PARENT
 * thread ids whose nested child rows are collapsed, plus a Done
 * projection's prefixed keys (`done:<parent id>`) for its own rows;
 * every id absent from it renders expanded (the default), so the list only
 * ever records deliberate collapses. Tolerant like every other stored
 * value: corrupt JSON, a non-array, or non-string entries degrade to fewer
 * (or zero) collapsed families, never to a board that fails to load.
 */
export const COLLAPSED_FAMILIES_KEY = "focus-board:collapsedFamilies";

export function parseCollapsedFamiliesStored(raw: string | null): ReadonlySet<string> {
  if (raw === null || raw === "") return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((entry): entry is string => typeof entry === "string"));
  } catch {
    return new Set();
  }
}

/**
 * Sorted for a stable stored form, so equal sets round-trip byte-identical. */
export function collapsedFamiliesStoredValue(ids: ReadonlySet<string>): string {
  return JSON.stringify([...ids].sort());
}

/**
 * The localStorage key for the hide-idle-children filter: the parent ids (or
 * Done-projection fold keys `done:<parent id>`) whose families hide their
 * idle children. The exact same shape and tolerance as the collapsed-families
 * set: every id absent from it renders its children normally (the default),
 * so the list only ever records deliberate hides, and corrupt stored values
 * degrade to a filter nobody opted into, never to a board that fails to load.
 */
export const HIDE_IDLE_CHILDREN_KEY = "focus-board:hideIdleChildren";

export function parseHideIdleChildrenStored(raw: string | null): ReadonlySet<string> {
  if (raw === null || raw === "") return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((entry): entry is string => typeof entry === "string"));
  } catch {
    return new Set();
  }
}

/** Sorted for a stable stored form, so equal sets round-trip byte-identical. */
export function hideIdleChildrenStoredValue(ids: ReadonlySet<string>): string {
  return JSON.stringify([...ids].sort());
}

/**
 * Applies one REMOTE storage write to a locally-owned deliberate-toggle set
 * (the collapsed-families and hide-idle-children keys). The event carries
 * what the other document replaced (`oldRaw`) and what it left (`newRaw`),
 * so set algebra recovers the writer's intent exactly, removals included:
 * additions (in the new list, absent from the old) join the local set and
 * removals drop out, while the local set's own ids are never touched. This
 * is what keeps a hydration from turning around and erasing a field the
 * remote writer did not change: hydrating a remote fold merges it into the
 * local set instead of replacing the set wholesale. Returns `current`
 * unchanged (same reference) when the delta is empty so a no-op write never
 * re-renders.
 */
export function applyStoredSetDelta(
  current: ReadonlySet<string>,
  oldRaw: string | null,
  newRaw: string | null,
  parse: (raw: string | null) => ReadonlySet<string>,
): ReadonlySet<string> {
  const before = parse(oldRaw);
  const after = parse(newRaw);
  const next = new Set(current);
  let changed = false;
  for (const id of after) {
    if (!before.has(id) && !next.has(id)) {
      next.add(id);
      changed = true;
    }
  }
  for (const id of before) {
    if (!after.has(id) && next.has(id)) {
      next.delete(id);
      changed = true;
    }
  }
  return changed ? next : current;
}

/**
 * The write path behind a local deliberate toggle (one id added or removed
 * from a stored set key, mutation-site not effect-driven): the caller's
 * single id merges with whatever the stored list holds at that instant, so a
 * concurrent document's unrelated fold survives this write by construction —
 * a whole-set write-back from possibly stale local state is never built.
 * A no-op round-trip (the id was already absent/present) writes nothing.
 */
export function toggleStoredSetId(
  key: string,
  id: string,
  on: boolean,
  parse: (raw: string | null) => ReadonlySet<string>,
  serialize: (ids: ReadonlySet<string>) => string,
): void {
  const raw = readStoredText(key, "");
  const next = new Set(parse(raw));
  if (on) next.add(id);
  else next.delete(id);
  const value = serialize(next);
  if (value !== raw) writeStored(key, value);
}

/**
 * The mount run's one-shot repair of a stored deliberate-toggle list: the
 * raw stored text re-serializes through the tolerant parser, so a corrupt
 * list (non-JSON, non-array, non-string entries) lands in the canonical
 * sorted form. Healthy values round-trip byte-identically and write
 * nothing — the repair never clobbers a concurrent document's write, and
 * unlike a state-driven whole-set effect it only ever runs once per mount.
 */
export function repairStoredList(
  key: string,
  parse: (raw: string | null) => ReadonlySet<string>,
  serialize: (ids: ReadonlySet<string>) => string,
): void {
  const raw = readStoredText(key, "");
  const value = serialize(parse(raw));
  if (value !== raw) writeStored(key, value);
}

/**
 * Collapsed feature-group boxes' persistence. The stored list holds the
 * GROUP ids whose dashed boxes fold into one normal-size card; every id
 * absent from it renders the box expanded (the default), so the list only
 * ever records deliberate collapses. Tolerant like every other stored value:
 * corrupt JSON, a non-array, or non-string entries degrade to fewer (or
 * zero) collapsed groups, never to a board that fails to load.
 */
export const COLLAPSED_GROUPS_KEY = "focus-board:collapsedGroups";

export function parseCollapsedGroupsStored(raw: string | null): ReadonlySet<string> {
  if (raw === null || raw === "") return new Set();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((entry): entry is string => typeof entry === "string"));
  } catch {
    return new Set();
  }
}

/** Sorted for a stable stored form, so equal sets round-trip byte-identical. */
export function collapsedGroupsStoredValue(ids: ReadonlySet<string>): string {
  return JSON.stringify([...ids].sort());
}

/**
 * The localStorage access the board preferences share: every stored value
 * parses through its own tolerant reader above, and these three wrap the
 * raw window access (it can throw in embedded contexts) so callers keep one
 * implementation.
 */
export function readStored<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  try {
    const value = window.localStorage.getItem(key);
    if (value !== null && (allowed as readonly string[]).includes(value)) {
      return value as T;
    }
  } catch {
    // localStorage can throw in embedded contexts; fall through to default.
  }
  return fallback;
}

export function readStoredText(key: string, fallback: string): string {
  try {
    return window.localStorage.getItem(key) ?? fallback;
  } catch {
    // localStorage can throw in embedded contexts; fall through to default.
  }
  return fallback;
}

export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Best effort only; the board still works without persistence.
  }
}

/**
 * Drop a legacy stored key outright. Used by the one-time migration that
 * moves a preference onto a server store: once the server row holds the
 * value, the legacy localStorage key is deleted so no later read can revive
 * stale state (the same retire-the-key rule the done migration follows).
 */
export function clearStored(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Embedded contexts without localStorage have nothing to clear.
  }
}

/**
 * The server-declared boolean setting backing the thread pane's Escape
 * behavior (see server.ts `escStopsRunningThread`). Only an explicit stored
 * `false` is off: while loading, unset (default applied host-side as true),
 * or an unexpected type, the default ON applies.
 */
export function escStopsRunningFromSetting(
  value: string | number | boolean | undefined,
): boolean {
  return value !== false;
}

/**
 * The server-declared string setting backing the board's New Thread
 * composer shortcut (see server.ts `newThreadShortcutKey`). Lowercased and
 * returned as the effective single key ("c" by default); an explicit empty
 * string is the operator's off choice and returns null; while loading,
 * unset, or a foreign stored shape (wrong type, more than one character,
 * a non-alphanumeric character — the host schema never stores one, so only
 * stale data could), the C default applies rather than trusting the value.
 */
export const DEFAULT_NEW_THREAD_SHORTCUT_KEY = "c";

const NEW_THREAD_SHORTCUT_PATTERN = /^[a-z0-9]$/;

export function newThreadShortcutKeyFromSetting(
  value: string | number | boolean | undefined,
): string | null {
  if (typeof value !== "string") return DEFAULT_NEW_THREAD_SHORTCUT_KEY;
  const normalized = value.toLowerCase();
  // An explicitly empty store is the off choice; whitespace-only or any
  // other malformed single field is a foreign value, never an off choice.
  if (normalized === "") return null;
  const trimmed = normalized.trim();
  return trimmed.length === 1 && NEW_THREAD_SHORTCUT_PATTERN.test(trimmed)
    ? trimmed
    : DEFAULT_NEW_THREAD_SHORTCUT_KEY;
}

/**
 * The settings modal's field draft, normalized the same way the runtime
 * read is: a valid single letter or digit lowercases to the key to write,
 * an empty draft is the off choice ("") , and anything else is invalid
 * (null) — the row surfaces the failure instead of writing a guess.
 */
export function parseNewThreadShortcutDraft(draft: string): string | null {
  const normalized = draft.trim().toLowerCase();
  if (normalized === "") return "";
  return NEW_THREAD_SHORTCUT_PATTERN.test(normalized) ? normalized : null;
}

/**
 * The card-transport appearance choice (the settings modal's Appearance tab),
 * localStorage-backed. `zoom` (the shrink-out/grow-in portal read) is the
 * shipped default — the operator flipped it in from the dissolve — so fresh
 * boards and any unparseable stored value play the zoom;
 * `teleport` deliberately selects the dissolve, and `none` relocates a card
 * instantly with no ghost and no wipe.
 */
export type CardTransportPref = "none" | "teleport" | "zoom";

export const CARD_TRANSPORT_KEY = "focus-board:cardTransport";

const ALLOWED_CARD_TRANSPORT: readonly CardTransportPref[] = ["none", "teleport", "zoom"];

const DEFAULT_CARD_TRANSPORT: CardTransportPref = "zoom";

export function parseCardTransportStored(raw: string | null): CardTransportPref {
  return (ALLOWED_CARD_TRANSPORT as readonly string[]).includes(raw ?? "")
    ? (raw as CardTransportPref)
    : DEFAULT_CARD_TRANSPORT;
}

export function cardTransportStoredValue(value: CardTransportPref): CardTransportPref {
  return value;
}

/**
 * The sweep threshold settings' frontend mirrors (server.ts declares the
 * four settings; the Behavior tab renders them). The caps mirror the
 * descriptor schemas as an input rail only: the host's schema stays the
 * authority, so a stale or foreign value falls back to the default here
 * instead of trusting it.
 */
export type SweepValueKey = "doneArchiveValue" | "idleArchiveValue";
export type SweepUnitKey = "doneArchiveUnit" | "idleArchiveUnit";

export type SweepSettingKey = SweepValueKey | SweepUnitKey;

export const SWEEP_CAPS: Record<SweepValueKey, number> = {
  doneArchiveValue: 365,
  idleArchiveValue: 3650,
};

/**
 * The effective threshold count behind a declared value: a stored integer
 * inside the key's cap is used as-is; loading (undefined) or anything else
 * falls back to `lib/duration`'s default, the same unset-means-default rule
 * the Escape reader follows — never a coercion of a bad value.
 */
export function sweepValueFromSetting(
  raw: number | string | boolean | undefined,
  key: SweepValueKey,
): number {
  if (
    typeof raw === "number" &&
    Number.isInteger(raw) &&
    raw >= 1 &&
    raw <= SWEEP_CAPS[key]
  ) {
    return raw;
  }
  return DEFAULT_ARCHIVE_VALUE;
}

/** The effective unit behind a declared unit: a member of ARCHIVE_UNITS as-is, otherwise the default. */
export function sweepUnitFromSetting(
  raw: number | string | boolean | undefined,
): ArchiveUnit {
  return (ARCHIVE_UNITS as readonly string[]).includes(raw as string)
    ? (raw as ArchiveUnit)
    : DEFAULT_ARCHIVE_UNIT;
}

/**
 * The board motion preference's stored shape: `system` (the default) means
 * the follow-system checkbox is checked and the OS media query rules motion
 * alone at stock speed; `manual` means the board reads the pacing slider's
 * notch instead. Yesterday's stored tri-state values carry over in
 * `parseMotionSettings` (a stored `reduce` reads as manual motion notch 0,
 * a stored `full` as manual motion 1x) — no migration key.
 */
export type MotionPref = "system" | "manual";

export const MOTION_PREF_KEY = "focus-board:motion";

const ALLOWED_MOTION: readonly MotionPref[] = ["system", "manual"];

export function parseMotionStored(raw: string | null): MotionPref {
  return (ALLOWED_MOTION as readonly string[]).includes(raw ?? "")
    ? (raw as MotionPref)
    : "system";
}

/**
 * The transports' pacing notches, the slider's whole axis: the leftmost
 * notch is reduce (the board's moves go quiet), the second is stock 1x, and
 * each notch right doubles the dwell — 2x, 4x, 8x. A logarithmic scale, so
 * every notch is a clearly different read: at 8x the transporter dissolve
 * runs ~4s where stock runs ~0.5s.
 */
export type MotionPacing = "reduce" | 1 | 2 | 4 | 8;

export const MOTION_PACING_STEPS: readonly MotionPacing[] = ["reduce", 1, 2, 4, 8];

export const MOTION_PACING_KEY = "focus-board:motion-pacing";

/** The notches' stored texts, so "8" round-trips numerically and "reduce" never reads as a number. */
const MOTION_PACING_STORED = new Map<MotionPacing, string>(
  MOTION_PACING_STEPS.map((step) => [step, String(step)] as const),
);

export function parseMotionPacing(raw: string | null): MotionPacing {
  const parsed = raw === "reduce" ? "reduce" : Number.parseFloat(raw ?? "");
  return (MOTION_PACING_STEPS as readonly unknown[]).includes(parsed)
    ? (parsed as MotionPacing)
    : 1;
}

export function motionPacingStoredValue(value: MotionPacing): string {
  const stored = MOTION_PACING_STORED.get(value);
  if (stored === undefined) {
    throw new Error(`motion pacing: ${String(value)} is not a slider notch`);
  }
  return stored;
}

/** The slider's notch a pacing value sits on (0 = reduce, 4 = 8x). */
export function motionPacingIndex(value: MotionPacing): number {
  const index = MOTION_PACING_STEPS.indexOf(value);
  if (index === -1) {
    throw new Error(`motion pacing: ${String(value)} is not a slider notch`);
  }
  return index;
}

export function motionPacingFromIndex(index: number): MotionPacing {
  return MOTION_PACING_STEPS[index] ?? 1;
}

/**
 * The motion settings as one read of the two keys: whether the board
 * follows the system, and the slider's notch when it does not. Yesterday's
 * stored tri-state carries over: a stored `reduce` reads as manual motion
 * with the leftmost notch, a stored `full` as manual motion 1x, and the
 * stored `system` as the checkbox checked.
 */
export interface MotionSettings {
  /** The "Follow my system setting" checkbox. */
  follow: boolean;
  /** The notched slider's value; ignored while follow is checked. */
  pacing: MotionPacing;
}

export function parseMotionSettings(
  rawPref: string | null,
  rawPacing: string | null,
): MotionSettings {
  if (rawPref === "system" || rawPref === null || rawPref === "") {
    // The system rule is the default: the checkbox checked, the slider
    // disabled. The pacing key (if any) belongs to the manual path only.
    return { follow: true, pacing: 1 };
  }
  if (rawPref === "reduce") return { follow: false, pacing: "reduce" };
  if (rawPref === "full") return { follow: false, pacing: 1 };
  if (rawPref === "manual") return { follow: false, pacing: parseMotionPacing(rawPacing) };
  // Missing or foreign pref values keep the system default.
  return { follow: true, pacing: 1 };
}

/** The pair the persist path writes back into the two keys. */
export function motionSettingsStoredValues(
  follow: boolean,
  pacing: MotionPacing,
): { pref: MotionPref; pacing: MotionPacing } {
  return { pref: follow ? "system" : "manual", pacing };
}

/**
 * The board lane direction (the Appearance tab's layout choice): `vertical`
 * is the shipped default — lanes as columns, cards stacking downward — and
 * `horizontal` reads every lane as a row, its cards flowing left-to-right,
 * with the board scrolling vertically between lanes.
 */
export type LaneDirectionPref = "vertical" | "horizontal";

export const LANE_DIRECTION_KEY = "focus-board:laneDirection";

const ALLOWED_LANE_DIRECTION: readonly LaneDirectionPref[] = ["vertical", "horizontal"];

/** Validate the stored lane direction; anything stale or unknown falls back to vertical. */
export function parseLaneDirectionStored(raw: string | null): LaneDirectionPref {
  return (ALLOWED_LANE_DIRECTION as readonly string[]).includes(raw ?? "")
    ? (raw as LaneDirectionPref)
    : "vertical";
}

export function laneDirectionStoredValue(value: LaneDirectionPref): LaneDirectionPref {
  return value;
}

/**
 * The board wallpaper's localStorage persistence. Versioned document with a
 * single GLOBAL layer for now; per-project / per-group overrides extend this
 * same document (version 2) instead of growing sibling keys, so every scope
 * keeps one parser.
 */
export const WALLPAPER_KEY = "focus-board:wallpaper";

/** One wallpaper layer: where the image lives, how strongly the theme
 *  background wash covers it, and how it fits the board's screen ratio
 *  (crop controls; all optional — a layer without a fit paints cover, so it
 *  fills every ratio and older stored documents fill instead of letterboxing). */
export type WallpaperFit = "contain" | "cover";

/** The fit a layer paints when it stores none: cover fills the board at any
 *  ratio by cropping the overflow. Letterboxing is an explicit choice. */
export const DEFAULT_WALLPAPER_FIT: WallpaperFit = "cover";

export interface WallpaperLayer {
  /** http(s) or data URL. Anything else is refused at parse time so a
   *  javascript:-style string can never reach a CSS url(). */
  url: string;
  /** The dark-scheme variant (optional): a matchMedia
   *  (prefers-color-scheme: dark) flip swaps the paint to this url. Same
   *  url rules as `url`; an invalid stored value degrades by dropping the
   *  FIELD only (the layer survives with the light url). */
  darkUrl?: string;
  /** Overlay opacity in [0, 0.9]; 0 = untinted image, high dim keeps cards readable. */
  dim: number;
  /** Paint fit: "cover" fills the board at every ratio and crops the
   *  overflow (the default when the field is absent), "contain" fits the
   *  whole image with letterbox bars. A garbage stored value degrades to the
   *  default by dropping the FIELD. */
  fit?: WallpaperFit;
  /** Zoom factor in [1, 4]; 1 = unfitted, > 1 scales the painted image
   *  (with overflow clipped) around the focal point. */
  zoom?: number;
  /** Focal point as a horizontal percent in [0, 100]: with "cover" it
   *  picks the crop region, with zoom it anchors the scale, and with
   *  "contain" it shifts the letterboxed image. */
  focusX?: number;
  /** The focal point's vertical percent, same rules as `focusX`. */
  focusY?: number;
  /** The letterbox canvas: bars that appear when the image under-fills a
   *  board axis paint this color instead of the theme background. A six
   *  digit hex sampled once from the image's averaged edge color; a
   *  garbage stored value degrades to the theme by dropping the FIELD. */
  canvas?: string;
}

/**
 * The rotating wallpaper's stored configuration, optional inside the same
 * version-1 wallpaper document (absent = off, the shipped default). Rotation
 * picks one curated royalty-free photo at random from the chosen color family
 * when the plugin version changes (plus on enable, family change, or manual
 * re-roll); `photoId`/`pickedVersion` remember the last pick so a same-version
 * load does not re-roll and the picker can show its attribution. Legacy
 * gradient documents carry `presetId`/`pickedOn` and migrate on next load.
 */
export interface WallpaperRotation {
  enabled: boolean;
  family: WallpaperColorFamily;
  /** The curated photo id of the last rotation pick (optional). */
  photoId?: string;
  /** The running plugin version stamped with the last pick (optional). */
  pickedVersion?: string;
  /** Legacy bundled gradient preset id from pre-photo rotation (parsed/migrated). */
  presetId?: string;
  /** Legacy local calendar day (YYYY-MM-DD) of an old gradient pick (optional). */
  pickedOn?: string;
}

export interface WallpaperSettings {
  version: 1;
  global: WallpaperLayer | null;
  /** Optional rotation config; absent means rotation is off (legacy docs). */
  rotation?: WallpaperRotation;
}

export const NO_WALLPAPER: WallpaperSettings = { version: 1, global: null };

/**
 * Parse the optional rotation field with the same per-field tolerance as the
 * rest of the document: a non-object or a non-boolean `enabled` drops the
 * whole rotation field (safe default: off), while garbage `family`,
 * `photoId`, `pickedVersion`, legacy `presetId`, or legacy `pickedOn` degrade
 * to defaults/dropped fields only.
 */
export function parseWallpaperRotation(raw: unknown): WallpaperRotation | undefined {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as {
    enabled?: unknown;
    family?: unknown;
    photoId?: unknown;
    pickedVersion?: unknown;
    presetId?: unknown;
    pickedOn?: unknown;
  };
  if (typeof record.enabled !== "boolean") return undefined;
  const family = isWallpaperColorFamily(record.family)
    ? record.family
    : DEFAULT_WALLPAPER_COLOR_FAMILY;
  const rotation: WallpaperRotation = { enabled: record.enabled, family };
  if (typeof record.photoId === "string") {
    const photoId = record.photoId.trim();
    if (photoId !== "") rotation.photoId = photoId;
  }
  if (typeof record.pickedVersion === "string") {
    const pickedVersion = record.pickedVersion.trim();
    if (pickedVersion !== "") rotation.pickedVersion = pickedVersion;
  }
  if (typeof record.presetId === "string") {
    const presetId = record.presetId.trim();
    if (presetId !== "") rotation.presetId = presetId;
  }
  if (typeof record.pickedOn === "string" && /^\d{4}-\d{2}-\d{2}$/.test(record.pickedOn)) {
    rotation.pickedOn = record.pickedOn;
  }
  return rotation;
}

/** Dim bounds and the default for a layer that arrives without one. */
const WALLPAPER_DIM_MIN = 0;
const WALLPAPER_DIM_MAX = 0.9;
const WALLPAPER_DIM_DEFAULT = 0.35;

function clampWallpaperDim(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return WALLPAPER_DIM_DEFAULT;
  return Math.min(
    WALLPAPER_DIM_MAX,
    Math.max(WALLPAPER_DIM_MIN, raw),
  );
}

/** Zoom bounds for a stored zoom field; anything else degrades to unset. */
const WALLPAPER_ZOOM_MIN = 1;
const WALLPAPER_ZOOM_MAX = 4;

function parseWallpaperFit(raw: unknown): WallpaperFit | undefined {
  return raw === "contain" || raw === "cover" ? raw : undefined;
}

/** The zoom factor a paint or gesture may use, clamped into [1, 4]. */
export function clampedWallpaperZoom(raw: number): number {
  return Math.min(WALLPAPER_ZOOM_MAX, Math.max(WALLPAPER_ZOOM_MIN, raw));
}

function clampWallpaperZoom(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  return clampedWallpaperZoom(raw);
}

/** The focal-axis percent a paint or gesture may use, clamped into [0, 100]. */
export function clampedWallpaperFocus(raw: number): number {
  return Math.min(100, Math.max(0, raw));
}

/** Focal-axis clamp: a percent in [0, 100]; garbage degrades to unset. */
function clampWallpaperFocus(raw: unknown): number | undefined {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  return clampedWallpaperFocus(raw);
}

/** The letterbox canvas color: exactly six-digit hex (the sampler's own
 *  output shape), lowercased; anything else degrades to the theme. */
export function normalizeCanvasColor(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : null;
}

/** True for http(s) and data image-reference URLs; everything else (a
 *  javascript:-style scheme, a plain word, an invalid URL) is refused so it
 *  can never reach a CSS url() or a committed wallpaper document. */
export function isAllowedWallpaperUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" || parsed.protocol === "data:";
  } catch {
    return false;
  }
}

function parseWallpaperLayer(raw: unknown): WallpaperLayer | null {
  if (raw === null || typeof raw !== "object") return null;
  const record = raw as { url?: unknown; dim?: unknown; darkUrl?: unknown; fit?: unknown; zoom?: unknown; focusX?: unknown; focusY?: unknown; canvas?: unknown };
  if (typeof record.url !== "string") return null;
  const url = record.url.trim();
  if (url === "" || !isAllowedWallpaperUrl(url)) return null;
  // Per-key tolerance like every other stored value: a bad darkUrl drops the
  // FIELD, never the layer (dark mode then falls back to the light url).
  let darkUrl: string | undefined;
  if (typeof record.darkUrl === "string") {
    const dark = record.darkUrl.trim();
    if (dark !== "" && isAllowedWallpaperUrl(dark)) darkUrl = dark;
  }
  // A missing dim takes the default; a garbage-typed dim drops the whole
  // layer, so no stale image ever renders untinted by accident.
  // The crop fields follow the darkUrl tolerance instead: a garbage value
  // drops the FIELD only, so an old layer survives a partial corruption.
  if (record.dim === undefined) {
    return darkUrl === undefined ? { url, dim: WALLPAPER_DIM_DEFAULT } : { url, dim: WALLPAPER_DIM_DEFAULT, darkUrl };
  }
  if (typeof record.dim !== "number" || !Number.isFinite(record.dim)) return null;
  const layer: WallpaperLayer = darkUrl === undefined
    ? { url, dim: clampWallpaperDim(record.dim) }
    : { url, dim: clampWallpaperDim(record.dim), darkUrl };
  const fit = parseWallpaperFit(record.fit);
  if (fit !== undefined) layer.fit = fit;
  const zoom = clampWallpaperZoom(record.zoom);
  if (zoom !== undefined) layer.zoom = zoom;
  const focusX = clampWallpaperFocus(record.focusX);
  if (focusX !== undefined) layer.focusX = focusX;
  const focusY = clampWallpaperFocus(record.focusY);
  if (focusY !== undefined) layer.focusY = focusY;
  const canvas = normalizeCanvasColor(record.canvas);
  if (canvas !== null) layer.canvas = canvas;
  return layer;
}

/**
 * The url a wallpaper layer paints right now: the dark variant while the OS
 * prefers dark, the light url otherwise (and whenever no dark variant exists).
 */
export function resolvedWallpaperUrl(
  layer: Pick<WallpaperLayer, "url" | "darkUrl">,
  isDark: boolean,
): string {
  return isDark ? layer.darkUrl ?? layer.url : layer.url;
}

/**
 * The style object the panel root paints a wallpaper with. A layer without
 * crop controls covers the board (cover, no-repeat, centered, no transform)
 * so a photo fills whatever ratio the window has instead of letterboxing;
 * stored fit/zoom/focal fields upgrade the paint: an explicit "contain"
 * letterboxes, the focal point picks the crop region (and anchors the zoom),
 * zoom > 1 scales around that point — the caller clips the overflow with an
 * overflow-hidden wrapper. URL escaped so quotes and backslashes can never
 * break out of url().
 * Null = no wallpaper (the caller paints no background style at all).
 */
export function wallpaperBackgroundStyle(
  layer: WallpaperLayer | null,
  isDark: boolean,
): CSSProperties | null {
  if (layer === null) return null;
  const url = resolvedWallpaperUrl(layer, isDark).replace(/["\\]/gu, "\\$&");
  const fit = layer.fit ?? DEFAULT_WALLPAPER_FIT;
  const zoom = clampWallpaperZoom(layer.zoom) ?? 1;
  const focusX = clampWallpaperFocus(layer.focusX);
  const focusY = clampWallpaperFocus(layer.focusY);
  const style: CSSProperties = {
    backgroundImage: `url("${url}")`,
    backgroundSize: fit === "contain" ? "contain" : "cover",
    backgroundRepeat: "no-repeat",
    backgroundPosition: focusX === undefined && focusY === undefined ? "center" : `${focusX ?? 50}% ${focusY ?? 50}%`,
  };
  if (zoom > 1) {
    const origin =
      focusX === undefined && focusY === undefined ? "50% 50%" : `${focusX ?? 50}% ${focusY ?? 50}%`;
    style.transform = `scale(${zoom})`;
    style.transformOrigin = origin;
  }
  return style;
}

/**
 * Validate a stored wallpaper document with the same tolerance as every
 * other stored preference: corruption, a foreign version, or a rejected url
 * degrades to NO_WALLPAPER rather than a board that fails to load.
 */
export function parseWallpaperStored(raw: string | null): WallpaperSettings {
  if (raw === null || raw === "") return NO_WALLPAPER;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object") return NO_WALLPAPER;
    const record = parsed as { version?: unknown; global?: unknown; rotation?: unknown };
    if (record.version !== 1) return NO_WALLPAPER;
    const rotation = parseWallpaperRotation(record.rotation);
    const layer = record.global === null ? null : parseWallpaperLayer(record.global);
    if (layer === null && rotation === undefined) return NO_WALLPAPER;
    const settings: WallpaperSettings = { version: 1, global: layer };
    if (rotation !== undefined) settings.rotation = rotation;
    return settings;
  } catch {
    return NO_WALLPAPER;
  }
}

/** The layer the board currently paints behind itself (null = none). */
export function wallpaperLayerOf(settings: WallpaperSettings): WallpaperLayer | null {
  return settings.global;
}

/** Sorted and trimmed for a stable stored form, like collapsedFamilies. */
export function wallpaperStoredValue(settings: WallpaperSettings): string {
  const layer = settings.global === null ? null : (parseWallpaperLayer(settings.global) ?? null);
  const doc: { version: 1; global: WallpaperLayer | null; rotation?: WallpaperRotation } = {
    version: 1,
    global: layer,
  };
  if (settings.rotation !== undefined) {
    const rotation = parseWallpaperRotation(settings.rotation);
    if (rotation !== undefined) doc.rotation = rotation;
  }
  return JSON.stringify(doc);
}

/**
 * The ungrouped view's card-grid sort (issue #416): one scalar key holding
 * `"<key>:<direction>"` (`"activity:desc"`), because the grid has exactly one
 * order at a time. It is a view preference like `groupBy` — last write wins,
 * no per-lane map — and it is read ONLY by the grid, so a lane view ignores
 * a stored grid order and the grid keeps it until the operator changes it.
 */
export const GRID_SORT_KEY = "focus-board:gridSort";

/**
 * Validate a stored grid sort. Tolerant, never throwing: an unknown key falls
 * back to the default (last activity, newest first), and a known key stored
 * without a direction — a hand-written seed, a hand-edited key — takes that
 * key's own default direction instead of the other key's.
 */
export function parseGridSortStored(raw: string | null): GridSort {
  if (raw === null || raw === "") return { ...DEFAULT_GRID_SORT };
  const [rawKey, rawDirection] = raw.split(":");
  const key = GRID_SORT_KEYS.find((option) => option.value === rawKey)?.value;
  if (key === undefined) return { ...DEFAULT_GRID_SORT };
  const direction =
    rawDirection === "asc" || rawDirection === "desc" ? rawDirection : defaultDirectionFor(key);
  return { key, direction };
}

export function gridSortStoredValue(sort: GridSort): string {
  return `${sort.key}:${sort.direction}`;
}

/**
 * Per-lane sort direction (the lane menu's sort pair): a columnRankKey →
 * direction map. The default is the board's standing newest-first order; only
 * the flipped value is stored, so the map stays tiny and an absent key reads
 * as the default rather than as stale state.
 */
export const LANE_ORDER_DIRECTIONS_KEY = "focus-board:laneOrderDirections";

export type LaneOrderDirection = "oldest-first";

const LANE_ORDER_DIRECTIONS: readonly LaneOrderDirection[] = ["oldest-first"];

export function parseLaneOrderDirections(
  raw: string | null,
): Readonly<Record<string, LaneOrderDirection>> {
  if (raw === null || raw === "") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, LaneOrderDirection> = {};
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      // A "__proto__" or empty name is never a column key the board writes
      // (the rank store's guard rejects both), so a stored one is foreign
      // data: skip it rather than mint a preference the board cannot read.
      if (key === "" || key === "__proto__") continue;
      if (typeof value !== "string") continue;
      if (!(LANE_ORDER_DIRECTIONS as readonly string[]).includes(value)) continue;
      out[key] = value as LaneOrderDirection;
    }
    return out;
  } catch {
    return {};
  }
}

export function laneOrderDirectionsStoredValue(
  directions: Readonly<Record<string, LaneOrderDirection>>,
): string {
  return JSON.stringify({ ...directions });
}
