/**
 * The update-sweep driver end to end against a fixture repo: dry-run safety,
 * preflight refusals, PR classification, pin parsing and classification, and
 * the quiet no-op. The fixture is a real git checkout on `dev`, and every
 * npm/gh call goes through the exec seam, so no test hits the network or a
 * live registry.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SWEEP_AUTOMATION,
  UPDATE_GATE_CHAIN,
  classifyPr,
  classifyUpdate,
  createSweep,
  defaultExec,
  describeContinuation,
  evaluateGateResults,
  extractAudit,
  extractPins,
  parseSemver,
  parseSpec,
  parseTechDebtDocs,
  planUpdateGates,
  retryContinuation,
  run,
  satisfies,
  survey,
} from "../scripts/update-sweep.mjs";

const created: string[] = [];
afterEach(() => {
  while (created.length > 0) rmSync(created.pop()!, { recursive: true, force: true });
});

function git(cwd: string, args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} exited ${result.status}: ${result.stderr}`);
  return result.stdout.trim();
}

const PACKAGE_JSON = {
  name: "update-sweep-fixture",
  version: "1.0.0-dev",
  type: "module",
  engines: { bb: ">=0.43", bbPluginSdk: ">=0.5.9" },
  dependencies: { zod: "^4.0.0" },
  devDependencies: {
    "@get-bb/plugin-sdk": "^0.6.19",
    hono: "^4.0.0",
    vitest: "^5.0.0",
  },
  allowScripts: { "better-sqlite3@12.11.1": true },
};

const PACKAGE_LOCK = {
  name: "update-sweep-fixture",
  lockfileVersion: 3,
  packages: {
    "": { name: "update-sweep-fixture", version: "1.0.0-dev" },
    "node_modules/zod": { version: "4.0.0" },
    "node_modules/@get-bb/plugin-sdk": { version: "0.6.19" },
    "node_modules/hono": { version: "4.0.0" },
    "node_modules/vitest": { version: "5.0.0" },
    "node_modules/better-sqlite3": { version: "12.11.1" },
  },
};

const TECH_DEBT = `# Tech debt

## The SDK gate

- \`package-lock.json\` pins \`@get-bb/plugin-sdk\` at \`0.6.19\` (the range is \`^0.6.19\`).
- Latest published is \`0.6.237\`, same shape.
`;

const DEFAULT_AUDIT = {
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 1, high: 0, critical: 1, total: 2 } },
  vulnerabilities: {
    semver: {
      name: "semver",
      severity: "moderate",
      via: [
        {
          source: 1,
          name: "semver",
          title: "ReDoS in range parsing",
          url: "https://github.com/advisories/GHSA-rfgr-cjwv-66j6",
          severity: "moderate",
          range: ">=7.0.0 <7.8.6",
        },
      ],
    },
    vite: {
      name: "vite",
      severity: "critical",
      via: [
        {
          source: 2,
          name: "vite",
          title: "Dev server RCE",
          url: "https://github.com/advisories/GHSA-p4f5-76q4-ffq7",
          severity: "critical",
          range: ">=8.3.0 <8.3.7",
        },
      ],
    },
  },
};

const DEFAULT_OUTDATED = {
  zod: { current: "4.0.0", wanted: "4.2.0", latest: "4.2.0" },
  hono: { current: "4.0.0", wanted: "4.1.0", latest: "5.0.0" },
  vitest: { current: "5.0.0", wanted: "5.0.0", latest: "6.0.0" },
  "@get-bb/plugin-sdk": { current: "0.6.19", wanted: "0.6.329", latest: "0.6.329" },
};

const DEFAULT_PRS = [
  {
    number: 570,
    title: "Bump vite from 8.3.5 to 8.4.4 in the npm_and_yarn group across 1 directory",
    headRefName: "dependabot/npm_and_yarn/npm_and_yarn-ab4088e3aa",
    author: { login: "app/dependabot" },
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
  },
  {
    number: 571,
    title: "Re-arm dev at 1.8.10-dev after the 1.8.9 release",
    headRefName: "bb/re-arm-1.8.10-dev",
    author: { login: "cristoslc" },
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
  },
  {
    number: 572,
    title: "A foreign human work item",
    headRefName: "bb/foreign-work",
    author: { login: "cristoslc" },
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
  },
];

function fixtureRepo(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "update-sweep-repo-"));
  created.push(root);
  const defaults: Record<string, string> = {
    "package.json": `${JSON.stringify(PACKAGE_JSON, null, 2)}\n`,
    "package-lock.json": `${JSON.stringify(PACKAGE_LOCK, null, 2)}\n`,
    "docs/tech-debt/sdk-thread-header-action-retirement.md": TECH_DEBT,
    ...files,
  };
  for (const [path, text] of Object.entries(defaults)) {
    const full = join(root, path);
    spawnSync("mkdir", ["-p", join(full, "..")]);
    writeFileSync(full, text);
  }
  git(root, ["init", "-q", "-b", "dev"]);
  git(root, ["config", "user.name", "Fixture"]);
  git(root, ["config", "user.email", "fixture@example.test"]);
  git(root, ["add", "-A"]);
  git(root, ["commit", "-q", "-m", "Fixture tree"]);
  return root;
}

type ExecCall = { command: string; args: string[] };

function sweepFor(
  root: string,
  {
    audit = DEFAULT_AUDIT,
    outdated = DEFAULT_OUTDATED,
    prs = DEFAULT_PRS,
    view = { "@get-bb/plugin-sdk": "0.6.329" },
    dryRun = true,
  }: { audit?: unknown; outdated?: unknown; prs?: unknown; view?: Record<string, string>; dryRun?: boolean } = {},
) {
  const calls: ExecCall[] = [];
  const transcript: string[] = [];
  const outs: string[] = [];
  const exec = (command: string, args: string[], options?: { cwd?: string }) => {
    calls.push({ command, args });
    if (command === "npm" && args[0] === "audit") {
      const hasVulns = (extractAudit(audit).total ?? 0) > 0;
      return { status: hasVulns ? 1 : 0, stdout: JSON.stringify(audit), stderr: "" };
    }
    if (command === "npm" && args[0] === "outdated") {
      return { status: Object.keys(outdated as object).length > 0 ? 1 : 0, stdout: JSON.stringify(outdated), stderr: "" };
    }
    if (command === "npm" && args[0] === "view") {
      return { status: 0, stdout: JSON.stringify(view[args[1]] ?? null), stderr: "" };
    }
    if (command === "gh") {
      return { status: 0, stdout: JSON.stringify(prs), stderr: "" };
    }
    return defaultExec(command, args, options);
  };
  const p = createSweep({
    root,
    dryRun,
    now: () => new Date(2026, 11, 20),
    log: (line: string) => transcript.push(line),
    out: (line: string) => outs.push(line),
    warn: (line: string) => transcript.push(line),
    exec,
  });
  return { p, calls, transcript, outs };
}

function snapshotFiles(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (dir === root && name === ".git") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[path.slice(root.length + 1)] = readFileSync(path, "utf8");
    }
  };
  walk(root);
  return out;
}

describe("version specs and update classification", () => {
  it("parses and satisfies caret, tilde, floor and exact ranges", () => {
    expect(parseSemver("1.2.3-dev")).toMatchObject({ major: 1, minor: 2, patch: 3 });
    expect(parseSemver("not-a-version")).toBeNull();
    expect(parseSpec("^0.6.19")).toEqual({ raw: "^0.6.19", operator: "^", version: "0.6.19" });
    expect(parseSpec("1.2.3")).toMatchObject({ operator: "exact" });
    expect(satisfies("0.6.329", "^0.6.19")).toBe(true);
    expect(satisfies("0.7.0", "^0.6.19")).toBe(false);
    expect(satisfies("1.2.9", "^1.2.3")).toBe(true);
    expect(satisfies("2.0.0", "^1.2.3")).toBe(false);
    expect(satisfies("1.2.9", "~1.2.3")).toBe(true);
    expect(satisfies("1.3.0", "~1.2.3")).toBe(false);
    expect(satisfies("0.43.0", ">=0.43")).toBe(true);
    expect(satisfies("0.42.9", ">=0.43")).toBe(false);
    expect(satisfies("4.11.9", ">=0.43")).toBe(true);
    expect(satisfies("1.2.3", "1.2.3")).toBe(true);
  });

  it("classifies range-safe updates apart from breaking and pinned ones", () => {
    expect(
      classifyUpdate({ current: "1.0.0", wanted: "1.2.0", latest: "1.2.0", range: "^1.0.0" }),
    ).toMatchObject({ kind: "range-safe", rangeSafe: true, rangeSafeTarget: "1.2.0", breakingTarget: null });
    expect(
      classifyUpdate({ current: "1.0.0", wanted: "1.0.0", latest: "2.0.0", range: "^1.0.0" }),
    ).toMatchObject({ kind: "breaking", rangeSafe: false, breakingTarget: "2.0.0" });
    expect(
      classifyUpdate({ current: "1.0.0", wanted: "1.2.0", latest: "2.0.0", range: "^1.0.0" }),
    ).toMatchObject({ kind: "breaking", rangeSafe: true, rangeSafeTarget: "1.2.0", breakingTarget: "2.0.0" });
    expect(
      classifyUpdate({
        current: "0.6.19",
        wanted: "0.6.329",
        latest: "0.6.329",
        range: "^0.6.19",
        pinnedBy: "docs/tech-debt/sdk.md",
      }),
    ).toMatchObject({ kind: "pinned", rangeSafe: false, pinnedBy: "docs/tech-debt/sdk.md" });
    expect(
      classifyUpdate({ current: "1.0.0", wanted: "1.0.0", latest: "1.0.0", range: "^1.0.0" }),
    ).toMatchObject({ kind: "up-to-date", rangeSafe: false });
    expect(
      classifyUpdate({ current: "1.0.0", wanted: "1.1.0", latest: "1.1.0", range: "1.0.0", exactPin: true }),
    ).toMatchObject({ kind: "pinned" });
  });
});

describe("pins and documentation claims", () => {
  it("parses dependency specs, engine floors, allowScripts, documented pins and stale claims", () => {
    const pins = extractPins({
      packageJson: PACKAGE_JSON,
      packageLock: PACKAGE_LOCK,
      techDebtDocs: [{ path: "docs/tech-debt/sdk-thread-header-action-retirement.md", text: TECH_DEBT }],
      latestByName: { "@get-bb/plugin-sdk": "0.6.329" },
    });

    expect(pins.dependencies.find((entry: { name: string }) => entry.name === "zod")).toMatchObject({
      spec: "^4.0.0",
      operator: "^",
      lockedVersion: "4.0.0",
      group: "production",
    });
    expect(pins.dependencies.find((entry: { name: string }) => entry.name === "@get-bb/plugin-sdk")).toMatchObject({
      spec: "^0.6.19",
      operator: "^",
      lockedVersion: "0.6.19",
      group: "development",
    });
    expect(pins.engines).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "bb", spec: ">=0.43", operator: ">=" }),
        expect.objectContaining({ name: "bbPluginSdk", spec: ">=0.5.9", operator: ">=" }),
      ]),
    );
    expect(pins.allowScripts[0]).toMatchObject({
      name: "better-sqlite3",
      declaredVersion: "12.11.1",
      lockedVersion: "12.11.1",
      drift: false,
    });
    expect(pins.documentedPins[0]).toMatchObject({
      name: "@get-bb/plugin-sdk",
      version: "0.6.19",
      lockedVersion: "0.6.19",
      drift: false,
      doc: "docs/tech-debt/sdk-thread-header-action-retirement.md",
    });
    expect(pins.docLatestClaims[0]).toMatchObject({
      name: "@get-bb/plugin-sdk",
      claimedVersion: "0.6.237",
      latestVersion: "0.6.329",
      stale: true,
    });
    expect(pins.drift).toEqual([]);
  });

  it("names a pin drift when allowScripts or a documented pin disagrees with the lockfile", () => {
    const lock = {
      ...PACKAGE_LOCK,
      packages: { ...PACKAGE_LOCK.packages, "node_modules/better-sqlite3": { version: "12.12.0" } },
    };
    const pins = extractPins({
      packageJson: PACKAGE_JSON,
      packageLock: lock,
      techDebtDocs: [{ path: "docs/tech-debt/sdk.md", text: TECH_DEBT }],
      latestByName: {},
    });
    expect(pins.drift.map((entry: { kind: string }) => entry.kind)).toContain("allowScripts-drift");
    expect(parseTechDebtDocs([{ path: "docs/tech-debt/sdk.md", text: TECH_DEBT }]).pins).toHaveLength(1);
  });

  it("reads advisory ids and counts from npm audit JSON", () => {
    const audit = extractAudit(DEFAULT_AUDIT);
    expect(audit.total).toBe(2);
    expect(audit.counts.critical).toBe(1);
    expect(audit.vulnerabilities.flatMap((entry: { advisories: { id: string }[] }) => entry.advisories.map((a) => a.id))).toEqual([
      "GHSA-rfgr-cjwv-66j6",
      "GHSA-p4f5-76q4-ffq7",
    ]);
  });
});

describe("deterministic gate chain", () => {
  it("requires test, typecheck, build and gates for every update, plus release-safety for shipped work", () => {
    const tooling = planUpdateGates({ touchesShipped: false }).map((gate: { name: string }) => gate.name);
    expect(tooling).toEqual(["test", "typecheck", "build", "gates"]);
    const shipped = planUpdateGates({ touchesShipped: true }).map((gate: { name: string }) => gate.name);
    expect(shipped).toEqual(["test", "typecheck", "build", "gates", "release-safety"]);
    expect(UPDATE_GATE_CHAIN.find((gate: { name: string }) => gate.name === "release-safety")).toMatchObject({
      command: "npm run release-safety",
    });
  });

  it("records every blocked update with the scheduled automation owner and next retry, never operator action", () => {
    const continuation = retryContinuation({
      name: "@hugeicons/core-free-icons",
      current: "4.5.0",
      target: "4.5.1",
      gate: "release-safety:uat",
      exitCode: 1,
    });
    expect(continuation).toEqual({
      package: "@hugeicons/core-free-icons",
      current: "4.5.0",
      target: "4.5.1",
      gate: "release-safety:uat",
      exitCode: 1,
      automationOwner: DEFAULT_SWEEP_AUTOMATION.name,
      automationId: DEFAULT_SWEEP_AUTOMATION.id,
      retry: "next scheduled run (cron 30 5 * * * America/New_York)",
      requiresOperator: false,
    });
    const line = describeContinuation(continuation);
    expect(line).toContain("Automation owner: focus-board update sweep (auto_5obfbtii6ps)");
    expect(line).toContain("Retry: next scheduled run (cron 30 5 * * * America/New_York)");
    expect(line).toContain("operator action: none");
    expect(() =>
      retryContinuation({ name: "@hugeicons/core-free-icons", current: "4.5.0", target: "4.5.1", gate: "gates", exitCode: undefined }),
    ).toThrow(/continuation:incomplete/);
  });

  it("merges only on an all-green chain and blocks red gates by name, never escalating", () => {
    expect(
      evaluateGateResults([
        { name: "test", code: 0 },
        { name: "typecheck", code: 0 },
        { name: "build", code: 0 },
        { name: "gates", code: 0 },
      ]),
    ).toEqual({ merge: true, blockedBy: [], escalation: null });
    const blocked = evaluateGateResults([
      { name: "test", code: 0 },
      { name: "typecheck", code: 2 },
      { name: "gates", code: 1 },
    ]);
    expect(blocked.merge).toBe(false);
    expect(blocked.escalation).toBeNull();
    expect(blocked.blockedBy).toEqual([
      { gate: "typecheck", exitCode: 2, reason: "update-sweep:gate:typecheck:exit-2" },
      { gate: "gates", exitCode: 1, reason: "update-sweep:gate:gates:exit-1" },
    ]);
    expect(evaluateGateResults([]).merge).toBe(false);
  });
});

describe("pull-request classification", () => {
  it("marks only Dependabot PRs as candidates and leaves release and foreign PRs untouched", () => {
    expect(classifyPr(DEFAULT_PRS[0])).toMatchObject({ kind: "dependabot", action: "verify-gates-and-merge" });
    expect(classifyPr(DEFAULT_PRS[1])).toMatchObject({ kind: "release", action: "leave-untouched" });
    expect(classifyPr(DEFAULT_PRS[2])).toMatchObject({ kind: "foreign", action: "leave-untouched" });
    expect(
      classifyPr({ ...DEFAULT_PRS[0], mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }),
    ).toMatchObject({ kind: "dependabot", action: "rebase-or-recreate" });
    expect(
      classifyPr({ ...DEFAULT_PRS[0], mergeStateStatus: "BEHIND" }),
    ).toMatchObject({ kind: "dependabot", action: "rebase-or-recreate" });
    expect(
      classifyPr({
        number: 99,
        title: "Release 1.8.9: A bulk sweep drops its per-card animations",
        headRefName: "bb/release-finalize-1.8.9",
        author: { login: "cristoslc" },
      }),
    ).toMatchObject({ kind: "release", action: "leave-untouched" });
  });
});

describe("the sweep against a fixture repo", () => {
  it("leaves the repo byte-identical under --dry-run and prints the plan", async () => {
    const root = fixtureRepo();
    const before = snapshotFiles(root);
    const { p, calls, transcript, outs } = sweepFor(root, { dryRun: true });

    const outcome = await run(p, { reportPath: "docs/maintenance/report.md" });

    expect(outcome.failures).toEqual([]);
    expect(outcome.noop).toBe(false);
    const text = [...transcript, ...outs].join("\n");
    expect(text).toContain("# Update sweep report — 2026-12-20");
    expect(text).toContain("- audit: 2 vulnerabilities (1 critical, 1 moderate)");
    expect(text).toContain("- outdated: 4 packages (2 range-safe, 2 breaking, 1 pinned)");
    expect(text).toContain("#570 [dependabot]");
    expect(text).toContain("verify-gates-and-merge");
    expect(text).toContain("#571 [release]");
    expect(text).toContain("#572 [foreign]");
    expect(text).toContain("zod (production) 4.0.0 → 4.2.0");
    expect(text).toContain("@get-bb/plugin-sdk 0.6.19 → 0.6.329 — pinned by docs/tech-debt/sdk-thread-header-action-retirement.md");
    expect(text).toContain('Latest published is 0.6.237');
    expect(text).toContain("plan: would write report to docs/maintenance/report.md");
    expect(text).toContain("preflight: ready to sweep");
    expect(text).toContain("Safe automation — deterministic gates before any merge");
    expect(text).toContain("`npm run release-safety`");
    expect(text).toContain("Automated retry ownership");
    expect(text).toContain("focus-board update sweep (auto_5obfbtii6ps)");
    expect(text).toContain("No update is parked on the operator or on a future changelog bullet");

    expect(existsSync(join(root, "docs", "maintenance", "report.md"))).toBe(false);
    expect(git(root, ["status", "--porcelain"])).toBe("");
    expect(snapshotFiles(root)).toEqual(before);
    for (const call of calls) {
      const mutating =
        (call.command === "git" && ["commit", "merge", "push", "rebase", "tag", "checkout"].includes(call.args[0])) ||
        (call.command === "npm" && ["install", "update", "ci", "audit"].includes(call.args[0]) && call.args[0] !== "audit") ||
        (call.command === "gh" && call.args.includes("merge"));
      expect(mutating, `${call.command} ${call.args.join(" ")}`).toBe(false);
    }
  });

  it("refuses a dirty tree before reading anything", async () => {
    const root = fixtureRepo();
    writeFileSync(join(root, "stray.txt"), "uncommitted\n");
    const { p, calls } = sweepFor(root, { dryRun: true });

    const outcome = await run(p);

    expect(outcome.failures.map((failure: { name: string }) => failure.name)).toContain("clean-tree");
    expect(calls.some((call) => call.command === "npm")).toBe(false);
    expect(outcome.survey).toBeNull();
  });

  it("refuses an in-flight merge in the checkout", async () => {
    const root = fixtureRepo();
    writeFileSync(join(root, ".git", "MERGE_HEAD"), `${git(root, ["rev-parse", "HEAD"])}\n`);
    const { p } = sweepFor(root, { dryRun: true });

    const outcome = await run(p);

    expect(outcome.failures.map((failure: { name: string }) => failure.name)).toContain("no-merge-in-flight");
  });

  it("refuses to run from main", async () => {
    const root = fixtureRepo();
    git(root, ["checkout", "-q", "-b", "main"]);
    const { p } = sweepFor(root, { dryRun: true });

    const outcome = await run(p);

    expect(outcome.failures.map((failure: { name: string }) => failure.name)).toContain("not-on-main");
  });

  it("never touches foreign or release PRs and reports every open PR", async () => {
    const root = fixtureRepo();
    const { p } = sweepFor(root);

    const outcome = await survey(p);
    const prs = outcome.survey.prs;

    expect(prs.find((pr: { number: number }) => pr.number === 570)).toMatchObject({
      kind: "dependabot",
      action: "verify-gates-and-merge",
    });
    expect(prs.find((pr: { number: number }) => pr.number === 571)).toMatchObject({
      kind: "release",
      action: "leave-untouched",
    });
    expect(prs.find((pr: { number: number }) => pr.number === 572)).toMatchObject({
      kind: "foreign",
      action: "leave-untouched",
    });
    expect(outcome.survey.dependabotPrs.map((pr: { number: number }) => pr.number)).toEqual([570]);
    expect(outcome.survey.touchedPrs.map((pr: { number: number }) => pr.number)).toEqual([571, 572]);
    expect(outcome.survey.waves).toEqual({
      rangeSafe: ["zod", "hono"],
      pinned: ["@get-bb/plugin-sdk"],
      breaking: ["hono", "vitest"],
    });
    expect(outcome.survey.hasWork).toBe(true);
  });

  it("writes the report only when not dry-running", async () => {
    const root = fixtureRepo();
    const { p, transcript } = sweepFor(root, { dryRun: false });

    const outcome = await run(p, { reportPath: "docs/maintenance/report.md" });

    expect(outcome.failures).toEqual([]);
    const report = readFileSync(join(root, "docs", "maintenance", "report.md"), "utf8");
    expect(report).toContain("# Update sweep report — 2026-12-20");
    expect(transcript.join("\n")).toContain("report written to");
  });

  it("keeps the --json payload on out while progress and preflight stay on log", async () => {
    const root = fixtureRepo();
    const { p, transcript, outs } = sweepFor(root, { dryRun: true });

    const outcome = await run(p, { json: true });

    expect(outcome.failures).toEqual([]);
    expect(transcript.join("\n")).toContain("preflight: ready to sweep");
    expect(() => JSON.parse(outs.join("\n"))).not.toThrow();
    expect(JSON.parse(outs.join("\n")).audit.total).toBe(2);
  });

  it("ends a no-op run with one short line and writes nothing", async () => {
    const root = fixtureRepo({ "docs/tech-debt/sdk-thread-header-action-retirement.md": "# Tech debt\n\nAll clean.\n" });
    const before = snapshotFiles(root);
    const { p, outs } = sweepFor(root, {
      audit: { metadata: { vulnerabilities: { total: 0 } }, vulnerabilities: {} },
      outdated: {},
      prs: [],
      dryRun: false,
    });

    const outcome = await run(p, { reportPath: "docs/maintenance/report.md" });

    expect(outcome.failures).toEqual([]);
    expect(outcome.noop).toBe(true);
    expect(outs).toEqual([
      "update sweep: nothing to do — no advisories, no outdated packages, no Dependabot PRs, no pin drift",
    ]);
    expect(existsSync(join(root, "docs", "maintenance", "report.md"))).toBe(false);
    expect(snapshotFiles(root)).toEqual(before);
  });
});
