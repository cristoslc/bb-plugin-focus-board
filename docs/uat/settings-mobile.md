# UAT report

_Generated 2026-12-31T03:45:02.045Z by `npm run uat`._

## settings-mobile

Source: `tests/manual/uat-settings-mobile.yaml` · theme dark

| Step | Result | Detail |
| --- | --- | --- |
| At 390x844 the settings icon opens settings as a bottom sheet | pass | ✓ text visible: "Focus Board settings"; ✓ control present: "Focus Board settings sections" |
| The Appearance tab renders the wallpaper picker's controls and photo rotation copy | pass | ✓ text visible: "Wallpaper"; ✓ text visible: "Rotating wallpaper"; ✓ text visible: "royalty-free photo"; ✓ text visible: "Dim"; ✓ control present: "Wallpaper image url"; ✓ control present: "Wallpaper dim"; ✓ control present: "Wallpaper zoom" |
| Tapping a manual gradient wallpaper preset writes it and reveals the crop preview | pass | ✓ text visible: "Remove wallpaper"; ✓ control present: "Wallpaper viewport preview"; ✓ control present: "Wallpaper fit: letterbox" |
