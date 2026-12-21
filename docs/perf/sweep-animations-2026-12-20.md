# What a bulk sweep's animations cost, and the run-level gate (2026-12-20)

The operator asked, on 2026-12-20: "when sweeping large numbers of cards (e.g., archiving 50+ cards in Done) then do we need to suspend animations or something to improve performance? I don't want to completely give up the feedback, but it's not that informative at that scale until the whole operation is done. ditto sliding to fit in cards, etc."

The short answer splits by sweep arm, and the measurement surprised the premise:

- **Moving cards to Done (the idle arm, where the lane transports play) is a real animation storm on a dense board.** A 49-card sweep beside 1,300 Done cards took **1,041ms** wall at **16.9 fps** with **8.5 long tasks / 536ms** with the shipped zoom transport (`cardTransport: "zoom"`), versus **572ms** wall at **35.6 fps** and **0 long tasks** with no transport. Teleport (the dissolve, with its 1,316 glint animations) took **1,094ms** at **15.1 fps** and **9 / 602ms** long tasks. After the change the same dense sweep runs at **583ms**, **33.3 fps**, **0 long tasks**, and **0 WAAPI animations**.
- **Archiving from Done plays no lane transport at all.** The planner only animates a card that moves from one lane to another; an archived card vanishes, so the archive arm ran **0 WAAPI animations** in every config. Animated versus `cardTransport: "none"` was identical: 52 cards on the dense Done column took **2,015ms vs 2,007ms**, both at **48 fps** and **2 long tasks / ~130ms**; on a sparse board both took **~910ms**, **60 fps**, **0 long tasks**. Its 2s on the dense board is the per-card board pass (52 sequential host actions), not animation.
- **Reduced motion alone is not enough.** With `prefers-reduced-motion: reduce` the WAAPI keyframes and glints do not start, but the board still plans, renders, and tears down every transport, so the 49-card dense sweep still took **914ms**, **21.4 fps**, and **39 commits** versus **572ms**, **35.6 fps**, and **15 commits** with `none`. The gate must skip transport planning for the run, not just its visuals.

## The probe and fixtures

Probe: `scripts/perf/sweep-animations.mjs` (committed). It boots the screenshot harness in the production build, same profile as `sweep-latency.mjs` (`npx vite build --config scripts/screenshot/vite.probe.config.ts` and `vite preview` on port 5174), with `rpcLatency=15` and `metaScanMs=1.5`. It seeds the harness through the URL:

- `?scale=90&done=1300` (`idle-24-dense`) and `?scale=200&done=1300` (`idle-50-dense`): `SIM_BULK_THREADS` put 23 and 49 eligible cards in Idle · A while ago beside 1,300 Done cards (`SIM_BULK_DONE_THREADS`). The idle arm marks six cards Done per state write (`SWEEP_BATCH_CONCURRENCY = 6`), so each card relocates idle → Done and plans a lane transport.
- `?done=50` (`done-50`) and `?done=1300&doneEligible=50` (`done-dense`): 52 Done cards past the 2-day archive threshold, on a sparse board and inside a 1,300-card Done column. `?doneEligible=50` is the new harness knob that stamps only the first 50 bulk Done cards past threshold and the rest 6h old, so a 50-card archive sweep runs beside dense Done content. `SIM_BULK_DONE_RECORDS` supplies the Done stamps the existing `?done=N` density fixture lacked; `?cardTransport=zoom|teleport|none` seeds the Appearance preference.
- The harness's mock `threads.archive` now pays the modeled `?rpcLatency=` wait too, so a Done archive sweep is a sequence of per-card commits like a live host instead of one microtask batch. At the default `rpcLatency=0` (UAT and screenshots) it is unchanged.
- Each cell records rAF frame gaps during the run (click → running pill gone) and through a 1.1s post-run drain, long tasks, wall time, every `Element.animate` call classified (wipe-out, wipe-in, grow, collapse, spark, with layout vs paint properties), CSS `transitionrun`/`animationstart` events, React commit count through the DevTools hook, CDP `LayoutDuration`/`RecalcStyleDuration`/`LayoutCount`, and a per-frame lane timeline of cards, ghosts and arrivals.

Raw output, median of three runs after a discarded warm-up on this machine (four runs per cell in the JSON):

- Before: `docs/perf/sweep-animations-before-prod-2026-12-21T02-23-20-058Z.json`
- After: `docs/perf/sweep-animations-after-prod-2026-12-21T02-36-31-845Z.json`

Repro: `npm run build`, `npx vite build --config scripts/screenshot/vite.probe.config.ts`, `npx vite preview --config scripts/screenshot/vite.probe.config.ts &`, then `HARNESS_URL=http://localhost:5174/ node scripts/perf/sweep-animations.mjs`.

## The 50-card numbers

### Idle → Done, 49 eligible cards beside 1,300 Done cards (`idle-50-dense`)

| Config | WAAPI animations | Run fps (median) | Long tasks (count / total, max) | Wall | React commits | Layout duration | Recalc style |
|---|---|---|---|---|---|---|---|
| `zoom` before (shipped default) | 200 (100 layout) | **16.9** | **8.5 / 536ms**, max 81ms | **1,041ms** | 32 | 64ms | 287ms |
| `teleport` before (dissolve + glints) | 1,763 (~100 layout) | **15.1** | **9 / 602ms**, max 95ms | **1,094ms** | 33.5 | 64ms | 353ms |
| `none` before | 0 | 35.6 | 0 / 0ms | 572ms | 15 | 14ms | 138ms |
| `reduced` before (no WAAPI, still planned) | 0 | 21.4 | 0 / 0ms (6 frames >50ms) | 914ms | 39 | 19ms | 281ms |
| `zoom` after | **0** | **33.3** | **0 / 0ms** | **583ms** | 15.5 | 14ms | 145ms |
| `teleport` after | **0** | **35.7** | **0 / 0ms** | **579ms** | 15.5 | 14ms | 138ms |
| `none` after | 0 | 35.0 | 0 / 0ms | 568ms | 16.5 | 13ms | 139ms |
| `reduced` after | 0 | 28.1 | 0 / 0ms | 547ms | 19 | 14ms | 147ms |

The sparse board shows the same ranking with less board cost behind it: at 49 eligible cards with no Done density (`idle-50`), `zoom` was 342ms / 56.5 fps / 0 long tasks before vs 199ms / 60 fps after; `teleport` was 558ms / 32.1 fps before vs 205ms / 60.4 fps after. At 23 cards on a sparse board (`idle-24`), `teleport` was 169ms / 48.3 fps with 736 animations before and 114ms / 60.7 fps with 0 after.

### Done → archive, 52 eligible cards (`done-dense`, `done-50`)

| Config | WAAPI animations | Run fps | Long tasks | Wall |
|---|---|---|---|---|
| `done-dense` `zoom` before | 0 | 48.3 | 2 / 130ms, max 79ms | 2,015ms |
| `done-dense` `none` before | 0 | 47.8 | 2 / 129ms, max 78ms | 2,007ms |
| `done-dense` `zoom` after | 0 | 47.8 | 2 / 130ms, max 82ms | 2,026ms |
| `done-dense` `none` after | 0 | 47.6 | 2 / 130ms, max 78ms | 2,039ms |
| `done-50` all four configs (sparse) | 0 | 60.0 | 0 / 0ms | ~906-911ms both before and after |

An archive card disappears rather than relocating, so `planLaneTransports` never plans a move for it. The dense archive's ~2s is 52 sequential `threads.archive` actions at 15ms each plus one full board pass per action: ~56 commits, ~530ms of recalc style, 2 long tasks around 80ms. The archive arm stays sequential by design because it drives the host sidebar's single-slot action (`lib/sweep.ts` comment above `SWEEP_BATCH_CONCURRENCY`); batching it is a different fix with its own host-contract question, and the animation gate does nothing there (correctly).

## What the eye saw at 6, 24 and 50 cards

Frame captures from the pre-change build (`/tmp/fb-frames-before`, production harness, 2600×900, dense Done board, 15ms modeled latency):

- **~6-8 cards (one batch):** one wave. Every eligible card in the lane gets its ghost and arrival at once (8 ghosts/arrivals at the first frame), the dissolve plays together for ~350ms, then the lane is clear. Per-card feedback reads as one useful "the lane moved" gesture.
- **24 cards (23 eligible, four batches):** the four batches commit 105ms, 195ms, 297ms and 380ms after the click on the dense board (16ms apart on the sparse board, essentially one burst). Because the zoom arrival lasts 320ms and the dissolve 520ms, wave two starts before wave one finishes; the timeline peaks at **23 simultaneous ghosts and 23 arrivals** at ~650ms, and they all finish together near 1s. One mid-run frame shows the idle lane full of half-blurred fading cards while the Done lane's new cards fade in at the same time. The four waves do not read as four steps with useful progress; they read as one continuous dissolve cloud. It is not a stall (the pill keeps counting), but the per-card animation adds no information that the pill does not already carry.
- **50 cards (49 eligible, nine batches):** waves at 111ms, 212ms, 328ms, 421ms, 654ms, 766ms, 858ms, 948ms and 1,144ms; peak 24 ghosts/arrivals with zoom and 42 with teleport; the idle lane's ghosts and the Done lane's incoming ghosts blur over each other for the whole ~1.1s run and the tail reaches ~1.3-1.5s. On teleport the ~1,550 extra glint animations made a mid-run frame visibly smeared. Individual cards cannot be followed; the moving blur is just noise around a board that is repainting under it.

So the operator's read holds: per-card feedback stops being informative well before 50 cards. It is already mostly noise at 24, and at 50 the pill's `N of M` count and the final notice are the only legible progress.

## Separating the dissolve wipes from the neighbour slide/collapse

Each transport plans four WAAPI animations per moved card:

- paint/compositor wipes on the card (opacity/filter for the dissolve, opacity/transform for zoom) on the ghost and arrival, 2 per card;
- layout animations on the slots: `maxHeight` grow on the arriving slot (180ms dissolve / 320ms zoom) and `maxHeight` collapse on the old ghost slot (200ms / 320ms), 2 per card. Those two are the "neighbour slide to fit" — the cards below a slot move as its `maxHeight` animates;
- the teleport dissolve also starts 14 glint `Element.animate` calls per phase (28 per card, ~1,550 across the 49-card run).

The attribution from the dense 49-card run:

- **Transport planning/state churn is the largest term.** `none` ran in 15 commits and 572ms with no long tasks; `reduced` (no WAAPI at all, but the same planned ghost/arrival nodes and phase timers) ran in 39 commits and 914ms; zoom ran in 32 commits and 1,041ms with 536ms of long tasks. The extra transport state writes re-render the whole 1,600-card board several times per batch (play added, arrival settled, ghost collapsed, ghost removed).
- **The slide/collapse layout animations add real but smaller cost.** Dense run LayoutDuration went 14ms → 64ms and RecalcStyleDuration 138ms → 287ms for zoom, and max frame gap reached ~90-100ms with 9-10 frames over 50ms; at 24 cards on the dense board the zoom run had 6 long tasks / 340ms versus 0 with none. The grow/collapse `maxHeight` keyframes force layout each frame across the lane's neighbours; they are not the majority of the 536ms long-task total.
- **The wipes/glints add paint and style work on top.** Teleport raised RecalcStyleDuration from 287ms (zoom) to 353ms and lowered fps from 16.9 to 15.1; its ~1,560 extra glint animations are extra WAAPI calls with no useful read at this scale.
- **CSS `transition-[height]` did not fire in the Focus-view sweeps.** The transition-event census saw only `opacity` (card hover/armed treatment), `background-color`/`color` (pill hover) and the pill spinner `animationstart`. `transition-[height]` exists only in `components/parent-lane-board.tsx` (rail rows and row bands, plus `transition-[width]` on the trailing spacer; `components/thread-card.tsx` has no height transition). The Parent view's sweep rows do have those transitions, so the change suppresses them for a bulk run too, though no Focus-view capture exercises them.

## The change

The sweep run is now the animation unit, gated at the existing `TRANSPORT_BATCH_CAP = 12`:

- `components/card-transport.ts`: `sweepSuppressesTransport(sweepRun)` returns true when a live run's frozen candidate total is `> TRANSPORT_BATCH_CAP`. Twelve matches the batch cap's own meaning ("a handful of cards keep the effect"; above it a whole-board wipe reads as chaos) and the per-commit cap already failed to see a run split into six-card commits. A small sweep of 12 or fewer keeps today's dissolve; a single card move has no live run and is untouched.
- `components/board.tsx`: a latched `sweepSuppressRef` sets while a bulk run is live and stays set for the commit that turns the run off, because the final batch's state write and `setSweepRun(null)` can land in one React render. That trailing commit is why a run that crosses the threshold and a fast-finishing bulk run do not leave one lone dissolve at the end. While latched, the lane-diff effect advances its snapshots (so the first move after the run dissolves normally) but skips planning, and clears any transport already in flight instead of letting it finish inside the run. No ghost, no arrival clip, no grow/collapse WAAPI, no neighbour slide.
- `components/parent-lane-board.tsx`: the same helper suppresses the rail/band `transition-[height]` and spacer `transition-[width]` classes for a bulk run, so Parent-view rows settle without a 200ms slide parade.
- Feedback stays where it already lived: the running pill's `done of total` count, the active-card throbber, and the final notice. Nothing new was added; the pill carried the run in every capture and the per-card dissolve was redundant at this scale.
- `cardTransport: "none"`, `prefers-reduced-motion` and the manual reduce notch keep their existing behavior; for a bulk run they now land on the same suppressed path, and for small moves they are unchanged.

## Tests and evidence

- New `tests/board-sweep-bulk-transport.test.tsx`: threshold helper boundary (12 animates, 13 suppresses); 20-card bulk run plays zero transports across four commits and still moves the cards; trailing commit after a bulk run stays suppressed and the next single move dissolves; mid-flight threshold crossing clears the in-flight play and leaves no lone dissolve; a pre-existing live transport is cleared when a bulk run starts; a 12-card run still plays ghost/arrival/clipped slot; a single isolated move still dissolves.
- New parent-lane assertion in `tests/parent-lane-sweep.test.tsx`: bulk run drops `transition-[height]` on rail rows and bands, small run keeps them.
- Existing `board-transport`, `board-transport-zoom`, `card-transport`, `board-sweep-run`, `sweep`, `parent-lane-sweep`, `lane-header-menu`, `app-sweep-batch` suites pass unchanged; no existing assertion was changed.
- Harness capture: `scripts/screenshot/capture-sweep-bulk.mjs` writes mid-run and after-state shots plus `docs/uat/sweep-bulk-evidence.json` under `docs/uat/` (`sweep-bulk-idle-50-mid.png`, `sweep-bulk-idle-50-after.png`, `sweep-bulk-done-50-mid.png`, `sweep-bulk-done-50-after.png`), with the queries and fixtures named in `docs/uat/sweep-bulk.md`.

## What the measurement changed about the plan

The commission assumed a 60-card Done archive lands as ten batches of six, each playing six dissolves. Measured on this tree, the Done archive arm is the strictly sequential `archive` destination, and archived cards vanish without ever entering the transport planner; it plays zero animation, animated or not. The transport storm belongs to the idle-to-Done arm (destination `done`, batched six per write), and that is what the gate fixes. The Done archive's 2s on a dense column is the board's per-card reconciliation and was not touched; if that becomes the next complaint, batching that arm is a host-contract change to weigh separately.
