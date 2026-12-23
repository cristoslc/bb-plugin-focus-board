/**
 * Deterministic host provisioning for the live smoke gate
 * (scripts/uat/live-smoke-host.mjs): a missing host is started automatically
 * and waited for, and an unavailable host is a clean red gate with no
 * operator instruction.
 */
import { describe, expect, it, vi } from "vitest";
import { ensureLiveHost, hostStartCommand } from "../scripts/uat/live-smoke-host.mjs";

const URL = "http://127.0.0.1:38886/plugins/focus-board/board";

function responses(...outcomes: Array<{ status?: number } | Error>) {
  let index = 0;
  return async () => {
    const outcome = outcomes[Math.min(index, outcomes.length - 1)];
    index += 1;
    if (outcome instanceof Error) throw outcome;
    return { status: outcome.status ?? 200, ok: (outcome.status ?? 200) < 400 };
  };
}

describe("hostStartCommand", () => {
  it("prefers an explicit BB_HOST_START_COMMAND and falls back to the macOS app", () => {
    expect(hostStartCommand({ env: { BB_HOST_START_COMMAND: "bb-server up" }, platform: "linux" })).toMatchObject({
      kind: "command",
      command: "bb-server up",
    });
    expect(
      hostStartCommand({ env: {}, platform: "darwin", exists: (path: string) => path === "/Applications/bb.app" }),
    ).toMatchObject({ kind: "open", command: "open", args: ["-a", "bb"] });
    expect(hostStartCommand({ env: {}, platform: "linux", exists: () => false })).toBeNull();
  });
});

describe("ensureLiveHost", () => {
  it("returns ok without starting anything when the route answers", async () => {
    const exec = vi.fn();
    const result = await ensureLiveHost({
      url: URL,
      fetchImpl: responses({ status: 200 }),
      exec,
      env: {},
      platform: "linux",
      exists: () => false,
    });
    expect(result).toMatchObject({ ok: true, started: false });
    expect(result.detail).toContain("HTTP 200");
    expect(exec).not.toHaveBeenCalled();
  });

  it("runs the automatic start command and waits until the route answers", async () => {
    const logs: string[] = [];
    const exec = vi.fn(() => ({ status: 0, stdout: "", stderr: "", error: null }));
    const fetchImpl = responses(new Error("no answer"), new Error("still starting"), { status: 200 });
    const result = await ensureLiveHost({
      url: URL,
      fetchImpl,
      exec,
      env: { BB_HOST_START_COMMAND: "start-bb" },
      platform: "linux",
      exists: () => false,
      log: (line: string) => logs.push(line),
      waitMs: 500,
      pollMs: 0,
      sleep: async () => {},
    });
    expect(result).toMatchObject({ ok: true, started: true });
    expect(exec).toHaveBeenCalledWith("sh", ["-lc", "start-bb"], expect.any(Object));
    expect(logs.join("\n")).toContain("starting it with");
    expect(logs.join("\n")).toContain("brought up");
  });

  it("is a clean red gate when no automatic start exists and no operator instruction is emitted", async () => {
    const result = await ensureLiveHost({
      url: URL,
      fetchImpl: responses(new Error("connect ECONNREFUSED")),
      exec: vi.fn(),
      env: {},
      platform: "linux",
      exists: () => false,
    });
    expect(result).toMatchObject({ ok: false, started: false, reason: "host-unavailable" });
    expect(result.detail).toContain("no answer from");
    expect(result.detail).toContain("BB_HOST_START_COMMAND");
    expect(result.detail).not.toMatch(/start bb and rerun|ask the operator|stop and report/i);
  });

  it("is a clean red gate when the automatic start command fails", async () => {
    const warns: string[] = [];
    const exec = vi.fn(() => ({ status: 3, stdout: "", stderr: "launch failed", error: null }));
    const result = await ensureLiveHost({
      url: URL,
      fetchImpl: responses(new Error("no answer")),
      exec,
      env: { BB_HOST_START_COMMAND: "start-bb" },
      platform: "linux",
      exists: () => false,
      warn: (line: string) => warns.push(line),
    });
    expect(result).toMatchObject({ ok: false, started: false, reason: "host-start-failed" });
    expect(result.detail).toContain("exited 3");
    expect(result.detail).toContain("launch failed");
    expect(warns.join("\n")).toContain("automatic start");
  });

  it("does not start a second host when the route answered with an error status", async () => {
    const exec = vi.fn();
    const result = await ensureLiveHost({
      url: URL,
      fetchImpl: responses({ status: 404 }),
      exec,
      env: {},
      platform: "linux",
      exists: () => false,
    });
    expect(result).toMatchObject({ ok: false, started: false, reason: "host-answered-unhealthy" });
    expect(result.detail).toContain("HTTP 404");
    expect(exec).not.toHaveBeenCalled();
  });

  it("is a clean red gate when the host never comes up inside the wait budget", async () => {
    const exec = vi.fn(() => ({ status: 0, stdout: "", stderr: "", error: null }));
    const result = await ensureLiveHost({
      url: URL,
      fetchImpl: responses(new Error("no answer"), new Error("still down")),
      exec,
      env: { BB_HOST_START_COMMAND: "start-bb" },
      platform: "linux",
      exists: () => false,
      waitMs: 0,
      pollMs: 0,
      sleep: async () => {},
    });
    expect(result).toMatchObject({ ok: false, started: true, reason: "host-unavailable" });
    expect(result.detail).toContain("red gate");
  });
});
