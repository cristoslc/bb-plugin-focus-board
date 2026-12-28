#!/usr/bin/env node
/**
 * The visual-style review of the release screenshots.
 *
 * Default mode is non-blocking: taste and appearance judgment is the one
 * allowed non-deterministic exception to the safe-automation rule. This script
 * dispatches the screenshots to a vision model for a style note and ALWAYS
 * exits 0: a SHOT-BROKEN style finding is a report for a follow-up, a missing
 * `llm` or a failing dispatch is recorded as "visual style review
 * unavailable", and neither blocks a release nor escalates to the operator.
 * Functional safety lives in the deterministic gate chain (tests, typecheck,
 * build, gates, UAT, live smoke, release-shots evidence checks).
 *
 * Gate mode (`--gate`) is the breaking-migration visual gate (operator
 * instruction 2026-12-28): it runs the same review but exits non-zero on an
 * unavailable review or a bad verdict so the update sweep can block that
 * migration cleanly by named gate and exit code:
 *   0  every shot has a real SHOT-OK verdict
 *   1  any SHOT-BROKEN finding
 *   2  the review is UNAVAILABLE (no screenshots, dispatch error, timeout)
 *   3  any UNVERIFIED shot (the reply carried no verdict line for it)
 *
 * Usage:
 *   node scripts/uat/style-review.mjs [--shots <dir>] [--out <file>] [--gate]
 *
 * Honors STYLE_REVIEW_SHOTS, STYLE_REVIEW_OUT, STYLE_REVIEW_MODELS,
 * STYLE_REVIEW_TIMEOUT_MS.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

/**
 * Vision-dispatch models in order (release.md section 2b). The first entry is
 * verified working on this host; the kimi entries are unconfigured/unknown
 * here and cove/infinite:small:vision hangs on this host, so none belong in
 * the default path. Override with STYLE_REVIEW_MODELS when needed.
 */
export const STYLE_MODELS = [
  "cove/vision:super-ultra-heavy",
  "cove/vision:heavy",
  "cove/vision:standard",
];

/** Bound for one model dispatch; a hang falls through to the next model. */
export const DEFAULT_DISPATCH_TIMEOUT_MS = 120_000;

/** Exit codes for the breaking-migration gate mode (`--gate`). */
export const STYLE_GATE_EXIT_CODES = Object.freeze({
  pass: 0,
  shotBroken: 1,
  unavailable: 2,
  unverified: 3,
});

/**
 * Deterministic verdict for the breaking-migration gate: a pass needs an
 * available review where every screenshot carries a real SHOT-OK verdict.
 * UNAVAILABLE, any SHOT-BROKEN, and any UNVERIFIED shot each block with their
 * own exit code. Nothing here escalates to the operator.
 */
export function evaluateStyleGate(result) {
  const verdicts = Array.isArray(result?.verdicts) ? result.verdicts : [];
  if (!result?.available || verdicts.length === 0) {
    return {
      pass: false,
      exitCode: STYLE_GATE_EXIT_CODES.unavailable,
      gate: "style-review:unavailable",
      broken: [],
      unverified: [],
      reason: result?.reason ?? "visual style review unavailable",
    };
  }
  const broken = verdicts.filter((entry) => entry.verdict === "SHOT-BROKEN");
  const unverified = verdicts.filter(
    (entry) => entry.verdict !== "SHOT-OK" && entry.verdict !== "SHOT-BROKEN",
  );
  if (broken.length > 0) {
    return {
      pass: false,
      exitCode: STYLE_GATE_EXIT_CODES.shotBroken,
      gate: "style-review:shot-broken",
      broken,
      unverified,
      reason: `SHOT-BROKEN: ${broken.map((entry) => entry.shot).join(", ")}`,
    };
  }
  if (unverified.length > 0) {
    return {
      pass: false,
      exitCode: STYLE_GATE_EXIT_CODES.unverified,
      gate: "style-review:unverified",
      broken: [],
      unverified,
      reason: `UNVERIFIED: ${unverified.map((entry) => entry.shot).join(", ")}`,
    };
  }
  return {
    pass: true,
    exitCode: STYLE_GATE_EXIT_CODES.pass,
    gate: "style-review:pass",
    broken: [],
    unverified: [],
    reason: `all ${verdicts.length} shots SHOT-OK`,
  };
}

function resolveTimeoutMs(explicitTimeoutMs) {
  const raw = explicitTimeoutMs === undefined
    ? (process.env.STYLE_REVIEW_TIMEOUT_MS ?? "").trim()
    : explicitTimeoutMs;
  if (raw === "" || raw === undefined) return DEFAULT_DISPATCH_TIMEOUT_MS;
  const parsed = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(
      `STYLE_REVIEW_TIMEOUT_MS must be a positive number of milliseconds (got "${raw}")`,
    );
  }
  return Math.floor(parsed);
}

const STYLE_PROMPT = `You are reviewing Focus Board release screenshots for VISUAL STYLE only.
This is a non-blocking advisory report, never a release safety gate.
For each image, give one line in exactly this format:
<file>.png: SHOT-OK - <short reason>
or
<file>.png: SHOT-BROKEN - <short reason>
Use SHOT-BROKEN only for appearance or readability concerns: clipped or awkward text at a real width, visual overlap, muted contrast, or a collapsed-looking layout. Note that lanes continuing past the right edge under horizontal scrolling are normal on the board, and muted secondary text on a light theme is normal. Functional behavior (pane opening, board sections present, modal placement) is checked deterministically elsewhere, so do not fail on it here.
List every image by its exact file name.`;

function stylePrompt(gate) {
  if (!gate) return STYLE_PROMPT;
  return STYLE_PROMPT.replace(
    "This is a non-blocking advisory report, never a release safety gate.",
    "This is a required visual gate for a breaking migration: any SHOT-BROKEN finding blocks it.",
  );
}

export function defaultExec(command, args, timeoutMs = DEFAULT_DISPATCH_TIMEOUT_MS) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    timeout: resolveTimeoutMs(timeoutMs),
    killSignal: "SIGKILL",
  });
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
  timeoutMs,
  gate = false,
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
    log(`style-review: visual style review UNAVAILABLE (${reason}); ${gate ? "gate blocking" : "non-blocking"}`);
    return { available: false, model: null, verdicts: [], reportPath: outFile, reason };
  }

  const scratch = mkdtempSync(join(tmpdir(), "focus-board-style-review-"));
  const promptPath = join(scratch, "prompt.txt");
  const shotList = shots.map((shot, index) => `${index + 1}. ${shot}`).join("\n");
  writeFile(promptPath, `${stylePrompt(gate)}\n\nThe attached images are in this exact order:\n${shotList}\n`);
  const failures = [];
  const dispatchTimeoutMs = resolveTimeoutMs(timeoutMs);
  try {
    for (const model of models) {
      const result = exec(
        "llm",
        [
          "-m",
          model,
          "-f",
          promptPath,
          ...shots.flatMap((shot) => ["-a", join(shotsDir, shot)]),
        ],
        dispatchTimeoutMs,
      );
      if (result.error || result.status !== 0 || String(result.stdout ?? "").trim() === "") {
        const timedOut = result.error?.code === "ETIMEDOUT";
        const detail = timedOut
          ? `timed out after ${dispatchTimeoutMs}ms`
          : result.error
            ? String(result.error.message ?? result.error)
            : String(result.stderr || result.stdout || "").trim().slice(0, 200) || `exit ${result.status}`;
        failures.push(`${model}: ${detail}`);
        warn(`style-review: dispatch ${model} failed (${detail})`);
        continue;
      }
      const verdicts = parseStyleVerdicts(result.stdout, shots);
      const lines = [
        `style-review: model ${model} (${gate ? "gating visual style report" : "non-blocking visual style report"})`,
        "",
      ];
      for (const entry of verdicts) {
        lines.push(`${entry.shot}: ${entry.verdict} - ${entry.reason}`);
      }
      const report = `${lines.join("\n")}\n`;
      writeFile(outFile, report);
      log(`style-review: visual style report written to ${outFile} (${model}); ${gate ? "gate blocking" : "non-blocking"}`);
      return { available: true, model, verdicts, reportPath: outFile, failures };
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const reason = `every vision dispatch failed: ${failures.join("; ")}`;
  writeFile(outFile, `style-review: UNAVAILABLE - ${reason}\n`);
  log(`style-review: visual style review UNAVAILABLE (${reason}); ${gate ? "gate blocking" : "non-blocking"}`);
  return { available: false, model: null, verdicts: [], reportPath: outFile, reason, failures };
}

function parseCliArgs(argv) {
  const options = { shotsDir: undefined, outFile: undefined, gate: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--shots") options.shotsDir = argv[(index += 1)];
    else if (arg === "--out") options.outFile = argv[(index += 1)];
    else if (arg === "--gate") options.gate = true;
    else throw new Error(`unknown argument "${arg}"`);
  }
  return options;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let gate = false;
  try {
    const options = parseCliArgs(process.argv.slice(2));
    gate = options.gate;
    if (options.help) {
      console.log(
        "style-review: visual style review of release screenshots (default non-blocking, exits 0; --gate exits 1 SHOT-BROKEN, 2 UNAVAILABLE, 3 UNVERIFIED)",
      );
    } else {
      const result = runStyleReview({
        ...(options.shotsDir === undefined ? {} : { shotsDir: resolve(options.shotsDir) }),
        ...(options.outFile === undefined ? {} : { outFile: resolve(options.outFile) }),
        gate: options.gate,
      });
      if (options.gate) {
        const verdict = evaluateStyleGate(result);
        if (verdict.pass) {
          console.log(`style-review: gate passed (${verdict.reason})`);
        } else {
          console.warn(`style-review: gate blocked ${verdict.gate} (exit ${verdict.exitCode}): ${verdict.reason}`);
          process.exitCode = verdict.exitCode;
        }
      }
    }
  } catch (error) {
    if (gate) {
      console.warn(`style-review: gate blocked style-review:unavailable (exit ${STYLE_GATE_EXIT_CODES.unavailable}): ${error?.message ?? error}`);
      process.exitCode = STYLE_GATE_EXIT_CODES.unavailable;
    } else {
      console.warn(`style-review: UNAVAILABLE - ${error?.message ?? error}; non-blocking`);
      process.exitCode = 0;
    }
  }
  if (!gate) process.exitCode = 0;
}
