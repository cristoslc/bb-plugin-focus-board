/**
 * The non-blocking visual-style review (scripts/uat/style-review.mjs): style
 * judgment is reported, never a gate and never an operator escalation. A
 * missing or failing vision dispatch records itself as unavailable.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseStyleVerdicts, runStyleReview } from "../scripts/uat/style-review.mjs";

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
