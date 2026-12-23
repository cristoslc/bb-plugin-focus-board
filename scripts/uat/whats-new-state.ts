/**
 * The UAT runner's deterministic view of the What's-new gift state.
 *
 * The app keeps the toolbar gift quiet on a prerelease build whose
 * `[Unreleased]` group is empty (lib/whats-new.ts, EMPTY_UNRELEASED_FINGERPRINT),
 * and pulses when the group carries a bullet. The `whats-new` suite must
 * accept both documented states without guessing: the build's real state
 * comes from CHANGELOG.md, and a suite may opt into a one-bullet harness
 * fixture (`defaults.unreleasedFixture: true`) so the pulse/transition branch
 * stays exercised even on a post-re-arm tree with an empty group.
 *
 * A `.ts` module so both the node-run `scripts/uat/run.mjs` and vitest import
 * it, the same seam scripts/uat/live-smoke-scope.ts uses.
 */
import { parseUnreleasedChangelog } from "../../lib/unreleased-changelog.ts";

export const UNRELEASED_FIXTURE_ENV = "FOCUS_BOARD_UAT_UNRELEASED_FIXTURE";
export const UNRELEASED_FIXTURE_VALUE = "bullet";

/** Validate a suite's `defaults.unreleasedFixture` opt-in. Fail loud on a non-boolean. */
export function parseUnreleasedFixtureDefault(defaults: unknown): boolean {
  const raw =
    defaults !== null && typeof defaults === "object"
      ? (defaults as { unreleasedFixture?: unknown }).unreleasedFixture
      : undefined;
  if (raw === undefined || raw === null) return false;
  if (typeof raw !== "boolean") {
    throw new Error(
      `defaults.unreleasedFixture must be a boolean, got ${JSON.stringify(raw)}`,
    );
  }
  return raw;
}

export interface UnreleasedPresence {
  /** Whether the app's embedded [Unreleased] group has at least one bullet. */
  readonly hasUnreleased: boolean;
  /** Where the state came from: the real changelog or the harness fixture. */
  readonly source: "changelog" | "fixture";
  readonly bulletCount: number;
}

/** Read whether this run's app state has unreleased news to advertise. */
export function unreleasedPresence({
  markdown,
  fixture = false,
}: {
  markdown: string;
  fixture?: boolean;
}): UnreleasedPresence {
  if (fixture) {
    return { hasUnreleased: true, source: "fixture", bulletCount: 1 };
  }
  const bulletCount = parseUnreleasedChangelog(markdown).items.length;
  return { hasUnreleased: bulletCount > 0, source: "changelog", bulletCount };
}

/**
 * Whether a suite step applies to this build. `when_unreleased: true` runs
 * only when the build has a bullet (the gift must pulse); `false` runs only
 * when the group is empty (the gift must stay quiet); absent runs always.
 */
export function stepApplies({
  whenUnreleased,
  hasUnreleased,
  id = "(unnamed)",
}: {
  whenUnreleased: unknown;
  hasUnreleased: boolean;
  id?: string;
}): boolean {
  if (whenUnreleased === undefined || whenUnreleased === null) return true;
  if (typeof whenUnreleased !== "boolean") {
    throw new Error(
      `step ${id}: when_unreleased must be a boolean, got ${JSON.stringify(whenUnreleased)}`,
    );
  }
  return whenUnreleased === hasUnreleased;
}

export type ReleaseShotModalIntent = "whats-new" | "settings" | "appearance";

export interface ReleaseShotModalRoute {
  /** Toolbar button label that opens a dialog in this build's gift state. */
  readonly button: string;
  /** Modal rail tab to select after the dialog opens. */
  readonly tab: string;
}

/**
 * Route a release shot to a modal tab in either gift state. The toolbar's
 * double-duty button is a quiet gear labelled "Focus Board settings" when
 * [Unreleased] is empty and a pulsing gift labelled "What's new" when a bullet
 * exists; the modal's rail reaches every tab from either entry, so choosing
 * the build's real label plus an explicit tab click never guesses.
 */
export function releaseShotModalRoute({
  hasUnreleased,
  intent,
}: {
  hasUnreleased: boolean;
  intent: ReleaseShotModalIntent;
}): ReleaseShotModalRoute {
  const button = hasUnreleased ? "What's new" : "Focus Board settings";
  switch (intent) {
    case "whats-new":
      return { button, tab: "What's new" };
    case "settings":
      return { button, tab: "Behavior" };
    case "appearance":
      return { button, tab: "Appearance" };
    default:
      throw new Error(
        `unknown release-shot modal intent: ${JSON.stringify(intent)}`,
      );
  }
}
