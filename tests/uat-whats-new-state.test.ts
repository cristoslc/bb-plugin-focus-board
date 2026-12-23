/**
 * The UAT runner's deterministic What's-new state helpers
 * (scripts/uat/whats-new-state.ts): an empty [Unreleased] group selects the
 * quiet-gift branch, a bullet selects the pulsing-gift branch, and the
 * harness fixture forces the bullet branch for transition coverage.
 */
import { describe, expect, it } from "vitest";
import {
  parseUnreleasedFixtureDefault,
  releaseShotModalRoute,
  stepApplies,
  unreleasedPresence,
} from "../scripts/uat/whats-new-state.ts";

const EMPTY = `# Changelog

## [Unreleased]

### Added

### Changed

### Fixed

## [1.8.11] - 2026-12-21

### Fixed

- **Old.** Published.
`;

const WITH_BULLET = `# Changelog

## [Unreleased]

### Added

- **A fresh bullet.** The gift should pulse.

## [1.8.11] - 2026-12-21
`;

describe("unreleasedPresence", () => {
  it("reads an empty [Unreleased] group as the quiet-gift state", () => {
    expect(unreleasedPresence({ markdown: EMPTY })).toEqual({
      hasUnreleased: false,
      source: "changelog",
      bulletCount: 0,
    });
  });

  it("reads a bullet in [Unreleased] as the pulsing-gift state", () => {
    expect(unreleasedPresence({ markdown: WITH_BULLET })).toEqual({
      hasUnreleased: true,
      source: "changelog",
      bulletCount: 1,
    });
  });

  it("lets the harness fixture force the bullet branch regardless of the real changelog", () => {
    expect(unreleasedPresence({ markdown: EMPTY, fixture: true })).toEqual({
      hasUnreleased: true,
      source: "fixture",
      bulletCount: 1,
    });
  });
});

describe("stepApplies", () => {
  it("selects exactly one branch for pulse and quiet steps", () => {
    expect(stepApplies({ whenUnreleased: true, hasUnreleased: true })).toBe(true);
    expect(stepApplies({ whenUnreleased: true, hasUnreleased: false })).toBe(false);
    expect(stepApplies({ whenUnreleased: false, hasUnreleased: false })).toBe(true);
    expect(stepApplies({ whenUnreleased: false, hasUnreleased: true })).toBe(false);
    expect(stepApplies({ whenUnreleased: undefined, hasUnreleased: false })).toBe(true);
  });

  it("fails loud on a malformed condition rather than silently guessing a branch", () => {
    expect(() =>
      stepApplies({ whenUnreleased: "true", hasUnreleased: true, id: "suite/step" }),
    ).toThrow(/when_unreleased must be a boolean/);
  });
});

describe("releaseShotModalRoute", () => {
  it("clicks the quiet settings gear then picks the tab when [Unreleased] is empty", () => {
    expect(releaseShotModalRoute({ hasUnreleased: false, intent: "whats-new" })).toEqual({
      button: "Focus Board settings",
      tab: "What's new",
    });
    expect(releaseShotModalRoute({ hasUnreleased: false, intent: "settings" })).toEqual({
      button: "Focus Board settings",
      tab: "Behavior",
    });
    expect(releaseShotModalRoute({ hasUnreleased: false, intent: "appearance" })).toEqual({
      button: "Focus Board settings",
      tab: "Appearance",
    });
  });

  it("clicks the pulsing gift then picks the tab when a bullet exists", () => {
    expect(releaseShotModalRoute({ hasUnreleased: true, intent: "whats-new" })).toEqual({
      button: "What's new",
      tab: "What's new",
    });
    expect(releaseShotModalRoute({ hasUnreleased: true, intent: "settings" })).toEqual({
      button: "What's new",
      tab: "Behavior",
    });
    expect(releaseShotModalRoute({ hasUnreleased: true, intent: "appearance" })).toEqual({
      button: "What's new",
      tab: "Appearance",
    });
  });

  it("fails loud on an unknown intent instead of guessing a toolbar button", () => {
    expect(() =>
      releaseShotModalRoute({
        hasUnreleased: false,
        intent: "nope" as "settings",
      }),
    ).toThrow(/unknown release-shot modal intent/);
  });
});

describe("parseUnreleasedFixtureDefault", () => {
  it("defaults off, reads an explicit true, and fails loud on a non-boolean", () => {
    expect(parseUnreleasedFixtureDefault({})).toBe(false);
    expect(parseUnreleasedFixtureDefault(undefined)).toBe(false);
    expect(parseUnreleasedFixtureDefault({ unreleasedFixture: true })).toBe(true);
    expect(() => parseUnreleasedFixtureDefault({ unreleasedFixture: "yes" })).toThrow(
      /defaults\.unreleasedFixture must be a boolean/,
    );
  });
});
