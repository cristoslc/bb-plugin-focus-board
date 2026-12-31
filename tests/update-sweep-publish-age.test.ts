/**
 * The publish-age floor on automatic dependency promotions. Every test is
 * deterministic and offline: the npm/gh calls go through the exec seam, the
 * clock is injected, and publish timestamps come from fixture `npm view <pkg>
 * time --json` output.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_SWEEP_AUTOMATION,
  DEFAULT_TIMING_POLICY,
  TIMING_POLICY_KEYS,
  UPDATE_PROMOTION_SLOS,
  createSweep,
  describeContinuation,
  evaluateSloItems,
  parseDependabotCandidates,
  parsePolicyEnv,
  parseRegistryPublishTimes,
  recordPromotion,
  renderReport,
  resolvePublishAge,
  resolveTimingPolicy,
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
  name: "publish-age-fixture",
  version: "1.0.0-dev",
  type: "module",
  dependencies: { zod: "^4.0.0" },
  devDependencies: { hono: "^4.0.0", vitest: "^5.0.0", jsdom: "^29.0.0" },
};

const PACKAGE_LOCK = {
  name: "publish-age-fixture",
  lockfileVersion: 3,
  packages: {
    "": { name: "publish-age-fixture", version: "1.0.0-dev" },
    "node_modules/zod": { version: "4.0.0" },
    "node_modules/hono": { version: "4.0.0" },
    "node_modules/vitest": { version: "5.0.0" },
    "node_modules/jsdom": { version: "29.0.0" },
  },
};

const CHANGELOG_FIXTURE = `# Changelog

## [Unreleased]

### Added

### Changed

### Fixed

## [1.8.12] - 2026-12-28

### Added

### Changed

### Fixed
`;

const EMPTY_AUDIT = { metadata: { vulnerabilities: { total: 0 } }, vulnerabilities: {} };

const OLD_PUBLISHED = "2026-12-01T00:00:00.000Z";

const DEFAULT_TIMES: Record<string, Record<string, string>> = {
  zod: { "4.2.0": OLD_PUBLISHED },
  hono: { "4.1.0": OLD_PUBLISHED },
  vitest: { "6.0.0": OLD_PUBLISHED },
  jsdom: { "30.0.0": OLD_PUBLISHED },
  vite: { "8.4.4": OLD_PUBLISHED },
  ws: { "8.23.4": OLD_PUBLISHED },
};

function fixtureRepo(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "publish-age-repo-"));
  created.push(root);
  const defaults: Record<string, string> = {
    "package.json": `${JSON.stringify(PACKAGE_JSON, null, 2)}\n`,
    "package-lock.json": `${JSON.stringify(PACKAGE_LOCK, null, 2)}\n`,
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

function tempStateFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "publish-age-state-"));
  created.push(dir);
  return join(dir, "slo.json");
}

function tempPolicyFile(text?: string): string {
  const dir = mkdtempSync(join(tmpdir(), "publish-age-policy-"));
  created.push(dir);
  const path = join(dir, "policy.env");
  if (text !== undefined) writeFileSync(path, text);
  return path;
}

type TimesFixture = Record<string, Record<string, string> | string>;

function sweepFor(
  root: string,
  {
    audit = EMPTY_AUDIT,
    outdated = {},
    prs = [],
    times = DEFAULT_TIMES,
    view = {},
    dryRun = true,
    now = new Date("2026-12-20T12:00:00.000Z"),
    stateFile = tempStateFile(),
    policyFile = tempPolicyFile(),
  }: {
    audit?: unknown;
    outdated?: unknown;
    prs?: unknown;
    times?: TimesFixture;
    view?: Record<string, string>;
    dryRun?: boolean;
    now?: Date;
    stateFile?: string;
    policyFile?: string;
  } = {},
) {
  const calls: { command: string; args: string[] }[] = [];
  const transcript: string[] = [];
  const outs: string[] = [];
  const exec = (command: string, args: string[], options?: { cwd?: string }) => {
    calls.push({ command, args });
    if (command === "npm" && args[0] === "audit") {
      const total = (audit as { metadata?: { vulnerabilities?: { total?: number } } })?.metadata?.vulnerabilities?.total ?? 0;
      return { status: total > 0 ? 1 : 0, stdout: JSON.stringify(audit), stderr: "" };
    }
    if (command === "npm" && args[0] === "outdated") {
      return { status: Object.keys(outdated as object).length > 0 ? 1 : 0, stdout: JSON.stringify(outdated), stderr: "" };
    }
    if (command === "npm" && args[0] === "view") {
      if (args[2] === "time") {
        const name = args[1];
        if (!Object.prototype.hasOwnProperty.call(times, name)) {
          return { status: 1, stdout: "", stderr: "npm error code E404" };
        }
        const entry = times[name];
        if (typeof entry === "string") return { status: 0, stdout: entry, stderr: "" };
        return {
          status: 0,
          stdout: JSON.stringify(entry),
          stderr: "",
        };
      }
      return { status: 0, stdout: JSON.stringify(view[args[1]] ?? null), stderr: "" };
    }
    if (command === "gh") {
      return { status: 0, stdout: JSON.stringify(prs), stderr: "" };
    }
    return spawnSync(command, args, { cwd: options?.cwd, encoding: "utf8" });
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

const ZOD_OUTDATED = { zod: { current: "4.0.0", wanted: "4.2.0", latest: "4.2.0" } };

describe("timing policy configuration", () => {
  it("defaults to 12h/24h, reads a KEY=VALUE policy file, and fails loud on invalid config", () => {
    expect(DEFAULT_TIMING_POLICY).toMatchObject({ minAgeHours: 12, criticalAfterHours: 24 });
    expect(TIMING_POLICY_KEYS).toMatchObject({
      minAge: "UPDATE_SWEEP_MIN_AGE_HOURS",
      critical: "UPDATE_SWEEP_CRITICAL_AFTER_HOURS",
    });
    expect(parsePolicyEnv('export A="1"\n# c\nB = 2\nC=\'3\'\n')).toEqual({ A: "1", B: "2", C: "3" });

    const missing = tempPolicyFile();
    const defaults = resolveTimingPolicy({
      path: missing,
      exists: existsSync,
      readFile: (path: string) => readFileSync(path, "utf8"),
    });
    expect(defaults).toMatchObject({
      present: false,
      minAgeHours: 12,
      criticalAfterHours: 24,
      minAgeSource: "default",
      criticalSource: "default",
    });

    const valid = tempPolicyFile(
      '# comment\nexport UPDATE_SWEEP_MIN_AGE_HOURS="6"\nUPDATE_SWEEP_CRITICAL_AFTER_HOURS=48\n',
    );
    expect(
      resolveTimingPolicy({
        path: valid,
        exists: existsSync,
        readFile: (path: string) => readFileSync(path, "utf8"),
      }),
    ).toMatchObject({
      present: true,
      minAgeHours: 6,
      criticalAfterHours: 48,
      minAgeSource: "file",
      criticalSource: "file",
    });

    const invalidCases = [
      "UPDATE_SWEEP_MIN_AGE_HOURS=abc\n",
      "UPDATE_SWEEP_MIN_AGE_HOURS=0\n",
      "UPDATE_SWEEP_MIN_AGE_HOURS=-2\n",
      "UPDATE_SWEEP_MIN_AGE_HOURS=Infinity\n",
      "UPDATE_SWEEP_CRITICAL_AFTER_HOURS=nope\n",
      "UPDATE_SWEEP_MIN_AGE_HOURS=12\nUPDATE_SWEEP_CRITICAL_AFTER_HOURS=6\n",
    ];
    for (const text of invalidCases) {
      const path = tempPolicyFile(text);
      expect(
        () =>
          resolveTimingPolicy({
            path,
            exists: existsSync,
            readFile: (file: string) => readFileSync(file, "utf8"),
          }),
        text,
      ).toThrow(/policy:invalid/);
    }
  });

  it("fails the survey loudly on an invalid policy file before calling npm or writing state", async () => {
    const root = fixtureRepo();
    const stateFile = tempStateFile();
    const policyFile = tempPolicyFile("UPDATE_SWEEP_MIN_AGE_HOURS=0\n");
    const { p, calls } = sweepFor(root, {
      dryRun: false,
      stateFile,
      policyFile,
      outdated: ZOD_OUTDATED,
    });

    await expect(survey(p)).rejects.toThrow(/policy:invalid/);
    expect(calls.some((call) => call.command === "npm" || call.command === "gh")).toBe(false);
    expect(existsSync(stateFile)).toBe(false);
  });
});

describe("publish-age floor", () => {
  it("holds a candidate younger than 12h and names its age and remaining time", async () => {
    const root = fixtureRepo();
    const stateFile = tempStateFile();
    const now = new Date("2026-12-20T12:00:00.000Z");
    const { p, outs, transcript } = sweepFor(root, {
      dryRun: false,
      now,
      stateFile,
      outdated: ZOD_OUTDATED,
      times: { zod: { "4.2.0": "2026-12-20T06:00:00.000Z" } },
    });

    const outcome = await survey(p);
    const zod = outcome.survey.updates.find((entry: { name: string }) => entry.name === "zod");

    expect(zod).toMatchObject({
      name: "zod",
      rangeSafe: true,
      eligible: false,
      heldByPublishAge: true,
      critical: false,
    });
    expect(zod.publishAge).toMatchObject({
      source: "registry",
      publishedAt: "2026-12-20T06:00:00.000Z",
      age: "6h",
      eligible: false,
      remaining: "6h",
      eligibleAt: "2026-12-20T18:00:00.000Z",
      critical: false,
    });
    expect(outcome.survey.overdue).toEqual([]);
    expect(outcome.survey.hasWork).toBe(true);

    const report = renderReport(outcome.survey);
    expect(report).toContain("Held by publish-age floor");
    expect(report).toContain("zod 4.0.0 -> 4.2.0");
    expect(report).toContain("age 6h");
    expect(report).toContain("6h remaining");
    expect(report).toContain("eligible at 2026-12-20T18:00:00.000Z");
    expect(report).toContain("publish-age-floor");
    expect(report).toContain("Retry: next scheduled run (cron 30 3 * * * America/New_York)");
    expect(outs.join("\n") + transcript.join("\n")).not.toContain("nothing to do");
    expect(report).not.toMatch(/## Wave 1 — range-safe updates\n- zod/);

    const stored = JSON.parse(readFileSync(stateFile, "utf8"));
    expect(stored.publishAgeClocks["zod@4.2.0"]).toMatchObject({
      firstSeen: now.toISOString(),
      lastSource: "registry",
    });
  });

  it("treats a candidate at or after 12h as eligible and before 12h as held", () => {
    const policy = { minAgeHours: 12, criticalAfterHours: 24 };
    const now = new Date("2026-12-20T12:00:00.000Z");
    const atFloor = resolvePublishAge({
      name: "zod",
      version: "4.2.0",
      now,
      policy,
      publishTimes: { "4.2.0": "2026-12-20T00:00:00.000Z" },
    });
    expect(atFloor).toMatchObject({
      source: "registry",
      eligible: true,
      remaining: "0m",
      remainingMs: 0,
      critical: false,
    });
    const justBefore = resolvePublishAge({
      name: "zod",
      version: "4.2.0",
      now,
      policy,
      publishTimes: { "4.2.0": "2026-12-20T00:00:00.001Z" },
    });
    expect(justBefore).toMatchObject({ eligible: false, remaining: "<1m" });
    expect(justBefore.remainingMs).toBe(1);
  });

  it("makes an eligible survey update appear in the wave and reports the timing policy", async () => {
    const root = fixtureRepo();
    const { p } = sweepFor(root, {
      dryRun: true,
      now: new Date("2026-12-20T12:00:00.000Z"),
      outdated: ZOD_OUTDATED,
      times: { zod: { "4.2.0": "2026-12-20T00:00:00.000Z" } },
    });

    const outcome = await survey(p);
    const zod = outcome.survey.updates.find((entry: { name: string }) => entry.name === "zod");
    expect(zod).toMatchObject({ eligible: true, heldByPublishAge: false, critical: false });
    expect(zod.publishAge).toMatchObject({ source: "registry", age: "12h", eligible: true });
    const report = renderReport(outcome.survey);
    expect(report).toContain("## Timing policy");
    expect(report).toContain("12h");
    expect(report).toContain("24h");
    expect(report).toContain("zod (production) 4.0.0 → 4.2.0");
  });

  it("falls back to a persisted first-seen clock when the publish timestamp is unavailable or unparseable", async () => {
    const root = fixtureRepo();
    const now = new Date("2026-12-20T12:00:00.000Z");

    const stateFile = tempStateFile();
    writeFileSync(
      stateFile,
      `${JSON.stringify({
        version: 1,
        updatedAt: null,
        items: {},
        publishAgeClocks: {
          "zod@4.2.0": { firstSeen: "2026-12-20T00:00:00.000Z", lastSeen: "2026-12-20T00:00:00.000Z" },
        },
      })}\n`,
    );
    const missingTime = sweepFor(root, {
      dryRun: false,
      now,
      stateFile,
      outdated: ZOD_OUTDATED,
      times: {},
    });
    const fromMissing = await survey(missingTime.p);
    const zodMissing = fromMissing.survey.updates.find((entry: { name: string }) => entry.name === "zod");
    expect(zodMissing).toMatchObject({ eligible: true, heldByPublishAge: false });
    expect(zodMissing.publishAge).toMatchObject({
      source: "first-seen",
      publishedAt: null,
      age: "12h",
      eligible: true,
      remaining: "0m",
    });
    expect(JSON.parse(readFileSync(stateFile, "utf8")).publishAgeClocks["zod@4.2.0"]).toMatchObject({
      firstSeen: "2026-12-20T00:00:00.000Z",
      lastSource: "first-seen",
    });

    const unparseableState = tempStateFile();
    const firstRun = sweepFor(root, {
      dryRun: false,
      now,
      stateFile: unparseableState,
      outdated: ZOD_OUTDATED,
      times: { zod: { "4.2.0": "not-a-date" } },
    });
    const firstOutcome = await survey(firstRun.p);
    const zodFirst = firstOutcome.survey.updates.find((entry: { name: string }) => entry.name === "zod");
    expect(zodFirst).toMatchObject({ eligible: false, heldByPublishAge: true });
    expect(zodFirst.publishAge).toMatchObject({
      source: "first-seen",
      publishedAt: null,
      age: "0m",
      remaining: "12h",
      eligibleAt: "2026-12-21T00:00:00.000Z",
    });
    const stored = JSON.parse(readFileSync(unparseableState, "utf8"));
    expect(stored.publishAgeClocks["zod@4.2.0"]).toMatchObject({
      firstSeen: now.toISOString(),
      lastSource: "first-seen",
    });

    const secondRun = sweepFor(root, {
      dryRun: false,
      now: new Date("2026-12-20T13:00:00.000Z"),
      stateFile: unparseableState,
      outdated: ZOD_OUTDATED,
      times: { zod: { "4.2.0": "still-not-a-date" } },
    });
    const secondOutcome = await survey(secondRun.p);
    const zodSecond = secondOutcome.survey.updates.find((entry: { name: string }) => entry.name === "zod");
    expect(zodSecond).toMatchObject({ eligible: false, heldByPublishAge: true });
    expect(zodSecond.publishAge).toMatchObject({ source: "first-seen", age: "1h", remaining: "11h" });
  });

  it("marks a candidate critical at 24h publish age and reports it as promote-now without changing SLO windows", async () => {
    const root = fixtureRepo({
      "docs/tech-debt/vitest-pin.md": "# Tech debt\n\n- `package-lock.json` pins `vitest` at `5.0.0`.\n",
    });
    const now = new Date("2026-12-20T12:00:00.000Z");
    const { p } = sweepFor(root, {
      dryRun: false,
      now,
      outdated: {
        zod: { current: "4.0.0", wanted: "4.2.0", latest: "4.2.0" },
        hono: { current: "4.0.0", wanted: "4.1.0", latest: "4.1.0" },
        jsdom: { current: "29.0.0", wanted: "29.0.0", latest: "30.0.0" },
        vitest: { current: "5.0.0", wanted: "5.0.0", latest: "6.0.0" },
      },
      times: {
        zod: { "4.2.0": "2026-12-19T12:00:00.000Z" },
        hono: { "4.1.0": "2026-12-19T12:00:01.000Z" },
        jsdom: { "30.0.0": "2026-11-01T00:00:00.000Z" },
        vitest: { "6.0.0": "2026-11-01T00:00:00.000Z" },
      },
    });

    const outcome = await survey(p);
    const zod = outcome.survey.updates.find((entry: { name: string }) => entry.name === "zod");
    const hono = outcome.survey.updates.find((entry: { name: string }) => entry.name === "hono");
    const jsdom = outcome.survey.updates.find((entry: { name: string }) => entry.name === "jsdom");
    const vitest = outcome.survey.updates.find((entry: { name: string }) => entry.name === "vitest");

    expect(zod).toMatchObject({ eligible: true, critical: true });
    expect(zod.publishAge).toMatchObject({ age: "1d", critical: true, criticalAt: "2026-12-20T12:00:00.000Z" });
    expect(hono).toMatchObject({ eligible: true, critical: false });
    expect(jsdom).toMatchObject({ kind: "breaking", critical: false });
    expect(vitest).toMatchObject({ kind: "pinned", critical: false });

    expect(outcome.survey.critical.map((entry: { id: string }) => entry.id)).toContain("update:zod:4.0.0:4.2.0");
    expect(outcome.survey.critical.map((entry: { id: string }) => entry.id)).not.toContain(
      "update:hono:4.0.0:4.1.0",
    );
    expect(outcome.survey.critical.map((entry: { id: string }) => entry.id)).not.toContain(
      "breaking-migration:jsdom:29.0.0:30.0.0",
    );
    expect(outcome.survey.critical.map((entry: { id: string }) => entry.id)).not.toContain(
      "breaking-migration:vitest:5.0.0:6.0.0",
    );
    const sloZod = outcome.survey.slo.items.find((entry: { id: string }) => entry.id === "update:zod:4.0.0:4.2.0");
    expect(sloZod).toMatchObject({
      class: "range-safe-production",
      sloHours: 72,
      overdue: false,
      critical: true,
      heldByPublishAge: false,
    });
    const honoAge = resolvePublishAge({
      name: "hono",
      version: "4.1.0",
      now,
      policy: { minAgeHours: 12, criticalAfterHours: 24 },
      publishTimes: { "4.1.0": "2026-12-19T12:00:01.000Z" },
    });
    expect(honoAge.critical).toBe(false);

    const report = renderReport(outcome.survey);
    expect(report).toContain("Critical updates — promote in this run when gates allow");
    expect(report).toContain("promote in this run when gates allow");
    expect(report).toContain("zod 4.0.0 -> 4.2.0");
    const criticalStart = report.indexOf("Critical updates");
    const nextSection = report.indexOf("\n## ", criticalStart + 1);
    const criticalSection = report.slice(criticalStart, nextSection === -1 ? undefined : nextSection);
    expect(criticalSection).toContain("zod 4.0.0 -> 4.2.0");
    expect(criticalSection).not.toContain("jsdom");
    expect(criticalSection).not.toContain("vitest");
  });

  it("keeps existing SLO windows and boundaries intact when publish-age fields are present", () => {
    expect(UPDATE_PROMOTION_SLOS.map((entry: { class: string; sloHours: number }) => [entry.class, entry.sloHours])).toEqual([
      ["security-advisory", 24],
      ["dependabot-pr", 48],
      ["range-safe-production", 72],
      ["range-safe-development", 168],
      ["breaking-migration", 720],
      ["pin-or-doc-drift", 72],
      ["baseline-gate-blocker", 24],
    ]);
    const item = {
      id: "update:zod:4.0.0:4.2.0",
      class: "range-safe-development",
      label: "zod 4.0.0 -> 4.2.0",
      current: "4.0.0",
      target: "4.2.0",
      critical: true,
      heldByPublishAge: false,
      eligible: true,
    };
    const firstSeen = "2026-12-20T00:00:00.000Z";
    const within = evaluateSloItems({
      items: [item],
      priorItems: { [item.id]: { ...item, firstSeen } },
      now: new Date("2026-12-21T00:00:00.000Z"),
    });
    expect(within.entries[0]).toMatchObject({ sloHours: 168, overdue: false, critical: true });
    const past = evaluateSloItems({
      items: [item],
      priorItems: { [item.id]: { ...item, firstSeen } },
      now: new Date("2026-12-27T00:00:00.001Z"),
    });
    expect(past.entries[0]).toMatchObject({ overdue: true });
  });
});

describe("security advisories and Dependabot PRs under the floor", () => {
  const ADVISORY_AUDIT = {
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 } },
    vulnerabilities: {
      ws: {
        name: "ws",
        severity: "high",
        via: [
          {
            source: 9,
            name: "ws",
            title: "ws resource exhaustion",
            url: "https://github.com/advisories/GHSA-test-ws-advisory",
            severity: "high",
            range: ">=8.23.0 <8.23.4",
          },
        ],
        fixAvailable: { name: "ws", version: "8.23.4", isSemVerMajor: false },
      },
    },
  };

  it("holds a security-advisory patch younger than 12h and keeps the 24h security SLO satisfiable", async () => {
    const root = fixtureRepo();
    const stateFile = tempStateFile();
    const published = "2026-12-20T06:00:00.000Z";
    const first = sweepFor(root, {
      dryRun: false,
      now: new Date("2026-12-20T12:00:00.000Z"),
      stateFile,
      audit: ADVISORY_AUDIT,
      times: { ws: { "8.23.4": published } },
    });

    const firstOutcome = await survey(first.p);
    const vuln = firstOutcome.survey.audit.vulnerabilities.find((entry: { name: string }) => entry.name === "ws");
    expect(vuln).toMatchObject({ fixVersion: "8.23.4", eligible: false, heldByPublishAge: true, critical: false });
    expect(vuln.publishAge).toMatchObject({ source: "registry", age: "6h", remaining: "6h" });
    const firstSlo = firstOutcome.survey.slo.items.find((entry: { class: string }) => entry.class === "security-advisory");
    expect(firstSlo).toMatchObject({ sloHours: 24, overdue: false, heldByPublishAge: true });
    const heldReport = renderReport(firstOutcome.survey);
    expect(heldReport).toContain("security-advisory");
    expect(heldReport).toContain("ws");
    expect(heldReport).toContain("6h remaining");

    const second = sweepFor(root, {
      dryRun: false,
      now: new Date("2026-12-20T19:00:00.000Z"),
      stateFile,
      audit: ADVISORY_AUDIT,
      times: { ws: { "8.23.4": published } },
    });
    const secondOutcome = await survey(second.p);
    const vulnSecond = secondOutcome.survey.audit.vulnerabilities.find((entry: { name: string }) => entry.name === "ws");
    expect(vulnSecond).toMatchObject({ eligible: true, heldByPublishAge: false, critical: false });
    const secondSlo = secondOutcome.survey.slo.items.find((entry: { class: string }) => entry.class === "security-advisory");
    expect(secondSlo).toMatchObject({ sloHours: 24, overdue: false, heldByPublishAge: false });
  });

  const DEPENDABOT_PR = {
    number: 570,
    title: "Bump vite from 8.3.5 to 8.4.4 in the npm_and_yarn group across 1 directory",
    body: "Bumps [vite](https://github.com/vitejs/vite) from 8.3.5 to 8.4.4.",
    headRefName: "dependabot/npm_and_yarn/vite-8.4.4",
    author: { login: "app/dependabot" },
    mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN",
  };

  it("parses Dependabot candidate versions from single and grouped PR bodies", () => {
    expect(parseDependabotCandidates(DEPENDABOT_PR)).toEqual([
      { name: "vite", version: "8.4.4", from: "8.3.5" },
    ]);
    expect(
      parseDependabotCandidates({
        title: "Bump the npm_and_yarn group across 1 directory with 2 updates",
        body: "Bumps [vite](https://github.com/vitejs/vite) from 8.3.5 to 8.4.4.\nUpdates `hono` from 4.0.0 to 4.1.0.\n",
      }),
    ).toEqual([
      { name: "vite", version: "8.4.4", from: "8.3.5" },
      { name: "hono", version: "4.1.0", from: "4.0.0" },
    ]);
    expect(parseDependabotCandidates({ title: "Bump the group with 2 updates", body: "" })).toEqual([]);
  });

  it("holds a Dependabot PR whose candidate is younger than 12h and records its continuation", async () => {
    const root = fixtureRepo();
    const now = new Date("2026-12-20T12:00:00.000Z");
    const { p } = sweepFor(root, {
      dryRun: false,
      now,
      prs: [DEPENDABOT_PR],
      times: { vite: { "8.4.4": "2026-12-20T06:00:00.000Z" } },
    });

    const outcome = await survey(p);
    const pr = outcome.survey.dependabotPrs[0];
    expect(pr).toMatchObject({
      number: 570,
      kind: "dependabot",
      action: "hold-publish-age",
      structuralAction: "verify-gates-and-merge",
      eligible: false,
      heldByPublishAge: true,
      critical: false,
    });
    expect(pr.publishAge).toMatchObject({
      source: "registry",
      age: "6h",
      remaining: "6h",
      eligible: false,
      eligibleAt: "2026-12-20T18:00:00.000Z",
    });
    expect(pr.reason).toContain("age 6h");
    expect(pr.reason).toContain("6h remaining");
    expect(pr.reason).toContain("eligible at 2026-12-20T18:00:00.000Z");
    expect(pr.reason).toContain("do not merge");

    const continuation = outcome.survey.continuations.find(
      (entry: { package: string }) => entry.package === "vite",
    );
    expect(continuation).toMatchObject({
      package: "vite",
      current: "8.3.5",
      target: "8.4.4",
      gate: "publish-age-floor",
      age: "6h",
      remaining: "6h",
      eligibleAt: "2026-12-20T18:00:00.000Z",
      automationOwner: DEFAULT_SWEEP_AUTOMATION.name,
      automationId: DEFAULT_SWEEP_AUTOMATION.id,
      retry: "next scheduled run (cron 30 3 * * * America/New_York)",
      requiresOperator: false,
    });
    const line = describeContinuation(continuation);
    expect(line).toContain("held by publish-age floor");
    expect(line).toContain("age 6h");
    expect(line).toContain("6h remaining");
    expect(line).toContain("Retry: next scheduled run (cron 30 3 * * * America/New_York)");
    expect(line).toContain("operator action: none");

    const report = renderReport(outcome.survey);
    expect(report).toContain("hold-publish-age");
    expect(report).toContain("Held by publish-age floor");
    expect(report).toMatch(/#570 \[dependabot\].*hold-publish-age/);
  });

  it("lets a Dependabot PR merge after 12h and marks it critical at 24h", async () => {
    const root = fixtureRepo();
    const eligible = sweepFor(root, {
      dryRun: true,
      now: new Date("2026-12-20T12:00:00.000Z"),
      prs: [DEPENDABOT_PR],
      times: { vite: { "8.4.4": "2026-12-20T00:00:00.000Z" } },
    });
    const eligibleOutcome = await survey(eligible.p);
    expect(eligibleOutcome.survey.dependabotPrs[0]).toMatchObject({
      action: "verify-gates-and-merge",
      eligible: true,
      heldByPublishAge: false,
      critical: false,
    });

    const critical = sweepFor(root, {
      dryRun: true,
      now: new Date("2026-12-20T12:00:00.000Z"),
      prs: [DEPENDABOT_PR],
      times: { vite: { "8.4.4": "2026-12-19T12:00:00.000Z" } },
    });
    const criticalOutcome = await survey(critical.p);
    expect(criticalOutcome.survey.dependabotPrs[0]).toMatchObject({
      action: "verify-gates-and-merge",
      eligible: true,
      heldByPublishAge: false,
      critical: true,
    });
    expect(criticalOutcome.survey.critical.map((entry: { id: string }) => entry.id)).toContain(
      "dependabot-pr:570",
    );
    expect(renderReport(criticalOutcome.survey)).toContain("#570");
  });

  it("holds a Dependabot PR whose candidate version cannot be read instead of merging it", async () => {
    const root = fixtureRepo();
    const { p } = sweepFor(root, {
      dryRun: true,
      prs: [
        {
          ...DEPENDABOT_PR,
          title: "Bump the npm_and_yarn group across 1 directory with 2 updates",
          body: "No parseable package versions here.",
        },
      ],
    });

    const outcome = await survey(p);
    expect(outcome.survey.dependabotPrs[0]).toMatchObject({
      action: "hold-publish-age",
      eligible: false,
      heldByPublishAge: true,
    });
    expect(outcome.survey.dependabotPrs[0].reason).toContain("could not be read");
  });
});

describe("record-promotion publish-age gating", () => {
  function promotionRepo() {
    return fixtureRepo({
      "CHANGELOG.md": CHANGELOG_FIXTURE,
      "lib/unreleased-changelog.generated.ts": "stale generated module\n",
    });
  }

  it("refuses to land a changelog bullet for a held version and leaves the tree unchanged", async () => {
    const root = promotionRepo();
    const stateFile = tempStateFile();
    const before = {
      changelog: readFileSync(join(root, "CHANGELOG.md"), "utf8"),
      generated: readFileSync(join(root, "lib/unreleased-changelog.generated.ts"), "utf8"),
    };
    const { p } = sweepFor(root, {
      dryRun: false,
      now: new Date("2026-12-20T12:00:00.000Z"),
      stateFile,
      times: { zod: { "4.2.0": "2026-12-20T10:00:00.000Z" } },
    });

    await expect(recordPromotion(p, { promoted: ["zod@4.0.0->4.2.0"] })).rejects.toThrow(/publish-age/);
    expect(readFileSync(join(root, "CHANGELOG.md"), "utf8")).toBe(before.changelog);
    expect(readFileSync(join(root, "lib/unreleased-changelog.generated.ts"), "utf8")).toBe(before.generated);
  });

  it("uses the persisted first-seen fallback for record-promotion and fails closed without a clock", async () => {
    const root = promotionRepo();
    const stateFile = tempStateFile();
    writeFileSync(
      stateFile,
      `${JSON.stringify({
        version: 1,
        updatedAt: null,
        items: {},
        publishAgeClocks: {
          "zod@4.2.0": { firstSeen: "2026-12-20T00:00:00.000Z", lastSeen: "2026-12-20T00:00:00.000Z" },
        },
      })}\n`,
    );
    const fallback = sweepFor(root, {
      dryRun: false,
      now: new Date("2026-12-20T12:00:00.000Z"),
      stateFile,
      times: {},
    });
    const outcome = await recordPromotion(fallback.p, { promoted: ["zod@4.0.0->4.2.0"] });
    expect(outcome.changed).toBe(true);
    expect(readFileSync(join(root, "CHANGELOG.md"), "utf8")).toContain("zod 4.0.0 to 4.2.0");

    const emptyRoot = promotionRepo();
    const noClock = sweepFor(emptyRoot, {
      dryRun: false,
      now: new Date("2026-12-20T12:00:00.000Z"),
      stateFile: tempStateFile(),
      times: {},
    });
    await expect(recordPromotion(noClock.p, { promoted: ["zod@4.0.0->4.2.0"] })).rejects.toThrow(/publish-age/);
    expect(readFileSync(join(emptyRoot, "CHANGELOG.md"), "utf8")).toBe(CHANGELOG_FIXTURE);
  });
});
