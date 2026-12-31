#!/usr/bin/env node
/**
 * The deterministic half of a scheduled update sweep: preflight, survey, pin
 * audit, update classification, durable SLO staleness/overdue checks and the
 * report. The judgement calls — which wave to apply, whether a migration fits
 * in one run, whether a gate is green — stay with the agent following
 * `docs/maintenance/update-sweep-commission.md`.
 *
 * The split mirrors `scripts/release-pipeline.mjs`: everything mechanical is
 * here and proved by tests; the agent keeps the review and the merges.
 *
 * Commands:
 *   preflight   refuse to start on a dirty tree, an unresolved merge, or main
 *   survey      read audit, outdated, pins, docs claims, PRs and durable SLO
 *               state; print a report and persist first-seen clocks unless --dry-run
 *   run         preflight → survey → report (writes `--report <path>` and SLO
 *               state only when not `--dry-run`); a quiet no-op prints one line
 *   record-promotion  add or fold the landed-promotion What's-new bullet in
 *               CHANGELOG.md's `[Unreleased]` group (and its generated module)
 *
 * `--dry-run` never writes a file, never runs a mutating command, and leaves
 * the checkout byte-identical (it reads the durable SLO state but does not
 * persist new first-seen clocks). The script never merges a pull request and
 * never edits a dependency: it names the Dependabot PRs that may be merged
 * after the gates pass, classifies updates into range-safe and breaking, and
 * leaves foreign and release PRs untouched.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderUnreleasedModule } from "../lib/unreleased-changelog.ts";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const REPO = "cristoslc/bb-plugin-focus-board";
const PR_FIELDS = "number,title,body,headRefName,author,mergeable,mergeStateStatus,files";
const RELEASE_PR = /(^|\/)(release-finalize|re-arm)\b|^Re-arm\b|\bRelease \d+\.\d+\.\d+\b|release[- ]finalize/i;
const DEPENDABOT_AUTHOR = /dependabot/i;
const DEPENDABOT_BRANCH = /^dependabot\//i;

/** A named refusal, qualified by the caller as `update-sweep:<step>:<reason>`. */
export class SweepFailure extends Error {
  constructor(reason, detail, hint = null) {
    super(`${reason}: ${detail}`);
    this.name = "SweepFailure";
    this.reason = reason;
    this.detail = detail;
    this.hint = hint;
  }
}

/**
 * The timing policy mirrors the workstation update job: patch and minor
 * promotions wait at least 12 hours after publication, and an update
 * available 24 hours or more is critical and is promoted in that run when
 * gates allow. Holds stay absolute at any age.
 */
export const DEFAULT_TIMING_POLICY = Object.freeze({ minAgeHours: 12, criticalAfterHours: 24 });
export const TIMING_POLICY_KEYS = Object.freeze({
  minAge: "UPDATE_SWEEP_MIN_AGE_HOURS",
  critical: "UPDATE_SWEEP_CRITICAL_AFTER_HOURS",
});

export function defaultTimingPolicyFile(env = process.env, home = homedir()) {
  return env.UPDATE_SWEEP_POLICY_FILE ?? join(home, ".config", "focus-board", "update-sweep-policy.env");
}

/** KEY=VALUE parser matching the workstation policy.env grammar (no shell). */
export function parsePolicyEnv(text) {
  const values = {};
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    let line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice("export ".length);
    if (!line.includes("=")) continue;
    const index = line.indexOf("=");
    const key = line.slice(0, index).trim();
    const value = line.slice(index + 1).trim().replace(/^['"]+|['"]+$/g, "");
    if (key !== "") values[key] = value;
  }
  return values;
}

function policyHours(values, key, fallback, path) {
  if (!Object.prototype.hasOwnProperty.call(values, key)) return { value: fallback, source: "default" };
  const raw = values[key];
  const numeric = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw);
  const number = numeric ? Number(raw) : Number.NaN;
  if (!Number.isFinite(number) || number <= 0) {
    throw new SweepFailure(
      "policy:invalid",
      `${path}: ${key}=${JSON.stringify(raw)} must be a positive finite number of hours; the timing policy cannot be honoured`,
    );
  }
  return { value: number, source: "file" };
}

/** Resolve the two timing thresholds from the policy file, defaults in code; invalid config throws. */
export function resolveTimingPolicy({
  path = defaultTimingPolicyFile(),
  exists = existsSync,
  readFile = (file) => readFileSync(file, "utf8"),
  warn = null,
} = {}) {
  const present = exists(path);
  const values = present ? parsePolicyEnv(readFile(path)) : {};
  if (present && typeof warn === "function") {
    const known = new Set(Object.values(TIMING_POLICY_KEYS));
    const unknown = Object.keys(values)
      .filter((key) => key.startsWith("UPDATE_SWEEP_") && !known.has(key))
      .sort();
    if (unknown.length > 0) {
      warn(`${path} sets unrecognised key(s) ${unknown.join(", ")}; only ${[...known].join(", ")} are read`);
    }
  }
  const minAge = policyHours(values, TIMING_POLICY_KEYS.minAge, DEFAULT_TIMING_POLICY.minAgeHours, path);
  const critical = policyHours(values, TIMING_POLICY_KEYS.critical, DEFAULT_TIMING_POLICY.criticalAfterHours, path);
  if (critical.value < minAge.value) {
    throw new SweepFailure(
      "policy:invalid",
      `${path}: ${TIMING_POLICY_KEYS.critical}=${critical.value} is below the floor ${TIMING_POLICY_KEYS.minAge}=${minAge.value}; an update cannot become critical before it may apply`,
    );
  }
  return {
    path,
    present,
    valid: true,
    error: null,
    minAgeHours: minAge.value,
    minAgeSource: minAge.source,
    criticalAfterHours: critical.value,
    criticalSource: critical.source,
  };
}

/** Spawns a command and returns its status and streams; never throws on exit codes. */
export function defaultExec(command, args, { cwd } = {}) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.error) {
    throw new SweepFailure("exec:spawn", `${command} did not start: ${result.error.message}`);
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/**
 * Durable SLO state lives outside the checkout so every fresh worktree on the
 * machine reads and updates the same first-seen clocks. It never dirties the
 * tree and survives branch switches, rebases, and worktree removal.
 */
export function defaultSloStateFile(env = process.env, home = homedir()) {
  return env.UPDATE_SWEEP_STATE_FILE ?? join(home, ".local", "state", "focus-board", "update-sweep-slo.json");
}

export function createSweep({
  root = REPO_ROOT,
  dryRun = false,
  now = () => new Date(),
  log = (line = "") => console.log(line),
  out = log,
  warn = (line) => console.warn(line),
  exec = defaultExec,
  readFile = (path) => readFileSync(path, "utf8"),
  writeFile = (path, text) => writeFileSync(path, text),
  exists = existsSync,
  listDir = (path) => readdirSync(path),
  mkdir = (path) => mkdirSync(path, { recursive: true }),
  rename = (from, to) => renameSync(from, to),
  stateFile = defaultSloStateFile(),
  policyFile = defaultTimingPolicyFile(),
} = {}) {
  return {
    root,
    dryRun,
    now,
    log,
    out,
    warn,
    exec,
    readFile,
    writeFile,
    exists,
    listDir,
    mkdir,
    rename,
    stateFile,
    policyFile,
    state: { survey: null },
  };
}

function git(p, args) {
  return p.exec("git", args, { cwd: p.root });
}

function gitOrFail(p, step, args) {
  const result = git(p, args);
  if (result.status !== 0) {
    throw new SweepFailure(
      `${step}:git`,
      `git ${args.join(" ")} exited ${result.status}: ${(result.stderr || result.stdout).trim().slice(0, 300)}`,
    );
  }
  return result;
}

function readRepoFile(p, step, file) {
  const path = join(p.root, file);
  if (!p.exists(path)) {
    throw new SweepFailure(`${step}:missing-file`, `${file} is missing from ${p.root}`);
  }
  return p.readFile(path);
}

// ---------------------------------------------------------------------------
// Semver, specs and classification (pure — tested directly)
// ---------------------------------------------------------------------------

/** Parses `X.Y.Z` (optional v prefix and prerelease/build tail), else null. */
export function parseSemver(version) {
  if (typeof version !== "string") return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
  if (match === null) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

/** Semantic version ordering for the release components; throws on garbage. */
export function compareSemver(left, right) {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (a === null) throw new SweepFailure("semver:unreadable", `"${left}" is not a semantic version`);
  if (b === null) throw new SweepFailure("semver:unreadable", `"${right}" is not a semantic version`);
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  return 0;
}

/** Normalizes a partial range version (`0.43`) to three components; null on garbage. */
function normalizeSpecVersion(version) {
  const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(version.trim());
  if (match === null) return null;
  return `${match[1]}.${match[2] ?? "0"}.${match[3] ?? "0"}`;
}

/** Parses the simple package.json range forms the repo uses. */
export function parseSpec(spec) {
  if (typeof spec !== "string") return null;
  const raw = spec.trim();
  for (const operator of ["^", "~", ">=", "<=", ">", "<"]) {
    if (raw.startsWith(operator)) {
      const version = normalizeSpecVersion(raw.slice(operator.length));
      if (version === null) return null;
      return { raw, operator, version };
    }
  }
  if (parseSemver(raw) !== null) return { raw, operator: "exact", version: raw.replace(/^v/, "") };
  return null;
}

/** Whether `version` satisfies one range or exact spec; unsupported specs are false. */
export function satisfies(version, spec) {
  const parsedSpec = parseSpec(spec);
  const target = parseSemver(version);
  if (parsedSpec === null || target === null) return false;
  const floor = parsedSpec.version;
  const cmp = compareSemver(version, floor);
  const base = parseSemver(floor);
  switch (parsedSpec.operator) {
    case "exact":
      return cmp === 0;
    case ">=":
      return cmp >= 0;
    case ">":
      return cmp > 0;
    case "<=":
      return cmp <= 0;
    case "<":
      return cmp < 0;
    case "~":
      return cmp >= 0 && target.major === base.major && target.minor === base.minor;
    case "^":
      if (cmp < 0) return false;
      if (base.major > 0) return target.major === base.major;
      if (base.minor > 0) return target.major === 0 && target.minor === base.minor;
      return target.major === 0 && target.minor === 0 && target.patch === base.patch;
    default:
      return false;
  }
}

/**
 * Classifies one outdated entry.
 *
 * - `pinned`: exact package.json pin or a documented lockfile pin blocked on a
 *   code migration; the sweep reports it as a follow-up instead of updating.
 * - `up-to-date`: no newer version than the resolved one.
 * - `range-safe`: `wanted` is inside the declared range and newer than current,
 *   and no version past the range exists. `rangeSafe` is true.
 * - `breaking`: `latest` sits outside the declared range (a major or a range
 *   the manifest must widen). `breakingTarget` names it; `rangeSafe` still
 *   reports a safe in-range step when one exists beside the breaking one.
 */
export function classifyUpdate({ current, wanted, latest, range, pinnedBy = null, exactPin = false }) {
  if (pinnedBy !== null || exactPin) {
    return {
      kind: "pinned",
      rangeSafe: false,
      rangeSafeTarget: null,
      breakingTarget: null,
      pinnedBy: pinnedBy ?? "exact package.json pin",
    };
  }
  if (parseSemver(current) === null || parseSemver(latest) === null) {
    throw new SweepFailure("update:unreadable-version", `${current} → ${latest} is not a semantic version pair`);
  }
  if (compareSemver(latest, current) <= 0) {
    return { kind: "up-to-date", rangeSafe: false, rangeSafeTarget: null, breakingTarget: null, pinnedBy: null };
  }
  const wantedIsValid = parseSemver(wanted) !== null;
  const rangeSafe = wantedIsValid && compareSemver(wanted, current) > 0 && satisfies(wanted, range);
  const breaking = wantedIsValid
    ? compareSemver(latest, wanted) > 0 || !satisfies(latest, range)
    : true;
  return {
    kind: breaking ? "breaking" : "range-safe",
    rangeSafe,
    rangeSafeTarget: rangeSafe ? wanted : null,
    breakingTarget: breaking ? latest : null,
    pinnedBy: null,
  };
}

// ---------------------------------------------------------------------------
// Parsing audit, outdated and pin sources (pure — tested directly)
// ---------------------------------------------------------------------------

export function extractAudit(parsed) {
  const vulnerabilities = [];
  for (const [name, entry] of Object.entries(parsed?.vulnerabilities ?? {})) {
    const advisories = (entry.via ?? [])
      .filter((via) => typeof via === "object" && via !== null)
      .map((via) => ({
        id: /GHSA-[0-9a-z-]+/i.exec(via.url ?? "")?.[0] ?? null,
        title: via.title ?? "",
        range: via.range ?? "",
      }));
    const fix = entry.fixAvailable;
    const fixVersion = fix !== null && typeof fix === "object" && typeof fix.version === "string" ? fix.version : null;
    const fixName = fix !== null && typeof fix === "object" && typeof fix.name === "string" ? fix.name : name;
    vulnerabilities.push({ name, severity: entry.severity ?? "unknown", advisories, fixName, fixVersion });
  }
  const counts = parsed?.metadata?.vulnerabilities ?? {};
  const total = Number(counts.total ?? vulnerabilities.length);
  return { total, counts, vulnerabilities };
}

/** Splits docs mentions into documented pins and "Latest published" claims. */
export function parseTechDebtDocs(docs) {
  const pins = [];
  const claims = [];
  for (const { path, text } of docs) {
    const docPins = [];
    for (const match of text.matchAll(/pins?\s+`([@a-zA-Z0-9/_.-]+)`\s+at\s+`([0-9]+\.[0-9]+\.[0-9]+)`/gi)) {
      const entry = { name: match[1], version: match[2], doc: path, kind: "documented-pin" };
      pins.push(entry);
      docPins.push(entry);
    }
    for (const match of text.matchAll(/Latest published is\s+`?v?([0-9]+\.[0-9]+\.[0-9]+)`?/gi)) {
      claims.push({
        name: docPins.length === 1 ? docPins[0].name : null,
        claimedVersion: match[1],
        doc: path,
        kind: "documented-latest",
      });
    }
    // A docs entry whose own heading names the package but has no pin line
    // still anchors a claim: the first package-shaped token in a heading.
    if (docPins.length === 0) {
      const heading = /^##\s+.*`?(@[a-z0-9/_.-]+)`?/im.exec(text);
      const fallbackName = heading === null ? null : heading[1];
      if (fallbackName !== null) {
        for (let index = claims.length - 1; index >= 0; index -= 1) {
          if (claims[index].doc === path && claims[index].name === null) claims[index].name = fallbackName;
        }
      }
    }
  }
  return { pins, claims };
}

function packageJsonRanges(packageJson) {
  const entries = [];
  for (const [group, kind] of [["dependencies", "production"], ["devDependencies", "development"]]) {
    for (const [name, spec] of Object.entries(packageJson?.[group] ?? {})) {
      const parsed = parseSpec(spec);
      entries.push({
        name,
        group: kind,
        spec,
        operator: parsed?.operator ?? "unsupported",
        declaredVersion: parsed?.version ?? null,
        kind: parsed?.operator === "exact" ? "exact-pin" : "dependency-range",
      });
    }
  }
  return entries;
}

/**
 * Every pinned or ranged version the repo declares: package.json ranges and
 * exact pins, lockfile resolutions, engines floors, allowScripts native-build
 * approvals, documented pins, and stale "Latest published" doc claims.
 */
export function extractPins({ packageJson, packageLock, techDebtDocs = [], latestByName = {} }) {
  const lockedVersion = (name) => packageLock?.packages?.[`node_modules/${name}`]?.version ?? null;
  const dependencies = packageJsonRanges(packageJson).map((entry) => ({
    ...entry,
    lockedVersion: lockedVersion(entry.name),
  }));

  const engines = Object.entries(packageJson?.engines ?? {}).map(([name, spec]) => {
    const parsed = parseSpec(spec);
    const currentHost = name === "bb" ? latestByName.bb ?? null : null;
    return {
      name,
      spec,
      kind: "engine-floor",
      operator: parsed?.operator ?? "unsupported",
      declaredVersion: parsed?.version ?? null,
      lockedVersion: currentHost,
    };
  });

  const allowScripts = Object.entries(packageJson?.allowScripts ?? {}).map(([key, approved]) => {
    const match = /^(@?[^@]+)@(.+)$/.exec(key);
    const name = match?.[1] ?? key;
    const approvedVersion = match?.[2] ?? null;
    const locked = lockedVersion(name);
    return {
      name,
      key,
      kind: "native-build-approval",
      declaredVersion: approvedVersion,
      approved: approved === true,
      lockedVersion: locked,
      drift: approved === true && approvedVersion !== null && locked !== null && approvedVersion !== locked,
    };
  });

  const { pins: documentedPinList, claims: claimList } = parseTechDebtDocs(techDebtDocs);
  const documentedPins = documentedPinList.map((pin) => {
    const locked = lockedVersion(pin.name);
    return { ...pin, lockedVersion: locked, drift: locked !== null && locked !== pin.version };
  });

  const docLatestClaims = claimList.map((claim) => {
    const latest = claim.name === null ? null : latestByName[claim.name] ?? null;
    return {
      ...claim,
      latestVersion: latest,
      stale: latest !== null && compareSemver(latest, claim.claimedVersion) > 0,
    };
  });

  const drift = [
    ...allowScripts.filter((entry) => entry.drift).map((entry) => ({
      kind: "allowScripts-drift",
      name: entry.name,
      detail: `allowScripts approves ${entry.declaredVersion} but the lockfile resolves ${entry.lockedVersion}`,
    })),
    ...documentedPins.filter((entry) => entry.drift).map((entry) => ({
      kind: "documented-pin-drift",
      name: entry.name,
      detail: `${entry.doc} pins ${entry.version} but the lockfile resolves ${entry.lockedVersion}`,
    })),
  ];

  return { dependencies, engines, allowScripts, documentedPins, docLatestClaims, drift };
}

/** Dependabot PRs are candidates; release PRs and foreign PRs are never touched. */
export function classifyPr(pr) {
  const author = typeof pr.author === "string" ? pr.author : pr.author?.login ?? "";
  const title = pr.title ?? "";
  const branch = pr.headRefName ?? "";
  if (RELEASE_PR.test(title) || RELEASE_PR.test(branch)) {
    return { kind: "release", action: "leave-untouched", reason: "release finalize/re-arm PRs are never merged by the sweep" };
  }
  if (DEPENDABOT_AUTHOR.test(author) || DEPENDABOT_BRANCH.test(branch)) {
    const blocked = pr.mergeable === "CONFLICTING" || ["DIRTY", "BEHIND"].includes(pr.mergeStateStatus ?? "");
    if (blocked) {
      return { kind: "dependabot", action: "rebase-or-recreate", reason: "base moved or the PR conflicts; rebase or recreate after the base updates" };
    }
    return { kind: "dependabot", action: "verify-gates-and-merge", reason: "current and mergeable; run every gate, then merge with --merge" };
  }
  return { kind: "foreign", action: "leave-untouched", reason: "not a Dependabot PR" };
}

export function planPrs(prs) {
  return (Array.isArray(prs) ? prs : []).map((pr) => {
    const verdict = classifyPr(pr);
    return {
      number: pr.number,
      title: pr.title,
      body: pr.body ?? "",
      headRefName: pr.headRefName,
      author: typeof pr.author === "string" ? pr.author : pr.author?.login ?? "",
      mergeable: pr.mergeable ?? null,
      mergeStateStatus: pr.mergeStateStatus ?? null,
      ...verdict,
    };
  });
}

/**
 * The deterministic gate chain before any update merge (commission section 5).
 * The safe-automation rule: every gate here is automated and a green chain is
 * the complete authority to merge; a red gate blocks the update cleanly and is
 * recorded by name, never handed to the operator as a question.
 */
export const UPDATE_GATE_CHAIN = [
  { name: "test", command: "npm test", when: "always" },
  { name: "typecheck", command: "npm run typecheck", when: "always" },
  { name: "build", command: "npm run build", when: "always" },
  { name: "gates", command: "npm run gates", when: "always" },
  {
    name: "release-safety",
    command: "npm run release-safety",
    when: "shipped-runtime-or-breaking-migration",
  },
  {
    name: "style-review",
    command: "npm run style-review -- --gate",
    when: "breaking-migration",
  },
];

/**
 * The exact gate list a candidate update must pass before it may merge.
 * A breaking migration always requires the full release-safety chain
 * (every UAT suite, live smoke, release shots) plus the explicit gating
 * visual pass, even when it touches no shipped code. The style gate stays
 * off every other update class.
 */
export function planUpdateGates({ touchesShipped = false, breakingMigration = false } = {}) {
  return UPDATE_GATE_CHAIN.filter((gate) => {
    if (gate.when === "always") return true;
    if (gate.when === "shipped-runtime-or-breaking-migration") return touchesShipped || breakingMigration;
    if (gate.when === "breaking-migration") return breakingMigration;
    return false;
  }).map((gate) => ({ name: gate.name, command: gate.command }));
}

/**
 * Evaluate gate exit codes deterministically: all required gates 0 means the
 * update may merge; any non-zero exits block with the named gates. There is
 * no escalation field and no approval branch.
 */
export function evaluateGateResults(results) {
  const entries = Array.isArray(results) ? results : [];
  const blockedBy = entries
    .filter((entry) => entry.code !== 0)
    .map((entry) => ({
      gate: entry.name,
      exitCode: entry.code,
      reason: `update-sweep:gate:${entry.name}:exit-${entry.code}`,
    }));
  return {
    merge: entries.length > 0 && blockedBy.length === 0,
    blockedBy,
    escalation: null,
  };
}

/**
 * The scheduled automation that owns every blocked update's retry. Each
 * scheduled run re-surveys every update and reads the durable SLO state
 * (defaultSloStateFile) for first-seen clocks, so the next run of this same
 * automation is the continuation that picks a blocked or overdue item up
 * without any operator waking up. `UPDATE_SWEEP_AUTOMATION_ID` can override
 * the id for a mirrored deployment; the defaults are the stored bb automation
 * (`auto_5obfbtii6ps`, cron `30 3 * * *`, America/New_York).
 */
export const DEFAULT_SWEEP_AUTOMATION = Object.freeze({
  id: process.env.UPDATE_SWEEP_AUTOMATION_ID ?? "auto_5obfbtii6ps",
  name: "focus-board update sweep",
  schedule: "cron 30 3 * * * America/New_York",
});

/**
 * A blocked update's continuation record. Every blocked item must carry one:
 * it names the automation that owns the retry and the next run that picks it
 * up. `requiresOperator` is always false; a red gate, unpatchable advisory,
 * or out-of-scope migration never becomes an operator question and never
 * waits on unrelated future work.
 */
export function retryContinuation({
  name,
  current,
  target,
  gate,
  exitCode,
  owner = DEFAULT_SWEEP_AUTOMATION,
}) {
  const missing = [
    name ? null : "name",
    current ? null : "current",
    target ? null : "target",
    gate ? null : "gate",
    typeof exitCode === "number" && Number.isFinite(exitCode) ? null : "exitCode",
    owner?.id ? null : "owner.id",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new SweepFailure(
      "continuation:incomplete",
      `continuation is missing ${missing.join(", ")}; every blocked update must name its package, target, gate, exit code and automation owner`,
    );
  }
  return {
    package: name,
    current,
    target,
    gate,
    exitCode,
    automationOwner: owner.name,
    automationId: owner.id,
    retry: `next scheduled run (${owner.schedule})`,
    requiresOperator: false,
  };
}

/** Render one continuation line for the report; every blocked item gets one. */
export function describeContinuation(continuation) {
  if (continuation.gate === "publish-age-floor") {
    return `- ${continuation.package} ${continuation.current} -> ${continuation.target}: held by publish-age floor (age ${continuation.age}, ${continuation.remaining} remaining, eligible at ${continuation.eligibleAt}); Automation owner: ${continuation.automationOwner} (${continuation.automationId}); Retry: ${continuation.retry}; operator action: none`;
  }
  return `- ${continuation.package} ${continuation.current} -> ${continuation.target}: blocked by ${continuation.gate} (exit ${continuation.exitCode}); Automation owner: ${continuation.automationOwner} (${continuation.automationId}); Retry: ${continuation.retry}; operator action: none`;
}

/**
 * Update-promotion SLOs by class, in hours. The clock starts when a survey
 * first sees an item and persists in defaultSloStateFile across runs; an item
 * is overdue strictly after its SLO has elapsed. Baseline-gate blockers get
 * the shortest clock because they hold up every update behind them.
 */
export const UPDATE_PROMOTION_SLOS = Object.freeze([
  {
    class: "security-advisory",
    label: "Security advisories",
    sloHours: 24,
    action: "patch and land in the same run, or record the unpatchable continuation",
  },
  {
    class: "dependabot-pr",
    label: "Dependabot PRs",
    sloHours: 48,
    action: "refresh, run gates, and merge, or rebase/recreate then merge",
  },
  {
    class: "range-safe-production",
    label: "Range-safe production dependencies",
    sloHours: 72,
    action: "apply in the next range-safe wave and land through a PR",
  },
  {
    class: "range-safe-development",
    label: "Range-safe dev dependencies",
    sloHours: 168,
    action: "apply in the next range-safe wave and land through a PR",
  },
  {
    class: "breaking-migration",
    label: "Breaking migrations",
    sloHours: 720,
    action: "complete the migration when it fits this run with a green release-safety chain (every UAT suite and live smoke) and a gating style-review pass (zero SHOT-BROKEN), otherwise keep the continuation active",
  },
  {
    class: "pin-or-doc-drift",
    label: "Pin or documented-claim drift",
    sloHours: 72,
    action: "refresh the pin or documented claim in the same change",
  },
  {
    class: "baseline-gate-blocker",
    label: "Baseline-gate blockers",
    sloHours: 24,
    action: "repair the baseline in the same run or retry the blocked update at the next gate run",
  },
]);

export function sloForClass(className) {
  const entry = UPDATE_PROMOTION_SLOS.find((candidate) => candidate.class === className);
  if (entry === undefined) {
    throw new SweepFailure(
      "slo:unknown-class",
      `"${className}" is not one of the update-promotion SLO classes: ${UPDATE_PROMOTION_SLOS.map((candidate) => candidate.class).join(", ")}`,
    );
  }
  return entry;
}

function toValidDate(value, reason, label) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new SweepFailure(reason, `${label} is not a valid date: ${JSON.stringify(value)}`);
  }
  return date;
}

/** Human duration used for ages and overdue-by amounts. */
export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return "0m";
  if (ms < 60_000) return "<1m";
  const totalMinutes = Math.floor(ms / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

/** Parses `npm view <pkg> time --json` (object or single-object array) into a version→time map; null when unreadable. */
export function parseRegistryPublishTimes(output) {
  let parsed = output;
  if (typeof output === "string") {
    const raw = output.trim();
    if (raw === "") return null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (Array.isArray(parsed)) {
    parsed = parsed.find((entry) => entry !== null && typeof entry === "object" && !Array.isArray(entry)) ?? null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  return parsed;
}

function validPublishTime(times, version) {
  if (times === null || typeof times !== "object" || Array.isArray(times)) return null;
  const raw = times[version];
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString();
}

/**
 * Resolve one candidate's publish age against the timing policy. The real
 * npm registry publish timestamp is used when available; when it is missing
 * or unparseable the persisted first-seen clock is the fallback and `source`
 * records which anchor was used.
 */
export function resolvePublishAge({
  name,
  version,
  now = new Date(),
  policy = DEFAULT_TIMING_POLICY,
  publishTimes = null,
  priorClocks = {},
}) {
  if (typeof name !== "string" || name.trim() === "") {
    throw new SweepFailure("publish-age:incomplete", "a publish-age candidate needs a package name");
  }
  if (parseSemver(version) === null) {
    throw new SweepFailure(
      "publish-age:incomplete",
      `${name} needs a semantic target version, got ${JSON.stringify(version)}`,
    );
  }
  const minAgeHours = Number(policy?.minAgeHours);
  const criticalAfterHours = Number(policy?.criticalAfterHours);
  if (
    !Number.isFinite(minAgeHours) ||
    minAgeHours <= 0 ||
    !Number.isFinite(criticalAfterHours) ||
    criticalAfterHours < minAgeHours
  ) {
    throw new SweepFailure(
      "policy:invalid",
      `the timing policy passed to publish-age resolution is invalid: ${JSON.stringify(policy)}`,
    );
  }
  const nowDate = toValidDate(now, "publish-age:invalid-now", "now");
  const nowIso = nowDate.toISOString();
  const key = `${name}@${version}`;
  const prior = priorClocks?.[key];
  let firstSeen = nowIso;
  if (prior !== undefined && prior !== null) {
    if (typeof prior !== "object" || Array.isArray(prior)) {
      throw new SweepFailure("publish-age:invalid-clock", `${key} first-seen clock is not an object: ${JSON.stringify(prior)}`);
    }
    if (prior.firstSeen !== undefined) {
      firstSeen = toValidDate(prior.firstSeen, "publish-age:invalid-clock", `${key} firstSeen`).toISOString();
    }
  }
  const publishedAt = validPublishTime(publishTimes, version);
  const source = publishedAt === null ? "first-seen" : "registry";
  const anchor = new Date(publishedAt ?? firstSeen);
  const ageMs = Math.max(0, nowDate.getTime() - anchor.getTime());
  const minAgeMs = minAgeHours * 60 * 60 * 1000;
  const criticalMs = criticalAfterHours * 60 * 60 * 1000;
  const eligible = ageMs >= minAgeMs;
  const critical = ageMs >= criticalMs;
  const remainingMs = eligible ? 0 : minAgeMs - ageMs;
  return {
    key,
    name,
    version,
    source,
    publishedAt,
    anchor: anchor.toISOString(),
    firstSeen,
    lastSeen: nowIso,
    ageMs,
    age: formatDuration(ageMs),
    minAgeHours,
    criticalAfterHours,
    eligible,
    critical,
    remainingMs,
    remaining: eligible ? "0m" : formatDuration(remainingMs),
    eligibleAt: new Date(anchor.getTime() + minAgeMs).toISOString(),
    criticalAt: new Date(anchor.getTime() + criticalMs).toISOString(),
    clock: { firstSeen, lastSeen: nowIso, lastSource: source },
  };
}

function publicPublishAge(age) {
  if (age === null || age === undefined) return null;
  const { clock, ...rest } = age;
  return rest;
}

const DEPENDABOT_VERSION = "v?\\d+\\.\\d+\\.\\d+(?:[-+][0-9A-Za-z.-]+)?";

/** Parse candidate package versions from a Dependabot PR title and body. */
export function parseDependabotCandidates(pr) {
  const found = new Map();
  const add = (rawName, rawVersion, rawFrom = null) => {
    const name = String(rawName ?? "").trim();
    const version = String(rawVersion ?? "").trim().replace(/^v/, "");
    if (name === "" || parseSemver(version) === null) return;
    const key = `${name}@${version}`;
    if (found.has(key)) return;
    let from = null;
    if (rawFrom !== null && rawFrom !== undefined) {
      const candidateFrom = String(rawFrom).trim().replace(/^v/, "");
      if (parseSemver(candidateFrom) !== null) from = candidateFrom;
    }
    found.set(key, { name, version, from });
  };
  const title = typeof pr?.title === "string" ? pr.title : "";
  const body = typeof pr?.body === "string" ? pr.body : "";
  const pattern = new RegExp(
    `\\b(?:Bumps?|Updates?)\\s+\\[?\`?([@a-zA-Z0-9/_.-]+)\`?\\]?(?:\\([^)]*\\))?\\s+(?:from\\s+\`?(${DEPENDABOT_VERSION})\`?\\s+)?to\\s+\`?(${DEPENDABOT_VERSION})\`?`,
    "gi",
  );
  for (const text of [title, body]) {
    for (const match of text.matchAll(pattern)) add(match[1], match[3], match[2] ?? null);
  }
  return [...found.values()];
}

/** Held-by-publish-age continuation: age, remaining time, eligible time, next retry. */
export function publishAgeContinuation({
  name,
  current,
  target,
  age,
  remaining,
  eligibleAt,
  owner = DEFAULT_SWEEP_AUTOMATION,
}) {
  const missing = [
    name ? null : "name",
    current ? null : "current",
    target ? null : "target",
    age ? null : "age",
    remaining ? null : "remaining",
    eligibleAt ? null : "eligibleAt",
    owner?.id ? null : "owner.id",
  ].filter(Boolean);
  if (missing.length > 0) {
    throw new SweepFailure(
      "continuation:incomplete",
      `publish-age continuation is missing ${missing.join(", ")}; every held update must name its package, target, age, eligible time and automation owner`,
    );
  }
  return {
    package: name,
    current,
    target,
    gate: "publish-age-floor",
    age,
    remaining,
    eligibleAt,
    automationOwner: owner.name,
    automationId: owner.id,
    retry: `next scheduled run (${owner.schedule})`,
    requiresOperator: false,
  };
}

/** Collect the active promotion work items a survey currently sees. */
export function collectSloItems(survey) {
  const items = [];
  for (const vulnerability of survey?.audit?.vulnerabilities ?? []) {
    const advisories = vulnerability.advisories?.length > 0
      ? vulnerability.advisories
      : [{ id: null, title: "", range: "" }];
    for (const advisory of advisories) {
      const reference = advisory.id ?? advisory.title ?? advisory.range ?? "advisory";
      const id = `security-advisory:${vulnerability.name}:${reference}`;
      items.push({
        id,
        class: "security-advisory",
        label: `${vulnerability.name} ${vulnerability.severity ?? "unknown"} ${reference}`,
        current: advisory.range ?? null,
        target: "patched version",
        detail: advisory.title ?? "",
        publishAge: vulnerability.publishAge ?? null,
        eligible: vulnerability.eligible ?? true,
        heldByPublishAge: vulnerability.heldByPublishAge ?? false,
        critical: vulnerability.critical ?? false,
      });
    }
  }
  for (const pr of survey?.dependabotPrs ?? []) {
    items.push({
      id: `dependabot-pr:${pr.number}`,
      class: "dependabot-pr",
      label: `#${pr.number} ${pr.title ?? ""}`.trim(),
      current: pr.headRefName ?? null,
      target: pr.action === "rebase-or-recreate" ? "rebase/recreate then gates+merge" : "gates+merge",
      detail: pr.reason ?? "",
      publishAge: pr.publishAge ?? null,
      eligible: pr.eligible ?? true,
      heldByPublishAge: pr.heldByPublishAge ?? false,
      critical: pr.critical ?? false,
    });
  }
  for (const update of survey?.updates ?? []) {
    if (update.rangeSafe && update.rangeSafeTarget) {
      const className = update.group === "production" ? "range-safe-production" : "range-safe-development";
      items.push({
        id: `update:${update.name}:${update.current}:${update.rangeSafeTarget}`,
        class: className,
        label: `${update.name} ${update.current} -> ${update.rangeSafeTarget}`,
        current: update.current,
        target: update.rangeSafeTarget,
        detail: `${update.group} dependency within ${update.range ?? "range"}`,
        publishAge: update.publishAge ?? null,
        eligible: update.eligible ?? true,
        heldByPublishAge: update.heldByPublishAge ?? false,
        critical: update.critical ?? false,
      });
    }
    const breakingTarget = update.breakingTarget ?? (update.kind === "pinned" ? update.latest : null);
    if (breakingTarget !== null && breakingTarget !== undefined && breakingTarget !== update.current) {
      items.push({
        id: `breaking-migration:${update.name}:${update.current}:${breakingTarget}`,
        class: "breaking-migration",
        label: `${update.name} ${update.current} -> ${breakingTarget}`,
        current: update.current,
        target: breakingTarget,
        detail: update.kind === "pinned"
          ? `pinned by ${update.pinnedBy ?? "manifest pin"}`
          : `outside ${update.range ?? "declared range"}`,
        publishAge: update.breakingPublishAge ?? null,
        eligible: false,
        heldByPublishAge: false,
        critical: false,
      });
    }
  }
  for (const drift of survey?.pinDrifts ?? []) {
    items.push({
      id: `pin-or-doc-drift:${drift.kind}:${drift.name}:${drift.detail}`,
      class: "pin-or-doc-drift",
      label: `${drift.kind}: ${drift.name}`,
      current: null,
      target: "matches lockfile and documentation",
      detail: drift.detail ?? "",
    });
  }
  for (const claim of survey?.staleDocClaims ?? []) {
    items.push({
      id: `pin-or-doc-drift:stale-doc:${claim.doc}:${claim.name ?? "unknown"}:${claim.claimedVersion}:${claim.latestVersion ?? "unknown"}`,
      class: "pin-or-doc-drift",
      label: `${claim.doc} claims Latest published ${claim.claimedVersion}${claim.name ? ` for ${claim.name}` : ""}`,
      current: claim.claimedVersion,
      target: claim.latestVersion ?? "current registry version",
      detail: `registry reports ${claim.latestVersion ?? "unknown"}`,
    });
  }
  return items;
}

/**
 * Evaluate every active item against its class SLO. `priorItems` is the
 * persisted state map from earlier runs; an item's firstSeen carries forward
 * by id so re-reporting never resets its clock. An item is overdue strictly
 * after its SLO window (ageMs > sloMs); the exact boundary is still on time.
 */
export function evaluateSloItems({ items, priorItems = {}, now = new Date() }) {
  const nowDate = toValidDate(now, "slo:invalid-now", "now");
  const nowIso = nowDate.toISOString();
  const entries = [];
  const stateItems = {};
  for (const item of items ?? []) {
    if (item === null || typeof item !== "object" || typeof item.id !== "string" || item.id === "" || typeof item.class !== "string") {
      throw new SweepFailure("slo:incomplete-item", `every SLO item needs a non-empty id and class, got ${JSON.stringify(item)}`);
    }
    const config = sloForClass(item.class);
    const prior = priorItems?.[item.id];
    const firstSeenRaw = prior?.firstSeen ?? nowIso;
    const firstSeenDate = toValidDate(firstSeenRaw, "slo:invalid-first-seen", `item ${item.id} firstSeen`);
    const firstSeen = firstSeenDate.toISOString();
    const ageMs = Math.max(0, nowDate.getTime() - firstSeenDate.getTime());
    const sloMs = config.sloHours * 60 * 60 * 1000;
    const overdue = ageMs > sloMs;
    const overdueMs = overdue ? ageMs - sloMs : 0;
    const entry = {
      ...item,
      sloHours: config.sloHours,
      sloAction: config.action,
      firstSeen,
      lastSeen: nowIso,
      ageMs,
      age: formatDuration(ageMs),
      deadline: new Date(firstSeenDate.getTime() + sloMs).toISOString(),
      overdue,
      overdueMs,
      overdueBy: overdue ? formatDuration(overdueMs) : "0m",
    };
    entries.push(entry);
    stateItems[item.id] = { ...item, firstSeen, lastSeen: nowIso };
  }
  return {
    entries,
    overdue: entries.filter((entry) => entry.overdue),
    stateItems,
  };
}

/** Stable id for a baseline-gate blocker SLO item. */
export function baselineBlockerId({ gate, item }) {
  if (typeof gate !== "string" || gate.trim() === "" || typeof item !== "string" || item.trim() === "") {
    throw new SweepFailure("blocker:incomplete", "a baseline blocker needs a non-empty gate and item id");
  }
  return `baseline-gate-blocker:${gate}:${item}`;
}

/** Add or refresh a baseline-gate blocker, preserving its original firstSeen. */
export function recordBaselineBlocker(state, { gate, item, label = null, detail = "" }, now = new Date()) {
  const id = baselineBlockerId({ gate, item });
  const nowIso = toValidDate(now, "slo:invalid-now", "now").toISOString();
  const prior = state?.items?.[id];
  const firstSeen = prior?.firstSeen ?? nowIso;
  return {
    ...state,
    version: 1,
    updatedAt: nowIso,
    items: {
      ...(state?.items ?? {}),
      [id]: {
        id,
        class: "baseline-gate-blocker",
        label: label ?? `baseline gate ${gate} blocking ${item}`,
        current: gate,
        target: "unblocked",
        detail,
        gate,
        update: item,
        firstSeen,
        lastSeen: nowIso,
      },
    },
  };
}

/** Remove a resolved baseline-gate blocker; clearing an unknown one fails loud. */
export function clearBaselineBlocker(state, { gate, item }, now = new Date()) {
  const id = baselineBlockerId({ gate, item });
  const items = { ...(state?.items ?? {}) };
  if (!Object.prototype.hasOwnProperty.call(items, id)) {
    throw new SweepFailure("blocker:not-found", `no baseline blocker is recorded for ${gate} on ${item}`);
  }
  delete items[id];
  return {
    ...state,
    version: 1,
    updatedAt: toValidDate(now, "slo:invalid-now", "now").toISOString(),
    items,
  };
}

function emptySloState() {
  return { version: 1, updatedAt: null, items: {}, publishAgeClocks: {} };
}

function sloStatePath(p) {
  return resolve(p.root, p.stateFile);
}

function readSloState(p) {
  const target = sloStatePath(p);
  if (!p.exists(target)) return emptySloState();
  const raw = p.readFile(target);
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new SweepFailure("slo:invalid-state", `${target} is not valid JSON`);
  }
  if (
    parsed === null ||
    typeof parsed !== "object" ||
    parsed.version !== 1 ||
    parsed.items === null ||
    typeof parsed.items !== "object" ||
    Array.isArray(parsed.items)
  ) {
    throw new SweepFailure("slo:invalid-state", `${target} must be a version 1 object with an items map`);
  }
  if (
    parsed.publishAgeClocks !== undefined &&
    (parsed.publishAgeClocks === null ||
      typeof parsed.publishAgeClocks !== "object" ||
      Array.isArray(parsed.publishAgeClocks))
  ) {
    throw new SweepFailure("slo:invalid-state", `${target} publishAgeClocks must be an object when present`);
  }
  return parsed;
}

function writeSloState(p, state) {
  const target = sloStatePath(p);
  p.mkdir(dirname(target));
  const temporary = `${target}.tmp-${process.pid}`;
  p.writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`);
  p.rename(temporary, target);
  return target;
}

// ---------------------------------------------------------------------------
// Preflight
// ---------------------------------------------------------------------------

async function preflight(p) {
  const failures = [];
  const report = (name, ok, detail = "") => {
    p.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail === "" ? "" : ` — ${detail}`}`);
    if (!ok) failures.push({ name, detail });
  };

  const status = git(p, ["status", "--porcelain"]).stdout.trim();
  report(
    "clean-tree",
    status === "",
    status === "" ? "" : `${status.split("\n").length} uncommitted path(s), starting "${status.split("\n")[0].trim()}"`,
  );

  const mergeHead = git(p, ["rev-parse", "--git-path", "MERGE_HEAD"]).stdout.trim();
  const mergeInFlight = mergeHead !== "" && p.exists(resolve(p.root, mergeHead));
  report("no-merge-in-flight", !mergeInFlight, mergeInFlight ? "a merge is unresolved in this checkout; the preflight gate blocks until the checkout is clean" : "");

  const branch = git(p, ["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim();
  report("not-on-main", branch !== "main", branch === "main" ? "the sweep never commits to main; work on dev" : "");

  const hasOrigin = git(p, ["remote", "get-url", "origin"]).status === 0;
  if (hasOrigin) {
    const fetched = git(p, ["fetch", "origin", "--quiet"]);
    report("origin-fetched", fetched.status === 0, fetched.status === 0 ? "" : (fetched.stderr || fetched.stdout).trim().slice(0, 200));
    if (fetched.status === 0 && git(p, ["rev-parse", "--verify", "--quiet", "origin/dev"]).status === 0) {
      const contains = git(p, ["merge-base", "--is-ancestor", "origin/dev", "HEAD"]);
      report(
        "dev-up-to-date",
        contains.status === 0,
        contains.status === 0 ? "" : `${branch} does not contain origin/dev; rebase onto the fetched origin/dev first`,
      );
    }
  } else {
    report("origin-fetched", true, "no origin remote; local-only checkout");
  }

  p.log(failures.length === 0 ? "  preflight: ready to sweep" : `  preflight: ${failures.length} blocker(s)`);
  return { failures };
}

// ---------------------------------------------------------------------------
// Survey
// ---------------------------------------------------------------------------

function npmJson(p, args) {
  const result = p.exec("npm", args, { cwd: p.root });
  // `npm audit` and `npm outdated` both exit 1 when they have findings; the
  // JSON body on stdout is the answer. Anything else is a real failure.
  const acceptable = result.status === 0 || result.status === 1;
  if (!acceptable) {
    throw new SweepFailure(
      `survey:npm-${args[0]}`,
      `npm ${args.join(" ")} exited ${result.status}: ${(result.stderr || result.stdout).trim().slice(0, 300)}`,
    );
  }
  const raw = result.stdout.trim();
  if (raw === "") return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new SweepFailure(`survey:npm-${args[0]}`, `npm ${args.join(" ")} did not return JSON`);
  }
}

function readTechDebtDocs(p) {
  const dir = join(p.root, "docs", "tech-debt");
  if (!p.exists(dir)) return [];
  return p
    .listDir(dir)
    .filter((name) => name.endsWith(".md"))
    .sort()
    .map((name) => ({
      path: `docs/tech-debt/${name}`,
      text: p.readFile(join(dir, name)),
    }));
}

function readJsonFile(p, step, file) {
  const raw = readRepoFile(p, step, file);
  try {
    return JSON.parse(raw);
  } catch {
    throw new SweepFailure(`${step}:invalid-json`, `${file} is not valid JSON`);
  }
}

export async function collectSurvey(p) {
  const now = p.now();
  const policy = resolveTimingPolicy({
    path: p.policyFile,
    exists: p.exists,
    readFile: p.readFile,
    warn: p.warn,
  });
  const priorSloState = readSloState(p);
  const packageJson = readJsonFile(p, "survey", "package.json");
  const packageLock = readJsonFile(p, "survey", "package-lock.json");
  const audit = extractAudit(npmJson(p, ["audit", "--json"]));
  const outdatedRaw = npmJson(p, ["outdated", "--json"]);
  const techDebtDocs = readTechDebtDocs(p);

  const prResult = p.exec(
    "gh",
    ["pr", "list", "--repo", REPO, "--base", "dev", "--state", "open", "--limit", "100", "--json", PR_FIELDS],
    { cwd: p.root },
  );
  if (prResult.status !== 0) {
    throw new SweepFailure(
      "prs:gh",
      `gh pr list exited ${prResult.status}: ${(prResult.stderr || prResult.stdout).trim().slice(0, 300)}`,
    );
  }
  let prsRaw;
  try {
    prsRaw = JSON.parse(prResult.stdout || "[]");
  } catch {
    throw new SweepFailure("prs:gh", "gh pr list did not return JSON");
  }
  const prs = planPrs(prsRaw);

  const priorClocks = priorSloState.publishAgeClocks ?? {};
  const observedClocks = {};
  const publishTimesByName = new Map();
  const fetchPublishTimes = (name) => {
    if (publishTimesByName.has(name)) return publishTimesByName.get(name);
    const viewed = p.exec("npm", ["view", name, "time", "--json"], { cwd: p.root });
    const times = viewed.status === 0 ? parseRegistryPublishTimes(viewed.stdout) : null;
    publishTimesByName.set(name, times);
    return times;
  };
  const resolveAge = (name, version) => {
    const age = resolvePublishAge({
      name,
      version,
      now,
      policy,
      publishTimes: fetchPublishTimes(name),
      priorClocks,
    });
    observedClocks[age.key] = age.clock;
    return age;
  };

  const { pins: rawDocPins } = parseTechDebtDocs(techDebtDocs);
  const pinnedByName = new Map(rawDocPins.map((pin) => [pin.name, pin]));
  const latestByName = {};
  for (const [name, info] of Object.entries(outdatedRaw ?? {})) {
    if (typeof info?.latest === "string") latestByName[name] = info.latest;
  }
  for (const pin of rawDocPins) {
    if (latestByName[pin.name] !== undefined) continue;
    const viewed = p.exec("npm", ["view", pin.name, "version", "--json"], { cwd: p.root });
    if (viewed.status === 0) {
      try {
        const latest = JSON.parse(viewed.stdout);
        if (typeof latest === "string") latestByName[pin.name] = latest;
      } catch {
        // The stale-claim check records "latest unknown" rather than guessing.
      }
    }
  }

  const pins = extractPins({ packageJson, packageLock, techDebtDocs, latestByName });

  for (const vulnerability of audit.vulnerabilities) {
    if (vulnerability.fixVersion === null || parseSemver(vulnerability.fixVersion) === null) continue;
    const age = resolveAge(vulnerability.fixName ?? vulnerability.name, vulnerability.fixVersion);
    vulnerability.publishAge = publicPublishAge(age);
    vulnerability.eligible = age.eligible;
    vulnerability.heldByPublishAge = !age.eligible;
    vulnerability.critical = age.critical;
  }

  const updates = Object.entries(outdatedRaw ?? {}).map(([name, info]) => {
    const rangeSpec = packageJson.dependencies?.[name] ?? packageJson.devDependencies?.[name] ?? null;
    const spec = parseSpec(rangeSpec);
    const current =
      info.current ??
      packageLock?.packages?.[`node_modules/${name}`]?.version ??
      "0.0.0";
    const wanted = info.wanted ?? current;
    const latest = info.latest ?? wanted;
    const docPin = pinnedByName.get(name) ?? null;
    const classification = classifyUpdate({
      current,
      wanted,
      latest,
      range: rangeSpec ?? "*",
      pinnedBy: docPin?.doc ?? null,
      exactPin: spec?.operator === "exact",
    });
    const rangeSafePublishAge =
      classification.rangeSafe && classification.rangeSafeTarget !== null
        ? resolveAge(name, classification.rangeSafeTarget)
        : null;
    const breakingPublishAge =
      classification.breakingTarget !== null && classification.breakingTarget !== classification.rangeSafeTarget
        ? resolveAge(name, classification.breakingTarget)
        : null;
    return {
      name,
      group: packageJson.dependencies?.[name] !== undefined ? "production" : "development",
      current,
      wanted,
      latest,
      range: rangeSpec,
      pinnedBy: classification.pinnedBy,
      kind: classification.kind,
      rangeSafe: classification.rangeSafe,
      rangeSafeTarget: classification.rangeSafeTarget,
      breakingTarget: classification.breakingTarget,
      publishAge: publicPublishAge(rangeSafePublishAge),
      breakingPublishAge: publicPublishAge(breakingPublishAge),
      eligible: rangeSafePublishAge === null ? false : rangeSafePublishAge.eligible,
      heldByPublishAge: rangeSafePublishAge !== null && !rangeSafePublishAge.eligible,
      critical: rangeSafePublishAge === null ? false : rangeSafePublishAge.critical,
    };
  });

  const gatedPrs = [];
  const dependabotPrs = [];
  for (const pr of prs) {
    if (pr.kind !== "dependabot") {
      gatedPrs.push(pr);
      continue;
    }
    const candidates = parseDependabotCandidates(pr);
    if (candidates.length === 0) {
      const unreadable = {
        ...pr,
        action: "hold-publish-age",
        structuralAction: pr.action,
        reason:
          "Dependabot PR candidate version could not be read; the publish-age floor cannot be verified, so do not merge until the candidate is checked by hand",
        candidates: [],
        publishAge: null,
        eligible: false,
        heldByPublishAge: true,
        critical: false,
      };
      gatedPrs.push(unreadable);
      dependabotPrs.push(unreadable);
      continue;
    }
    const agedCandidates = candidates.map((candidate) => ({
      ...candidate,
      ...resolveAge(candidate.name, candidate.version),
    }));
    const limiting = agedCandidates.reduce(
      (oldest, candidate) => (candidate.ageMs < oldest.ageMs ? candidate : oldest),
      agedCandidates[0],
    );
    const eligible = agedCandidates.every((candidate) => candidate.eligible);
    const critical = eligible && agedCandidates.some((candidate) => candidate.critical);
    const gatedPr = eligible
      ? {
          ...pr,
          ...(critical
            ? {
                reason: `${pr.reason}; publish age ${limiting.age} meets the ${policy.criticalAfterHours}h critical threshold, promote in this run when gates allow`,
              }
            : {}),
          candidates: agedCandidates.map((candidate) => ({
            name: candidate.name,
            version: candidate.version,
            from: candidate.from ?? null,
            source: candidate.source,
            publishedAt: candidate.publishedAt,
            age: candidate.age,
            ageMs: candidate.ageMs,
            eligible: candidate.eligible,
            critical: candidate.critical,
            remaining: candidate.remaining,
            eligibleAt: candidate.eligibleAt,
            anchor: candidate.anchor,
            firstSeen: candidate.firstSeen,
          })),
          publishAge: publicPublishAge(limiting),
          eligible,
          heldByPublishAge: false,
          critical,
        }
      : {
          ...pr,
          action: "hold-publish-age",
          structuralAction: pr.action,
          reason: `candidate ${limiting.name} ${limiting.version} is younger than the ${policy.minAgeHours}h publish-age floor (age ${limiting.age}, ${limiting.remaining} remaining, eligible at ${limiting.eligibleAt}); do not merge until eligible`,
          candidates: agedCandidates.map((candidate) => ({
            name: candidate.name,
            version: candidate.version,
            from: candidate.from ?? null,
            source: candidate.source,
            publishedAt: candidate.publishedAt,
            age: candidate.age,
            ageMs: candidate.ageMs,
            eligible: candidate.eligible,
            critical: candidate.critical,
            remaining: candidate.remaining,
            eligibleAt: candidate.eligibleAt,
            anchor: candidate.anchor,
            firstSeen: candidate.firstSeen,
          })),
          publishAge: publicPublishAge(limiting),
          eligible: false,
          heldByPublishAge: true,
          critical: false,
        };
    gatedPrs.push(gatedPr);
    dependabotPrs.push(gatedPr);
  }

  const survey = {
    date: formatDate(now),
    timingPolicy: policy,
    audit,
    updates,
    pins,
    prs: gatedPrs,
    waves: {
      rangeSafe: updates.filter((update) => update.rangeSafe).map((update) => update.name),
      pinned: updates.filter((update) => update.kind === "pinned").map((update) => update.name),
      breaking: updates.filter((update) => update.breakingTarget !== null).map((update) => update.name),
    },
    staleDocClaims: pins.docLatestClaims.filter((claim) => claim.stale),
    pinDrifts: pins.drift,
  };
  survey.dependabotPrs = dependabotPrs;
  survey.touchedPrs = gatedPrs.filter((pr) => pr.kind !== "dependabot");
  survey.automation = { ...DEFAULT_SWEEP_AUTOMATION };
  const priorBlockers = Object.values(priorSloState.items ?? {}).filter(
    (entry) => entry !== null && typeof entry === "object" && entry.class === "baseline-gate-blocker",
  );
  survey.baselineGateBlockers = priorBlockers;
  const slo = evaluateSloItems({
    items: [...collectSloItems(survey), ...priorBlockers],
    priorItems: priorSloState.items ?? {},
    now,
  });
  survey.slo = {
    stateFile: p.stateFile,
    table: UPDATE_PROMOTION_SLOS.map((entry) => {
      const entries = slo.entries.filter((item) => item.class === entry.class);
      return {
        ...entry,
        active: entries.length,
        overdue: entries.filter((item) => item.overdue).length,
        critical: entries.filter((item) => item.critical === true).length,
      };
    }),
    items: slo.entries,
    overdue: slo.overdue,
  };
  survey.overdue = slo.overdue;
  survey.critical = slo.entries.filter((entry) => entry.critical === true);
  survey.publishAge = {
    clocks: observedClocks,
    held: slo.entries.filter((entry) => entry.heldByPublishAge === true),
    critical: survey.critical,
  };
  survey.continuations = [];
  for (const item of survey.publishAge.held) {
    if (item.publishAge === null || item.publishAge === undefined) continue;
    let name = item.publishAge.name;
    let current = item.current;
    let target = item.publishAge.version;
    if (item.class === "dependabot-pr") {
      const number = Number(String(item.id).split(":").pop());
      const pr = survey.dependabotPrs.find((candidatePr) => candidatePr.number === number);
      const candidate = pr?.candidates?.find(
        (entry) => entry.name === item.publishAge.name && entry.version === item.publishAge.version,
      );
      if (candidate !== undefined) {
        name = candidate.name;
        current = candidate.from ?? pr?.headRefName ?? "current";
        target = candidate.version;
      } else if (pr !== undefined) {
        current = pr.headRefName ?? "current";
      }
    }
    if (typeof current !== "string" || current === "") current = "current";
    survey.continuations.push(
      publishAgeContinuation({
        name,
        current,
        target,
        age: item.publishAge.age,
        remaining: item.publishAge.remaining,
        eligibleAt: item.publishAge.eligibleAt,
      }),
    );
  }
  survey.hasWork =
    survey.audit.total > 0 ||
    updates.length > 0 ||
    survey.dependabotPrs.length > 0 ||
    survey.staleDocClaims.length > 0 ||
    survey.pinDrifts.length > 0 ||
    survey.overdue.length > 0 ||
    survey.critical.length > 0;
  if (!p.dryRun) {
    writeSloState(p, {
      ...priorSloState,
      version: 1,
      updatedAt: now.toISOString(),
      items: slo.stateItems,
      publishAgeClocks: { ...priorClocks, ...observedClocks },
    });
  }
  p.state.survey = survey;
  return survey;
}

function formatDate(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

// ---------------------------------------------------------------------------
// Landed-promotion What's-new bullet
// ---------------------------------------------------------------------------

/**
 * The nightly release preflight requires a non-empty `[Unreleased]` group. A
 * sweep that only lands dependency promotions changes no user-facing behavior,
 * so the driver writes one deterministic What's-new bullet saying plainly
 * which packages landed. The fixed lead is the fold key: later promotions in
 * the same unreleased cycle merge into its sub-bullet list instead of stacking
 * another bullet.
 */
export const PROMOTION_SURFACE = "Dependencies";
export const PROMOTION_LEAD = "**Dependency updates land in this release.**";

function parsePromotionVersion(value, label) {
  if (typeof value !== "string" || parseSemver(value) === null) {
    throw new SweepFailure(
      "promotion:invalid-version",
      `${label} must be a semantic version, got ${JSON.stringify(value)}`,
    );
  }
  return value.trim();
}

/** Parses `<name>@<from>-><to>` or a `{ name, current, target }` object. */
export function parsePromotedUpdate(entry) {
  if (typeof entry === "string") {
    const match = /^(.+?)@(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)->(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/.exec(
      entry.trim(),
    );
    if (match === null) {
      throw new SweepFailure(
        "promotion:invalid-spec",
        `"${entry}" is not <name>@<from>-><to>, for example zod@4.0.0->4.2.0`,
      );
    }
    return { name: match[1], current: match[2], target: match[3] };
  }
  if (entry === null || typeof entry !== "object") {
    throw new SweepFailure("promotion:invalid-spec", `a promotion must be a string or object, got ${JSON.stringify(entry)}`);
  }
  if (typeof entry.name !== "string" || entry.name.trim() === "") {
    throw new SweepFailure("promotion:incomplete", `a promotion needs a non-empty package name, got ${JSON.stringify(entry)}`);
  }
  return {
    name: entry.name.trim(),
    current: parsePromotionVersion(entry.current, `promotion ${entry.name} current`),
    target: parsePromotionVersion(entry.target, `promotion ${entry.name} target`),
  };
}

/** Validates and dedupes landed promotions by package name, sorted for stable output. */
export function normalizePromotions(promotions) {
  const byName = new Map();
  for (const entry of promotions ?? []) {
    const parsed = parsePromotedUpdate(entry);
    byName.set(parsed.name, parsed);
  }
  return [...byName.values()].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
}

/** Renders the one deterministic dependency-promotion bullet and its package sub-bullets. */
export function renderPromotionBullet(entries) {
  const normalized = normalizePromotions(entries);
  if (normalized.length === 0) return null;
  const lines = [`- ${PROMOTION_LEAD}`];
  for (const entry of normalized) {
    lines.push(`  - ${entry.name} ${entry.current} to ${entry.target}`);
  }
  return lines.join("\n");
}

function parsePromotionChild(line) {
  const match = /^  - (.+?) (\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?) to (\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)$/.exec(line);
  if (match === null) {
    throw new SweepFailure(
      "promotion:unreadable-bullet",
      `the existing dependency bullet carries an unreadable sub-bullet: ${JSON.stringify(line)}`,
    );
  }
  return { name: match[1], current: match[2], target: match[3] };
}

function trimBlankEdgeLines(lines) {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start].trim() === "") start += 1;
  while (end > start && lines[end - 1].trim() === "") end -= 1;
  return lines.slice(start, end);
}

/**
 * Applies a sweep outcome to CHANGELOG.md's `[Unreleased]` group.
 *
 * Only `promoted` (actually landed) entries are written; `blocked` and
 * held-back updates are counted and ignored so they can never add a bullet
 * before they land. One fixed-lead bullet lives under `#### Dependencies` in
 * `### Changed`: the first promotion adds it, later promotions fold their
 * package sub-bullets into it, and repeating the same promotion leaves the
 * file byte-identical. Published sections are never touched.
 */
export function applyPromotionChangelog({
  markdown,
  promoted = [],
  blocked = [],
} = {}) {
  const landed = normalizePromotions(promoted);
  const ignoredBlocked = (blocked ?? []).length;
  if (landed.length === 0) {
    return {
      markdown,
      changed: false,
      action: "unchanged",
      bullet: null,
      entries: [],
      ignoredBlocked,
    };
  }

  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.startsWith("## [Unreleased]"));
  if (start === -1) {
    throw new SweepFailure(
      "promotion:unreleased-missing",
      "CHANGELOG.md has no `## [Unreleased]` group to carry the dependency bullet",
    );
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (lines[index].startsWith("## ")) {
      end = index;
      break;
    }
  }

  const bulletPrefix = `- ${PROMOTION_LEAD}`;
  const existingIndex = lines.findIndex(
    (line, index) => index > start && index < end && line.trimEnd() === bulletPrefix,
  );

  if (existingIndex !== -1) {
    let childEnd = existingIndex + 1;
    const existingEntries = [];
    while (childEnd < end && /^  - /.test(lines[childEnd])) {
      existingEntries.push(parsePromotionChild(lines[childEnd]));
      childEnd += 1;
    }
    const merged = normalizePromotions([...existingEntries, ...landed]);
    const rendered = renderPromotionBullet(merged);
    const replacement = rendered.split("\n");
    const current = lines.slice(existingIndex, childEnd);
    if (JSON.stringify(current) === JSON.stringify(replacement)) {
      return {
        markdown,
        changed: false,
        action: "unchanged",
        bullet: rendered,
        entries: merged,
        ignoredBlocked,
      };
    }
    const nextLines = [...lines.slice(0, existingIndex), ...replacement, ...lines.slice(childEnd)];
    return {
      markdown: nextLines.join("\n"),
      changed: true,
      action: "folded",
      bullet: rendered,
      entries: merged,
      ignoredBlocked,
    };
  }

  let changedIndex = -1;
  for (let index = start + 1; index < end; index += 1) {
    if (lines[index] === "### Changed") {
      changedIndex = index;
      break;
    }
  }
  if (changedIndex === -1) {
    throw new SweepFailure(
      "promotion:changed-missing",
      "CHANGELOG.md's [Unreleased] group has no `### Changed` subsection to file the dependency bullet under",
    );
  }
  let changedEnd = end;
  for (let index = changedIndex + 1; index < end; index += 1) {
    if (lines[index].startsWith("### ")) {
      changedEnd = index;
      break;
    }
  }

  const rendered = renderPromotionBullet(landed);
  const bulletLines = rendered.split("\n");
  const surfaceIndex = lines.findIndex(
    (line, index) => index > changedIndex && index < changedEnd && line === `#### ${PROMOTION_SURFACE}`,
  );

  if (surfaceIndex !== -1) {
    let surfaceEnd = changedEnd;
    for (let index = surfaceIndex + 1; index < changedEnd; index += 1) {
      if (lines[index].startsWith("### ") || lines[index].startsWith("#### ")) {
        surfaceEnd = index;
        break;
      }
    }
    const existingContent = trimBlankEdgeLines(lines.slice(surfaceIndex + 1, surfaceEnd));
    const nextContent = existingContent.length > 0 ? [...existingContent, "", ...bulletLines] : bulletLines;
    const nextLines = [
      ...lines.slice(0, surfaceIndex + 1),
      "",
      ...nextContent,
      "",
      ...lines.slice(surfaceEnd),
    ];
    return {
      markdown: nextLines.join("\n"),
      changed: true,
      action: "added",
      bullet: rendered,
      entries: landed,
      ignoredBlocked,
    };
  }

  const existingContent = trimBlankEdgeLines(lines.slice(changedIndex + 1, changedEnd));
  const block = [`#### ${PROMOTION_SURFACE}`, "", ...bulletLines];
  const nextContent =
    existingContent.length > 0 ? [...existingContent, "", ...block] : block;
  const nextLines = [
    ...lines.slice(0, changedIndex + 1),
    "",
    ...nextContent,
    "",
    ...lines.slice(changedEnd),
  ];
  return {
    markdown: nextLines.join("\n"),
    changed: true,
    action: "added",
    bullet: rendered,
    entries: landed,
    ignoredBlocked,
  };
}

function validatePromotedPublishAge(p, promotions) {
  const policy = resolveTimingPolicy({
    path: p.policyFile,
    exists: p.exists,
    readFile: p.readFile,
    warn: p.warn,
  });
  if (promotions.length === 0) return [];
  const state = readSloState(p);
  const priorClocks = state.publishAgeClocks ?? {};
  const timesByName = new Map();
  const now = p.now();
  const ages = [];
  for (const entry of promotions) {
    if (!timesByName.has(entry.name)) {
      const viewed = p.exec("npm", ["view", entry.name, "time", "--json"], { cwd: p.root });
      timesByName.set(entry.name, viewed.status === 0 ? parseRegistryPublishTimes(viewed.stdout) : null);
    }
    const age = resolvePublishAge({
      name: entry.name,
      version: entry.target,
      now,
      policy,
      publishTimes: timesByName.get(entry.name),
      priorClocks,
    });
    if (!age.eligible) {
      throw new SweepFailure(
        "promotion:publish-age-floor",
        `cannot record ${entry.name} ${entry.current} -> ${entry.target}: published age ${age.age} (source ${age.source}), ${age.remaining} remaining, eligible at ${age.eligibleAt}; a held version earns no changelog bullet`,
      );
    }
    ages.push(age);
  }
  return ages;
}

/** Adds or folds the landed-promotion bullet in the checkout, plus its generated module. */
export async function recordPromotion(p, { promoted = [], blocked = [], json = false } = {}) {
  validatePromotedPublishAge(p, normalizePromotions(promoted));
  const changelogPath = join(p.root, "CHANGELOG.md");
  const before = readRepoFile(p, "record-promotion", "CHANGELOG.md");
  const outcome = applyPromotionChangelog({ markdown: before, promoted, blocked });
  const generatedFile = "lib/unreleased-changelog.generated.ts";
  if (!outcome.changed) {
    if (!json) {
      p.log(
        outcome.ignoredBlocked > 0
          ? `record-promotion: no landed promotions (${outcome.ignoredBlocked} blocked/held-back ignored); CHANGELOG.md unchanged`
          : "record-promotion: no landed promotions; CHANGELOG.md unchanged",
      );
    }
    return { ...outcome, files: [] };
  }
  if (!json) {
    p.log(`  plan: ${outcome.action} [Unreleased] ${PROMOTION_SURFACE} bullet in CHANGELOG.md`);
    for (const line of outcome.bullet.split("\n")) p.log(`    ${line}`);
    p.log(`  plan: regenerate ${generatedFile}`);
  }
  if (p.dryRun) {
    return { ...outcome, dryRun: true, files: [] };
  }
  p.writeFile(changelogPath, outcome.markdown);
  const generatedPath = join(p.root, generatedFile);
  p.mkdir(dirname(generatedPath));
  p.writeFile(generatedPath, renderUnreleasedModule(outcome.markdown));
  if (!json) {
    p.log(
      `record-promotion: ${outcome.action} [Unreleased] ${PROMOTION_SURFACE} bullet (${outcome.entries.length} package(s)); updated CHANGELOG.md and ${generatedFile}`,
    );
  }
  return { ...outcome, files: ["CHANGELOG.md", generatedFile] };
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const NO_OP_LINE = "update sweep: nothing to do — no advisories, no outdated packages, no Dependabot PRs, no pin drift";

export function renderReport(survey) {
  const lines = [`# Update sweep report — ${survey.date}`, ""];
  const automation = survey.automation ?? DEFAULT_SWEEP_AUTOMATION;
  const counts = survey.audit.counts;
  const severityOrder = ["critical", "high", "moderate", "low"];
  lines.push(
    survey.audit.total === 0
      ? "- audit: 0 vulnerabilities"
      : `- audit: ${survey.audit.total} vulnerabilities (${severityOrder
          .filter((key) => Number(counts[key] ?? 0) > 0)
          .map((key) => `${counts[key]} ${key}`)
          .join(", ")})`,
  );
  if (survey.audit.vulnerabilities.length > 0) {
    for (const entry of survey.audit.vulnerabilities) {
      const ids = entry.advisories.map((advisory) => advisory.id ?? advisory.title).join(", ");
      lines.push(`  - ${entry.name} (${entry.severity}): ${ids}`);
    }
  }
  const rangeSafeCount = survey.updates.filter((update) => update.rangeSafe).length;
  const breakingCount = survey.updates.filter((update) => update.breakingTarget !== null).length;
  const pinnedCount = survey.updates.filter((update) => update.kind === "pinned").length;
  lines.push(
    `- outdated: ${survey.updates.length} packages (${rangeSafeCount} range-safe, ${breakingCount} breaking, ${pinnedCount} pinned)`,
  );
  lines.push(
    `- open PRs: ${survey.prs.length} against dev (${survey.dependabotPrs.length} Dependabot, ${survey.touchedPrs.length} untouched: release or foreign)`,
  );
  lines.push(
    `- pins: ${survey.pins.dependencies.length} dependency specs, ${survey.pins.engines.length} engine floors, ${survey.pins.allowScripts.length} native-build approvals, ${survey.pins.documentedPins.length} documented pins; ${survey.pinDrifts.length} drift(s), ${survey.staleDocClaims.length} stale doc claim(s)`,
  );
  if (survey.timingPolicy !== undefined) {
    const timing = survey.timingPolicy;
    lines.push(
      "",
      "## Timing policy",
      `- publish-age floor: ${timing.minAgeHours}h after publication (source ${timing.minAgeSource}; policy file ${timing.path}, ${timing.present ? "present" : "absent"})`,
      `- critical threshold: ${timing.criticalAfterHours}h (source ${timing.criticalSource}); an eligible update available this long is critical and is promoted in this run when gates allow`,
      "- holds stay absolute at any age: pinned, breaking-migration, blocked, and gate-blocked updates are never bypassed by the publish-age floor or the critical tier",
      `- security advisories follow the same ${timing.minAgeHours}h floor; a patch younger than the floor is held and still fits the 24h security SLO because the floor is shorter than the SLO window`,
    );
  }

  if (survey.slo !== undefined) {
    lines.push("", "## Update-promotion SLOs");
    for (const entry of survey.slo.table) {
      lines.push(
        `- ${entry.class} — ${entry.label}: SLO ${entry.sloHours}h; ${entry.active} active, ${entry.overdue} overdue, ${entry.critical ?? 0} critical (publish age threshold); ${entry.action}`,
      );
    }
    lines.push("", "## SLO status");
    if (survey.slo.items.length === 0) lines.push("- no active promotion items");
    for (const item of survey.slo.items) {
      const tags = [];
      if (item.heldByPublishAge) {
        tags.push(`HELD by publish-age floor (${item.publishAge?.remaining ?? "0m"} remaining)`);
      }
      if (item.critical) tags.push("CRITICAL at publish age threshold");
      lines.push(
        `- ${item.overdue ? `OVERDUE by ${item.overdueBy}` : "within SLO"} — [${item.class}] ${item.label} (${item.id}); first seen ${item.firstSeen}, age ${item.age}, SLO ${item.sloHours}h${tags.length > 0 ? `; ${tags.join("; ")}` : ""}`,
      );
    }
    if (survey.slo.overdue.length > 0) {
      lines.push("", "## Overdue items — retry or repair now");
      for (const item of survey.slo.overdue) {
        lines.push(
          `- [${item.class}] ${item.label} (${item.id}): overdue by ${item.overdueBy} (first seen ${item.firstSeen}, age ${item.age}, SLO ${item.sloHours}h); ${item.sloAction}; Automation owner: ${automation.name} (${automation.id}); Retry: next scheduled run (${automation.schedule}); operator action: none`,
        );
      }
    }
    const heldByAge = survey.slo.items.filter((item) => item.heldByPublishAge === true);
    if (heldByAge.length > 0) {
      lines.push("", "## Held by publish-age floor — do not promote yet");
      for (const item of heldByAge) {
        const age = item.publishAge;
        lines.push(
          `- [${item.class}] ${item.label} (${item.id}): published age ${age.age} (source ${age.source}), ${age.remaining} remaining, eligible at ${age.eligibleAt} (publish-age-floor); Automation owner: ${automation.name} (${automation.id}); Retry: next scheduled run (${automation.schedule}); operator action: none`,
        );
      }
    }
    const criticalItems = survey.slo.items.filter((item) => item.critical === true);
    if (criticalItems.length > 0) {
      lines.push("", "## Critical updates — promote in this run when gates allow");
      lines.push(
        `Publish age ${survey.timingPolicy?.criticalAfterHours ?? 24}h or more: these eligible updates must be promoted in this run when gates allow; pinned, breaking, blocked, and gate-blocked holds stay absolute.`,
      );
      for (const item of criticalItems) {
        lines.push(
          `- [${item.class}] ${item.label} (${item.id}): publish age ${item.publishAge?.age ?? item.age} (source ${item.publishAge?.source ?? "unknown"}); promote in this run when gates allow; Automation owner: ${automation.name} (${automation.id}); Retry: next scheduled run (${automation.schedule}); operator action: none`,
        );
      }
    }
  }

  if (survey.prs.length > 0) {
    lines.push("", "## Open pull requests");
    for (const pr of survey.prs) {
      lines.push(
        `- #${pr.number} [${pr.kind}] ${pr.title} — ${pr.action}: ${pr.reason}${pr.headRefName ? ` (\`${pr.headRefName}\`)` : ""}`,
      );
    }
  }

  if (survey.updates.length > 0) {
    lines.push("", "## Wave 1 — range-safe updates");
    const rangeSafe = survey.updates.filter((update) => update.rangeSafe && update.heldByPublishAge !== true);
    if (rangeSafe.length === 0) lines.push("- none eligible");
    for (const update of rangeSafe) {
      lines.push(
        `- ${update.name} (${update.group}) ${update.current} → ${update.rangeSafeTarget} within \`${update.range ?? "unranged"}\`${update.breakingTarget ? ` (breaking ${update.breakingTarget} stays a follow-up)` : ""}${update.critical ? " (critical: publish age meets the critical threshold; promote in this run when gates allow)" : ""}`,
      );
    }
    const pinned = survey.updates.filter((update) => update.kind === "pinned");
    if (pinned.length > 0) {
      lines.push("", "## Pinned — follow-ups requiring a migration");
      for (const update of pinned) {
        lines.push(
          `- ${update.name} ${update.current} → ${update.latest} — pinned by ${update.pinnedBy}; do not auto-update`,
        );
      }
    }
    const breaking = survey.updates.filter((update) => update.breakingTarget !== null);
    if (breaking.length > 0) {
      lines.push("", "## Breaking updates — follow-ups");
      for (const update of breaking) {
        lines.push(
          `- ${update.name} (${update.group}) ${update.current} → ${update.breakingTarget} outside \`${update.range ?? "unranged"}\`${update.rangeSafeTarget ? `; range-safe step to ${update.rangeSafeTarget} may land in wave 1` : ""}`,
        );
      }
    }
  }

  if (survey.staleDocClaims.length > 0) {
    lines.push("", "## Stale documentation claims");
    for (const claim of survey.staleDocClaims) {
      lines.push(
        `- ${claim.doc}: "Latest published is ${claim.claimedVersion}" but the registry reports ${claim.latestVersion}${claim.name ? ` (${claim.name})` : ""}`,
      );
    }
  }
  if (survey.pinDrifts.length > 0) {
    lines.push("", "## Pin drift");
    for (const drift of survey.pinDrifts) lines.push(`- ${drift.kind}: ${drift.name} — ${drift.detail}`);
  }
  if (survey.pins.documentedPins.length > 0) {
    lines.push("", "## Documented pins");
    for (const pin of survey.pins.documentedPins) {
      lines.push(
        `- ${pin.name} pinned at ${pin.version} (lockfile ${pin.lockedVersion ?? "missing"}) by ${pin.doc}`,
      );
    }
  }
  if (survey.pins.engines.length > 0) {
    lines.push("", "## Engine floors");
    for (const engine of survey.pins.engines) lines.push(`- engines.${engine.name}: \`${engine.spec}\``);
  }
  lines.push(
    "",
    "## Safe automation — deterministic gates before any merge",
    "",
    "A green deterministic gate chain is the complete authority to merge; a red gate blocks that update and is recorded by name with its exit code. No gate is an operator escalation.",
  );
  for (const gate of planUpdateGates({ touchesShipped: false })) {
    lines.push(`- always: \`${gate.command}\` (${gate.name})`);
  }
  lines.push(
    "- shipped behavior or runtime dependencies: `npm run release-safety` (runs tests, typecheck, build, gates, every UAT suite, the live smoke with automatic host provisioning, and the release screenshots with deterministic evidence checks)",
  );
  lines.push(
    "- breaking migrations (`breaking-migration`): require the full `npm run release-safety` chain (every UAT suite in `tests/manual`, the live smoke, and the release shots) plus the explicit gating visual pass `npm run style-review -- --gate`; style-review exit 1 (SHOT-BROKEN), exit 2 (UNAVAILABLE), or exit 3 (UNVERIFIED) blocks that migration cleanly by named gate and exit code, never as an operator escalation",
  );
  lines.push(
    "",
    "## Automated retry ownership",
    "",
    `- Scheduled automation: ${automation.name} (${automation.id}), ${automation.schedule}.`,
    "- The next scheduled run of this automation re-surveys every update and retries every blocked or overdue item automatically. First-seen clocks live in the durable SLO state file outside the checkout, so every fresh worktree sees the same clocks and re-reporting never resets them.",
    "- When a deterministic baseline gate blocks a wave, repair the baseline in the same run when the fix fits, then rerun the chain and land the wave; otherwise record the baseline blocker with `record-blocker` and the continuation fields below. Clear it with `clear-blocker` once repaired or landed.",
    "- After a promotion lands, run `node scripts/update-sweep.mjs record-promotion --promoted <name>@<from>-><to>` so `CHANGELOG.md`'s `[Unreleased]` group carries the deterministic `#### Dependencies` What's-new bullet the next nightly release needs. Blocked or held-back updates are never recorded there until they land.",
  );
  for (const continuation of survey.continuations ?? []) {
    lines.push(describeContinuation(continuation));
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

export async function survey(p) {
  const outcome = await preflight(p);
  if (outcome.failures.length > 0) return { failures: outcome.failures, survey: null };
  const data = await collectSurvey(p);
  return { failures: [], survey: data };
}

export async function run(p, { reportPath = null, json = false } = {}) {
  const outcome = await preflight(p);
  if (outcome.failures.length > 0) {
    return { failures: outcome.failures, survey: null, noop: false };
  }
  const data = await collectSurvey(p);
  if (!data.hasWork) {
    p.out(NO_OP_LINE);
    return { failures: [], survey: data, noop: true };
  }
  if (json) {
    p.out(JSON.stringify(data, null, 2));
  } else {
    p.out(renderReport(data));
  }
  if (reportPath !== null) {
    if (p.dryRun) {
      p.log(`  plan: would write report to ${reportPath}`);
    } else {
      const target = resolve(p.root, reportPath);
      p.mkdir(dirname(target));
      p.writeFile(target, `${json ? JSON.stringify(data, null, 2) : renderReport(data)}\n`);
      p.log(`update-sweep: report written to ${target}`);
    }
  }
  return { failures: [], survey: data, noop: false };
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

const USAGE = `update-sweep — the deterministic half of a Focus Board update sweep

  node scripts/update-sweep.mjs <command> [options]

Commands
  preflight       refuse to start on a dirty tree, an unresolved merge, or main
  survey          read audit, outdated, pins, docs claims, PRs and SLO state; print a report
  run             preflight then survey; prints the plan, a quiet no-op, or a report
  record-blocker  persist a baseline-gate blocker with its original first-seen clock
  clear-blocker   remove a resolved baseline-gate blocker from the durable state
  record-promotion  add or fold the landed-promotion What's-new bullet in CHANGELOG.md's [Unreleased]

Options
  --dry-run        read and print only; write no report file or SLO state, mutate nothing
  --json           print the survey as JSON (before/after counts for the report)
  --report <path>  write the report file (never written under --dry-run)
  --root <path>    operate on another checkout (defaults to this repo)
  --state <path>   durable SLO state file (default ~/.local/state/focus-board/update-sweep-slo.json)
  --policy-file <path>  timing policy KEY=VALUE file (default ~/.config/focus-board/update-sweep-policy.env;
                         override with UPDATE_SWEEP_POLICY_FILE; defaults 12h floor and 24h critical)
  --gate <name>    baseline gate name for record-blocker / clear-blocker
  --item <id>      update item id blocked by the baseline gate
  --label <text>   optional human label for a recorded baseline blocker
  --detail <text>  optional detail for a recorded baseline blocker
  --promoted <name>@<from>-><to>  a landed promotion for record-promotion (repeatable)
  --help           show this help
`;

export function parseArgs(argv) {
  const options = {
    command: null,
    dryRun: false,
    json: false,
    report: null,
    root: null,
    state: null,
    policyFile: null,
    gate: null,
    item: null,
    label: null,
    detail: null,
    promoted: [],
    help: false,
  };
  const withValue = {
    "--report": "report",
    "--root": "root",
    "--state": "state",
    "--policy-file": "policyFile",
    "--policy-env": "policyFile",
    "--gate": "gate",
    "--item": "item",
    "--label": "label",
    "--detail": "detail",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const [flag, inline] = argument.split("=");
    if (flag === "--promoted") {
      const value = inline ?? argv[(index += 1)];
      if (value === undefined) throw new SweepFailure("cli:missing-value", `${flag} needs a value`);
      options.promoted.push(value);
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(withValue, flag)) {
      const value = inline ?? argv[(index += 1)];
      if (value === undefined) throw new SweepFailure("cli:missing-value", `${flag} needs a value`);
      options[withValue[flag]] = value;
      continue;
    }
    if (flag === "--dry-run") options.dryRun = true;
    else if (flag === "--json") options.json = true;
    else if (flag === "--help" || flag === "-h") options.help = true;
    else if (flag.startsWith("-")) throw new SweepFailure("cli:unknown-option", `${flag} is not an option this driver knows`);
    else if (options.command === null) options.command = flag;
    else throw new SweepFailure("cli:unexpected-argument", `"${flag}" follows the command ${options.command}`);
  }
  return options;
}

export async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    const failure = error instanceof SweepFailure ? error : new SweepFailure("cli:unexpected", error.message);
    console.error(`update-sweep:${failure.reason}: ${failure.detail}`);
    return 2;
  }
  if (options.help || options.command === null) {
    console.log(USAGE);
    return options.help ? 0 : 2;
  }
  const p = createSweep({
    root: options.root === null ? REPO_ROOT : resolve(options.root),
    dryRun: options.dryRun,
    ...(options.state === null ? {} : { stateFile: options.state }),
    ...(options.policyFile === null ? {} : { policyFile: resolve(options.policyFile) }),
    // --json keeps stdout a single parseable document; progress and preflight
    // lines go to stderr instead.
    log: options.json ? (line = "") => { if (line !== "") console.error(line); } : undefined,
    out: options.json ? (line = "") => console.log(line) : undefined,
  });
  p.log(`update-sweep: ${options.command}${p.dryRun ? " (dry run — nothing is written or merged)" : ""}`);

  try {
    if (options.command === "preflight") {
      const outcome = await preflight(p);
      for (const condition of outcome.failures) {
        console.error(`update-sweep:preflight:${condition.name}: ${condition.detail}`);
      }
      return outcome.failures.length > 0 ? 1 : 0;
    }
    if (options.command === "record-blocker" || options.command === "clear-blocker") {
      if (options.gate === null || options.item === null) {
        throw new SweepFailure(
          "cli:missing-value",
          `${options.command} needs --gate <name> and --item <update id>`,
        );
      }
      const state = readSloState(p);
      const blockerId = baselineBlockerId({ gate: options.gate, item: options.item });
      const next =
        options.command === "record-blocker"
          ? recordBaselineBlocker(
              state,
              {
                gate: options.gate,
                item: options.item,
                label: options.label,
                detail: options.detail ?? "",
              },
              p.now(),
            )
          : clearBaselineBlocker(state, { gate: options.gate, item: options.item }, p.now());
      const target = writeSloState(p, next);
      console.log(`update-sweep: ${options.command} ${blockerId} in ${target}`);
      return 0;
    }
    if (options.command === "record-promotion") {
      const outcome = await recordPromotion(p, {
        promoted: options.promoted,
        json: options.json,
      });
      if (options.json) p.out(JSON.stringify(outcome, null, 2));
      return 0;
    }
    if (options.command !== "survey" && options.command !== "run") {
      throw new SweepFailure("cli:unknown-command", `"${options.command}" is not a command; try --help`);
    }
    const outcome = await surveyOrRun(options, p);
    if (outcome.failures.length > 0) {
      for (const condition of outcome.failures) {
        console.error(`update-sweep:preflight:${condition.name}: ${condition.detail}`);
      }
      return 1;
    }
    return 0;
  } catch (error) {
    const failure = error instanceof SweepFailure ? error : new SweepFailure("cli:unexpected", error.message);
    const reason = failure.reason.includes(":") ? failure.reason : `${options.command}:${failure.reason}`;
    console.error(`update-sweep:${reason}: ${failure.detail}`);
    if (failure.hint) console.error(`  hint: ${failure.hint}`);
    return 1;
  }
}

async function surveyOrRun(options, p) {
  if (options.command === "survey") {
    const outcome = await survey(p);
    if (outcome.failures.length === 0) {
      if (!outcome.survey.hasWork && !options.json) p.out(NO_OP_LINE);
      else p.out(options.json ? JSON.stringify(outcome.survey, null, 2) : renderReport(outcome.survey));
    }
    return outcome;
  }
  return run(p, { reportPath: options.report, json: options.json });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(await main(process.argv.slice(2)));
}
