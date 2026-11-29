# UAT report: wallpaper crop preview over the settings form (2026-11-29)

Filed as issue [#545](https://github.com/cristoslc/bb-plugin-focus-board/issues/545)
(`[Bug]: The wallpaper crop preview paints over the settings form at phone width`).

Report source: the operator's phone screenshot, copied byte for byte to
`docs/screenshots/issue-wallpaper-phone-20261129/operator-report.jpg`
(900x2000 JPEG, so about 412x915 CSS at a device pixel ratio near 2.18).

## What ran

```sh
npm ci
npm run build                                   # the harness loads dist/app.css
npx vite --config scripts/screenshot/vite.config.ts   # harness on :5173
node scripts/screenshot/repro-wallpaper-phone-overlap.mjs
```

The script (`scripts/screenshot/repro-wallpaper-phone-overlap.mjs`) drives the real
app in the screenshot harness at 412x915 with `isMobile` and `hasTouch` set,
opens the toolbar gear and the Appearance tab, taps the photo shuffle entry
`Picsum: focus-board-8` (the mountain-above-clouds photo in the operator's
screenshot), scrolls the sheet once so the wallpaper controls sit in the
window, and reads the geometry from the DOM. It repeats the same steps at
1280x800 as a control. It exits 0 only when the phone width reproduces the
overlap and the desktop control does not; this run printed `REPRODUCED`.

## What the run measured

Phone 412x915, photo wallpaper active:

| Reading | Value |
| --- | --- |
| Preview box | 356x221 at (26, 461) |
| Image box | 308x173 |
| Crop window | 308x684 at (50, 230) |
| Crop window height / image box height | 3.95 |
| Overhang above the image box | 255px |
| Overhang below the image box | 255px |
| URL field | 356x40; 308x40 covered; its center hit-tests as the crop window |
| Dim slider | 322x16; 300x16 covered; center blocked |
| Zoom slider | 188x16; 166x16 covered; center blocked |
| Fit row | 356x22; 308x22 covered; center blocked |
| Remove wallpaper row | 356x28; 308x28 covered; center blocked |
| Description right edge vs sheet right edge | 391 vs 412 (no horizontal overflow) |
| Picker scroll width vs client width | 372 vs 372 |
| Document scroll width vs viewport | 412 vs 412 |

Desktop 1280x800, same wallpaper, as the control:

| Reading | Value |
| --- | --- |
| Crop window height / image box height | 1.11 |
| Overhang below the image box | 10px |
| URL, Dim, Zoom, Fit, Remove | each center hit-tests to its own control |

Root cause the numbers point at: `WallpaperViewport` sizes the crop window from
`cropWindowOf`, which uses the *window's* aspect (412/915 on a phone) against the
image's (1920/1080). At "contain" the window is 3.95 times the image's height,
and nothing clips it: the image box carries no `overflow`, and the preview box
reserves only the 24px `VIEWPORT_RIM`. On the desktop dialog the window aspect
and the image aspect are close, so the same code stays inside.

## What did not reproduce

The screenshot's second reading, that the wallpaper description runs to the
sheet's right edge and reads clipped, did not reproduce at 412x915. The
description's right edge is at x 391 inside a 412px sheet, the document and the
picker have no horizontal overflow, and the text wraps at the sheet's own
padding. The operator's browser is an iPhone browser and the screenshot does not
carry its name or version, so a text-size or page-zoom difference there is not
ruled out.

## Frames

All under `docs/screenshots/issue-wallpaper-phone-20261129/`:

- `operator-report.jpg`: the operator's screenshot, as received.
- `phone-before-no-wallpaper.png`: 412x915, Appearance tab, no wallpaper active.
- `phone-after-photo-picked.png`: the sheet at the top of the picker after the
  photo is picked; the crop window already leaves the preview box.
- `phone-after-photo-picked-tail.png`: the sheet scrolled to the URL field, Dim,
  Fit and Remove rows, which the crop window covers. This frame matches the
  operator's screenshot.
- `phone-overlap-closeup.png`: the same state clipped to the crop window's span.
- `desktop-control.png`: 1280x800, the same wallpaper, the dialog's contained
  preview with every control below it reachable.
- `evidence.json`: every measurement above, per state.

## Limits

- The harness renders the real plugin app against a mocked SDK, so the board's
  own data is simulated. The wallpaper document, the picker, the preview math and
  the compact sheet are the shipped code.
- The installed host was not driven for this report: picking a wallpaper writes
  the plugin's wallpaper setting on the operator's install.
- The existing `settings-mobile` UAT suite passes at 390x844 because it asserts
  the picker's width and the sliders' reachability after a scroll, and never
  measures the crop window's own box against its siblings.
