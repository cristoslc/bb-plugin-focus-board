/**
 * The non-blocking visual-style review (scripts/uat/style-review.mjs): style
 * judgment is reported, never a gate and never an operator escalation. A
 * missing or failing vision dispatch records itself as unavailable.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_DISPATCH_TIMEOUT_MS,
  STYLE_GATE_EXIT_CODES,
  STYLE_MODELS,
  defaultExec,
  evaluateStyleGate,
  parseStyleVerdicts,
  runStyleReview,
} from "../scripts/uat/style-review.mjs";

const created: string[] = [];
afterEach(() => {
  while (created.length > 0) rmSync(created.pop()!, { recursive: true, force: true });
});

function shotsDir(...names: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "style-review-shots-"));
  created.push(dir);
  for (const name of names) writeFileSync(join(dir, name), "png");
  return dir;
}

describe("STYLE_MODELS", () => {
  it("puts the verified working vision model first and drops unknown or unconfigured entries", () => {
    expect(STYLE_MODELS[0]).toBe("cove/vision:super-ultra-heavy");
    expect(STYLE_MODELS).toContain("cove/vision:heavy");
    expect(STYLE_MODELS).not.toContain("kimi");
    expect(STYLE_MODELS).not.toContain("kimi-k2.7-code:cloud");
    expect(STYLE_MODELS).not.toContain("cove/infinite:small:vision");
  });

  it("declares a bounded default dispatch timeout", () => {
    expect(DEFAULT_DISPATCH_TIMEOUT_MS).toBeGreaterThan(0);
    expect(Number.isFinite(DEFAULT_DISPATCH_TIMEOUT_MS)).toBe(true);
  });
});

describe("defaultExec", () => {
  it("kills a hanging command at the timeout and reports ETIMEDOUT", () => {
    const started = Date.now();
    const result = defaultExec(process.execPath, ["-e", "setTimeout(() => {}, 10000)"], 50);
    const elapsed = Date.now() - started;
    expect(result.error?.code).toBe("ETIMEDOUT");
    expect(result.status).not.toBe(0);
    expect(elapsed).toBeLessThan(2000);
  });
});

describe("parseStyleVerdicts", () => {
  it("parses verdict lines and marks missing files unverified", () => {
    const verdicts = parseStyleVerdicts(
      [
        "- board-desktop.png: SHOT-OK - clean layout",
        "`pane-phone.png: SHOT-BROKEN - narrow caption overlaps`",
      ].join("\n"),
      ["board-desktop.png", "pane-phone.png", "modal-whats-new-desktop.png"],
    );
    expect(verdicts[0]).toMatchObject({ shot: "board-desktop.png", verdict: "SHOT-OK", reason: "clean layout" });
    expect(verdicts[1]).toMatchObject({ shot: "pane-phone.png", verdict: "SHOT-BROKEN" });
    expect(verdicts[2]).toMatchObject({ verdict: "UNVERIFIED" });
  });
});

describe("runStyleReview", () => {
  it("writes the style report on the first working model, non-blocking", () => {
    const dir = shotsDir("board-desktop.png", "pane-phone.png");
    const out = join(dir, "style-verdicts.txt");
    const calls: Array<{ command: string; args: string[] }> = [];
    const result = runStyleReview({
      shotsDir: dir,
      outFile: out,
      models: ["model-a"],
      exec: (command: string, args: string[]) => {
        calls.push({ command, args });
        return {
          status: 0,
          stdout: "board-desktop.png: SHOT-OK - clean\npane-phone.png: SHOT-BROKEN - cramped caption\n",
          stderr: "",
          error: null,
        };
      },
      log: () => {},
      warn: () => {},
    });
    expect(result.available).toBe(true);
    expect(result.model).toBe("model-a");
    expect(result.verdicts).toHaveLength(2);
    expect(calls[0]).toMatchObject({ command: "llm" });
    expect(calls[0].args).toContain("model-a");
    expect(readFileSync(out, "utf8")).toContain("pane-phone.png: SHOT-BROKEN");
  });

  it("passes one -a flag per screenshot so llm accepts the attachment argv", () => {
    const dir = shotsDir("board-desktop.png", "pane-phone.png");
    const out = join(dir, "style-verdicts.txt");
    const calls: Array<{ command: string; args: string[] }> = [];
    runStyleReview({
      shotsDir: dir,
      outFile: out,
      models: ["model-a"],
      exec: (command: string, args: string[]) => {
        calls.push({ command, args });
        return {
          status: 0,
          stdout: "board-desktop.png: SHOT-OK - clean\npane-phone.png: SHOT-OK - clean\n",
          stderr: "",
          error: null,
        };
      },
      log: () => {},
      warn: () => {},
    });
    expect(calls).toHaveLength(1);
    const { command, args } = calls[0];
    expect(command).toBe("llm");
    expect(args.slice(0, 4)).toEqual(["-m", "model-a", "-f", expect.stringMatching(/prompt\.txt$/u)]);
    expect(args.slice(4)).toEqual([
      "-a",
      join(dir, "board-desktop.png"),
      "-a",
      join(dir, "pane-phone.png"),
    ]);
    expect(args).toHaveLength(8);
  });

  it("names the attached screenshots in the prompt in attachment order", () => {
    const dir = shotsDir("board-desktop.png", "pane-phone.png");
    const out = join(dir, "style-verdicts.txt");
    let prompt = "";
    runStyleReview({
      shotsDir: dir,
      outFile: out,
      models: ["model-a"],
      exec: (_command: string, args: string[]) => {
        prompt = readFileSync(args[3], "utf8");
        return {
          status: 0,
          stdout: "board-desktop.png: SHOT-OK - clean\npane-phone.png: SHOT-OK - clean\n",
          stderr: "",
          error: null,
        };
      },
      log: () => {},
      warn: () => {},
    });
    expect(prompt).toContain("1. board-desktop.png");
    expect(prompt).toContain("2. pane-phone.png");
  });

  it("falls back to the next model when a dispatch errors", () => {
    const dir = shotsDir("board-desktop.png");
    const out = join(dir, "style-verdicts.txt");
    const calls: string[] = [];
    const result = runStyleReview({
      shotsDir: dir,
      outFile: out,
      models: ["model-a", "model-b"],
      exec: (_command: string, args: string[]) => {
        calls.push(args[1]);
        if (args[1] === "model-a") {
          return { status: 1, stdout: "", stderr: "overloaded", error: null };
        }
        return { status: 0, stdout: "board-desktop.png: SHOT-OK - fine\n", stderr: "", error: null };
      },
      log: () => {},
      warn: () => {},
    });
    expect(calls).toEqual(["model-a", "model-b"]);
    expect(result).toMatchObject({ available: true, model: "model-b" });
    expect(result.failures.join(" ")).toContain("model-a");
  });

  it("uses the default model list with the verified working model first when no override is set", () => {
    const dir = shotsDir("board-desktop.png");
    const out = join(dir, "style-verdicts.txt");
    const previous = process.env.STYLE_REVIEW_MODELS;
    delete process.env.STYLE_REVIEW_MODELS;
    const calls: string[] = [];
    try {
      const result = runStyleReview({
        shotsDir: dir,
        outFile: out,
        exec: (_command: string, args: string[]) => {
          calls.push(args[1]);
          return {
            status: 0,
            stdout: "board-desktop.png: SHOT-OK - fine\n",
            stderr: "",
            error: null,
          };
        },
        log: () => {},
        warn: () => {},
      });
      expect(calls).toEqual([STYLE_MODELS[0]]);
      expect(result).toMatchObject({ available: true, model: STYLE_MODELS[0] });
    } finally {
      if (previous === undefined) delete process.env.STYLE_REVIEW_MODELS;
      else process.env.STYLE_REVIEW_MODELS = previous;
    }
  });

  it("honors STYLE_REVIEW_MODELS override and STYLE_REVIEW_TIMEOUT_MS", () => {
    const dir = shotsDir("board-desktop.png");
    const out = join(dir, "style-verdicts.txt");
    const previousModels = process.env.STYLE_REVIEW_MODELS;
    const previousTimeout = process.env.STYLE_REVIEW_TIMEOUT_MS;
    process.env.STYLE_REVIEW_MODELS = "override-a, override-b";
    process.env.STYLE_REVIEW_TIMEOUT_MS = "1234";
    const calls: Array<{ model: string; timeoutMs: number | undefined }> = [];
    try {
      const result = runStyleReview({
        shotsDir: dir,
        outFile: out,
        exec: (_command: string, args: string[], timeoutMs?: number) => {
          calls.push({ model: args[1], timeoutMs });
          return {
            status: 0,
            stdout: "board-desktop.png: SHOT-OK - fine\n",
            stderr: "",
            error: null,
          };
        },
        log: () => {},
        warn: () => {},
      });
      expect(calls).toEqual([{ model: "override-a", timeoutMs: 1234 }]);
      expect(result).toMatchObject({ available: true, model: "override-a" });
    } finally {
      if (previousModels === undefined) delete process.env.STYLE_REVIEW_MODELS;
      else process.env.STYLE_REVIEW_MODELS = previousModels;
      if (previousTimeout === undefined) delete process.env.STYLE_REVIEW_TIMEOUT_MS;
      else process.env.STYLE_REVIEW_TIMEOUT_MS = previousTimeout;
    }
  });

  it("passes the timeout to every dispatch and falls through when a model times out", () => {
    const dir = shotsDir("board-desktop.png");
    const out = join(dir, "style-verdicts.txt");
    const calls: Array<{ model: string; timeoutMs: number | undefined }> = [];
    const result = runStyleReview({
      shotsDir: dir,
      outFile: out,
      models: ["slow-model", "fast-model"],
      timeoutMs: 75,
      exec: (_command: string, args: string[], timeoutMs?: number) => {
        calls.push({ model: args[1], timeoutMs });
        if (args[1] === "slow-model") {
          const error = Object.assign(new Error("spawnSync llm ETIMEDOUT"), { code: "ETIMEDOUT" });
          return { status: 1, stdout: "", stderr: "", error };
        }
        return {
          status: 0,
          stdout: "board-desktop.png: SHOT-OK - fine\n",
          stderr: "",
          error: null,
        };
      },
      log: () => {},
      warn: () => {},
    });
    expect(calls).toEqual([
      { model: "slow-model", timeoutMs: 75 },
      { model: "fast-model", timeoutMs: 75 },
    ]);
    expect(result).toMatchObject({ available: true, model: "fast-model" });
    expect(result.failures.join(" ")).toContain("slow-model: timed out after 75ms");
    expect(readFileSync(out, "utf8")).toContain("model fast-model");
  });

  it("records unavailable and never throws when every vision dispatch fails", () => {
    const dir = shotsDir("board-desktop.png");
    const out = join(dir, "style-verdicts.txt");
    const result = runStyleReview({
      shotsDir: dir,
      outFile: out,
      models: ["model-a", "model-b"],
      exec: () => ({ status: 127, stdout: "", stderr: "llm not found", error: new Error("ENOENT") }),
      log: () => {},
      warn: () => {},
    });
    expect(result).toMatchObject({ available: false, model: null });
    expect(result.reason).toContain("every vision dispatch failed");
    expect(readFileSync(out, "utf8")).toContain("style-review: UNAVAILABLE");
  });

  it("records unavailable when every dispatch times out", () => {
    const dir = shotsDir("board-desktop.png");
    const out = join(dir, "style-verdicts.txt");
    const warned: string[] = [];
    const result = runStyleReview({
      shotsDir: dir,
      outFile: out,
      models: ["model-a", "model-b"],
      timeoutMs: 25,
      exec: () => {
        const error = Object.assign(new Error("spawnSync llm ETIMEDOUT"), { code: "ETIMEDOUT" });
        return { status: 1, stdout: "", stderr: "", error };
      },
      log: () => {},
      warn: (line: string) => warned.push(line),
    });
    expect(result).toMatchObject({ available: false, model: null });
    expect(result.failures).toEqual([
      "model-a: timed out after 25ms",
      "model-b: timed out after 25ms",
    ]);
    expect(result.reason).toContain("every vision dispatch failed");
    expect(readFileSync(out, "utf8")).toContain(
      "style-review: UNAVAILABLE - every vision dispatch failed: model-a: timed out after 25ms; model-b: timed out after 25ms",
    );
    expect(warned).toHaveLength(2);
  });

  it("records unavailable when there are no screenshots to review", () => {
    const dir = mkdtempSync(join(tmpdir(), "style-review-empty-"));
    created.push(dir);
    const out = join(dir, "style-verdicts.txt");
    const result = runStyleReview({
      shotsDir: join(dir, "missing"),
      outFile: out,
      models: ["model-a"],
      exec: () => {
        throw new Error("should not dispatch");
      },
      log: () => {},
      warn: () => {},
    });
    expect(result.available).toBe(false);
    expect(result.reason).toContain("does not exist");
    expect(readFileSync(out, "utf8")).toContain("UNAVAILABLE");
  });
});

describe("breaking-migration style gate", () => {
  it("passes only when every shot has a real SHOT-OK verdict", () => {
    expect(
      evaluateStyleGate({
        available: true,
        verdicts: [
          { shot: "a.png", verdict: "SHOT-OK", reason: "clean" },
          { shot: "b.png", verdict: "SHOT-OK", reason: "clean" },
        ],
      }),
    ).toMatchObject({ pass: true, exitCode: STYLE_GATE_EXIT_CODES.pass, gate: "style-review:pass" });
  });

  it("blocks with exit 2 when the review is unavailable", () => {
    const verdict = evaluateStyleGate({
      available: false,
      verdicts: [],
      reason: "every vision dispatch failed: model-a: timed out after 120000ms",
    });
    expect(verdict).toMatchObject({
      pass: false,
      exitCode: STYLE_GATE_EXIT_CODES.unavailable,
      gate: "style-review:unavailable",
    });
    expect(verdict.reason).toContain("every vision dispatch failed");
  });

  it("blocks with exit 1 on any SHOT-BROKEN finding even alongside SHOT-OK shots", () => {
    const verdict = evaluateStyleGate({
      available: true,
      verdicts: [
        { shot: "a.png", verdict: "SHOT-OK", reason: "clean" },
        { shot: "b.png", verdict: "SHOT-BROKEN", reason: "caption overlaps" },
      ],
    });
    expect(verdict).toMatchObject({
      pass: false,
      exitCode: STYLE_GATE_EXIT_CODES.shotBroken,
      gate: "style-review:shot-broken",
    });
    expect(verdict.broken.map((entry: { shot: string }) => entry.shot)).toEqual(["b.png"]);
  });

  it("blocks with exit 3 when a shot has no real verdict line", () => {
    const verdict = evaluateStyleGate({
      available: true,
      verdicts: [
        { shot: "a.png", verdict: "SHOT-OK", reason: "clean" },
        { shot: "b.png", verdict: "UNVERIFIED", reason: "missing verdict line" },
      ],
    });
    expect(verdict).toMatchObject({
      pass: false,
      exitCode: STYLE_GATE_EXIT_CODES.unverified,
      gate: "style-review:unverified",
    });
    expect(verdict.unverified.map((entry: { shot: string }) => entry.shot)).toEqual(["b.png"]);
  });

  it("keeps the default CLI non-blocking while --gate exits with the documented codes", () => {
    const dir = shotsDir("board-desktop.png");
    const out = join(dir, "style-verdicts.txt");
    const binDir = mkdtempSync(join(tmpdir(), "style-review-bin-"));
    created.push(binDir);
    const fakeLlm = join(binDir, "llm");
    writeFileSync(
      fakeLlm,
      "#!/usr/bin/env node\nprocess.stdout.write(process.env.FAKE_LLM_OUTPUT ?? \"\");\nprocess.exit(Number(process.env.FAKE_LLM_EXIT ?? \"0\"));\n",
    );
    chmodSync(fakeLlm, 0o755);
    const script = fileURLToPath(new URL("../scripts/uat/style-review.mjs", import.meta.url));
    const runCli = (args: string[], env: Record<string, string>) =>
      spawnSync(process.execPath, [script, ...args, "--shots", dir, "--out", out], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          STYLE_REVIEW_MODELS: "model-a",
          ...env,
        },
      });

    const broken = "board-desktop.png: SHOT-BROKEN - cramped caption\n";
    expect(runCli([], { FAKE_LLM_OUTPUT: broken }).status).toBe(0);
    expect(readFileSync(out, "utf8")).toContain("SHOT-BROKEN");
    expect(runCli(["--gate"], { FAKE_LLM_OUTPUT: "board-desktop.png: SHOT-OK - clean\n" }).status).toBe(0);
    expect(runCli(["--gate"], { FAKE_LLM_OUTPUT: broken }).status).toBe(STYLE_GATE_EXIT_CODES.shotBroken);
    expect(runCli(["--gate"], { FAKE_LLM_EXIT: "1" }).status).toBe(STYLE_GATE_EXIT_CODES.unavailable);
    expect(readFileSync(out, "utf8")).toContain("style-review: UNAVAILABLE");
    expect(runCli(["--gate"], { FAKE_LLM_OUTPUT: "no verdict lines here\n" }).status).toBe(
      STYLE_GATE_EXIT_CODES.unverified,
    );
  });
});
