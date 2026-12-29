// @vitest-environment jsdom
// The Model view's React seam: the lookup is created once per mounted app,
// fed only while the view is active, and re-renders when a lookup settles.
// The pure cache/scheduler has its own suite (tests/model-lookup.test.ts);
// this one pins the wiring the board depends on.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useThreadModels } from "../hooks/use-thread-models";

async function flush(): Promise<void> {
  await act(async () => {
    for (let tick = 0; tick < 16; tick += 1) await Promise.resolve();
  });
}

interface Row {
  id: string;
  providerId: string;
}

const threads = (...rows: Row[]): Row[] => rows;

afterEach(cleanup);

describe("useThreadModels", () => {
  it("issues no host call while another view is active", async () => {
    const fetchModel = vi.fn(async () => "model-a");
    const { result } = renderHook(() =>
      useThreadModels({ enabled: false, threads: threads({ id: "a", providerId: "pi" }), fetchModel }),
    );
    await flush();
    expect(fetchModel).not.toHaveBeenCalled();
    expect(result.current.size).toBe(0);
  });

  it("resolves the board's threads once the view is active", async () => {
    const fetchModel = vi.fn(async () => "model-a");
    const { result } = renderHook(() =>
      useThreadModels({
        enabled: true,
        threads: threads({ id: "a", providerId: "pi" }, { id: "b", providerId: "pi" }),
        fetchModel,
      }),
    );
    await flush();
    expect(fetchModel.mock.calls.map(([id]) => id).sort()).toEqual(["a", "b"]);
    expect(result.current.get("a")).toEqual({ status: "resolved", model: "model-a" });
  });

  it("keeps a cache hit across re-renders, an updatedAt tick included", async () => {
    const fetchModel = vi.fn(async () => "model-a");
    const rows = threads({ id: "a", providerId: "pi" });
    const { result, rerender } = renderHook(
      ({ enabled, threads: current }) => useThreadModels({ enabled, threads: current, fetchModel }),
      { initialProps: { enabled: true, threads: rows } },
    );
    await flush();
    expect(fetchModel).toHaveBeenCalledTimes(1);
    // A new array identity and a fresh updatedAt tick are not a new request.
    rerender({ enabled: true, threads: threads({ id: "a", providerId: "pi" }) });
    await flush();
    expect(fetchModel).toHaveBeenCalledTimes(1);
    expect(result.current.get("a")).toEqual({ status: "resolved", model: "model-a" });
  });

  it("starts a fresh lookup when the provider changes", async () => {
    let model = "model-a";
    const fetchModel = vi.fn(async () => model);
    const { result, rerender } = renderHook(
      ({ threads: current }) => useThreadModels({ enabled: true, threads: current, fetchModel }),
      { initialProps: { threads: threads({ id: "a", providerId: "pi" }) } },
    );
    await flush();
    model = "model-b";
    rerender({ threads: threads({ id: "a", providerId: "claude-code" }) });
    await flush();
    expect(fetchModel).toHaveBeenCalledTimes(2);
    expect(result.current.get("a")).toEqual({ status: "resolved", model: "model-b" });
  });

  it("settles a failed lookup as unknown instead of throwing into render", async () => {
    const fetchModel = vi.fn(async () => {
      throw new Error("host unavailable");
    });
    const { result } = renderHook(() =>
      useThreadModels({ enabled: true, threads: threads({ id: "a", providerId: "pi" }), fetchModel }),
    );
    await flush();
    expect(result.current.get("a")).toEqual({ status: "unknown" });
  });

  it("stops requesting when the view changes away, and keeps the cached answer", async () => {
    const fetchModel = vi.fn(async (id: string) => `model-${id}`);
    const { result, rerender } = renderHook(
      ({ enabled }) =>
        useThreadModels({
          enabled,
          threads: threads({ id: "a", providerId: "pi" }),
          fetchModel,
        }),
      { initialProps: { enabled: true } },
    );
    await flush();
    rerender({ enabled: false });
    await flush();
    rerender({ enabled: true });
    await flush();
    expect(fetchModel).toHaveBeenCalledTimes(1);
    expect(result.current.get("a")).toEqual({ status: "resolved", model: "model-a" });
  });
});
