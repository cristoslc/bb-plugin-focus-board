#!/usr/bin/env node
/**
 * The non-blocking visual-style review of the release screenshots.
 *
 * Taste and appearance judgment are the one allowed non-deterministic
 * exception to the safe-automation rule. This script dispatches the
 * screenshots to a vision model for a style note and ALWAYS exits 0: a
 * SHOT-BROKEN style finding is a report for a follow-up, a missing `llm` or a
 * failing dispatch is recorded as "visual style review unavailable", and
 * neither blocks a release nor escalates to the operator. Functional safety
 * lives in the deterministic gate chain (tests, typecheck, build, gates, UAT,
 * live smoke, release-shots evidence checks).
 *
 * Usage:
 *   node scripts/uat/style-review.mjs [--shots <dir>] [--out <file>]
 *
 * Honors STYLE_REVIEW_SHOTS, STYLE_REVIEW_OUT, STYLE_REVIEW_MODELS.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/** The verified vision-dispatch fallbacks, in order (release.md section 2b). */
export const STYLE_MODELS = [
  "cove/infinite:small:vision",
  "kimi-k2.7-code:cloud",
  "kimi",
  "cove/vision:super-ultra-heavy",
];

const STYLE_PROMPT = `You are reviewing Focus Board release screenshots for VISUAL STYLE only.
This is a non-blocking advisory report, never a release safety gate.
For each image, give one line in exactly this format:
<file>.png: SHOT-OK - <short reason>
or
<file>.png: SHOT-BROKEN - <short reason>
Use SHOT-BROKEN only for appearance or readability concerns: clipped or awkward text at a real width, visual overlap, muted contrast, or a collapsed-looking layout. Note that lanes continuing past the right edge under horizontal scrolling are normal on the board, and muted secondary text on a light theme is normal. Functional behavior (pane opening, board sections present, modal placement) is checked deterministically elsewhere, so do not fail on it here.
List every image by its exact file name.`;

export function defaultExec(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? null,
  };
}

/** Parse `<file>.png: SHOT-OK|SHOT-BROKEN - <reason>` lines from a model reply. */
export function parseStyleVerdicts(output, shots) {
  const lines = String(output ?? "").split("\n");
  const parsed = new Map();
  for (const raw of lines) {
    const line = raw.trim().replace(/^[-*]\s+/, "").replace(/^`|`$/g, "");
    const match = /^([^\s:]+\.png)\s*:\s*(SHOT-OK|SHOT-BROKEN)\s*[-—:]\s*(.*)$/i.exec(line);
    if (match === null) continue;
    parsed.set(match[1], {
      shot: match[1],
      verdict: match[2].toUpperCase(),
      reason: match[3].trim(),
    });
  }
  return shots.map(
    (shot) =>
      parsed.get(shot) ?? {
        shot,
        verdict: "UNVERIFIED",
        reason: "the vision reply carried no verdict line for this file",
      },
  );
}

/**
 * Try each model in order; write a report either way and return its shape.
 * Never throws on dispatch failure: unavailable is a recorded report state.
 */
export function runStyleReview({
  shotsDir = process.env.STYLE_REVIEW_SHOTS ?? join(ROOT, "docs/release-safety"),
  outFile = process.env.STYLE_REVIEW_OUT ?? join(shotsDir, "style-verdicts.txt"),
  models = (process.env.STYLE_REVIEW_MODELS ?? "").trim() !== ""
    ? process.env.STYLE_REVIEW_MODELS.split(",").map((model) => model.trim()).filter(Boolean)
    : STYLE_MODELS,
  exec = defaultExec,
  log = console.log,
  warn = console.warn,
  exists = existsSync,
  readDir = readdirSync,
  writeFile = writeFileSync,
} = {}) {
  mkdirSync(dirname(outFile), { recursive: true });
  const shotDirExists = exists(shotsDir);
  const shots = shotDirExists
    ? readDir(shotsDir)
        .filter((name) => name.toLowerCase().endsWith(".png"))
        .sort()
    : [];
  if (shots.length === 0) {
    const reason = shotDirExists
      ? `no .png screenshots in ${shotsDir}`
      : `${shotsDir} does not exist`;
    const report = `style-review: UNAVAILABLE - ${reason}\n`;
    writeFile(outFile, report);
    log(`style-review: visual style review UNAVAILABLE (${reason}); non-blocking`);
    return { available: false, model: null, verdicts: [], reportPath: outFile, reason };
  }

  const scratch = mkdtempSync(join(tmpdir(), "focus-board-style-review-"));
  const promptPath = join(scratch, "prompt.txt");
  const shotList = shots.map((shot, index) => `${index + 1}. ${shot}`).join("\n");
  writeFile(promptPath, `${STYLE_PROMPT}\n\nThe attached images are in this exact order:\n${shotList}\n`);
  const failures = [];
  try {
    for (const model of models) {
      const result = exec("llm", [
        "-m",
        model,
        "-f",
        promptPath,
        ...shots.flatMap((shot) => ["-a", join(shotsDir, shot)]),
      ]);
      if (result.error || result.status !== 0 || String(result.stdout ?? "").trim() === "") {
        const detail = result.error
          ? String(result.error.message ?? result.error)
          : String(result.stderr || result.stdout || "").trim().slice(0, 200) || `exit ${result.status}`;
        failures.push(`${model}: ${detail}`);
        warn(`style-review: dispatch ${model} failed (${detail})`);
        continue;
      }
      const verdicts = parseStyleVerdicts(result.stdout, shots);
      const lines = [`style-review: model ${model} (non-blocking visual style report)`, ""];
      for (const entry of verdicts) {
        lines.push(`${entry.shot}: ${entry.verdict} - ${entry.reason}`);
      }
      const report = `${lines.join("\n")}\n`;
      writeFile(outFile, report);
      log(`style-review: visual style report written to ${outFile} (${model}); non-blocking`);
      return { available: true, model, verdicts, reportPath: outFile, failures };
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const reason = `every vision dispatch failed: ${failures.join("; ")}`;
  writeFile(outFile, `style-review: UNAVAILABLE - ${reason}\n`);
  log(`style-review: visual style review UNAVAILABLE (${reason}); non-blocking`);
  return { available: false, model: null, verdicts: [], reportPath: outFile, reason, failures };
}

function parseCliArgs(argv) {
  const options = { shotsDir: undefined, outFile: undefined, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--shots") options.shotsDir = argv[(index += 1)];
    else if (arg === "--out") options.outFile = argv[(index += 1)];
    else throw new Error(`unknown argument "${arg}"`);
  }
  return options;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    if (options.help) {
      console.log("style-review — non-blocking visual style review of release screenshots (always exits 0)");
    } else {
      runStyleReview({
        ...(options.shotsDir === undefined ? {} : { shotsDir: resolve(options.shotsDir) }),
        ...(options.outFile === undefined ? {} : { outFile: resolve(options.outFile) }),
      });
    }
  } catch (error) {
    console.warn(`style-review: UNAVAILABLE - ${error?.message ?? error}; non-blocking`);
  }
  process.exitCode = 0;
}
