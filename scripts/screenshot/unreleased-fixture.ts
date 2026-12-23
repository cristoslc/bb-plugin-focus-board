/**
 * Harness-only [Unreleased] fixture: one bullet so a UAT suite can exercise
 * the "bullet exists, so the gift pulses and deep-links" branch on any tree,
 * including a post-re-arm dev tree whose real CHANGELOG [Unreleased] group is
 * empty. scripts/screenshot/vite.config.ts aliases this module over
 * lib/unreleased-changelog.generated only when the UAT runner starts the
 * harness with FOCUS_BOARD_UAT_UNRELEASED_FIXTURE=bullet, so release shots
 * and every other suite still read the real generated group.
 */
export const UNRELEASED_ITEMS: readonly {
  text: string;
  children: string[];
  group?: string;
}[] = [
  {
    text: "**Fixture unreleased bullet.** The gift transition stays tested between releases.",
    children: [],
  },
];
