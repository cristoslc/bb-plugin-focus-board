# Wallpaper crop preview over the settings form (2026-11-29)

Evidence for the phone bug filed on 2026-11-29: at 412x915, picking a photo
wallpaper paints the crop preview's window over the URL field, the Dim slider,
the Fit control and the Remove wallpaper row. Issue
[#545](https://github.com/cristoslc/bb-plugin-focus-board/issues/545).

- `operator-report.jpg`: the operator's screenshot (900x2000, about 412x915 CSS).
- `phone-before-no-wallpaper.png`: the Appearance tab before a wallpaper is picked.
- `phone-after-photo-picked.png`: after tapping `Picsum: focus-board-8`.
- `phone-after-photo-picked-tail.png`: scrolled to the covered controls; this is
  the state in the operator's screenshot.
- `phone-overlap-closeup.png`: clipped to the crop window's span.
- `desktop-control.png`: 1280x800, the same wallpaper, contained by the dialog.
- `evidence.json`: the boxes, overlaps, hit tests and overflow readings.

Reproduce with `node scripts/screenshot/repro-wallpaper-phone-overlap.mjs`
(harness on :5173; run the full write-up in
`docs/uat/wallpaper-settings-phone-20261129.md`).
