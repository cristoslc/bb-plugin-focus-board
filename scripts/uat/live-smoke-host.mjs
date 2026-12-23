/**
 * Deterministic host provisioning for the live smoke gate
 * (scripts/uat/live-smoke.mjs).
 *
 * The live smoke is a release-safety stage. When the board route does not
 * answer, the automation must not hand the operator "start bb and rerun": it
 * probes the host, runs an automatic start command when one is available
 * (`BB_HOST_START_COMMAND`, or `open -a bb` on macOS when the app bundle is
 * installed), waits for the route to answer, and otherwise fails as a clean
 * red gate naming the URL. No branch here asks a person to do anything.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

/** Spawns a command and returns its status and streams; never throws on exit codes. */
export function defaultExec(command, args, { env } = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    env: env === undefined ? process.env : { ...process.env, ...env },
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error ?? null,
  };
}

/**
 * The automatic start command for this machine, or null when none exists.
 * An explicit `BB_HOST_START_COMMAND` wins; on macOS the installed bb app is
 * the default launcher.
 */
export function hostStartCommand({ env = process.env, platform = process.platform, exists = existsSync } = {}) {
  const configured = typeof env.BB_HOST_START_COMMAND === "string" ? env.BB_HOST_START_COMMAND.trim() : "";
  if (configured !== "") {
    return { kind: "command", command: configured, display: configured };
  }
  if (platform === "darwin" && exists("/Applications/bb.app")) {
    return { kind: "open", command: "open", args: ["-a", "bb"], display: "open -a bb" };
  }
  return null;
}

async function probe(url, fetchImpl) {
  try {
    const response = await fetchImpl(url, { redirect: "manual" });
    const status = response?.status ?? 0;
    return {
      answered: true,
      ok: status >= 200 && status < 400,
      status,
      error: null,
    };
  } catch (error) {
    return {
      answered: false,
      ok: false,
      status: null,
      error: String(error?.message ?? error),
    };
  }
}

/**
 * Probe the board route; when it does not answer, start the host once and
 * wait for the route to answer. Returns `{ ok, detail, started, reason }` and
 * never asks the operator for an action.
 */
export async function ensureLiveHost({
  url,
  fetchImpl = fetch,
  exec = defaultExec,
  env = process.env,
  platform = process.platform,
  exists = existsSync,
  log = () => {},
  warn = () => {},
  waitMs = Number(env.BB_HOST_WAIT_MS ?? 30000),
  pollMs = Number(env.BB_HOST_POLL_MS ?? 1000),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const first = await probe(url, fetchImpl);
  if (first.ok) {
    return {
      ok: true,
      started: false,
      reason: null,
      detail: `HTTP ${first.status} from ${url}`,
    };
  }
  if (first.answered) {
    return {
      ok: false,
      started: false,
      reason: "host-answered-unhealthy",
      detail: `HTTP ${first.status} from ${url}: the host answered, so it was not started again; the board route is not healthy`,
    };
  }

  const start = hostStartCommand({ env, platform, exists });
  if (start === null) {
    return {
      ok: false,
      started: false,
      reason: "host-unavailable",
      detail: `no answer from ${url} (${first.error}); no automatic host start is available on this machine (set BB_HOST_START_COMMAND)`,
    };
  }

  log(`live-smoke host: no answer from ${url}; starting it with "${start.display}"`);
  const started =
    start.kind === "open"
      ? exec(start.command, start.args, { env })
      : exec("sh", ["-lc", start.command], { env });
  if (started.error || started.status !== 0) {
    const detail = started.error
      ? String(started.error.message ?? started.error)
      : `${(started.stderr || started.stdout || "").trim().slice(0, 200)}`;

    warn(`live-smoke host: automatic start "${start.display}" exited ${started.status}: ${detail}`);
    return {
      ok: false,
      started: false,
      reason: "host-start-failed",
      detail: `no answer from ${url}; automatic start "${start.display}" exited ${started.status}: ${detail}`,
    };
  }

  const deadline = Date.now() + Math.max(0, waitMs);
  let attempts = 0;
  let last = { answered: false, ok: false, status: null, error: first.error };
  do {
    attempts += 1;
    if (pollMs > 0) await sleep(pollMs);
    last = await probe(url, fetchImpl);
    if (last.ok) {
      log(`live-smoke host: brought up after ${attempts} probe(s): HTTP ${last.status} from ${url}`);
      return {
        ok: true,
        started: true,
        reason: null,
        detail: `HTTP ${last.status} from ${url} after automatic start`,
      };
    }
  } while (Date.now() < deadline);

  return {
    ok: false,
    started: true,
    reason: "host-unavailable",
    detail: `no answer from ${url} after automatic start "${start.display}" (${
      last.answered ? `HTTP ${last.status}` : last.error
    }); the live-smoke stage is a red gate and blocks the release`,
  };
}
