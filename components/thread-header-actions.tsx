// The Focus Board actions in bb's own thread-page header, registered through
// the host's declarative `experimental_threadAction` slot with
// `placement: "header"` (the retired `experimental_threadHeaderAction`
// component slot's replacement).
//
// Three registrations share one split button in registration order:
// - "thread-done" is the main button and its label flips between Mark Done and
//   Mark Not Done from the thread's plugin metadata;
// - "thread-snooze" and "thread-new-child" are the rows behind its menu.
//
// The dialogs the rows open cannot mount inside a declarative action's `run`,
// so SnoozeDialog and NewThreadModal live in an `experimental_appOverlay`
// component (FocusBoardThreadHeaderOverlay) driven by the dialog store below,
// the way bb's own Git plugin mounts its commit dialog beside a header action.
//
// State truth is the same RPC the board writes through, and the same realtime
// channels fan changes back out: a done or snooze flipped here lands on the
// board's own rows through `done-changed`/`snooze-changed`, and one flipped
// there reaches this control the same way. The hook reads only the threads
// whose headers are on screen, never the board's lists.
import {
  useCallback,
  useEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import {
  useBbNavigate,
  useRealtime,
  useRpc,
  useSdk,
  experimental_usePluginId,
} from "@get-bb/plugin-sdk/app";
import type {
  JsonValue,
  PluginRpcClient,
  PluginThreadActionDataInput,
  PluginThreadActionRegistration,
} from "@get-bb/plugin-sdk/app";
import { SnoozeDialog } from "@/components/snooze-dialog";
import { NewThreadModal, type SpawnedThread } from "@/components/new-thread-modal";
import { DONE_METADATA_KEY, parseDoneRecord } from "@/lib/done-metadata";
import {
  SNOOZE_METADATA_KEY,
  parseSnoozeRecord,
  snoozeWakeAtMs,
} from "@/lib/snooze";
import { spawnInheritedGroupId } from "@/lib/group-inheritance";
import {
  rememberedProjectStorageKey,
  rememberedProjectStoredValue,
} from "@/lib/new-thread-seed";
import type { rpcContract } from "../server";

/** One thread's live view for the header actions: the board-owned metadata
 *  plus the title the dialogs name it by. */
export interface HeaderThreadState {
  done: boolean;
  /** Epoch-ms wake time while snoozed, null otherwise. */
  snoozeWakeAt: number | null;
  title: string | null;
}

const EMPTY_THREAD_STATE: HeaderThreadState = {
  done: false,
  snoozeWakeAt: null,
  title: null,
};

/** The data the three header-action registrations read from `useData`. */
export interface HeaderActionData {
  states: Readonly<Record<string, HeaderThreadState>>;
  rpc: PluginRpcClient<typeof rpcContract>;
  pluginId: string;
  refresh(threadId: string): void;
}

/** The sdk surface this control reads, structural so tests stub it whole. */
interface ThreadReaderSdk {
  threads: {
    /** The plugin-bound area: reads THIS plugin's metadata namespace only. */
    getPluginMetadata(args: { threadId: string }): Promise<JsonValue>;
    get(args: { threadId: string }): Promise<unknown>;
  };
}

async function readThreadBoardState(
  sdk: ThreadReaderSdk,
  threadId: string,
): Promise<HeaderThreadState> {
  const [rawMetadata, thread] = await Promise.all([
    sdk.threads.getPluginMetadata({ threadId }),
    sdk.threads.get({ threadId }),
  ]);
  if (rawMetadata === null || typeof rawMetadata !== "object" || Array.isArray(rawMetadata)) {
    throw new Error(`thread metadata: expected an object, got ${typeof rawMetadata}`);
  }
  const metadata = rawMetadata as Record<string, JsonValue | undefined>;
  const snooze = parseSnoozeRecord(metadata[SNOOZE_METADATA_KEY]);
  const threadRecord = thread as Record<string, unknown>;
  return {
    done: parseDoneRecord(metadata[DONE_METADATA_KEY]) !== null,
    snoozeWakeAt: snooze === null ? null : snoozeWakeAtMs(snooze),
    title:
      typeof threadRecord["displayTitle"] === "string" ? threadRecord["displayTitle"] : null,
  };
}

// The shared per-thread state store the three registration hooks read and the
// overlay's optimistic writes update. The host runs each registration's
// `useData` once for the whole app, so one store keeps the split button's rows
// agreeing on the same snapshot.
const threadStates = new Map<string, HeaderThreadState>();
let stateSnapshot: Readonly<Record<string, HeaderThreadState>> = {};
const stateListeners = new Set<() => void>();
const fetchEpochs = new Map<string, number>();
const inFlightRefreshes = new Map<string, Promise<void>>();

function publishStates(): void {
  const next: Record<string, HeaderThreadState> = {};
  for (const [threadId, state] of threadStates) next[threadId] = state;
  stateSnapshot = next;
  for (const listener of stateListeners) listener();
}

function subscribeStates(listener: () => void): () => void {
  stateListeners.add(listener);
  return () => stateListeners.delete(listener);
}

function getStateSnapshot(): Readonly<Record<string, HeaderThreadState>> {
  return stateSnapshot;
}

/** Merge one local change into a thread's store row and repaint every row. */
function setLocalThreadState(threadId: string, patch: Partial<HeaderThreadState>): void {
  const current = threadStates.get(threadId) ?? EMPTY_THREAD_STATE;
  threadStates.set(threadId, { ...current, ...patch });
  publishStates();
}

/** Read a thread's board metadata and title once; an in-flight read for the
 *  same thread is shared, and a newer read supersedes an older answer, so a
 *  fast flip sequence converges on the newest truth. A failed read keeps the
 *  last painted state so the next realtime signal can retry. */
export function refreshThreadHeaderState(
  threadId: string,
  sdk: ThreadReaderSdk,
  options: { force?: boolean } = {},
): Promise<void> {
  const pending = inFlightRefreshes.get(threadId);
  if (pending !== undefined && options.force !== true) return pending;
  const epoch = (fetchEpochs.get(threadId) ?? 0) + 1;
  fetchEpochs.set(threadId, epoch);
  const task = readThreadBoardState(sdk, threadId)
    .then((next) => {
      if (fetchEpochs.get(threadId) === epoch) {
        threadStates.set(threadId, next);
        publishStates();
      }
    })
    .catch(() => {
      // Keep the last painted state; the next realtime signal retries. The
      // write paths settle their own failures through the same refresh.
    })
    .finally(() => {
      if (inFlightRefreshes.get(threadId) === task) {
        inFlightRefreshes.delete(threadId);
      }
    });
  inFlightRefreshes.set(threadId, task);
  return task;
}

/** Keep the Done action's optimistic flip in the store until the host echoes
 *  the write back through the realtime channel. */
function optimisticSetDone(threadId: string, done: boolean): void {
  setLocalThreadState(threadId, { done, snoozeWakeAt: null });
}

function optimisticSetSnooze(threadId: string, wakeAtMs: number | null): void {
  setLocalThreadState(threadId, { snoozeWakeAt: wakeAtMs });
}

/** The host runs each registration's `useData` hook once for the whole app:
 *  read the on-screen header threads' board metadata and titles, subscribe to
 *  both realtime channels, and hand the item function the rpc client it needs
 *  to write. */
export function useHeaderActionData(input: PluginThreadActionDataInput): HeaderActionData {
  const { threadIds } = input;
  const sdk = useSdk() as unknown as ThreadReaderSdk;
  const rpc = useRpc<typeof rpcContract>();
  const pluginId = experimental_usePluginId();
  const states = useSyncExternalStore(subscribeStates, getStateSnapshot);
  const idsRef = useRef<readonly string[]>(threadIds);
  idsRef.current = threadIds;
  const idsKey = threadIds.join("\u0000");

  useEffect(() => {
    for (const threadId of idsRef.current) {
      void refreshThreadHeaderState(threadId, sdk);
    }
  }, [idsKey, sdk]);

  const onRealtime = useCallback(
    (payload: unknown) => {
      const threadId =
        payload !== null && typeof payload === "object"
          ? (payload as { threadId?: unknown }).threadId
          : undefined;
      if (typeof threadId !== "string") return;
      if (!idsRef.current.includes(threadId)) return;
      void refreshThreadHeaderState(threadId, sdk, { force: true });
    },
    [sdk],
  );
  useRealtime("done-changed", onRealtime);
  useRealtime("snooze-changed", onRealtime);

  const refresh = useCallback(
    (threadId: string) => {
      void refreshThreadHeaderState(threadId, sdk, { force: true });
    },
    [sdk],
  );
  return { states, rpc, pluginId, refresh };
}

// The dialog the overlay renders: one open at a time (a fresh snooze or edit,
// or a new child thread), opened by an action's `run` and closed by the dialog.
type HeaderDialog =
  | {
      kind: "snooze";
      threadId: string;
      threadTitle: string;
      currentWakeAt: number | null;
    }
  | { kind: "new-child"; threadId: string; threadTitle: string | null }
  | null;

let activeDialog: HeaderDialog = null;
const dialogListeners = new Set<() => void>();

function setActiveDialog(next: HeaderDialog): void {
  activeDialog = next;
  for (const listener of dialogListeners) listener();
}

function subscribeDialog(listener: () => void): () => void {
  dialogListeners.add(listener);
  return () => dialogListeners.delete(listener);
}

function getDialogSnapshot(): HeaderDialog {
  return activeDialog;
}

export function openSnoozeDialog(dialog: {
  threadId: string;
  threadTitle: string;
  currentWakeAt: number | null;
}): void {
  setActiveDialog({ kind: "snooze", ...dialog });
}

export function openNewChildDialog(dialog: {
  threadId: string;
  threadTitle: string | null;
}): void {
  setActiveDialog({ kind: "new-child", ...dialog });
}

export function closeHeaderDialog(): void {
  setActiveDialog(null);
}

/** Reset the module stores between tests. */
export function resetThreadHeaderActionsForTests(): void {
  threadStates.clear();
  fetchEpochs.clear();
  inFlightRefreshes.clear();
  publishStates();
  setActiveDialog(null);
}

/** The three header actions, in split-button order: Done is the main button,
 *  Snooze and New child thread are the rows behind its menu. `group` sorts
 *  them together among any other header actions; `order` keeps Done first. */
export const focusBoardThreadActionRegistrations: readonly PluginThreadActionRegistration<HeaderActionData>[] =
  [
    {
      id: "thread-done",
      title: "Focus Board: Mark Done",
      icon: "Check",
      group: "focus-board",
      order: 0,
      placement: "header",
      useData: useHeaderActionData,
      item: ({ thread, data }) => {
        const state = data.states[thread.id] ?? EMPTY_THREAD_STATE;
        return {
          label: state.done ? "Mark Not Done" : "Mark Done",
          icon: state.done ? "CircleCheck" : "Check",
          // Done: the pane header's own semantics — optimistic flip, the same
          // `done_set` RPC, and any done toggle lifts a snooze first (the
          // pane's "a state change lifts any snooze first" rule).
          //
          // Nothing continues here, and that is deliberate: bb's own thread
          // page has no close lever a plugin may reach. Mark Not Done is the
          // undo; a done mark writes the mark and leaves the page where it is.
          run: () => {
            const done = !state.done;
            optimisticSetDone(thread.id, done);
            if (state.snoozeWakeAt !== null) {
              void data.rpc
                .call("snooze_clear", { threadId: thread.id })
                .catch(() => {
                  data.refresh(thread.id);
                });
            }
            const write = data.rpc.call("done_set", { threadId: thread.id, done });
            write.catch(() => {
              data.refresh(thread.id);
            });
            return write.then(() => undefined);
          },
        };
      },
    },
    {
      id: "thread-snooze",
      title: "Focus Board: Snooze",
      icon: "Clock",
      group: "focus-board",
      order: 1,
      placement: "header",
      useData: useHeaderActionData,
      item: ({ thread, data }) => {
        const state = data.states[thread.id] ?? EMPTY_THREAD_STATE;
        return {
          label: state.snoozeWakeAt === null ? "Snooze…" : "Edit snooze…",
          icon: state.snoozeWakeAt === null ? "Clock" : "ClockArrowUp",
          run: () => {
            openSnoozeDialog({
              threadId: thread.id,
              threadTitle: state.title ?? thread.id,
              currentWakeAt: state.snoozeWakeAt,
            });
          },
        };
      },
    },
    {
      id: "thread-new-child",
      title: "Focus Board: New child thread",
      icon: "Fork",
      group: "focus-board",
      order: 2,
      placement: "header",
      useData: useHeaderActionData,
      item: ({ thread, data }) => {
        const state = data.states[thread.id] ?? EMPTY_THREAD_STATE;
        return {
          label: "New child thread…",
          icon: "Fork",
          run: () => {
            openNewChildDialog({
              threadId: thread.id,
              threadTitle: state.title,
            });
          },
        };
      },
    },
  ];

/** The app-wide overlay the host mounts through `experimental_appOverlay`:
 *  the Snooze picker and the New child modal the header actions open. */
export function FocusBoardThreadHeaderOverlay() {
  const dialog = useSyncExternalStore(subscribeDialog, getDialogSnapshot);
  const sdk = useSdk() as unknown as ThreadReaderSdk;
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const pluginId = experimental_usePluginId();

  const snoozeUntil = useCallback(
    (threadId: string, wakeAt: Date) => {
      optimisticSetSnooze(threadId, wakeAt.getTime());
      void rpc
        .call("snooze_set", { threadId, wakeAt: wakeAt.toISOString() })
        .catch(() => {
          void refreshThreadHeaderState(threadId, sdk, { force: true });
        });
    },
    [rpc, sdk],
  );
  const clearSnooze = useCallback(
    (threadId: string) => {
      optimisticSetSnooze(threadId, null);
      void rpc.call("snooze_clear", { threadId }).catch(() => {
        void refreshThreadHeaderState(threadId, sdk, { force: true });
      });
    },
    [rpc, sdk],
  );

  // New child: the board's modal with the parent preset, plus the two
  // bookkeeping writes the board's own spawn path makes — the group the
  // parent's membership inherits (lib/group-inheritance) and the remembered
  // project seed — then the pane this control lives in shows the child.
  const handleSpawned = useCallback(
    (parentThreadId: string, thread: SpawnedThread) => {
      window.localStorage.setItem(
        rememberedProjectStorageKey(pluginId),
        rememberedProjectStoredValue(thread.projectId),
      );
      rpc
        .call("groups_list")
        .then((result) => {
          const groupId = spawnInheritedGroupId({
            presetGroupId: null,
            parentThreadId,
            parentGroupId: result.memberships[parentThreadId],
          });
          if (groupId !== undefined) {
            rpc.call("group_set", { threadId: thread.id, groupId }).catch(() => {});
          }
        })
        .catch(() => {
          // Group inheritance is optional state; a failed lookup never
          // blocks the spawn itself.
        });
      setActiveDialog(null);
      navigate.toThread(thread.id);
    },
    [pluginId, rpc, navigate],
  );

  if (dialog === null) return null;
  if (dialog.kind === "snooze") {
    return (
      <SnoozeDialog
        threadTitle={dialog.threadTitle}
        currentWakeAt={dialog.currentWakeAt}
        onConfirm={(wakeAt) => {
          snoozeUntil(dialog.threadId, wakeAt);
          setActiveDialog(null);
        }}
        onRemove={
          dialog.currentWakeAt === null
            ? undefined
            : () => {
                clearSnooze(dialog.threadId);
                setActiveDialog(null);
              }
        }
        onCancel={() => {
          setActiveDialog(null);
        }}
      />
    );
  }
  return (
    <NewThreadModal
      open
      onOpenChange={(open) => {
        if (!open) setActiveDialog(null);
      }}
      parentThreadId={dialog.threadId}
      parentThreadTitle={dialog.threadTitle ?? undefined}
      focusRequest={1}
      onSpawned={(thread) => {
        handleSpawned(dialog.threadId, thread);
      }}
    />
  );
}
