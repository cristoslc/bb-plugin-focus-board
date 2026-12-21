# Bulk sweep capture: mid-run and after state

Harness capture of the bulk-sweep animation gate, produced by `scripts/screenshot/capture-sweep-bulk.mjs` against the production harness (`HARNESS_URL=http://localhost:5174/`, 2600×1080, default dark theme). Both runs use `rpcLatency=15` and `cardTransport=zoom` (the shipped default) through the `?cardTransport=` harness seed. Raw readings are in `docs/uat/sweep-bulk-evidence.json`.

## 1. Idle → Done across a dense board (`sweep-bulk-idle-50`)

- Query: `?scale=200&done=1300&rpcLatency=15&cardTransport=zoom`
- Fixture: `SIM_BULK_THREADS(200)` + `SIM_BULK_DONE_THREADS(1300)`, armed pill reports 49 eligible threads in Idle · A while ago.
- Mid-run: `docs/uat/sweep-bulk-idle-50-mid.png`. The pill reads `20 of 49` (the in-page read just after the frame read `42 of 49`), the idle lane is emptying into Done with **0 ghosts, 0 arrivals, 0 WAAPI animations**; there is no dissolve, slot grow/collapse, or neighbour slide.
- After: `docs/uat/sweep-bulk-idle-50-after.png`. The 49 swept cards are in Done, the lane keeps its 13 unswept family cards, transport nodes 0, animations 0, pill gone.

## 2. Done archive (`sweep-bulk-done-50`)

- Query: `?done=1300&doneEligible=50&rpcLatency=15&cardTransport=zoom`
- Fixture: `SIM_BULK_DONE_THREADS(1300)` with the first 50 stamped past the 2-day archive threshold (`SIM_BULK_DONE_RECORDS`, the `?doneEligible=` knob), armed pill reports 52 eligible threads (50 bulk + 2 base fixtures).
- Mid-run: `docs/uat/sweep-bulk-done-50-mid.png`. The pill reads `20 of 52` while the Done column is down from 1,304 to 1,283 cards, with **0 ghosts, 0 arrivals, 0 WAAPI animations**. Archive cards vanish rather than relocating; this arm never played lane transports before or after the change.
- After: `docs/uat/sweep-bulk-done-50-after.png`. Done holds 1,252 cards (52 archived), transport nodes 0, animations 0, pill gone.

## What the frames show

The mid-run idle frame shows the running pill and the fresh Done cards already at rest, with no blur or ghost cards in the idle lane. Before the gate the same query produced overlapping ghost and arrival cards in both lanes (peaking at 24 simultaneous transports on the dense 50-card run and 23 at 24 cards), which is the animation storm the change removes. The numbers behind these captures are in `docs/perf/sweep-animations-2026-12-20.md`.
