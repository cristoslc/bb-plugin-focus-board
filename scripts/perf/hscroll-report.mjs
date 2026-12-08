/**
 * Read hscroll-fps evidence files and print the report tables. Numbers in the
 * report come from here, so a hand-copied digit cannot drift from the run.
 *
 * Usage:
 *   node scripts/perf/hscroll-report.mjs docs/perf/hscroll-fps-*.json
 */
import { readFile } from "node:fs/promises";

const files = process.argv.slice(2);
if (files.length === 0) throw new Error("pass one or more hscroll-fps-*.json files");

const round = (value, digits = 1) => {
  if (value === null || value === undefined) return "—";
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const runs = [];
const nibbles = [];
const traces = [];
for (const file of files) {
  const payload = JSON.parse(await readFile(file, "utf8"));
  for (const run of payload.runs ?? []) runs.push({ file, ...run, pointer: payload.pointer ?? "center" });
  for (const run of payload.nibbleRuns ?? []) nibbles.push({ file, ...run });
  for (const trace of payload.traces ?? []) traces.push({ file, ...trace });
}

const label = (run) =>
  `${run.case}${run.pointer === "rail" ? "/rail-pointer" : ""}${run.ablation === "baseline" ? "" : `/${run.ablation}`}`;

console.log("## Pass header\n");
const first = runs[0];
if (first !== undefined) {
  console.log(
    `- wheel velocity ${first.gesture === undefined ? "" : ""}see run metadata; viewport ` +
      `${first.viewport.width}×${first.viewport.height}, board ${first.geometry.rect.width}×${round(first.geometry.rect.height, 0)}`,
  );
  console.log(
    `- board: ${first.geometry.lanes} lanes, ${first.geometry.cards} cards, ${first.geometry.bands} bands, ` +
      `${first.geometry.nodes} DOM nodes, ${first.geometry.maxScroll}px of horizontal travel`,
  );
}

console.log("\n## Per-stop: the gesture\n");
console.log("| run | stop | reached px | moving fps | p95 gap | dropped | style ms | layout ms | post-gesture px | snap at ms | CLS |");
console.log("|---|---|---|---|---|---|---|---|---|---|---|");
for (const run of runs) {
  for (const stop of run.stops) {
    console.log(
      `| ${label(run)} | ${stop.index} | ${stop.reached} | ${round(stop.moving.fps)} | ` +
        `${round(stop.moving.p95)} | ${stop.moving.dropped} | ${round(run.ablation === "baseline" || true ? stop.metrics.styleMs : null)} | ` +
        `${round(stop.metrics.layoutMs)} | ${round(stop.rest.motion.netPx, 0)} | ` +
        `${round(stop.rest.motion.biggest?.atMs, 0)} | ${round(stop.rest.layoutShifts.unrequestedScore, 3)} |`,
    );
  }
}

console.log("\n## Per-run summary\n");
console.log("| run | idle fps | moving fps min | moving dropped | rest dropped | post-gesture px | worst snap px | CLS | commit ms/pan |");
console.log("|---|---|---|---|---|---|---|---|---|");
for (const run of runs) {
  const movingFps = run.stops.map((stop) => stop.moving.fps).filter((value) => value !== null);
  const movingDropped = run.stops.reduce((sum, stop) => sum + stop.moving.dropped, 0);
  const restDropped = run.stops.reduce((sum, stop) => sum + stop.rest.dropped, 0);
  const postPx = run.stops.reduce((sum, stop) => sum + Math.abs(stop.rest.motion.netPx), 0);
  const worstSnap = run.stops.reduce(
    (worst, stop) => Math.max(worst, Math.abs(stop.rest.motion.biggest?.delta ?? 0)),
    0,
  );
  const cls = run.stops.reduce((sum, stop) => sum + stop.rest.layoutShifts.unrequestedScore, 0);
  const script = run.stops.reduce((sum, stop) => sum + (stop.metrics.scriptMs ?? 0), 0);
  console.log(
    `| ${label(run)} | ${round(run.idle.fps)} | ${round(Math.min(...movingFps))} | ${movingDropped} | ${restDropped} | ` +
      `${round(postPx, 0)} | ${round(worstSnap, 0)} | ${round(cls, 3)} | ${round(script, 0)} |`,
  );
}

if (nibbles.length > 0) {
  console.log("\n## In-lane nibbles (same-lane settle only)\n");
  console.log("| run | nibble px | pans | moved after rest | reversed to start | worst drift px |");
  console.log("|---|---|---|---|---|---|");
  for (const run of nibbles) {
    const all = run.stops.flatMap((stop) => stop.nibbles);
    const moved = all.filter((nibble) => Math.abs(nibble.rest.motion.netPx) >= 8).length;
    const reversed = all.filter(
      (nibble) => Math.abs(nibble.actualEnd - nibble.start) <= 4 && Math.abs(nibble.start - nibble.expectedEnd) > 8,
    ).length;
    const worst = all.reduce((value, nibble) => Math.max(value, Math.abs(nibble.rest.motion.biggest?.delta ?? 0)), 0);
    console.log(`| ${label(run)} | ${run.nibblePx} | ${all.length} | ${moved} | ${reversed} | ${round(worst, 0)} |`);
  }
}

if (traces.length > 0) {
  console.log("\n## Main-thread attribution (one full sweep, traced)\n");
  for (const trace of traces) {
    console.log(`\n**${label(trace)}** — busy ${trace.summary.busyMs}ms of ${trace.summary.spanMs}ms (${trace.summary.busyShare}%)\n`);
    console.log("| event | count | total ms | worst ms |");
    console.log("|---|---|---|---|");
    for (const row of trace.summary.rows.slice(0, 12)) {
      console.log(`| ${row.name} | ${row.count} | ${round(row.totalMs)} | ${round(row.worstMs, 2)} |`);
    }
  }
}
