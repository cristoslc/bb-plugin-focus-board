// The board's Model-view wiring: one ModelLookup per mounted app, fed only
// while the Model view is active, exposed as a thread-id → state map the
// grouping context reads.
//
// The lookup lives in a ref so a re-render (or a live thread tick) never
// drops the cache; a fetch settles into a forced re-render, not into state,
// so an in-flight call cannot fight React's render loop. `enabled` is the
// laziness gate: another view requests nothing, and its already-cached
// answers just sit in the lookup until the operator comes back.
import { useEffect, useMemo, useReducer, useRef } from "react";
import type { ThreadModelState } from "../components/grouping";
import { ModelLookup, type ModelFetch } from "../lib/model-lookup";

export interface UseThreadModelsOptions {
  /** True only while the Model view is the active grouping. */
  enabled: boolean;
  /** The threads currently on the board; each is requested once per provider. */
  threads: readonly { id: string; providerId: string }[];
  /** The host read: `threads.defaultExecutionOptions(...)` → model or null. */
  fetchModel: ModelFetch;
  /** Host calls in flight at once; the lookup's default (4) when omitted. */
  concurrency?: number;
}

export function useThreadModels({
  enabled,
  threads,
  fetchModel,
  concurrency,
}: UseThreadModelsOptions): ReadonlyMap<string, ThreadModelState> {
  const [version, rerender] = useReducer((tick: number) => tick + 1, 0);
  // The current callbacks ride refs so the lookup's identity (and its cache)
  // survives both a changed fetcher and the dispatch function's stability.
  const fetchRef = useRef(fetchModel);
  fetchRef.current = fetchModel;
  const onChangeRef = useRef<() => void>(rerender);
  onChangeRef.current = rerender;
  const lookupRef = useRef<ModelLookup | null>(null);
  if (lookupRef.current === null) {
    lookupRef.current = new ModelLookup({
      fetch: (threadId) => fetchRef.current(threadId),
      concurrency,
      onChange: () => onChangeRef.current(),
    });
  }
  const lookup = lookupRef.current;

  useEffect(() => {
    if (!enabled) return;
    for (const thread of threads) lookup.request(thread.id, thread.providerId);
  }, [enabled, lookup, threads]);

  return useMemo(() => {
    const models = new Map<string, ThreadModelState>();
    if (!enabled) return models;
    for (const thread of threads) {
      models.set(thread.id, lookup.stateFor(thread.id, thread.providerId));
    }
    return models;
    // `version` is the dependency that re-reads the cache after a fetch
    // settles; the cache itself is mutable, so its identity never changes.
  }, [enabled, lookup, threads, version]);
}
