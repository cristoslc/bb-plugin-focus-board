# Horizontal scroll in Parent view: a ten-point high-FPS pass and the motion analysis behind "extremely janky"

Run date 2026-12-08, thread `thr_g2evbfkrc2`, on the Parent (ruler + wrap) board rendered by the screenshot harness (`?groupBy=parent&scale=300`: 55 lanes, 114 cards, 440 bands, 2,851 DOM nodes, 10,184px of horizontal travel).

The question was narrow. Pan horizontally, sample ten points along the board's travel, and say which shipped features make the experience fail. The short answer is that the frames are mostly on time and the *motion* is what fails. Every gesture ends with the board teleporting up to 207px backward, and when the cursor rests over a card the frame rate drops to 52-56fps because every card on the board restarts a CSS transition on each hover swap.

## How it was measured

- **Driving.** One wheel event per 8ms, sized for a constant 900px/s pan, through CDP `Input.dispatchMouseEvent` (`mouseWheel`) for desktop and `Input.dispatchTouchEvent` for phone. That is the event stream a trackpad and a finger produce, not a synthetic jump to an offset.
- **Reading.** A rAF sampler (frame time, `scrollLeft`, locked lane), a long-task observer, a layout-shift observer, a mutation census, React commit timestamps, `getBoundingClientRect`/offset read counters, and Chrome's cumulative Performance counters (Task, Script, Layout, RecalcStyle) delta'd per window.
- **Splitting.** Each of the ten stops is measured twice: the **moving** window (the gesture) and the **rest** window (1,600ms after the last wheel event), so the gesture and the settle-and-re-lock machinery that follows it get separate bills.
- **Attribution.** Each feature is switched off in CSS and the identical ten stops are re-driven: the sticky rail, the sticky lane headers, band and spacer transitions, card transitions, keyframe animations, offscreen lane containment, paint effects. Plus a pointer-position control (cursor over a card versus cursor over the rail) and a CPU-throttled cell.
- **Machine.** Headless Chrome, ANGLE Metal renderer on an M3 Pro. Idle baseline in every cell was 60.0fps with 16.7ms frames, so a drop measured here is a real drop and not a throttled headless clock.

## The ten points

Desktop window 1440x900, board scroller 1440x851, cursor parked over a card, 10 stops at 1,132px each (5.2 ruler-card widths apart).

| stop | reached px | moving fps | p95 frame | dropped frames | style ms | layout ms | post-gesture motion | that jump lands at | CLS |
|---|---|---|---|---|---|---|---|---|---|
| 0 | 0 | (no travel) | — | 0 | 0 | 0 | 0px | — | 0 |
| 1 | 960 | 59.2 | 16.8 | 1 | 10.0 | 8.9 | -172px | 247ms | 0.016 |
| 2 | 2,080 | 60.0 | 16.7 | 0 | 4.4 | 1.2 | -183px | 247ms | 0.013 |
| 3 | 3,200 | 59.3 | 16.8 | 1 | 5.1 | 1.3 | -183px | 218ms | 0.013 |
| 4 | 4,480 | 59.3 | 16.7 | 1 | 5.5 | 1.3 | -38px | 222ms | 0.013 |
| 5 | 5,600 | 60.0 | 16.7 | 0 | 4.9 | 1.2 | -58px | 247ms | 0.013 |
| 6 | 6,720 | 59.2 | 16.8 | 1 | 4.1 | 1.1 | -61px | 221ms | 0.013 |
| 7 | 7,840 | 60.0 | 16.8 | 0 | 4.9 | 1.2 | -81px | 231ms | 0.013 |
| 8 | 8,896 | 60.0 | 16.7 | 0 | 15.7 | 9.5 | -156px | 242ms | 0.038 |
| 9 | 9,860 | 60.0 | 16.7 | 0 | 1.4 | 0.1 | 0px | — | 0 |

Across the nine travelling stops: 4 dropped frames total, one main-thread task at or over 16.7ms in a 12.9-second sweep, and 932px of movement the operator never asked for, every one of them a single-frame jump between 215ms and 265ms after the last wheel event.

## Finding 1: the pan itself is not where the jank lives on a fast machine

At 1440x900 the gesture holds 59.2-60.0fps with 16.7ms frames, and the trace shows 1,439ms of main-thread work across 12.9s (22.5%), of which hit testing takes 448ms, JS 329ms, pre-paint 204ms and paint 77ms. There is no layout storm during the pan: the 114 layouts and 114 style recalcs all land in *one* task (Finding 4), not per frame.

So "the frames stutter while I drag" is not reproducible at this board height on this machine. What is reproducible, and what changes with the window, is below.

## Finding 2: card hover transitions are the frame-drop mechanism, and they depend on where the cursor sits

First, the width/height isolation (four-stop runs, cursor over a card). Width is not the variable.

| window | board scroller | moving fps | dropped frames | style recalc |
|---|---|---|---|---|
| 1280x900 | 1280x811 | 59.7 - 60.0 | 1 | 20ms |
| 1600x900 | 1600x851 | 60.0 - 60.0 | 0 | 18ms |
| 1440x700 | 1440x651 | 53.9 - 57.1 | 56 | 357ms |
| 1440x900 | 1440x851 | 59.2 - 60.0 | 4 | 51ms |

Then the feature ladder at the height where it reproduces (ten stops, cursor over a card):

| cell | moving fps | dropped frames (9 pans) | style recalc |
|---|---|---|---|
| 1440x700, cursor over a card | 51.6 - 55.1 | 71 | 30 - 73ms per stop |
| 1440x700, cursor over the rail (no card can be hovered) | 59.2 - 60.0 | 2 | 4 - 17ms per stop |
| 1440x700, card transitions off | 59.2 - 60.0 | 2 | ~17ms per stop |
| 1440x700, all transitions off | 60.0 - 60.0 | 0 | — |
| 1440x700, keyframe animations off (transitions kept) | 52.2 - 56.4 | 64 | — |
| 1440x700, band + rail-row transitions off | 54.2 - 56.9 | 55 | — |
| 1440x700, spacer transition off | 52.9 - 55.8 | 67 | — |
| 1440x700, section + lane-header transitions off | 54.5 - 57.1 | 51 | — |

Only the card-level transitions matter. The mechanism, stated by the hover census (`scripts/perf/hscroll-hover-census.mjs`, 80 samples at 50ms through a 1,800px pan):

- the hovered card changes **18 times** during the pan, because content slides under a stationary cursor;
- **112 card transitions are running simultaneously** while it does (117 at peak, against 114 cards on the board), and they only fall to zero once the board comes to rest and the pointer stops landing on new cards;
- the style-recalc census agrees: 692 `UpdateLayoutTree` events totalling 315ms per 12.9s sweep at 1440x700, versus none in the top events once card transitions are off, and 30,961 JS function calls versus 9,223.

The feature responsible is the card spotlight rule in `components/card-spotlight.ts`. Its arm is `[data-parent-board]:has(div[data-thread-card]:hover) div[data-thread-card]:not(:hover):not([data-spotlight-immune])`, which sets `opacity: 0.7` with `transition-delay: 300ms; transition-duration: 300ms`, and the card itself carries the long property transition list at `components/thread-card.tsx:1700` (color, background, border, outline, text-decoration, opacity, fill, stroke). Every hover swap re-arms the rule for all ~112 other cards, so with the cursor parked on the board the whole board is permanently mid-fade while you scroll. Park the cursor over the sticky rail and the same gesture is a clean 60fps.

Why the frame drops appeared at a 651px scroller and not at 851px is not proven here. The transition work is the same in principle at both heights; what changed is how much of it lands per frame. Treat the height as a threshold observed on this machine, not as an established mechanism.

## Finding 3: every gesture ends with a hard backward jump

Nothing drives the scroller in the rest window, so every movement there is the app's own. Ten pans produced 932px of it, always opposite to the pan, always in one frame, 215-265ms after the last wheel event:

- separations of 38, 58, 61, 81, 156, 172, 183, 183px at stops 1-8, and not one of them animated;
- the nibble pass (`HS_NIBBLE=1`, 150px in-lane pans at each of the ten stops) is worse: **19 of 20 pans moved after the finger stopped**, **10 of 20 landed back at exactly the pixel they started from**, and the worst single-frame jump was **598px**;
- the timing is the app's own schedule, not the reader's: `onScroll` starts a 200ms settle timer, `settle()` calls `beginGlide()`, and `beginGlide()` takes the `pinIsInstant` branch (`el.scrollLeft = target`) whenever the predicted flush sits behind the current offset, which is exactly the case that arises when a pan ends past the lane's flush point.

So a small nudge is silently undone, and a nudge that ends just inside the previous lane's grab range is answered with a teleport of up to 598px. This is the behaviour that reads as "the board fights me", and it happens on every viewport width where lane snapping is on.

Phone is the control that confirms it. At 390x844 the board disables snap-to-scroll (`laneOverflowsViewport`), the ten stops ran at 60fps with 1 dropped frame, the post-release motion is native momentum travelling *in the pan's direction* (8 to 20px per frame across 7 to 9 decaying frames, about 80px of coast per pan), and CLS was 0.

## Finding 4: the re-lock re-renders every lane, in one 53ms task

`computeParentLaneLayout` derives the shared band heights from the locked lane (`lockedColumnsFor` and the band-height loop at `components/parent-lane-layout.ts:175`), then derives every context lane's column count from those band heights (`contextColumnsFor`). Moving the lock therefore changes band heights, which changes lane widths, which changes every lane's cell grid. The recut (`assign()` at `components/parent-lane-board.tsx:574`) re-cuts the whole board in one React commit, and `captureCardRects` measures every card's rect before it.

The trace shows what that costs: a single **53.4ms** main-thread task containing **3 function calls, 114 `UpdateLayoutTree` events and 114 `Layout` events**, one per card on the board, at the moment the lock moves. The rest window also picks up 0.013 to 0.039 of unrequested layout shift per stop (0.124 to 0.135 CLS over ten stops), which is the content resizing and shifting under the operator as the lock is reassigned.

At 1440x900 that one freeze is survivable. On a 4x CPU-throttled run of the same desktop cell, the pan falls to 53.2-55.2fps with 70 dropped frames moving and 86 dropped in the rest windows, and total JS for the ten pans rises from 1,055ms to 3,209ms. The recut and the settle are the parts that degrade first on a slower machine.

## Feature ledger

Per 12.9-second traced sweep at 1440x900, cursor over a card: main thread busy 2,913ms (22.5%), worst task 53.4ms. Switching a feature off and re-driving the same ten stops:

| feature | what it costs | evidence |
|---|---|---|
| Card hover transitions (spotlight recede plus the card's property list) | 51.6-55.1fps becomes 59.2-60.0fps at 651px scroller height; 315ms/12.9s of style recalc; 112-117 simultaneous transitions | pointer over rail is 60fps; `no-card-transition` drops 71 dropped frames to 2 |
| Instant backward re-pin (`pinIsInstant`) and the post-pin drift correction | 38-207px single-frame jumps on 8 of 9 pans; up to 598px on a 150px nibble | rest-window motion census, nibble pass |
| Board-wide recut (shared band heights driven by the locked lane) | one 53.4ms task, 114 restyles and 114 layouts per lock change; 0.013-0.039 CLS per stop | trace child breakdown of the worst task |
| Sticky lane headers (55 of them) | top-level task time falls from 905ms to 758ms per 12.9s sweep at 1440x900, and main-thread busy from 13.8% to 11.6% | `headers-unsticky` trace |
| Sticky row rail | no measurable frame cost, but the re-pin correction reads the rail's `getBoundingClientRect().right`, so un-sticking it turns the drift fix into a 22,244px runaway | `rail-unsticky` |
| 200ms band-height and spacer-width transitions | no measurable frame cost on their own (51-67 dropped frames remain with them off) | targeted ablations |
| Keyframe animations (dot pulses) | no measurable frame cost during the pan | `no-animations` keeps 52-56fps |
| Offscreen lane containment (not shipped) | ~105ms/12.9s of main-thread work | `lanes-contained` |
| Wheel hit testing over 2,851 nodes | 448ms of the sweep's 2,913ms of main-thread busy at 1440x900, second only to the JS | trace `HitTest` |

## What to change, in order of measured effect

1. **Do not run the spotlight recede while a pan is in flight.** The board already knows it is panning (`released`). Gating the `:has(:hover)` arm on "not panning" stops 112 transitions from restarting on every hover swap, and it is the difference between 52fps and 60fps in the cell that reproduces the report. The hovered card's own hover styling can keep its transition; one card animating is not a frame budget problem.
2. **Make the re-pin continuous, and stop re-pinning what the operator just did.** `pinIsInstant` writes `scrollLeft` in one frame for every backward correction, and the settle fires on 150px pans that never left the locked lane. A deadzone (no re-pin when the pan stayed within the locked lane's own width) plus a duration-matched glide would remove both the teleport and the "nudge is undone" behaviour.
3. **Cut the recut's scope.** Only the lanes whose `laneWidths` actually change need new cells, and only the bands whose height actually changes need a new height. Memoizing per-lane layout, or decoupling band height from the locked lane, turns a 53ms all-board commit into a few-lane commit. This is what protects slower machines, where the measured pan is already 53fps.
4. **Keep the sticky rail's measurement coupling in mind.** The rail is cheap to paint, but the drift correction depends on its pinned position, so any change to stickiness needs that correction re-derived rather than patched.

## Reproduce

```bash
npm ci
npm run build                                   # the harness loads dist/app.css
node scripts/perf/hscroll-fps.mjs               # ten stops, desktop, baseline
HS_CASES=desktop,w1440h700 HS_ABLATIONS=baseline,no-card-transition HS_STOPS=10 HS_NIBBLE=1 HS_TRACE=1 \
  node scripts/perf/hscroll-fps.mjs             # the attribution run
HS_CASES=w1440h700 HS_POINTER=rail HS_STOPS=10 node scripts/perf/hscroll-fps.mjs   # pointer control
HS_CPU_THROTTLE=4 HS_CASES=desktop node scripts/perf/hscroll-fps.mjs               # slower machine
node scripts/perf/hscroll-hover-census.mjs      # hover swaps and simultaneous transitions
node scripts/perf/hscroll-report.mjs docs/perf/hscroll-fps-*.json                  # the tables above
```

Evidence files for this analysis, all under `docs/perf/`:

- `hscroll-fps-2026-12-08T05-01-18-058Z.json`: the ten-point pass, the card-transition ablation, the nibble pass, and the main-thread traces.
- `hscroll-fps-2026-12-08T05-06-44-002Z.json`: the rail-pointer control.
- `hscroll-fps-2026-12-08T05-07-33-715Z.json`: phone touch.
- `hscroll-fps-2026-12-08T05-08-19-870Z.json`: 4x CPU throttle.
- `hscroll-fps-2026-12-08T04-51-21-279Z.json`: width/height isolation.
- `hscroll-fps-2026-12-08T04-41-37-774Z.json`, `...T04-55-17-192Z.json`, `...T04-56-59-256Z.json`, `...T04-58-12-643Z.json`: the ablation ladders.
- `hscroll-hover-census-2026-12-08T05-10-21-841Z.json`: hover swaps and simultaneous card transitions.

Raw Chrome traces are not committed (tens of megabytes per sweep). The probe summarizes them and deletes them, so a re-run reproduces the table rather than a stored blob.

## Caveats

- Headless Chrome on a Metal GPU. Absolute frame costs will differ on the operator's machine; the ablation deltas and the motion measurements are what carry over.
- The harness board is a 55-lane fixture whose lanes keep most cards behind `+N more` chips, so the DOM is 2,851 nodes. A live board with a thread pane open, wallpaper, and a larger visible card count will be heavier, and Finding 4's 53ms commit will grow with the card count.
- Layout-shift scores are Chrome's own; the 0.013-per-stop figure is unrequested shift only, which is the part the operator did not ask for.
- The height threshold in Finding 2 (drops at a 651px scroller, clean at 811-851px) reproduced in every repeat run of those cells, but no mechanism for it was established, so it is reported as an observation.
