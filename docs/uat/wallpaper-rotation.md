# UAT report

_Generated 2026-12-31T03:44:51.758Z by `npm run uat`._

## wallpaper-rotation

Source: `tests/manual/uat-wallpaper-rotation.yaml` · theme dark

| Step | Result | Detail |
| --- | --- | --- |
| The rotating-wallpaper offer shows on phone with photo attribution copy | pass | ✓ text visible: "Rotate your wallpaper?"; ✓ text visible: "royalty-free photo"; ✓ control present: "Rotating wallpaper color family"; ✓ text visible: "Keep my wallpaper" |
| Declining the rotating-wallpaper offer closes it | pass | ✓ text hidden: "Rotate your wallpaper?"; ✓ control absent: "Rotating wallpaper color family" |
| The Appearance tab lists the rotating wallpaper controls and photo copy | pass | ✓ text visible: "Rotating wallpaper"; ✓ text visible: "royalty-free photo"; ✓ text visible: "when Focus Board updates"; ✓ control present: "Rotating wallpaper enabled"; ✓ control present: "Rotating wallpaper color family"; ✓ control present: "Re-roll rotating wallpaper"; ✓ text visible: "Current pick:" |
| Turning rotation on applies a first photo pick with credit and source link | pass | ✓ text visible: "Current pick:"; ✓ text hidden: "Current pick: None"; ✓ control present: "Rotating wallpaper photo source" |
| Re-rolling picks another royalty-free photo from the family | pass | ✓ text visible: "Rotating wallpaper"; ✓ text visible: "Current pick:"; ✓ text hidden: "Current pick: None"; ✓ control present: "Rotating wallpaper photo source" |
| Closing settings shows the discreet photo credit on the phone board | pass | ✓ text hidden: "Focus Board settings"; ✓ control present: "Wallpaper photo credit" |
