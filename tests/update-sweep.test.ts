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
  PROMOTION_LEAD,
  PROMOTION_SURFACE,
  UPDATE_GATE_CHAIN,
  UPDATE_PROMOTION_SLOS,
  applyPromotionChangelog,
  baselineBlockerId,
  classifyPr,
  classifyUpdate,
  clearBaselineBlocker,
  collectSloItems,
  createSweep,
  defaultExec,
  defaultSloStateFile,
  describeContinuation,
  evaluateGateResults,
  evaluateSloItems,
  extractAudit,
  extractPins,
  formatDuration,
  parsePromotedUpdate,
  parseSemver,
  parseSpec,
  parseTechDebtDocs,
  planUpdateGates,
  recordBaselineBlocker,
  recordPromotion,
  renderPromotionBullet,
  retryContinuation,
  run,
  satisfies,
  sloForClass,
  survey,
} from "../scripts/update-sweep.mjs";
import { parseUnreleasedChangelog } from "../lib/unreleased-changelog.ts";
import { finalizeChangelog } from "../scripts/release-pipeline/plan.mjs";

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

function tempStateFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "update-sweep-state-"));
  created.push(dir);
  return join(dir, "slo.json");
}

const DEFAULT_PUBLISH_TIMES = {
  zod: {
    "4.2.0": "2026-12-01T00:00:00.000Z",
    "4.2.1": "2026-12-01T00:00:00.000Z",
  },
  hono: {
    "4.1.0": "2026-12-01T00:00:00.000Z",
    "5.0.0": "2026-12-01T00:00:00.000Z",
  },
  vitest: { "6.0.0": "2026-12-01T00:00:00.000Z" },
  vite: { "8.4.4": "2026-12-01T00:00:00.000Z" },
  "@get-bb/plugin-sdk": { "0.6.329": "2026-12-01T00:00:00.000Z" },
};

function sweepFor(
  root: string,
  {
    audit = DEFAULT_AUDIT,
    outdated = DEFAULT_OUTDATED,
    prs = DEFAULT_PRS,
    view = { "@get-bb/plugin-sdk": "0.6.329" },
    times = DEFAULT_PUBLISH_TIMES,
    dryRun = true,
    now = new Date(2026, 11, 20),
    stateFile = tempStateFile(),
    policyFile = join(mkdtempSync(join(tmpdir(), "update-sweep-policy-")), "policy.env"),
  }: {
    audit?: unknown;
    outdated?: unknown;
    prs?: unknown;
    view?: Record<string, string>;
    times?: Record<string, Record<string, string>>;
    dryRun?: boolean;
    now?: Date;
    stateFile?: string;
    policyFile?: string;
  } = {},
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
      if (args[2] === "time") {
        if (!Object.prototype.hasOwnProperty.call(times, args[1])) {
          return { status: 1, stdout: "", stderr: "npm error code E404" };
        }
        return { status: 0, stdout: JSON.stringify(times[args[1]]), stderr: "" };
      }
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
    now: () => new Date(now),
    stateFile,
    policyFile,
    log: (line: string) => transcript.push(line),
    out: (line: string) => outs.push(line),
    warn: (line: string) => transcript.push(line),
    exec,
  });
  return { p, calls, transcript, outs, stateFile, policyFile };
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
    expect(shipped).not.toContain("style-review");
    expect(UPDATE_GATE_CHAIN.find((gate: { name: string }) => gate.name === "release-safety")).toMatchObject({
      command: "npm run release-safety",
    });
  });

  it("requires release-safety and the gating style-review pass for a breaking migration even when it does not touch shipped code", () => {
    const breaking = planUpdateGates({ touchesShipped: false, breakingMigration: true });
    expect(breaking.map((gate: { name: string }) => gate.name)).toEqual([
      "test",
      "typecheck",
      "build",
      "gates",
      "release-safety",
      "style-review",
    ]);
    expect(breaking.find((gate: { name: string }) => gate.name === "style-review")).toMatchObject({
      command: "npm run style-review -- --gate",
    });
    expect(
      planUpdateGates({ touchesShipped: true, breakingMigration: true }).map((gate: { name: string }) => gate.name),
    ).toEqual(["test", "typecheck", "build", "gates", "release-safety", "style-review"]);
  });

  it("still skips release-safety and style-review for a non-breaking update that does not touch shipped code", () => {
    const tooling = planUpdateGates({ touchesShipped: false, breakingMigration: false });
    expect(tooling.map((gate: { name: string }) => gate.name)).toEqual(["test", "typecheck", "build", "gates"]);
  });

  it("blocks a breaking migration with a named style-review gate and exit code on UNAVAILABLE or SHOT-BROKEN, never escalating", () => {
    const base = [
      { name: "test", code: 0 },
      { name: "typecheck", code: 0 },
      { name: "build", code: 0 },
      { name: "gates", code: 0 },
      { name: "release-safety", code: 0 },
    ];
    const unavailable = evaluateGateResults([...base, { name: "style-review", code: 2 }]);
    expect(unavailable).toEqual({
      merge: false,
      blockedBy: [
        { gate: "style-review", exitCode: 2, reason: "update-sweep:gate:style-review:exit-2" },
      ],
      escalation: null,
    });
    const broken = evaluateGateResults([...base, { name: "style-review", code: 1 }]);
    expect(broken.merge).toBe(false);
    expect(broken.escalation).toBeNull();
    expect(broken.blockedBy).toEqual([
      { gate: "style-review", exitCode: 1, reason: "update-sweep:gate:style-review:exit-1" },
    ]);
    const continuation = retryContinuation({
      name: "hono",
      current: "4.0.0",
      target: "5.0.0",
      gate: "style-review",
      exitCode: 2,
    });
    expect(continuation).toMatchObject({
      gate: "style-review",
      exitCode: 2,
      automationOwner: DEFAULT_SWEEP_AUTOMATION.name,
      automationId: DEFAULT_SWEEP_AUTOMATION.id,
      requiresOperator: false,
    });
  });

  it("evaluates a green breaking migration plan as mergeable with both gates exit 0", () => {
    const results = planUpdateGates({ touchesShipped: false, breakingMigration: true }).map(
      (gate: { name: string }) => ({ name: gate.name, code: 0 }),
    );
    expect(results.map((entry: { name: string }) => entry.name)).toContain("release-safety");
    expect(results.map((entry: { name: string }) => entry.name)).toContain("style-review");
    expect(evaluateGateResults(results)).toEqual({ merge: true, blockedBy: [], escalation: null });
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
      retry: "next scheduled run (cron 30 3 * * * America/New_York)",
      requiresOperator: false,
    });
    const line = describeContinuation(continuation);
    expect(line).toContain("Automation owner: focus-board update sweep (auto_5obfbtii6ps)");
    expect(line).toContain("Retry: next scheduled run (cron 30 3 * * * America/New_York)");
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

describe("update-promotion SLOs and durable staleness", () => {
  const item = {
    id: "update:@hugeicons/core-free-icons:4.5.0:4.5.1",
    class: "range-safe-production",
    label: "@hugeicons/core-free-icons 4.5.0 -> 4.5.1",
    current: "4.5.0",
    target: "4.5.1",
    detail: "production dependency",
  };

  it("defines explicit SLOs for every promotion class and a durable state path independent of worktrees", () => {
    expect(UPDATE_PROMOTION_SLOS.map((entry: { class: string }) => entry.class)).toEqual([
      "security-advisory",
      "dependabot-pr",
      "range-safe-production",
      "range-safe-development",
      "breaking-migration",
      "pin-or-doc-drift",
      "baseline-gate-blocker",
    ]);
    for (const entry of UPDATE_PROMOTION_SLOS as { sloHours: number; label: string; action: string }[]) {
      expect(entry.sloHours).toBeGreaterThan(0);
      expect(entry.label.length).toBeGreaterThan(0);
      expect(entry.action.length).toBeGreaterThan(0);
    }
    expect(sloForClass("range-safe-production").sloHours).toBe(72);
    expect(sloForClass("baseline-gate-blocker").sloHours).toBe(24);
    expect(() => sloForClass("bogus-class")).toThrow(/slo:unknown-class/);
    expect(defaultSloStateFile({}, "/home/tester")).toBe(
      "/home/tester/.local/state/focus-board/update-sweep-slo.json",
    );
    expect(defaultSloStateFile({ UPDATE_SWEEP_STATE_FILE: "/tmp/custom-slo.json" }, "/home/tester")).toBe(
      "/tmp/custom-slo.json",
    );
  });

  it("collects every survey item class, including the seeded hugeicons live case", () => {
    const items = collectSloItems({
      audit: extractAudit(DEFAULT_AUDIT),
      updates: [
        {
          name: "@hugeicons/core-free-icons",
          group: "production",
          current: "4.5.0",
          wanted: "4.5.1",
          latest: "4.5.1",
          range: "^4.5.0",
          kind: "range-safe",
          rangeSafe: true,
          rangeSafeTarget: "4.5.1",
          breakingTarget: null,
        },
        {
          name: "vitest",
          group: "development",
          current: "5.0.0",
          wanted: "5.1.0",
          latest: "5.1.0",
          range: "^5.0.0",
          kind: "range-safe",
          rangeSafe: true,
          rangeSafeTarget: "5.1.0",
          breakingTarget: null,
        },
        {
          name: "hono",
          group: "production",
          current: "4.0.0",
          wanted: "4.1.0",
          latest: "5.0.0",
          range: "^4.0.0",
          kind: "breaking",
          rangeSafe: true,
          rangeSafeTarget: "4.1.0",
          breakingTarget: "5.0.0",
        },
        {
          name: "@get-bb/plugin-sdk",
          group: "development",
          current: "0.6.19",
          wanted: "0.6.19",
          latest: "0.6.329",
          range: "^0.6.19",
          kind: "pinned",
          pinnedBy: "docs/tech-debt/sdk-thread-header-action-retirement.md",
          rangeSafe: false,
          rangeSafeTarget: null,
          breakingTarget: null,
        },
      ],
      dependabotPrs: [
        {
          number: 570,
          title: "Bump vite from 8.3.5 to 8.4.4",
          action: "verify-gates-and-merge",
          reason: "current and mergeable",
          headRefName: "dependabot/npm_and_yarn/vite",
        },
      ],
      pinDrifts: [
        { kind: "allowScripts-drift", name: "better-sqlite3", detail: "approval differs from lockfile" },
      ],
      staleDocClaims: [
        {
          doc: "docs/tech-debt/sdk.md",
          name: "@get-bb/plugin-sdk",
          claimedVersion: "0.6.237",
          latestVersion: "0.6.329",
        },
      ],
    });
    const classes = new Set(items.map((entry: { class: string }) => entry.class));
    expect([...classes].sort()).toEqual([
      "breaking-migration",
      "dependabot-pr",
      "pin-or-doc-drift",
      "range-safe-development",
      "range-safe-production",
      "security-advisory",
    ]);
    expect(items.find((entry: { id: string }) => entry.id === item.id)).toMatchObject({
      class: "range-safe-production",
      current: "4.5.0",
      target: "4.5.1",
    });
    expect(
      items.filter((entry: { class: string }) => entry.class === "pin-or-doc-drift"),
    ).toHaveLength(2);
    expect(
      items.filter((entry: { class: string }) => entry.class === "breaking-migration"),
    ).toHaveLength(2);
  });

  it("applies the SLO boundary strictly after the deadline and formats overdue duration", () => {
    const firstSeen = "2026-12-22T05:30:00.000Z";
    const exactDeadline = new Date("2026-12-25T05:30:00.000Z");
    const exact = evaluateSloItems({
      items: [item],
      priorItems: { [item.id]: { ...item, firstSeen, lastSeen: firstSeen } },
      now: exactDeadline,
    });
    expect(exact.entries[0]).toMatchObject({
      firstSeen,
      lastSeen: exactDeadline.toISOString(),
      sloHours: 72,
      overdue: false,
      overdueMs: 0,
      overdueBy: "0m",
    });
    expect(exact.overdue).toEqual([]);
    const past = evaluateSloItems({
      items: [item],
      priorItems: { [item.id]: { ...item, firstSeen, lastSeen: firstSeen } },
      now: new Date(exactDeadline.getTime() + 1),
    });
    expect(past.entries[0]).toMatchObject({ overdue: true, overdueMs: 1, overdueBy: "<1m" });
    const hourPast = evaluateSloItems({
      items: [item],
      priorItems: { [item.id]: { ...item, firstSeen, lastSeen: firstSeen } },
      now: new Date(exactDeadline.getTime() + 60 * 60 * 1000),
    });
    expect(hourPast.entries[0]).toMatchObject({ overdue: true, overdueBy: "1h" });
    expect(hourPast.overdue.map((entry: { id: string }) => entry.id)).toEqual([item.id]);
    expect(formatDuration(26 * 60 * 60 * 1000)).toBe("1d 2h");
    expect(formatDuration(0)).toBe("0m");
  });

  it("keeps firstSeen across runs so re-reporting an item never resets its clock", () => {
    const day1 = new Date("2026-12-22T05:30:00.000Z");
    const day2 = new Date("2026-12-23T05:30:00.000Z");
    const run1 = evaluateSloItems({ items: [item], now: day1 });
    expect(run1.stateItems[item.id].firstSeen).toBe(day1.toISOString());
    const run2 = evaluateSloItems({
      items: [{ ...item, label: "renamed on day two" }],
      priorItems: run1.stateItems,
      now: day2,
    });
    expect(run2.entries[0]).toMatchObject({
      firstSeen: day1.toISOString(),
      lastSeen: day2.toISOString(),
      ageMs: 24 * 60 * 60 * 1000,
    });
    expect(run2.stateItems[item.id].firstSeen).toBe(day1.toISOString());
  });

  it("records and clears baseline-gate blockers as active SLO items with a persisted firstSeen", () => {
    const first = new Date("2026-12-22T05:30:00.000Z");
    const second = new Date("2026-12-23T05:30:00.000Z");
    const id = baselineBlockerId({
      gate: "release-safety:uat",
      item: item.id,
    });
    let state = recordBaselineBlocker(
      { version: 1, items: {} },
      {
        gate: "release-safety:uat",
        item: item.id,
        detail: "whats-new UAT exit 1 on pristine origin/dev",
      },
      first,
    );
    expect(state.items[id]).toMatchObject({
      class: "baseline-gate-blocker",
      current: "release-safety:uat",
      firstSeen: first.toISOString(),
    });
    state = recordBaselineBlocker(
      state,
      { gate: "release-safety:uat", item: item.id, detail: "still red" },
      second,
    );
    expect(state.items[id]).toMatchObject({
      firstSeen: first.toISOString(),
      lastSeen: second.toISOString(),
    });
    const evaluated = evaluateSloItems({
      items: Object.values(state.items),
      priorItems: state.items,
      now: new Date("2026-12-23T06:30:00.000Z"),
    });
    expect(evaluated.entries[0]).toMatchObject({
      class: "baseline-gate-blocker",
      sloHours: 24,
      overdue: true,
      overdueBy: "1h",
    });
    state = clearBaselineBlocker(state, { gate: "release-safety:uat", item: item.id }, second);
    expect(state.items[id]).toBeUndefined();
    expect(() =>
      clearBaselineBlocker(state, { gate: "release-safety:uat", item: item.id }, second),
    ).toThrow(/blocker:not-found/);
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
    const { p, calls, transcript, outs, stateFile } = sweepFor(root, { dryRun: true });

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
    expect(text).toContain("breaking-migration");
    expect(text).toContain("UAT");
    expect(text).toContain("`npm run style-review -- --gate`");
    expect(text).toContain("Automated retry ownership");
    expect(text).toContain("focus-board update sweep (auto_5obfbtii6ps)");
    expect(text).toContain("First-seen clocks live in the durable SLO state file outside the checkout");

    expect(existsSync(join(root, "docs", "maintenance", "report.md"))).toBe(false);
    expect(existsSync(stateFile)).toBe(false);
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

  it("prints the update-promotion SLO table and SLO status in the report", async () => {
    const root = fixtureRepo();
    const { p, transcript, outs } = sweepFor(root, { dryRun: true });

    const outcome = await run(p);
    const text = [...transcript, ...outs].join("\n");

    expect(outcome.failures).toEqual([]);
    expect(outcome.survey.slo.table.map((entry: { class: string }) => entry.class)).toEqual(
      UPDATE_PROMOTION_SLOS.map((entry: { class: string }) => entry.class),
    );
    expect(text).toContain("## Update-promotion SLOs");
    expect(text).toContain("Security advisories");
    expect(text).toContain("Range-safe production dependencies");
    expect(text).toContain("Baseline-gate blockers");
    expect(text).toContain("## SLO status");
    expect(text).toContain("update:zod:4.0.0:4.2.0");
    expect(text).toContain("first seen");
    expect(text).toContain("within SLO");
  });

  it("does not print the quiet no-op while an overdue item exists and reports how long it is overdue", async () => {
    const root = fixtureRepo({
      "docs/tech-debt/sdk-thread-header-action-retirement.md": "# Tech debt\n\nAll clean.\n",
    });
    const stateFile = tempStateFile();
    const blocked = recordBaselineBlocker(
      { version: 1, items: {} },
      {
        gate: "release-safety:uat",
        item: "update:@hugeicons/core-free-icons:4.5.0:4.5.1",
        detail: "whats-new UAT exit 1 on pristine origin/dev",
      },
      new Date("2026-12-18T00:00:00.000Z"),
    );
    writeFileSync(stateFile, `${JSON.stringify(blocked, null, 2)}\n`);
    const { p, transcript, outs } = sweepFor(root, {
      audit: { metadata: { vulnerabilities: { total: 0 } }, vulnerabilities: {} },
      outdated: {},
      prs: [],
      dryRun: false,
      now: new Date("2026-12-19T02:00:00.000Z"),
      stateFile,
    });

    const outcome = await run(p, { reportPath: "docs/maintenance/report.md" });
    const text = [...transcript, ...outs].join("\n");

    expect(outcome.failures).toEqual([]);
    expect(outcome.noop).toBe(false);
    expect(outcome.survey.overdue).toHaveLength(1);
    expect(text).not.toContain("nothing to do");
    expect(text).toContain("## Overdue items — retry or repair now");
    expect(text).toContain("baseline-gate-blocker");
    expect(text).toContain("overdue by 2h");
    expect(text).toContain("focus-board update sweep (auto_5obfbtii6ps)");
    expect(readFileSync(join(root, "docs", "maintenance", "report.md"), "utf8")).toContain(
      "overdue by 2h",
    );
  });

  it("persists firstSeen in the durable state file across runs and never resets it", async () => {
    const root = fixtureRepo();
    const stateFile = tempStateFile();
    const day1 = sweepFor(root, {
      dryRun: false,
      now: new Date("2026-12-18T10:00:00.000Z"),
      stateFile,
    });
    await survey(day1.p);
    const file1 = JSON.parse(readFileSync(stateFile, "utf8"));
    const zodId = "update:zod:4.0.0:4.2.0";
    expect(file1.items[zodId].firstSeen).toBe("2026-12-18T10:00:00.000Z");

    const day2 = sweepFor(root, {
      dryRun: false,
      now: new Date("2026-12-19T10:00:00.000Z"),
      stateFile,
    });
    const outcome = await survey(day2.p);
    const file2 = JSON.parse(readFileSync(stateFile, "utf8"));
    expect(file2.items[zodId]).toMatchObject({
      firstSeen: "2026-12-18T10:00:00.000Z",
      lastSeen: "2026-12-19T10:00:00.000Z",
    });
    expect(
      outcome.survey.slo.items.find((entry: { id: string }) => entry.id === zodId),
    ).toMatchObject({
      firstSeen: "2026-12-18T10:00:00.000Z",
      ageMs: 24 * 60 * 60 * 1000,
      overdue: false,
    });
    expect(outcome.survey.slo.stateFile).toBe(stateFile);
  });

  it("keeps the SLO fields on the --json survey payload and suppresses no-op while overdue", async () => {
    const root = fixtureRepo({
      "docs/tech-debt/sdk-thread-header-action-retirement.md": "# Tech debt\n\nAll clean.\n",
    });
    const stateFile = tempStateFile();
    const blocked = recordBaselineBlocker(
      { version: 1, items: {} },
      {
        gate: "release-safety:uat",
        item: "update:@hugeicons/core-free-icons:4.5.0:4.5.1",
      },
      new Date("2026-12-18T00:00:00.000Z"),
    );
    writeFileSync(stateFile, `${JSON.stringify(blocked, null, 2)}\n`);
    const { p, outs } = sweepFor(root, {
      audit: { metadata: { vulnerabilities: { total: 0 } }, vulnerabilities: {} },
      outdated: {},
      prs: [],
      dryRun: true,
      now: new Date("2026-12-19T02:00:00.000Z"),
      stateFile,
    });

    const outcome = await run(p, { json: true });
    const parsed = JSON.parse(outs.join("\n"));

    expect(outcome.noop).toBe(false);
    expect(parsed.slo.table).toHaveLength(UPDATE_PROMOTION_SLOS.length);
    expect(parsed.slo.overdue[0]).toMatchObject({
      class: "baseline-gate-blocker",
      overdue: true,
      overdueBy: "2h",
    });
  });

  it("fails loud on malformed SLO state instead of resetting clocks", async () => {
    const root = fixtureRepo();
    const stateFile = tempStateFile();
    writeFileSync(stateFile, "{ not json\n");
    const { p } = sweepFor(root, { dryRun: false, stateFile });

    await expect(survey(p)).rejects.toThrow(/slo:invalid-state/);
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

const CHANGELOG_FIXTURE = `# Changelog

## [Unreleased]

### Added

### Changed

### Fixed

## [1.8.12] - 2026-12-28

### Added

### Changed

#### The board

- **A published bullet stays untouched.** Old behavior.
`;

function promotionRepo(files: Record<string, string> = {}) {
  return fixtureRepo({
    "CHANGELOG.md": CHANGELOG_FIXTURE,
    "lib/unreleased-changelog.generated.ts": "stale generated module\n",
    ...files,
  });
}

describe("landed promotion What's-new bullet", () => {
  it("adds the [Unreleased] bullet under Changed/Dependencies when a sweep lands updates", async () => {
    const root = promotionRepo();
    const { p } = sweepFor(root, { dryRun: false });

    const outcome = await recordPromotion(p, {
      promoted: ["zod@4.0.0->4.2.0", "hono@4.0.0->4.1.0"],
    });

    expect(outcome.changed).toBe(true);
    expect(outcome.action).toBe("added");
    expect(outcome.files).toEqual(["CHANGELOG.md", "lib/unreleased-changelog.generated.ts"]);
    const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    expect(changelog).toContain(
      `## [Unreleased]\n\n### Added\n\n### Changed\n\n#### ${PROMOTION_SURFACE}\n\n- ${PROMOTION_LEAD}`,
    );
    expect(changelog).toContain("  - hono 4.0.0 to 4.1.0");
    expect(changelog).toContain("  - zod 4.0.0 to 4.2.0");
    // The published section is never touched.
    expect(changelog.endsWith(CHANGELOG_FIXTURE.slice(CHANGELOG_FIXTURE.indexOf("## [1.8.12]")))).toBe(true);
    const parsed = parseUnreleasedChangelog(changelog);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]).toMatchObject({
      text: PROMOTION_LEAD,
      group: PROMOTION_SURFACE,
      children: ["hono 4.0.0 to 4.1.0", "zod 4.0.0 to 4.2.0"],
    });
    const generated = readFileSync(join(root, "lib", "unreleased-changelog.generated.ts"), "utf8");
    expect(generated).toContain(PROMOTION_LEAD.replace(/\*\*/g, ""));
    expect(generated).not.toBe("stale generated module\n");
  });

  it("adds no bullet when a sweep lands no promotions", async () => {
    const root = promotionRepo();
    const before = snapshotFiles(root);
    const { p } = sweepFor(root, { dryRun: false });

    const outcome = await recordPromotion(p, { promoted: [] });

    expect(outcome.changed).toBe(false);
    expect(outcome.bullet).toBeNull();
    expect(outcome.files).toEqual([]);
    expect(readFileSync(join(root, "CHANGELOG.md"), "utf8")).toBe(CHANGELOG_FIXTURE);
    expect(snapshotFiles(root)).toEqual(before);
  });

  it("adds no bullet when a sweep has only blocked or held-back updates", async () => {
    const root = promotionRepo();
    const before = snapshotFiles(root);
    const { p } = sweepFor(root, { dryRun: false });

    const outcome = await recordPromotion(p, {
      promoted: [],
      blocked: [
        { name: "hono", current: "4.0.0", target: "5.0.0" },
        { name: "@hugeicons/core-free-icons", current: "4.5.0", target: "4.5.1" },
      ],
    });

    expect(outcome.changed).toBe(false);
    expect(outcome.ignoredBlocked).toBe(2);
    expect(outcome.files).toEqual([]);
    expect(snapshotFiles(root)).toEqual(before);
  });

  it("folds repeated runs and later promotions into the same bullet without duplicates", async () => {
    const root = promotionRepo();
    const { p } = sweepFor(root, { dryRun: false });

    const first = await recordPromotion(p, { promoted: ["zod@4.0.0->4.2.0"] });
    expect(first.action).toBe("added");
    const afterFirst = readFileSync(join(root, "CHANGELOG.md"), "utf8");

    const repeat = await recordPromotion(p, { promoted: ["zod@4.0.0->4.2.0"] });
    expect(repeat.changed).toBe(false);
    expect(repeat.action).toBe("unchanged");
    expect(readFileSync(join(root, "CHANGELOG.md"), "utf8")).toBe(afterFirst);

    const second = await recordPromotion(p, { promoted: ["hono@4.0.0->4.1.0", "zod@4.0.0->4.2.0"] });
    expect(second.changed).toBe(true);
    expect(second.action).toBe("folded");
    const changelog = readFileSync(join(root, "CHANGELOG.md"), "utf8");
    expect(changelog.split(PROMOTION_LEAD)).toHaveLength(2);
    expect(changelog.split(`#### ${PROMOTION_SURFACE}`)).toHaveLength(2);
    const parsed = parseUnreleasedChangelog(changelog);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0].children).toEqual(["hono 4.0.0 to 4.1.0", "zod 4.0.0 to 4.2.0"]);

    // A later target for the same package updates its line instead of adding a second one.
    const upgraded = await recordPromotion(p, { promoted: ["zod@4.2.0->4.2.1"] });
    expect(upgraded.action).toBe("folded");
    const final = parseUnreleasedChangelog(readFileSync(join(root, "CHANGELOG.md"), "utf8"));
    expect(final.items[0].children).toEqual(["hono 4.0.0 to 4.1.0", "zod 4.2.0 to 4.2.1"]);
  });

  it("writes a humanizer-clean bullet with no em dash and survives the release finalize rename", () => {
    const applied = applyPromotionChangelog({
      markdown: CHANGELOG_FIXTURE,
      promoted: [{ name: "zod", current: "4.0.0", target: "4.2.0" }],
    });
    expect(applied.changed).toBe(true);
    expect(applied.bullet).toBe(renderPromotionBullet(["zod@4.0.0->4.2.0"]));
    expect(applied.bullet).not.toMatch(/—|--/);
    expect(applied.bullet.split("\n")[0]).toBe(`- ${PROMOTION_LEAD}`);
    const leadPlain = PROMOTION_LEAD.replace(/\*\*/g, "");
    expect(leadPlain).toMatch(/^Dependency updates land in this release\.$/);
    expect(leadPlain.split(".").filter((part) => part.trim() !== "")).toHaveLength(1);
    expect(applied.bullet).not.toMatch(/\b(?:delve|moreover|furthermore|in conclusion|not just|it's not)\b/i);
    expect(applied.bullet).toContain("  - zod 4.0.0 to 4.2.0");
    expect(() => parsePromotedUpdate("zod@not-a-version->4.2.0")).toThrow(/promotion:invalid-spec/);

    const finalized = finalizeChangelog({ markdown: applied.markdown, version: "1.8.13", date: "2026-12-29" });
    expect(finalized.markdown).toContain("## [Unreleased]\n\n### Added\n\n### Changed\n\n### Fixed\n");
    expect(finalized.markdown).toContain(
      `## [1.8.13] - 2026-12-29\n\n### Added\n\n### Changed\n\n#### ${PROMOTION_SURFACE}\n\n- ${PROMOTION_LEAD}`,
    );
    expect(parseUnreleasedChangelog(finalized.markdown).items).toEqual([]);
    expect(finalized.markdown).toContain("  - zod 4.0.0 to 4.2.0");
  });
});
