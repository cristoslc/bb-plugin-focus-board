# UAT report

_Generated 2026-12-31T00:58:41.652Z by `npm run uat`._

## wallpaper-rotation

Source: `tests/manual/uat-wallpaper-rotation.yaml` · theme dark

| Step | Result | Detail |
| --- | --- | --- |
| The rotating-wallpaper offer shows on phone | pass | ✓ text visible: "Rotate your wallpaper?"; ✓ control present: "Rotating wallpaper color family"; ✓ text visible: "Keep my wallpaper" |
| Declining the rotating-wallpaper offer closes it | pass | ✓ text hidden: "Rotate your wallpaper?"; ✓ control absent: "Rotating wallpaper color family" |
| The Appearance tab lists the rotating wallpaper controls | pass | ✓ text visible: "Rotating wallpaper"; ✓ control present: "Rotating wallpaper enabled"; ✓ control present: "Rotating wallpaper color family"; ✓ control present: "Re-roll rotating wallpaper"; ✓ text visible: "Current pick:" |
| Turning rotation on applies a first pick from the selected family | pass | ✓ text visible: "Current pick:"; ✓ text hidden: "Current pick: None" |
| Re-rolling picks another bundled wallpaper from the family | pass | ✓ text visible: "Rotating wallpaper"; ✓ text visible: "Current pick:"; ✓ text hidden: "Current pick: None" |
