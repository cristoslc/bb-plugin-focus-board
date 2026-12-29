// Lazy per-thread model resolution for the board's Model view.
//
// bb's sidebar row carries providerId but no model; the SDK resolves a
// thread's model through `threads.defaultExecutionOptions({ threadId })`,
// the same chain the group-spawn seed and the server's autotitle probe use
// (bb 0.48.x carries the provider-scoped `model` and no providerId there, so
// the provider half always comes from the row). One call per thread is cheap
// but not free, so this cache makes the Model view a one-time cost per thread
// and only while that view is actually active:
//
// - bounded concurrency, so opening the view on a large board never fires a
//   burst of host calls;
// - a cache hit is a plain Map read, so re-renders, live churn, and an
//   `updatedAt` tick never refetch;
// - a provider change invalidates that thread's entry at once (the pair is
//   the lane key, so the old answer is not even partially usable) and a
//   late result for the old provider is dropped by its token;
// - a rejected or null lookup settles as "unknown", never an exception in
//   render, and the board keeps the thread under the Unknown model lane.
//
// Pure client module: no React, no host, so tests drive it directly. The
// React wrapper is hooks/use-thread-models.ts.
import type { ThreadModelState } from "../components/grouping";

/** The host call this cache wraps: one thread's resolved model, or null. */
export type ModelFetch = (threadId: string) => Promise<string | null>;

export interface ModelLookupOptions {
  fetch: ModelFetch;
  /** Host calls allowed in flight at once (default 4, minimum 1). */
  concurrency?: number;
  /** Called once per settled fetch whose result was still current. */
  onChange?: (threadId: string) => void;
}

const DEFAULT_CONCURRENCY = 4;

const PENDING: ThreadModelState = { status: "pending" };
const UNKNOWN: ThreadModelState = { status: "unknown" };

interface Entry {
  providerId: string;
  /** Identity of the request that owns this entry; a late answer for an
   *  older token (a provider change, a re-request) is dropped. */
  token: number;
  state: ThreadModelState;
  queued: boolean;
  inFlight: boolean;
}

interface QueueItem {
  threadId: string;
  providerId: string;
  token: number;
}

export class ModelLookup {
  private readonly fetchModel: ModelFetch;
  private readonly concurrency: number;
  private readonly onChange: ((threadId: string) => void) | undefined;
  private readonly entries = new Map<string, Entry>();
  private readonly queue: QueueItem[] = [];
  private inFlight = 0;
  private nextToken = 0;

  constructor(options: ModelLookupOptions) {
    const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    if (!Number.isInteger(concurrency) || concurrency < 1) {
      throw new Error(
        `ModelLookup: concurrency must be a positive integer, got ${String(concurrency)}`,
      );
    }
    this.fetchModel = options.fetch;
    this.concurrency = concurrency;
    this.onChange = options.onChange;
  }

  /**
   * The cached state, without scheduling anything. A provider change reads
   * as pending until `request` starts the new lookup.
   */
  stateFor(threadId: string, providerId: string): ThreadModelState {
    const entry = this.entries.get(threadId);
    if (entry === undefined || entry.providerId !== providerId) return PENDING;
    return entry.state;
  }

  /**
   * Ask for a thread's model. Idempotent: a resolved or unknown entry for
   * the same provider is a cache hit, and a pending one already queued or in
   * flight is left alone. A provider change starts a fresh lookup.
   */
  request(threadId: string, providerId: string): void {
    const entry = this.entries.get(threadId);
    if (entry !== undefined && entry.providerId === providerId) {
      if (entry.state.status !== "pending" || entry.queued || entry.inFlight) return;
      // A pending entry with no work behind it (a fetch that never settled
      // and was abandoned by its owner): retry under a fresh token.
      entry.token = ++this.nextToken;
      entry.queued = true;
      this.queue.push({ threadId, providerId, token: entry.token });
      this.pump();
      return;
    }
    const next: Entry = {
      providerId,
      token: ++this.nextToken,
      state: PENDING,
      queued: true,
      inFlight: false,
    };
    this.entries.set(threadId, next);
    this.queue.push({ threadId, providerId, token: next.token });
    this.pump();
  }

  private pump(): void {
    while (this.inFlight < this.concurrency && this.queue.length > 0) {
      const item = this.queue.shift();
      if (item === undefined) return;
      const entry = this.entries.get(item.threadId);
      if (
        entry === undefined ||
        entry.token !== item.token ||
        entry.providerId !== item.providerId
      ) {
        continue; // superseded by a provider change or a fresh request
      }
      entry.queued = false;
      entry.inFlight = true;
      this.inFlight += 1;
      // One extra microtask before the host call turns a synchronous throw
      // into the same rejected arm as a real host failure, so a broken
      // dependency can never throw through the queue.
      void Promise.resolve()
        .then(() => this.fetchModel(item.threadId))
        .then(
          (model) =>
            this.settle(
              item,
              typeof model === "string" && model.trim() !== ""
                ? { status: "resolved", model }
                : UNKNOWN,
            ),
          () => this.settle(item, UNKNOWN),
        );
    }
  }

  private settle(item: QueueItem, state: ThreadModelState): void {
    this.inFlight -= 1;
    const entry = this.entries.get(item.threadId);
    if (
      entry !== undefined &&
      entry.token === item.token &&
      entry.providerId === item.providerId
    ) {
      entry.state = state;
      entry.inFlight = false;
      this.onChange?.(item.threadId);
    }
    this.pump();
  }
}
