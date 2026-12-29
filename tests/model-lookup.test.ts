import { describe, expect, it } from "vitest";
import { ModelLookup } from "../lib/model-lookup";

/** Let the lookup's promise chain (an extra microtask before each host call
 *  plus the settle handler) run to completion. No timers are used. */
async function flush(): Promise<void> {
  for (let tick = 0; tick < 16; tick += 1) await Promise.resolve();
}

interface Deferred {
  promise: Promise<string | null>;
  resolve: (value: string | null) => void;
  reject: (error: unknown) => void;
}

function deferred(): Deferred {
  let resolve!: (value: string | null) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<string | null>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function fetcher() {
  const calls: string[] = [];
  const pending = new Map<string, Deferred>();
  const fetch = (threadId: string): Promise<string | null> => {
    calls.push(threadId);
    const entry = deferred();
    pending.set(threadId, entry);
    return entry.promise;
  };
  return { fetch, calls, pending };
}

describe("ModelLookup", () => {
  it("bounds host calls at the configured concurrency", async () => {
    const host = fetcher();
    const lookup = new ModelLookup({ fetch: host.fetch, concurrency: 2 });
    for (const id of ["a", "b", "c", "d", "e"]) lookup.request(id, "pi");
    await flush();
    expect(host.calls).toEqual(["a", "b"]);
    host.pending.get("a")?.resolve("model-a");
    await flush();
    expect(host.calls).toEqual(["a", "b", "c"]);
  });

  it("serves a cache hit on a repeated request without another host call", async () => {
    const host = fetcher();
    const lookup = new ModelLookup({ fetch: host.fetch, concurrency: 4 });
    lookup.request("a", "pi");
    await flush();
    host.pending.get("a")?.resolve("model-a");
    await flush();
    expect(lookup.stateFor("a", "pi")).toEqual({ status: "resolved", model: "model-a" });
    lookup.request("a", "pi");
    await flush();
    expect(host.calls).toEqual(["a"]);
  });

  it("settles a null answer as unknown, and never throws", async () => {
    const host = fetcher();
    const lookup = new ModelLookup({ fetch: host.fetch });
    lookup.request("a", "pi");
    await flush();
    host.pending.get("a")?.resolve(null);
    await flush();
    expect(lookup.stateFor("a", "pi")).toEqual({ status: "unknown" });
  });

  it("settles a rejected fetch as unknown", async () => {
    const host = fetcher();
    const lookup = new ModelLookup({ fetch: host.fetch });
    lookup.request("a", "pi");
    await flush();
    host.pending.get("a")?.reject(new Error("host down"));
    await flush();
    expect(lookup.stateFor("a", "pi")).toEqual({ status: "unknown" });
  });

  it("settles a blank model id as unknown rather than an empty lane label", async () => {
    const host = fetcher();
    const lookup = new ModelLookup({ fetch: host.fetch });
    lookup.request("a", "pi");
    await flush();
    host.pending.get("a")?.resolve("   ");
    await flush();
    expect(lookup.stateFor("a", "pi")).toEqual({ status: "unknown" });
  });

  it("invalidates the cache when the thread's provider changes", async () => {
    const host = fetcher();
    const lookup = new ModelLookup({ fetch: host.fetch, concurrency: 2 });
    lookup.request("a", "pi");
    await flush();
    host.pending.get("a")?.resolve("model-a");
    await flush();
    lookup.request("a", "claude-code");
    expect(lookup.stateFor("a", "claude-code")).toEqual({ status: "pending" });
    await flush();
    expect(host.calls).toEqual(["a", "a"]);
    host.pending.get("a")?.resolve("model-b");
    await flush();
    expect(lookup.stateFor("a", "claude-code")).toEqual({ status: "resolved", model: "model-b" });
    // The old provider's answer is not reachable under the new key.
    expect(lookup.stateFor("a", "pi")).toEqual({ status: "pending" });
  });

  it("drops a late answer for a provider the thread has left", async () => {
    const host = fetcher();
    const lookup = new ModelLookup({ fetch: host.fetch });
    lookup.request("a", "pi");
    await flush();
    const first = host.pending.get("a");
    lookup.request("a", "claude-code");
    await flush();
    const second = host.pending.get("a");
    first?.resolve("stale-model");
    await flush();
    expect(lookup.stateFor("a", "claude-code")).toEqual({ status: "pending" });
    second?.resolve("fresh-model");
    await flush();
    expect(lookup.stateFor("a", "claude-code")).toEqual({
      status: "resolved",
      model: "fresh-model",
    });
  });

  it("reports each settled fetch once through onChange", async () => {
    const host = fetcher();
    const settled: string[] = [];
    const lookup = new ModelLookup({
      fetch: host.fetch,
      onChange: (threadId) => settled.push(threadId),
    });
    lookup.request("a", "pi");
    lookup.request("b", "pi");
    await flush();
    host.pending.get("a")?.resolve("model-a");
    host.pending.get("b")?.resolve(null);
    await flush();
    expect(settled.sort()).toEqual(["a", "b"]);
  });

  it("reads as pending without scheduling anything until request", () => {
    const host = fetcher();
    const lookup = new ModelLookup({ fetch: host.fetch });
    expect(lookup.stateFor("a", "pi")).toEqual({ status: "pending" });
    expect(host.calls).toEqual([]);
  });
});
