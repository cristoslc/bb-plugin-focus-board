# UAT report

_Generated 2026-12-23T04:45:26.122Z by `npm run uat`._

## whats-new-unreleased

Source: `tests/manual/uat-whats-new-unreleased.yaml` · theme dark

| Step | Result | Detail |
| --- | --- | --- |
| A bullet in [Unreleased] makes the gift pulse | pass | ✓ what's-new button present; ✓ what's-new unseen (pulsing gift) |
| The pulse click deep-links to What's new and shows the unreleased bullet | pass | ✓ what's-new button present; ✓ what's-new seen (quiet gear); ✓ settings modal selected tab "What's new"; ✓ what's-new modal open; ✓ text visible: "Fixture unreleased bullet."; ✓ text visible: "Recent changes since you last looked." |
| Opening the feed clears the pulse and keeps the gear | pass | ✓ what's-new button present; ✓ what's-new seen (quiet gear); ✓ what's-new modal closed |
| Opening the same unreleased fingerprint keeps the gift quiet | pass | ✓ what's-new button present; ✓ what's-new seen (quiet gear) |
