#!/usr/bin/env node
/**
 * The deterministic half of a scheduled update sweep: preflight, survey, pin
 * audit, update classification and the report. The judgement calls — which
 * wave to apply, whether a migration fits in one run, whether a gate is green
 * — stay with the agent following `docs/maintenance/update-sweep-commission.md`.
 *
 * The split mirrors `scripts/release-pipeline.mjs`: everything mechanical is
 * here and proved by tests; the agent keeps the review and the merges.
 *
 * Commands:
 *   preflight   refuse to start on a dirty tree, an unresolved merge, or main
 *   survey      read audit, outdated, pins, docs claims and open PRs; print a report
 *   run         preflight → survey → report (writes `--report <path>` only when
 *               not `--dry-run`); a quiet no-op prints one line
 *
 * `--dry-run` never writes a file, never runs a mutating command, and leaves
 * the checkout byte-identical. The script never merges a pull request and
 * never edits a dependency: it names the Dependabot PRs that may be merged
 * after the gates pass, classifies updates into range-safe and breaking, and
 * leaves foreign and release PRs untouched.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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

/** Spawns a command and returns its status and streams; never throws on exit codes. */
export function defaultExec(command, args, { cwd } = {}) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.error) {
    throw new SweepFailure("exec:spawn", `${command} did not start: ${result.error.message}`);
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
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
    vulnerabilities.push({ name, severity: entry.severity ?? "unknown", advisories });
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
    when: "shipped-or-runtime",
  },
];

/** The exact gate list a candidate update must pass before it may merge. */
export function planUpdateGates({ touchesShipped = false } = {}) {
  return UPDATE_GATE_CHAIN.filter(
    (gate) => gate.when === "always" || (gate.when === "shipped-or-runtime" && touchesShipped),
  ).map((gate) => ({ name: gate.name, command: gate.command }));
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
 * The scheduled automation that owns every blocked update's retry. The sweep
 * is stateless: each scheduled run re-surveys every update, so the next run
 * of this same automation is the continuation that picks a blocked item up
 * without any operator waking up. `UPDATE_SWEEP_AUTOMATION_ID` can override
 * the id for a mirrored deployment; the defaults are the stored bb automation
 * (`auto_5obfbtii6ps`, cron `30 5 * * *`, America/New_York).
 */
export const DEFAULT_SWEEP_AUTOMATION = Object.freeze({
  id: process.env.UPDATE_SWEEP_AUTOMATION_ID ?? "auto_5obfbtii6ps",
  name: "focus-board update sweep",
  schedule: "cron 30 5 * * * America/New_York",
});

/**
 * A blocked update's continuation record. Every blocked item must carry one:
 * it names the automation that owns the retry and the next run that picks it
 * up. `requiresOperator` is always false; a red gate, unpatchable advisory,
 * or out-of-scope migration never becomes an operator question and never
 * waits on unrelated future work such as a changelog bullet.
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
  return `- ${continuation.package} ${continuation.current} -> ${continuation.target}: blocked by ${continuation.gate} (exit ${continuation.exitCode}); Automation owner: ${continuation.automationOwner} (${continuation.automationId}); Retry: ${continuation.retry}; operator action: none`;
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
    };
  });

  const survey = {
    date: formatDate(p.now()),
    audit,
    updates,
    pins,
    prs,
    waves: {
      rangeSafe: updates.filter((update) => update.rangeSafe).map((update) => update.name),
      pinned: updates.filter((update) => update.kind === "pinned").map((update) => update.name),
      breaking: updates.filter((update) => update.breakingTarget !== null).map((update) => update.name),
    },
    staleDocClaims: pins.docLatestClaims.filter((claim) => claim.stale),
    pinDrifts: pins.drift,
  };
  survey.dependabotPrs = prs.filter((pr) => pr.kind === "dependabot");
  survey.touchedPrs = prs.filter((pr) => pr.kind !== "dependabot");
  survey.automation = { ...DEFAULT_SWEEP_AUTOMATION };
  survey.continuations = [];
  survey.hasWork =
    survey.audit.total > 0 ||
    updates.length > 0 ||
    survey.dependabotPrs.length > 0 ||
    survey.staleDocClaims.length > 0 ||
    survey.pinDrifts.length > 0;
  p.state.survey = survey;
  return survey;
}

function formatDate(date) {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------

const NO_OP_LINE = "update sweep: nothing to do — no advisories, no outdated packages, no Dependabot PRs, no pin drift";

export function renderReport(survey) {
  const lines = [`# Update sweep report — ${survey.date}`, ""];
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
    const rangeSafe = survey.updates.filter((update) => update.rangeSafe);
    if (rangeSafe.length === 0) lines.push("- none");
    for (const update of rangeSafe) {
      lines.push(
        `- ${update.name} (${update.group}) ${update.current} → ${update.rangeSafeTarget} within \`${update.range ?? "unranged"}\`${update.breakingTarget ? ` (breaking ${update.breakingTarget} stays a follow-up)` : ""}`,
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
  const automation = survey.automation ?? DEFAULT_SWEEP_AUTOMATION;
  lines.push(
    "",
    "## Automated retry ownership",
    "",
    `- Scheduled automation: ${automation.name} (${automation.id}), ${automation.schedule}.`,
    "- The next scheduled run of this automation re-surveys every update and retries every blocked item automatically. No update is parked on the operator or on a future changelog bullet.",
    "- When a deterministic baseline gate blocks a wave, repair the baseline in the same run when the fix fits, then rerun the chain and land the wave; otherwise record the blocked item with the continuation fields below.",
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
  preflight   refuse to start on a dirty tree, an unresolved merge, or main
  survey      read audit, outdated, pins, docs claims and open PRs; print a report
  run         preflight then survey; prints the plan, a quiet no-op, or a report

Options
  --dry-run        read and print only; write no report file and mutate nothing
  --json           print the survey as JSON (before/after counts for the report)
  --report <path>  write the report file (never written under --dry-run)
  --root <path>    operate on another checkout (defaults to this repo)
  --help           show this help
`;

export function parseArgs(argv) {
  const options = { command: null, dryRun: false, json: false, report: null, root: null, help: false };
  const withValue = new Set(["--report", "--root"]);
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const [flag, inline] = argument.split("=");
    if (withValue.has(flag)) {
      const value = inline ?? argv[(index += 1)];
      if (value === undefined) throw new SweepFailure("cli:missing-value", `${flag} needs a value`);
      options[flag === "--report" ? "report" : "root"] = value;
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
