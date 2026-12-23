/**
 * The release-safety gate runner: every deterministic safety stage of
 * `npm run release-safety` — the node_modules guard, tests, typecheck, build,
 * the standing security gates (`npm run gates`: audit of both trees plus the
 * shipped-code sink scans), the UAT sweep, the live smoke, and the release
 * screenshot capture with its deterministic evidence checks — with the
 * release notification contract wired in
 * (`.agents/agents-md-detail/release.md` section 2b).
 *
 * Safe-automation rule (operator ruling 2026-12-22): this green chain is the
 * complete authority for a release or update merge. A red stage blocks
 * cleanly with its own exit code and names itself; it is never an escalation
 * to the operator. The only non-deterministic check allowed beside the chain
 * is the visual-style review (scripts/uat/style-review.mjs), which is
 * non-blocking and reports rather than gating.
 *
 * The live smoke drives the INSTALLED host in a browser context of its own
 * (scripts/uat/live-smoke.mjs), and `--release` is its release mode: it prints
 * the scope decision over the `[Unreleased]` group and stands down only when
 * no bullet touches the pane or the click path
 * (scripts/uat/live-smoke-scope.ts). It provisions the host itself when the
 * board route does not answer (scripts/uat/live-smoke-host.mjs); if the host
 * cannot be brought up it exits non-zero naming the URL, a clean red gate that
 * stops the release rather than a green run that proved nothing.
 *
 * The runner exists so a failure names its gate. The old package.json chain
 * (`a && b && c && d`) exits with the first failing stage's code but leaves no
 * hook to say which stage it was; here each stage runs on its own and the
 * first non-zero exit publishes one notification naming that stage before the
 * runner exits with the stage's own code.
 *
 * The stages it spawns carry the delegation marker (release-notify.mjs's
 * DELEGATE_ENV), so a nested gate keeps quiet and the run sends exactly one
 * message.
 */
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DELEGATE_ENV, notifyGateFailure } from "./release-notify.mjs";

const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));

/**
 * The chain's evidence goes under the gitignored docs/release-safety tree by
 * default, so a release-safety run cannot dirty the tracked checkout and
 * every artifact the gates produce is kept together. An explicit env value
 * still wins (a caller may redirect evidence elsewhere).
 */
export function safetyStageEnv({ env = process.env, root = REPO_ROOT } = {}) {
  return {
    ...env,
    UAT_REPORT_DIR: env.UAT_REPORT_DIR ?? `${join(root, "docs", "release-safety", "uat")}/`,
    LIVE_SMOKE_REPORT: env.LIVE_SMOKE_REPORT ?? join(root, "docs", "release-safety", "live-smoke.md"),
    OUT_DIR: env.OUT_DIR ?? join(root, "docs", "release-safety", "live-smoke"),
    [DELEGATE_ENV]: "1",
  };
}

export const RELEASE_SAFETY_STAGES = [
  { name: "check-node-modules", command: process.execPath, args: ["scripts/check-node-modules.mjs"] },
  { name: "test", command: NPM, args: ["test"] },
  { name: "typecheck", command: NPM, args: ["run", "typecheck"] },
  { name: "build", command: NPM, args: ["run", "build"] },
  { name: "gates", command: NPM, args: ["run", "gates"] },
  { name: "uat", command: NPM, args: ["run", "uat"] },
  { name: "live-smoke", command: process.execPath, args: ["scripts/uat/live-smoke.mjs", "--release"] },
  { name: "release-shots", command: NPM, args: ["run", "release-shots"] },
];

function spawnStage(stage) {
  const result = spawnSync(stage.command, stage.args, {
    stdio: "inherit",
    env: safetyStageEnv(),
  });
  // A spawn-level failure (command missing, signal kill) has a null status;
  // treat anything that is not a clean 0 as a failure.
  return { status: result.status === 0 ? 0 : (result.status ?? 1) };
}

/**
 * Run the stages in order and return the exit code for the whole gate.
 *
 * The notification is best effort by construction: `notify` is awaited inside
 * a try/catch, so a throwing or hanging implementation can never change the
 * code this returns. The code is always a failing stage's own, or 0 on a
 * clean pass.
 */
export async function runReleaseSafety({
  stages = RELEASE_SAFETY_STAGES,
  run = spawnStage,
  notify = notifyGateFailure,
  log = console.log,
  warn = console.warn,
} = {}) {
  for (const stage of stages) {
    log(`\n==> release-safety: ${stage.name}`);
    const { status } = run(stage);
    if (status !== 0) {
      try {
        await notify({
          gate: `release-safety:${stage.name}`,
          detail: `stage exited with code ${status}`,
        });
      } catch (error) {
        warn(`[WARN] release notification failed: ${error?.message ?? error}`);
      }
      return status === 0 ? 1 : status;
    }
  }
  return 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  process.exit(await runReleaseSafety());
}
