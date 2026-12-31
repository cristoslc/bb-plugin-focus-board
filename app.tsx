import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  definePluginApp,
  experimental_usePluginId,
  experimental_useProviders,
  experimental_useSidebarThreads,
  useBbNavigate,
  useRealtime,
  useRpc,
  useSdk,
  useSettings,
  useSidebarSplitLayout,
} from "@get-bb/plugin-sdk/app";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { findTicketRefs, forgejoItemBase, resolveRepoSlug } from "./lib/tickets";
import { MOUNT_SETTLE_CEILING_MS, scheduleIdleCallback } from "./lib/idle-callback";
import { readAllPages } from "./lib/host-paging";
import {
  applyBoardScroll,
  hasRestoredPosition,
  readBoardScroll,
  recallBoard,
  rememberBoardData,
  rememberBoardScroll,
} from "./lib/board-snapshot";
import {
  cardTicketRefs,
  linkedRefKeys,
  parseLinkedIssues,
  type ThreadLink,
} from "./lib/link-metadata";
import type { JsonValue } from "@get-bb/plugin-sdk";
import { installHostLinkGlue } from "./components/host-link-glue";
import { FocusBoardAppIcon } from "./components/ui/icon";
import type { rpcContract } from "./server";
import { Board } from "./components/board";
import { BoardToolbar } from "./components/board-toolbar";
import { useBoardPanRouter } from "./components/board-pan";
import { ThreadPane } from "./components/thread-pane";
import {
  FocusBoardThreadHeaderOverlay,
  focusBoardThreadActionRegistrations,
} from "./components/thread-header-actions";
import { useSidebarThreadActions } from "./hooks/use-sidebar-thread-actions";
import type { ThreadPaneThread } from "./components/thread-pane";
import { useSearchFocusOnSlash } from "./hooks/use-search-focus";
import { useNewThreadComposerShortcut } from "./hooks/use-new-thread-shortcut";
import {
  useHostCapabilities,
  useHostCapabilitiesSettled,
} from "./hooks/use-host-capabilities";
import { useTicketStatuses } from "./hooks/use-ticket-statuses";
import { usePulseRates } from "./hooks/use-pulse-rates";
import { useThreadModels } from "./hooks/use-thread-models";
import { NewThreadModal } from "./components/new-thread-modal";
import type { SpawnedThread } from "./components/new-thread-modal";
import type { CardMenuAction } from "./components/thread-card-menu";
import { cardMenuActions } from "./lib/card-menu";
import type { FilterState, GroupBy, LaneHideOutcome } from "./components/grouping";
import type { GridSort } from "./components/grid-sort";
import {
  buildColumns,
  columnFor,
  filterBucketsWithoutLane,
  matchesFilter,
  NO_GROUP_BUCKET,
  parseStoredStateFilter,
  searchMatches,
  threadState,
} from "./components/grouping";
import { staleErrorAckIds } from "./lib/error-ack-metadata";
import {
  createRefetchScheduler,
  REFETCH_COALESCE_MS,
} from "./lib/refetch-coalescer";
import {
  buildFamilyIndex,
  familyRootIdOf,
  filterFamilies,
  filterIndividually,
  matchedThreadCount,
  assembleBoard,
  nestedRowIds,
} from "./components/nesting";
import { buildParentLanes, laneRowThreads } from "./components/parent-lanes";
import type { ParentLane } from "./components/parent-lanes";
import { ParentLaneBoard } from "./components/parent-lane-board";
import {
  applyLaneFreezes,
  capturesEqual,
  captureColumnAttention,
  compileAttentionFreezes,
  laneCaptureOf,
  stripCapturedIds,
  type AttentionCapture,
  type AttentionOrigin,
  type LaneCapture,
} from "./components/attention-freeze";
import { GroupDialog } from "./components/group-dialog";
import { planGroupBoxes } from "./components/group-boxes";
import { applyUnitMoveVisible } from "./lib/rank-unit-move";
import { doneAtToEpochMs } from "./lib/done-metadata";
import { projectDisplayName } from "./lib/project-name";
import { nativeOpenWouldEvictBoard } from "./lib/split-pane-cap";
import {
  boardNativePaneStoredValue,
  nativePaneStorageKey,
  parseBoardNativePaneStored,
  resolveBoardNativePane,
  type BoardNativePane,
} from "./lib/native-pane-ownership";
import { pressPaneContainer } from "./lib/native-pane-focus";
import { boardPaneId } from "./lib/shortcut-ownership";
import {
  onePaneDance,
  onePaneDanceHost,
  setOnePaneDanceDebug,
} from "./lib/native-one-pane-dance";
import {
  freshPaneAsk,
  freshPaneAskHost,
  setFreshPaneAskDebug,
  setFreshPaneAskLayout,
} from "./lib/native-fresh-pane";
import type { SplitPaneLayoutView } from "./lib/split-pane-cap";
import { createProjectFromPickedFolder } from "./lib/project-create-flow";
import { paneContextInfo } from "./lib/pane-context";
import type { ReferenceMentions } from "./components/decorate-reference-mentions";
import {
  newThreadDerivedProjectId,
  newThreadSeedEnvironmentForProject,
  newThreadSeedProjectId,
  parseRememberedEnvironmentStored,
  parseRememberedProjectStored,
  rememberedEnvironmentStorageKey,
  rememberedEnvironmentStoredValue,
  rememberedProjectStorageKey,
  rememberedProjectStoredValue,
  type NewThreadEnvironmentArgs,
} from "./lib/new-thread-seed";
import { majorityGroupSpawnSeed, type GroupSpawnSeed } from "./lib/group-spawn-seed";
import { spawnInheritedGroupId } from "./lib/group-inheritance";
import { maximizeComposerToMainView } from "./lib/compose-maximize";
import { SnoozeDialog } from "./components/snooze-dialog";
import { snoozeWakeAtMs, type SnoozeRecord } from "./lib/snooze";
import {
  applyInteractionFlags,
  interactionFlagChangeFromEvent,
  pendingFromInteractionRows,
  type InteractionFlagStore,
} from "./lib/interaction-sync";
import {
  paneSubPathFor,
  paneThreadIdFromSubPath,
  paneRouteAction,
} from "./lib/pane-route";
import { applyMoveVisible, orderForColumn, type RankStore } from "./lib/rank";
import {
  buildBrowserRevealPorts,
  revealThreadBrowserTabs,
  type BrowserRevealNotice,
  type BrowserRevealResult,
} from "./lib/browser-reveal";
import { pinStateChangeFromEvent, readStateChangeFromEvent } from "./lib/pin-park";
import {
  DEFAULT_DONE_ARCHIVE_MS,
  DEFAULT_IDLE_ARCHIVE_MS,
  SWEEP_BATCH_CONCURRENCY,
  SWEEP_SETTLED_WORDS,
  armSweep,
  confirmSweep,
  hiddenSweepNotice,
  runSweep,
  sweepArmPreselects,
  sweepCandidatesForDoneColumn,
  sweepCandidatesForIdleColumn,
  sweepColumnKind,
  sweepDestination,
  toggleSweepSelection,
  addSweepSelection,
  type ArmedSweep,
  type DoneAgeSource,
  type SweepDestination,
  type SweepNotice,
  type SweepRunView,
} from "./lib/sweep";
import { useSweepClickAway } from "./components/board";
import { useCrossWindowStorage } from "./components/preferences-sync";
import {
  COLLAPSED_FAMILIES_KEY,
  COLLAPSED_GROUPS_KEY,
  GROUP_BY_KEY,
  HIDE_IDLE_CHILDREN_KEY,
  NEST_CHILDREN_KEY,
  PARENT_LANE_ORDER_KEY,
  applyStoredSetDelta,
  clearStored,
  collapsedGroupsStoredValue,
  escStopsRunningFromSetting,
  newThreadShortcutKeyFromSetting,
  nestStoredValue,
  parseCollapsedFamiliesStored,
  parseCollapsedGroupsStored,
  parseHideIdleChildrenStored,
  parseNestStored,
  parseGroupStored,
  parseParentLaneOrderStored,
  parseWallpaperStored,
  repairStoredList,
  toggleStoredSetId,
  readStored,
  readStoredText,
  writeStored,
  type ParentLaneOrder,
  wallpaperLayerOf,
  wallpaperStoredValue,
  type WallpaperLayer,
  type WallpaperSettings,
  WALLPAPER_KEY,
  CARD_TRANSPORT_KEY,
  MOTION_PREF_KEY,
  MOTION_PACING_KEY,
  LANE_DIRECTION_KEY,
  parseCardTransportStored,
  cardTransportStoredValue,
  parseLaneDirectionStored,
  laneDirectionStoredValue,
  LANE_ORDER_DIRECTIONS_KEY,
  parseLaneOrderDirections,
  laneOrderDirectionsStoredValue,
  GRID_SORT_KEY,
  gridSortStoredValue,
  parseGridSortStored,
  parseMotionSettings,
  motionPacingStoredValue,
  motionSettingsStoredValues,
  type CardTransportPref,
  type LaneDirectionPref,
  type LaneOrderDirection,
  type MotionPref,
  type MotionPacing,
  type MotionSettings,
  type SweepSettingKey,
} from "./components/preferences";
import { type ArchiveUnit } from "./lib/duration";
import {
  familyStateMigration,
  type FamilyStateKey,
  type FamilyStateStore,
} from "./lib/family-state";
import { usePrefersDarkScheme } from "./components/ui/hooks/use-media-query";
import { useIsCompactViewport } from "./components/ui/hooks/use-compact-viewport";
import { WallpaperActiveProvider } from "./components/wallpaper-contrast";
import { PaneSheetCoverageProvider } from "./components/pane-sheet-coverage";
import { WallpaperPaintLayer } from "./components/wallpaper-paint";
import { WallpaperPhotoCredit } from "./components/wallpaper-photo-credit";
import { EmptyState } from "./components/empty-state";
import { LoadingView } from "./components/loading-view";
import { SettingsModal, type SettingsTab } from "./components/settings-modal";
import { OpenPreferenceDialog } from "./components/open-preference-dialog";
import { RotateWallpaperOfferDialog } from "./components/rotate-wallpaper-offer-dialog";
import {
  DEFAULT_WALLPAPER_COLOR_FAMILY,
  type WallpaperColorFamily,
} from "./components/wallpaper-presets";
import {
  activeRotationPhoto,
  enableWallpaperRotation,
  resolveWallpaperRotationOnLoad,
} from "./lib/wallpaper-rotation";
import {
  WALLPAPER_ROTATE_OFFER_KEY,
  parseWallpaperRotateOffer,
  wallpaperRotateOfferScene,
  wallpaperRotateOfferStoredValue,
  type WallpaperRotateOfferAnswer,
  type WallpaperRotateOfferScene,
} from "./lib/wallpaper-rotate-offer";
import {
  DEFAULT_THREAD_OPEN_TARGET,
  threadOpenTargetAnswered,
  threadOpenTargetFromSetting,
  type ThreadOpenTarget,
} from "./lib/thread-open-target";
import { AppearanceSettingsSection } from "./components/settings-section";
import {
  APP_VERSION,
  CURRENT_UNRELEASED_FINGERPRINT,
  currentUnreleasedLeads,
  hasUnseenWhatsNew,
  readLastSeenUnreleased,
  readLastSeenUnreleasedItems,
  readLastSeenVersion,
  unreleasedItemFingerprints,
  unseenUnreleasedLeads,
  whatsNewEntriesFor,
  writeLastSeenUnreleased,
  writeLastSeenUnreleasedItems,
  writeLastSeenVersion,
  type WhatsNewEntry,
} from "./lib/whats-new";

const FILTER_KEY = "focus-board:filter";
const SEARCH_KEY = "focus-board:search";

/** Every localStorage key currently stored (fresh-profile detection reads the
 *  key list without caring about values; a throw degrades to no keys). */
function readStoredKeys(): string[] {
  try {
    const keys: string[] = [];
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key !== null) keys.push(key);
    }
    return keys;
  } catch {
    return [];
  }
}
/** This panel's own registered route path, for pane-history pushes. */
const PANEL_PATH = "board";

/** The nesting map when there is none (flat board, parent grouping): a stable
 *  empty, so the auto-expand effect's inputs never churn identity per render. */
const EMPTY_NESTED: ReadonlyMap<string, readonly PluginSidebarThread[]> = new Map();

/** No thread renders as a nested row: a stable empty for the search's scope
 *  (flat board, the Parent grouping), so the match map's inputs never churn. */
const EMPTY_ID_SET: ReadonlySet<string> = new Set<string>();

/** No natural-lane capture: the attention freeze owns the pane's pin now, so
 *  app passes a stable empty to assembleBoard's legacy frozenColumns param. */
const EMPTY_FROZEN_COLUMNS: ReadonlyMap<string, { id: string; label: string }> = new Map();

/** The board's child-count/child-row maps when there is no assembly: stable
 *  empties, so the Board's props never churn identity per render behind the
 *  covered sheet's quiet open (issue #406). */
const EMPTY_CHILD_COUNTS: ReadonlyMap<string, number> = new Map();

/**
 * The lane menu entry a bulk family-state write came from, named for the
 * save-error banner: a rejected lane-wide write says which action failed
 * ("Collapse all didn't save: …"), never a bare host message.
 */
function familyStateBulkActionLabel(key: FamilyStateKey, on: boolean): string {
  if (key === "collapsedFamilies") return on ? "Collapse all" : "Expand all";
  return on ? "Hide idle children" : "Show idle children";
}

/**
 * `toPluginPanel` is typed `void`, but the host may return `false` when it
 * could not push the route (no history owner on this surface) — or throw on
 * one. Either way the push did not happen: report it as rejected so the pane
 * falls back to local state instead of dying with the click.
 */
function pushRejected(push: () => void): boolean {
  try {
    return (push() as unknown as boolean | undefined) === false;
  } catch {
    return true;
  }
}

/** Adapt metadata records ({doneAt: ISO, keep?}) into the sweep's extras
 *  shape ({doneAt: epoch-ms, keep?}). */
function recordsAsExtras(
  records: Record<string, { doneAt?: number | string; keep?: boolean }>,
): Record<string, { doneAt?: number; keep?: boolean }> {
  const out: Record<string, { doneAt?: number; keep?: boolean }> = {};
  for (const [id, record] of Object.entries(records)) {
    out[id] = {
      ...(typeof record.doneAt === "string"
        ? { doneAt: doneAtToEpochMs(record.doneAt) ?? undefined }
        : record.doneAt !== undefined
          ? { doneAt: record.doneAt }
          : {}),
      ...(record.keep === true ? { keep: true } : {}),
    };
  }
  return out;
}

function readStoredList(key: string): string[] {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw !== null) {
      const parsed: unknown = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((entry): entry is string => typeof entry === "string");
      }
    }
  } catch {
    // localStorage can throw in embedded contexts; fall through to default.
  }
  return [];
}

/** The banner copy naming why the desktop browser could not be reached. */
function browserReachFailure(error: unknown): string {
  return `Reaching the desktop browser failed: ${
    error instanceof Error ? error.message : String(error)
  }`;
}

/** The banner copy naming why the host refused a card-menu retry (issue #405). */
function cardRetryFailure(error: unknown): string {
  return `Retrying the thread failed: ${
    error instanceof Error ? error.message : String(error)
  }`;
}

/**
 * The mount fan-in's nine immediate lists (issue #403): the readiness gate
 * holds the board's first paint until each has settled — resolved OR
 * rejected (a rejected optional list is settled: the board works without
 * it, and the hold never waits for a retry; a HUNG call is the ceiling's
 * job). Mount-only by construction: the realtime signal path refetches the
 * same units, but those land after the gate's release and only ever mark
 * already-tracked keys, so a signal never re-gates the paint.
 */
const MOUNT_LIST_KEYS = [
  "done",
  "parks",
  "sweepConfig",
  "links",
  "errorAcks",
  "snoozes",
  "ranks",
  "groups",
  "familyState",
] as const;

type MountListKey = (typeof MOUNT_LIST_KEYS)[number];

/**
 * The six lists the mount's aggregate read carries (issue #424). They are the
 * per-thread metadata walks that used to be five separate calls plus the
 * group memberships walk; `board_state_get` answers all of them from one pass
 * over the threads, so one landing settles all six gates together. The other
 * three keys are single-row reads with their own calls.
 */
const BOARD_STATE_MOUNT_KEYS = [
  "done",
  "parks",
  "links",
  "errorAcks",
  "snoozes",
  "groups",
] as const satisfies readonly MountListKey[];

/**
 * A replacement in flight: the board's pane, the thread it shows now (the
 * focus step's target), and the thread the click wants in it.
 *
 * The record is already written when this exists, so nothing about it depends
 * on the board surviving the host's own re-render. The intent only decides WHEN
 * to issue the landing navigation: once the layout shows the board's pane
 * focused, or never, in which case its deadline falls back to the board's own
 * pane.
 */
interface NativeReplaceIntent {
  readonly paneId: string;
  /** The thread the pane shows while the focus step runs: what the host's
   *  opener focuses. Null when the pane shows no thread at all (a route page),
   *  where the focus step is a press on the pane's own container instead.
   *  Focus Board's record already names the clicked thread. */
  readonly from: string | null;
  readonly threadId: string;
}

/** How long a replacement waits for the host to focus the board's pane. */
const REPLACE_CONFIRM_MS = 400;

/**
 * The card click's decision trace (2026-11-17: two reports in a row could not
 * be attributed from a screenshot). Off unless the developer setting
 * "trace the card click's pane placement" is on; one line per click. The
 * one-pane dance writes its own outcome line under the same prefix
 * (lib/native-one-pane-dance.ts), because it settles after this component may
 * already be gone.
 */
function traceNativeOpen(
  enabled: boolean,
  event: Record<string, unknown>,
): void {
  if (!enabled) return;
  console.debug("[focus-board:native-open]", event);
}

/** A compact trace of the host's split layout, for the debug line. */
function splitLayoutTrace(layout: SplitPaneLayoutView | null): unknown {
  if (layout === null) return null;
  return layout.panes.map((pane) => ({
    paneId: pane.paneId,
    threadId: pane.threadId,
    focused: pane.isFocused,
  }));
}

function BoardPage({ subPath }: { subPath: string }) {
  const {
    status: sidebarStatus,
    threads: sidebarThreads,
    projects,
  } = experimental_useSidebarThreads();
  const pluginId = experimental_usePluginId();
  const actions = useSidebarThreadActions();
  const { providers } = experimental_useProviders();
  const navigate = useBbNavigate();
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();
  // Host-declared plugin settings (the detail page's config panel), reactive.
  const { values: settingValues } = useSettings();
  // The thread pane's Escape behavior: only a stored false turns the setting
  // off; loading or an unavailable settings surface keeps the ON default.
  const escStopsRunningThread = escStopsRunningFromSetting(
    settingValues?.escStopsRunningThread,
  );
  // The board's New Thread composer shortcut: the effective configured key
  // (lowercased single letter/digit) or null when the operator turned the
  // shortcut off; the C default applies while loading (components/preferences.ts).
  const newThreadShortcutKey = newThreadShortcutKeyFromSetting(
    settingValues?.newThreadShortcutKey,
  );
  // Where a card click opens its thread (lib/thread-open-target.ts, the
  // declared `threadOpenTarget` setting). The effective choice, the split pane
  // while the host has not answered or an install never did. The RAW value is
  // kept beside it because "unset" is not a choice: it is the marker that this
  // install still owes the setup dialog its one answer.
  const openTargetRaw = settingValues?.threadOpenTarget;
  const openTarget = threadOpenTargetFromSetting(openTargetRaw);
  // The settings modal's Behavior tab writes the same host declaration the
  // detail page's config panel edits — a partial values patch on this
  // plugin's settings (the host stores settings per key, so the panel keys
  // beside it are untouched), then reacts through `useSettings()` when the
  // host confirms. Failures propagate to the row's inline error.
  const setPluginSettings = useCallback(
    async (patch: Record<string, string | number | boolean>) =>
      void (await sdk.plugins.updateSettings({ pluginId, values: patch })),
    [sdk, pluginId],
  );
  const setOpenTarget = useCallback(
    async (value: ThreadOpenTarget) => {
      await setPluginSettings({ threadOpenTarget: value });
    },
    [setPluginSettings],
  );
  const setEscStopsRunningThread = useCallback(
    async (value: boolean) => {
      await setPluginSettings({ escStopsRunningThread: value });
    },
    [setPluginSettings],
  );
  const setNewThreadShortcutKey = useCallback(
    (value: string) => setPluginSettings({ newThreadShortcutKey: value }),
    [setPluginSettings],
  );
  const setSweepThreshold = useCallback(
    (write: { key: SweepSettingKey; value: number | ArchiveUnit }) =>
      setPluginSettings({ [write.key]: write.value }),
    [setPluginSettings],
  );

  // The board's "needs you" state rides the sidebar's `hasPendingInteraction`
  // flag, but the sidebar cache can lag behind an answered question: the
  // server clears its flag the moment the interaction settles, while the
  // cached board row keeps the stale one until some unrelated change
  // refetches the list (observed 2026-09-29, thr_6fzk5sjz79). Guard: verify
  // every `interactions-changed` event below and overlay the verified flag
  // on the sidebar rows until the sidebar row agrees again
  // (lib/interaction-sync).
  const [interactionFlags, setInteractionFlags] = useState<InteractionFlagStore>(
    () => new Map(),
  );
  useEffect(() => {
    let disposed = false;
    const record = (threadId: string, hasPendingInteraction: boolean) => {
      setInteractionFlags((current) => {
        const next = new Map(current);
        next.set(threadId, hasPendingInteraction);
        return next;
      });
    };
    try {
      const unsubscribe = sdk.subscribe({
        event: "thread:changed",
        callback: (event) => {
          const change = interactionFlagChangeFromEvent(event);
          if (change === null) return;
          if (change.hasPendingInteraction !== null) {
            // The host attached the new flag on the event; it is the server
            // truth for this change.
            record(change.threadId, change.hasPendingInteraction);
            return;
          }
          // A host that omits the flag on the event must be verified
          // against the interaction rows instead.
          void sdk.threads.interactions
            .list({ threadId: change.threadId })
            .then(
              (rows) => {
                if (disposed) return;
                record(change.threadId, pendingFromInteractionRows(rows));
              },
              () => {}, // A lost verify keeps the sidebar value; the next event corrects it.
            );
        },
      });
      return () => {
        disposed = true;
        unsubscribe();
      };
    } catch {
      // Embedded contexts (screenshot harness) have no subscribe; the board
      // falls back to the sidebar's flags with no overlay.
      return undefined;
    }
  }, [sdk]);
  // Sidebar rows with the verified flags overlaid; everything downstream —
  // grouping, nesting, lanes, cards, the pane lookup — renders from this.
  const threads = useMemo(
    () => applyInteractionFlags(sidebarThreads, interactionFlags),
    [sidebarThreads, interactionFlags],
  );

  // The remount bridge (lib/board-snapshot carries the measurement and the
  // host code that forces it): bb re-creates this panel's React subtree on the
  // first split and again on the last unsplit, so every mount after the first
  // is a re-mount inside the same document. The snapshot the previous instance
  // left behind seeds this one's state, which is what makes the re-creation
  // invisible: no loading view (the gate starts released), no
  // empty-then-refilled lanes, and the scroll position restored on the first
  // paint. The fan-in below still fires — a re-mount can follow any gap, and
  // only the server knows what changed during it.
  const [boardSeed] = useState(() => recallBoard());
  const seeded = boardSeed === null ? null : boardSeed.data;
  const [doneIds, setDoneIds] = useState<ReadonlySet<string>>(
    () => new Set(seeded === null ? [] : seeded.doneIds),
  );
  // The board's own GitHub links (metadata "linkedIssues"): the chip surface
  // for items a thread's text never names (issue #13 — no cross-plugin read
  // of the GitHub plugin's link rows exists). Record<string, ThreadLink[]>;
  // a thread absent from it carries no linked chips.
  const [linksByThread, setLinksByThread] = useState<Record<string, ThreadLink[]>>(
    () => (seeded === null ? {} : { ...seeded.linksByThread }),
  );
  // tracker_validate's confirmed-href set, declared above the filter pass so
  // the ticket-aware search callback (ticketRefsFor, below) can read it: the
  // chip rule gates text refs identically in render and in search.
  const [validatedHrefs, setValidatedHrefs] = useState<ReadonlySet<string>>(new Set());
  // Whether a tracker_validate verdict set has landed at least once (the
  // tracker_validate effect's idle gate): before the first landing the fetch
  // rides the idle seam's ceiling; after it, key changes fetch immediately.
  // The ref's reads sit in the effect it gates, so identity never matters.
  const validatedHrefsLandedRef = useRef(false);
  // The RPC contract's link records tolerate a legacy GitHub record without
  // its tracker tag; parse normalizes each thread's array into ThreadLink[]
  // (and fails loud on anything malformed, never coerces).
  const linksFromRpc = useCallback(
    (result: { links: Record<string, unknown> }) => {
      const out: Record<string, ThreadLink[]> = {};
      for (const [threadId, links] of Object.entries(result.links)) {
        const parsed = parseLinkedIssues(links as JsonValue);
        if (parsed !== null) out[threadId] = parsed;
      }
      return out;
    },
    [],
  );
  // Pinned-pin parks: a lane-exit unpin parks the pin (thread metadata via
  // RPC) so the writes that bring the card back to the operator — Mark Not
  // Done, Mark Unread — can restore it. Local optimistic state drives the
  // restore decisions; the server record is the cross-reload truth.
  const [parkIds, setParkIds] = useState<ReadonlySet<string>>(
    () => new Set(seeded === null ? [] : seeded.parkIds),
  );
  // Clear-error acknowledgments (issue #157): threads whose error signals the
  // operator acknowledged. Local set drives the optimistic display (dot,
  // accent, lane); the server record (plugin metadata "errorAck") is the
  // cross-reload truth. The stale sweep below drops an ack on any turn that
  // leaves the error status, so a later error claims attention fresh.
  const [errorAckIds, setErrorAckIds] = useState<ReadonlySet<string>>(
    () => new Set(seeded === null ? [] : seeded.errorAckIds),
  );
  // The ack's ride ends when the thread's status leaves "error" — a new turn
  // started, so the next error must claim attention fresh and cannot inherit
  // an acknowledgment given to an earlier one (issue #157). The board owns
  // the sweep (bb never watches turns): drop the ids that went stale from
  // the local set and clear their records; the clear publishes the ack
  // signal, which refetches in every other open board.
  useEffect(() => {
    const stale = staleErrorAckIds(threads, errorAckIds);
    if (stale.length === 0) return;
    setErrorAckIds((current) => {
      const next = new Set(current);
      for (const id of stale) next.delete(id);
      return next;
    });
    for (const id of stale) {
      rpc.call("error_ack_set", { threadId: id, acked: false }).catch(() => {});
    }
  }, [threads, errorAckIds, rpc]);
  // Done ages + sweep overrides come from the per-thread plugin-metadata
  // records: doneAt is the ISO stamp, keep the sweep override. The epoch
  // adapter (lib/done-metadata) feeds the sweep's injected `now` contract.
  const [doneExtras, setDoneExtras] = useState<Record<string, { doneAt?: number; keep?: boolean }>>(
    () => (seeded === null ? {} : { ...seeded.doneExtras }),
  );
  const [sweepConfig, setSweepConfig] = useState(
    () =>
      seeded?.sweepConfig ?? {
        doneArchiveMs: DEFAULT_DONE_ARCHIVE_MS,
        idleArchiveMs: DEFAULT_IDLE_ARCHIVE_MS,
      },
  );
  // The readiness gate (issue #403): the board paints once, settled. Each
  // mount list marks itself when its call settles (ok or error); the ninth
  // landing — or the ceiling — releases the gate. The fetches fire exactly
  // as before (the gate holds the RENDER, not the calls): the fan-in runs
  // during the loading view, so its echo commits land pre-paint.
  //
  // A seeded mount (the remount bridge above) starts RELEASED: the previous
  // instance already waited for these lists, and making the operator watch the
  // same wait again is the flash this whole path exists to remove. Its fan-in
  // still fires; `settleMountList` just has nothing left to hold.
  const settledMountListsRef = useRef<Set<MountListKey>>(
    new Set(boardSeed === null ? [] : MOUNT_LIST_KEYS),
  );
  const [mountSettled, setMountSettled] = useState(boardSeed !== null);
  const mountSettledRef = useRef(boardSeed !== null);
  const settleMountList = useCallback((key: MountListKey) => {
    if (mountSettledRef.current) return; // released — the gate never re-arms
    const settled = settledMountListsRef.current;
    if (settled.has(key)) return;
    settled.add(key);
    if (settled.size === MOUNT_LIST_KEYS.length) {
      mountSettledRef.current = true;
      setMountSettled(true);
    }
  }, []);
  // The ceiling (lib/idle-callback.ts MOUNT_SETTLE_CEILING_MS): past it the
  // board paints with whatever landed — a hung list can never blank the
  // panel. One shot per mount: cancels on unmount, never re-arms.
  useEffect(() => {
    if (mountSettled) return;
    const timer = window.setTimeout(() => {
      mountSettledRef.current = true;
      setMountSettled(true);
    }, MOUNT_SETTLE_CEILING_MS);
    return () => window.clearTimeout(timer);
  }, [mountSettled]);
  // Refetch units: the exact bodies the mount effect and the realtime
  // signals both consume, named so the realtime coalescer (below) can run
  // each once per pass.
  const refetchSweepConfig = useCallback(() => {
    rpc.call("sweep_config_get").then(
      (result) =>
        setSweepConfig({
          doneArchiveMs: result.doneArchiveMs,
          idleArchiveMs: result.idleArchiveMs,
        }),
      () => {}, // Settings are optional; defaults apply when unreachable.
    ).finally(() => settleMountList("sweepConfig"));
  }, [rpc, setSweepConfig]);
  const refetchDoneState = useCallback(() => {
    rpc.call("done_list").then(
      (result) => {
        setDoneIds(new Set(result.doneIds));
        setDoneExtras(recordsAsExtras(result.records));
      },
      () => {}, // Done marking is optional state; the board works without it.
    ).finally(() => settleMountList("done"));
    // Parks ride the done refetch: another panel (or the CLI path) may have
    // parked or consumed a pin this panel has not mirrored.
    rpc.call("pin_parks_list").then(
      (result) => setParkIds(new Set(Object.keys(result.parks))),
      () => {}, // Parks gate nothing; an unloadable park list loses no pin.
    ).finally(() => settleMountList("parks"));
    refetchSweepConfig();
  }, [rpc, setDoneIds, setDoneExtras, setParkIds, refetchSweepConfig]);
  const refetchLinks = useCallback(() => {
    rpc.call("link_list").then(
      (result) => setLinksByThread(linksFromRpc(result)),
      () => {}, // Links are optional state; the board works without them.
    ).finally(() => settleMountList("links"));
  }, [rpc, setLinksByThread]);
  const refetchErrorAcks = useCallback(() => {
    rpc.call("error_acks_list").then(
      (result) => setErrorAckIds(new Set(result.ackIds)),
      () => {}, // Acks are optional state; the board works without them.
    ).finally(() => settleMountList("errorAcks"));
  }, [rpc, setErrorAckIds]);
  // The realtime coalescer (issue #186): one shared debounce over every
  // refetch-carrying signal, so a burst of signals — one write echoed
  // across channels, or several writes landing together — produces one
  // refetch pass, not one per signal. The mount refetches above stay
  // immediate; only the signal path waits the quiet window.
  const refetchScheduler = useMemo(() => createRefetchScheduler(REFETCH_COALESCE_MS), []);
  useEffect(() => refetchScheduler.dispose, [refetchScheduler]);
  useRealtime("done-changed", () => {
    refetchScheduler.schedule("done", refetchDoneState);
  });
  // The board's own link signal mirrors done-changed: every open panel
  // refetches the map, so a link written by the agent tool or the CLI
  // converges on the card that is already on screen.
  useRealtime("link-changed", () => {
    refetchScheduler.schedule("links", refetchLinks);
  });
  // The ack signal mirrors done-changed: every open board refetches the set
  // so a Clear error (menu, or any later surface) converges everywhere.
  useRealtime("error-ack-changed", () => {
    refetchScheduler.schedule("errorAcks", refetchErrorAcks);
  });
  // The board's snapshot is the DoneAgeSource implementation: stamps for
  // Done ages, keep flags as the sweep override.
  const doneAgeSource: DoneAgeSource = useMemo(
    () => ({
      doneMarkedAt: (threadId) => doneExtras[threadId]?.doneAt ?? null,
      kept: (threadId) => doneExtras[threadId]?.keep === true,
    }),
    [doneExtras],
  );
  const idleKept = useCallback(
    (threadId: string) => doneExtras[threadId]?.keep === true,
    [doneExtras],
  );
  // Thread id → epoch-ms done stamp, feeding the done-children rows under a
  // done parent's card and the parent-lane board's Done row (both newest
  // done first). The Done column itself ignores stamps and sorts by
  // activity recency; the idle sweep's fresh stamps must not vault
  // long-idle threads to the top of it.
  const doneTimes = useMemo(() => {
    const times = new Map<string, number>();
    for (const [threadId, extra] of Object.entries(doneExtras)) {
      if (extra.doneAt !== undefined) times.set(threadId, extra.doneAt);
    }
    return times;
  }, [doneExtras]);
  // The Done age on the card face: the same clock the Done sweep filters on,
  // handed to both boards and the grid as one per-id lookup (lib/sweep's
  // DoneAgeSource reads the same map). A Done card labelling last activity
  // made correctly armed cards read as younger than the sweep age.
  const doneMarkedAtFor = useCallback(
    (threadId: string) => doneTimes.get(threadId),
    [doneTimes],
  );

  // Snoozed threads: per-thread plugin metadata ({ wakeAt, setAt }) surfaced
  // through the snooze RPCs. The board only mirrors the records — dimming,
  // the wake chip, menu entries, and sweep skipping all derive from them;
  // the wake itself (markUnread at the target time) is server-side.
  const [snoozeRecords, setSnoozeRecords] = useState<Record<string, SnoozeRecord>>(
    () => (seeded === null ? {} : { ...seeded.snoozeRecords }),
  );
  const refetchSnoozes = useCallback(() => {
    rpc.call("snooze_list").then(
      (result) => setSnoozeRecords(result.snoozes),
      () => {}, // Snoozing is optional state; the board works without it.
    ).finally(() => settleMountList("snoozes"));
  }, [rpc]);
  // No mount call: the mount fan-in carries the snooze map (refetchBoardState
  // below), and this unit serves the realtime signal path only.
  useRealtime("snooze-changed", () => {
    refetchScheduler.schedule("snoozes", refetchSnoozes);
  });
  const snoozedIds = useMemo(
    () => new Set(Object.keys(snoozeRecords)),
    [snoozeRecords],
  );
  /** Wake epoch-ms for a thread, null when it is not snoozed. */
  const snoozeFor = useCallback(
    (threadId: string): number | null => {
      const record = snoozeRecords[threadId];
      return record === undefined ? null : snoozeWakeAtMs(record);
    },
    [snoozeRecords],
  );
  // A snooze set by any surface (this panel's menu, the CLI, another panel)
  // lands here through the snooze-changed refetch; the optimistic write
  // below only smooths this panel's own gesture.
  const snoozeUntil = useCallback(
    (threadId: string, wakeAt: Date) => {
      const wakeAtIso = wakeAt.toISOString();
      setSnoozeRecords((current) => ({
        ...current,
        [threadId]: { wakeAt: wakeAtIso, setAt: new Date().toISOString() },
      }));
      rpc.call("snooze_set", { threadId, wakeAt: wakeAtIso }).catch(() => refetchSnoozes());
    },
    [rpc, refetchSnoozes],
  );
  // Current-intent: lifting a snooze explicitly (Unsnooze, or any later
  // state-changing gesture on the card). Optimistic removal; a rejected
  // write settles the truth back through a refetch.
  const clearSnooze = useCallback(
    (threadId: string) => {
      setSnoozeRecords((current) => {
        if (current[threadId] === undefined) return current;
        const next = { ...current };
        delete next[threadId];
        return next;
      });
      rpc.call("snooze_clear", { threadId }).catch(() => refetchSnoozes());
    },
    [rpc, refetchSnoozes],
  );
  // "Pick a time…" dialog target: the thread id waiting on a custom wake
  // time, null when no dialog is open.
  const [snoozeDialogFor, setSnoozeDialogFor] = useState<string | null>(null);
  // "Group…" picker target: the thread id whose card menu opened the group
  // picker, null when closed. The thread may leave the board while it is
  // open; the render closes quietly, like the snooze picker.
  const [groupDialogFor, setGroupDialogFor] = useState<string | null>(null);

  // Manual column orders, keyed by columnRankKey. A column with no stored
  // order stays in the derived order and shows no drag affordance, so the
  // board never implies a reorder it will silently drop.
  const [ranks, setRanks] = useState<RankStore>(() =>
    seeded === null ? {} : { ...seeded.ranks },
  );
  // A rank write the host rejected (issue #232: the failure path used to
  // refetch the stored order silently, so an optimistic landing fell back
  // with no word — the operator's rank writes never reached the KV and the
  // card fell back on every drag against the rejecting host). The next
  // gesture clears it.
  const [rankSaveError, setRankSaveError] = useState<string | null>(null);
  const refetchRanks = useCallback(() => {
    rpc.call("rank_list").then(
      // Guarded, not trusted: the zod contract says `orders` is there, but a
      // host running a different plugin build could answer without it, and
      // an unvalidated `undefined` would throw during render and take the
      // whole board down over an optional feature.
      (result) => {
        const orders = (result as { orders?: unknown }).orders;
        if (orders !== undefined && orders !== null && typeof orders === "object") {
          setRanks(orders as RankStore);
        }
      },
      () => {}, // Ranking is optional state; the board works without it.
    ).finally(() => settleMountList("ranks"));
  }, [rpc]);
  useEffect(() => {
    refetchRanks();
  }, [refetchRanks]);
  useRealtime("rank-changed", () => {
    refetchScheduler.schedule("ranks", refetchRanks);
  });

  // Feature groups (the family boxes): the registry (names) and the
  // per-thread assignments, both optional state — the board renders a plain
  // board without them. One group-changed signal per surface (menu, CLI,
  // another panel) refetches both shapes.
  const [groupRegistry, setGroupRegistry] = useState<Record<string, { name: string; createdAt: string }>>(
    () => (seeded === null ? {} : { ...seeded.groupRegistry }),
  );
  const [groupAssignments, setGroupAssignments] = useState<Record<string, string>>(
    () => (seeded === null ? {} : { ...seeded.groupAssignments }),
  );
  const refetchGroups = useCallback(() => {
    rpc.call("groups_list").then(
      (result) => {
        setGroupRegistry(result.groups);
        setGroupAssignments(result.memberships);
      },
      () => {}, // Groups are optional state; the board works without them.
    ).finally(() => settleMountList("groups"));
  }, [rpc]);
  // No mount call: the mount fan-in carries the registry and memberships
  // (refetchBoardState below), and this unit serves the signal path only.
  useRealtime("group-changed", () => {
    refetchScheduler.schedule("groups", refetchGroups);
  });
  /**
   * The mount's ONE round trip (issue #424). Six of the nine mount lists each
   * walked every live thread on the server and read its plugin-metadata
   * namespace, and fired together those walks serialize on bb's bridge: the
   * fan-in cost the SUM of six passes (~2s on a 358-thread workspace, measured
   * on the live board), so the readiness gate's 400ms ceiling was the active
   * path on every real mount and the board painted before the metadata landed.
   * `board_state_get` reads each thread's namespace once and answers all six
   * bodies; this seeds every state they feed and settles their gates together.
   * The per-list units above stay: they serve the realtime signal paths.
   */
  const refetchBoardState = useCallback(() => {
    rpc.call("board_state_get").then(
      (result) => {
        setDoneIds(new Set(result.done.doneIds));
        setDoneExtras(recordsAsExtras(result.done.records));
        setParkIds(new Set(Object.keys(result.parks.parks)));
        setLinksByThread(linksFromRpc(result.links));
        setErrorAckIds(new Set(result.acks.ackIds));
        setSnoozeRecords(result.snoozes.snoozes);
        setGroupRegistry(result.groups.groups);
        setGroupAssignments(result.groups.memberships);
      },
      () => {}, // Every list here is optional state; the board works without them.
    ).finally(() => {
      for (const key of BOARD_STATE_MOUNT_KEYS) settleMountList(key);
    });
  }, [rpc, setDoneIds, setDoneExtras, setParkIds, setLinksByThread, setErrorAckIds, setSnoozeRecords, setGroupRegistry, setGroupAssignments]);
  const setThreadGroup = useCallback(
    (threadId: string, groupId: string | null) => {
      // Optimistic; the group-changed refetch settles the truth — including
      // any prune the write caused (the last unassigned group vanishes).
      setGroupAssignments((current) => {
        const next = { ...current };
        if (groupId === null) delete next[threadId];
        else next[threadId] = groupId;
        return next;
      });
      rpc.call("group_set", { threadId, groupId }).catch(() => refetchGroups());
    },
    [rpc, refetchGroups],
  );
  /**
   * Create a named group and assign the thread to it — one gesture. An exact
   * existing name resolves to that group's record (create is idempotent), so
   * the pick settles onto it instead of minting a twin. A rejection is
   * rethrown after the refetch settles the surface, so the picker can keep
   * the typed name and say why.
   */
  const createAndAssignGroup = useCallback(
    async (threadId: string, name: string) => {
      try {
        const created: unknown = await rpc.call("group_create", { name });
        const group = (created as { group: { id: string; name: string; createdAt: string } })
          .group;
        // The registry record lands from the response, not from the echo:
        // realtime is ephemeral (a signal can fail to deliver — the SDK
        // documents the reconcile path), and the board drops an assignment
        // whose group id the registry doesn't know yet, so betting on the
        // group-changed refetch left the card unboxed and the picker's
        // list without the new group. Same optimistic pattern the
        // rename/delete writers use; the echo's refetch still settles.
        setGroupRegistry((current) =>
          current[group.id] !== undefined
            ? current
            : { ...current, [group.id]: { name: group.name, createdAt: group.createdAt } },
        );
        setThreadGroup(threadId, group.id);
      } catch (error) {
        refetchGroups();
        throw error;
      }
    },
    [rpc, refetchGroups, setGroupRegistry, setThreadGroup],
  );
  /**
   * Rename a registry group in place. Optimistic (the shared record means
   * one write re-labels every member card); the group-changed refetch
   * settles the truth. A refusal (the name belongs to another group) rolls
   * the optimistic label back through that refetch and rethrows, so the
   * picker's editor stays open carrying the server's reason.
   */
  const renameGroup = useCallback(
    async (groupId: string, name: string) => {
      setGroupRegistry((current) =>
        current[groupId] === undefined
          ? current
          : { ...current, [groupId]: { ...current[groupId], name } },
      );
      try {
        await rpc.call("group_rename", { groupId, name });
      } catch (error) {
        refetchGroups();
        throw error;
      }
    },
    [rpc, refetchGroups],
  );
  /**
   * Delete a registry group outright: the record AND every member's
   * assignment go server-side (archived holders included). Optimistic like
   * the rename; assignments to the dead id leave the board's state up front.
   */
  const deleteGroup = useCallback(
    (groupId: string) => {
      setGroupRegistry((current) => {
        const next = { ...current };
        delete next[groupId];
        return next;
      });
      setGroupAssignments((current) => {
        const next: Record<string, string> = {};
        for (const [threadId, assigned] of Object.entries(current)) {
          if (assigned !== groupId) next[threadId] = assigned;
        }
        return next;
      });
      rpc.call("group_delete", { groupId }).catch(() => refetchGroups());
    },
    [rpc, refetchGroups],
  );

  // The sidebar view refreshes over its own realtime subscription, but
  // archive/unarchive changes also bump the pane's button state and the
  // archived lookup that keeps the pane usable after archiving. Only the
  // pane needs archived threads (the board's columns exclude them; archived
  // children render only as rows under their live parent), so a minimal shape
  // from the SDK list is enough.
  const [archiveTick, setArchiveTick] = useState(0);
  const [archivedThreads, setArchivedThreads] = useState<
    readonly {
      id: string;
      title: string | null;
      titleFallback: string | null;
      href: string | null;
    }[]
  >([]);
  useEffect(() => {
    const unsubscribe = sdk.subscribe({
      event: "thread:changed",
      callback: (event) => {
        if (event.entity === "thread" && event.changes.includes("archived-changed")) {
          setArchiveTick((tick) => tick + 1);
        }
      },
    });
    return unsubscribe;
  }, [sdk]);
  useEffect(() => {
    let cancelled = false;
    // Paged (lib/host-paging, issue #504): the host caps an unbounded list at
    // 200 rows, and the archived rows are exactly the ones that fall past it.
    readAllPages("threads", (page) => sdk.threads.list({ ...page, archived: true }))
      .then(
        (result) => {
          if (!cancelled) {
            setArchivedThreads(
              result.map((thread) => ({
                id: thread.id,
                title: thread.title,
                titleFallback: thread.titleFallback,
                // The pane's open menu reuses the row href for its
                // in-browser and copy-link destinations; archived rows from
                // older SDK views may not carry one.
                href: "href" in thread && typeof thread.href === "string" ? thread.href : null,
              })),
            );
          }
        },
        () => {}, // Archived lookup is best-effort; the board works without it.
      );
    return () => {
      cancelled = true;
    };
  }, [sdk, archiveTick]);

  const [groupBy, setGroupBy] = useState<GroupBy>(() =>
    // "section"/"environment" were dropped in 0.1.4; stale stored values fall
    // back to the default. parseGroupStored validates against
    // GROUP_BY_OPTIONS' own value list, so every view the menu offers
    // round-trips (Parent, Group, Model) and a stored unknown stays safe.
    parseGroupStored(readStoredText(GROUP_BY_KEY, "status")),
  );
  // Tracker item base per project, for ticket-chip link-outs: GitHub slug
  // when the remote resolves as one, forgejo base otherwise. Best-effort:
  // a failed or non-GitHub lookup just means chips render without links.
  // Re-runs when the sidebar project list changes (new project, or a
  // late-arriving remote) so the map is never a stale one-shot snapshot.
  const [repoBaseByProject, setRepoBaseByProject] = useState<Record<string, string>>({});
  useEffect(() => {
    let cancelled = false;
    sdk.projects
      .list()
      .then(
        (projectList) => {
          if (cancelled) return;
          const next: Record<string, string> = {};
          for (const project of projectList) {
            const slug = resolveRepoSlug(project.gitRemoteUrl);
            if (slug !== null) {
              next[project.id] = `https://github.com/${slug}`;
            } else {
              // Forgejo/Cove remote: the base item URLs build on, so #N text
              // refs gain hrefs and ride tracker_validate like GitHub ones.
              const base = forgejoItemBase(project.gitRemoteUrl);
              if (base !== null) next[project.id] = base;
            }
          }
          setRepoBaseByProject(next);
        },
        () => {}, // Link-out is optional; the board works without it.
      );
    return () => {
      cancelled = true;
    };
  }, [sdk, projects]);
  const repoBaseFor = useCallback(
    (projectId: string): string | null => repoBaseByProject[projectId] ?? null,
    [repoBaseByProject],
  );
  const [filter, setFilter] = useState<FilterState>(() => ({
    projects: new Set(readStoredList(`${FILTER_KEY}:projects`)),
    providers: new Set(readStoredList(`${FILTER_KEY}:providers`)),
    states: new Set(parseStoredStateFilter(readStoredList(`${FILTER_KEY}:states`))),
    groups: new Set(readStoredList(`${FILTER_KEY}:groups`)),
    familyRootId: readStoredText(`${FILTER_KEY}:family`, "") || undefined,
  }));
  const [search, setSearch] = useState<string>(() => readStoredText(SEARCH_KEY, ""));
  // R3 "Nest child threads" toggle, default ON, persisted like groupBy.
  const [nestChildren, setNestChildren] = useState<boolean>(() =>
    parseNestStored(readStored(NEST_CHILDREN_KEY, ["on", "off"], "on")),
  );
  // D5a parent-lane board lane order: recency (default) or project grouping.
  const [parentLaneOrder, setParentLaneOrder] = useState<ParentLaneOrder>(() =>
    parseParentLaneOrderStored(readStored(PARENT_LANE_ORDER_KEY, ["recency", "project"], "recency")),
  );
  // Collapsed family cards and the idle-children filter are deliberate-toggle
  // sets that now live on the bb server (one plugin KV row, lib/family-state),
  // not in browser localStorage: the same fold and hide read on every window
  // AND every machine. Both start empty and hydrate from `family_state_list`
  // just below; each set only ever records deliberate toggles, so an id absent
  // from it renders expanded / not hidden. A seeded mount starts from the
  // previous instance's sets, so folds survive the host's re-creation of the
  // panel and the server read below confirms rather than reveals them.
  const [collapsedFamilies, setCollapsedFamilies] = useState<ReadonlySet<string>>(
    () => new Set(seeded === null ? [] : seeded.collapsedFamilies),
  );
  const [hideIdleFamilies, setHideIdleFamilies] = useState<ReadonlySet<string>>(
    () => new Set(seeded === null ? [] : seeded.hideIdleFamilies),
  );
  // A family-state write the host rejected (the fold/idle toggle did not
  // save): the toggle rolls back to the server's truth and this names the
  // failure. Null when the last write landed.
  const [familyStateSaveError, setFamilyStateSaveError] = useState<string | null>(
    null,
  );
  // Flips true once the first server read (or its migration) has settled, so
  // the one-time localStorage migration below runs exactly once per mount.
  const familyStateHydratedRef = useRef(false);
  const refetchFamilyState = useCallback(() => {
    rpc.call("family_state_list").then(
      (result) => {
        // Guarded, not trusted: the zod contract says both arrays are there,
        // but a host running a different plugin build could answer without
        // them, and an unvalidated `undefined` would throw during the read
        // (the rank refetch's same guard).
        const raw = result as { collapsedFamilies?: unknown; hideIdleChildren?: unknown };
        const server: FamilyStateStore = {
          collapsedFamilies: Array.isArray(raw.collapsedFamilies)
            ? raw.collapsedFamilies.filter((id): id is string => typeof id === "string")
            : [],
          hideIdleChildren: Array.isArray(raw.hideIdleChildren)
            ? raw.hideIdleChildren.filter((id): id is string => typeof id === "string")
            : [],
        };
        const firstRead = !familyStateHydratedRef.current;
        familyStateHydratedRef.current = true;
        if (firstRead) {
          // One-time migration: the server row is the truth from here on. If
          // it is empty and localStorage still holds folds (an operator
          // upgrading from the localStorage era), union them in; only a
          // successful write retires the legacy keys, so a failed migration
          // keeps the folds on screen and retries on the next load.
          const localCollapsed = parseCollapsedFamiliesStored(
            readStoredText(COLLAPSED_FAMILIES_KEY, ""),
          );
          const localHideIdle = parseHideIdleChildrenStored(
            readStoredText(HIDE_IDLE_CHILDREN_KEY, ""),
          );
          const migration = familyStateMigration(server, {
            collapsedFamilies: [...localCollapsed],
            hideIdleChildren: [...localHideIdle],
          });
          if (migration !== null) {
            rpc
              .call("family_state_merge", {
                collapsedFamilies: [...migration.collapsedFamilies],
                hideIdleChildren: [...migration.hideIdleChildren],
              })
              .then(
                (merged) => {
                  setCollapsedFamilies(new Set(merged.collapsedFamilies));
                  setHideIdleFamilies(new Set(merged.hideIdleChildren));
                  clearStored(COLLAPSED_FAMILIES_KEY);
                  clearStored(HIDE_IDLE_CHILDREN_KEY);
                },
                () => {
                  // The migration write failed: keep the folds on screen and
                  // leave the legacy keys in place so the next load retries.
                  setCollapsedFamilies(new Set(migration.collapsedFamilies));
                  setHideIdleFamilies(new Set(migration.hideIdleChildren));
                },
              );
            return;
          }
          // Server authoritative (or nothing to migrate): retire the keys.
          clearStored(COLLAPSED_FAMILIES_KEY);
          clearStored(HIDE_IDLE_CHILDREN_KEY);
        }
        setCollapsedFamilies(new Set(server.collapsedFamilies));
        setHideIdleFamilies(new Set(server.hideIdleChildren));
      },
      () => {}, // Family fold state is optional; the board works without it.
    ).finally(() => settleMountList("familyState"));
  }, [rpc]);
  // A fold or hide written by any surface (another window, another machine,
  // the migration above) converges here through the coalesced refetch.
  useRealtime("family-state-changed", () => {
    refetchScheduler.schedule("familyState", refetchFamilyState);
  });
  // The mount fan-in, named once (issue #424): the aggregate read that carries
  // six of the nine lists, then the three one-row reads it does not carry
  // (sweep settings, rank orders, family folds). Together they settle every
  // MOUNT_LIST_KEYS entry, so the readiness gate releases once the data is in.
  useEffect(() => {
    refetchBoardState();
    refetchSweepConfig();
    refetchRanks();
    refetchFamilyState();
  }, [refetchBoardState, refetchSweepConfig, refetchRanks, refetchFamilyState]);
  // Collapsed family boxes: the GROUP ids whose dashed boxes fold into one
  // normal-size card. Same deliberate-toggle-only shape as the family fold:
  // an id absent from the stored list renders expanded, and a corrupt stored
  // list degrades to every box expanded.
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(() =>
    parseCollapsedGroupsStored(readStoredText(COLLAPSED_GROUPS_KEY, "")),
  );
  // Board wallpaper: a versioned settings document (single global layer
  // today; per-project / per-group overrides extend the same document). The
  // optional rotation config rolls once per local calendar day when enabled;
  // legacy/off documents resolve untouched.
  const [wallpaper, setWallpaper] = useState<WallpaperSettings>(() => {
    const parsed = parseWallpaperStored(readStoredText(WALLPAPER_KEY, ""));
    const resolved = resolveWallpaperRotationOnLoad(parsed, {
      rng: Math.random,
      version: APP_VERSION,
    });
    if (resolved.changed) writeStored(WALLPAPER_KEY, wallpaperStoredValue(resolved.settings));
    return resolved.settings;
  });
  const persistWallpaper = useCallback((next: WallpaperSettings) => {
    setWallpaper(next);
    writeStored(WALLPAPER_KEY, wallpaperStoredValue(next));
  }, []);
  // The paint's anchor point: the panel root's box, read by
  // useWallpaperPaintFrame (components/wallpaper-paint.tsx) to place the
  // wallpaper relative to the window, not to the panel.
  const panelRef = useRef<HTMLDivElement | null>(null);
  // The board region: the toolbar plus the board's own scroller, the surface
  // a finger's pan must stay inside (issue #330). The router listens on this
  // wrapper because the toolbar sits ABOVE the board's scroller — a slide
  // that starts there has no intermediate scroller to catch it, so it used
  // to reach the page instead of panning the board.
  const boardRegionRef = useRef<HTMLDivElement | null>(null);
  useBoardPanRouter(boardRegionRef, mountSettled);
  // Appearance tab: the card-transport read and the motion override, backed
  // by the same tolerant localStorage stores every other board preference
  // uses. Defaults keep today's board untouched (the dissolve plays; the
  // OS media query rules motion).
  const [cardTransport, setCardTransport] = useState<CardTransportPref>(() =>
    parseCardTransportStored(readStoredText(CARD_TRANSPORT_KEY, "")),
  );
  const persistCardTransport = useCallback((value: CardTransportPref) => {
    setCardTransport(value);
    writeStored(CARD_TRANSPORT_KEY, cardTransportStoredValue(value));
  }, []);
  // The Motion settings pair (components/preferences.ts): the follow-system
  // checkbox and the notched slider. Yesterday's stored tri-state carries
  // over through parseMotionSettings; the persist paths write both keys.
  const [motionFollow, setMotionFollow] = useState<boolean>(() =>
    parseMotionSettings(readStoredText(MOTION_PREF_KEY, ""), readStoredText(MOTION_PACING_KEY, "")).follow,
  );
  const [motionPacing, setMotionPacing] = useState<MotionPacing>(() =>
    parseMotionSettings(readStoredText(MOTION_PREF_KEY, ""), readStoredText(MOTION_PACING_KEY, "")).pacing,
  );
  const persistMotion = useCallback((follow: boolean, pacing: MotionPacing) => {
    const stored = motionSettingsStoredValues(follow, pacing);
    writeStored(MOTION_PREF_KEY, stored.pref);
    writeStored(MOTION_PACING_KEY, motionPacingStoredValue(stored.pacing));
    setMotionFollow(follow);
    setMotionPacing(pacing);
  }, []);
  // Cross-window propagation (the storage listener): a second bb window's
  // panel is a second document over the same localStorage, and its writes
  // fire a `storage` event reaching every document but its own. The wallpaper
  // document hydrates wholesale through its normal parser and the group-box
  // fold through set-delta application. The FAMILY fold and idle-hide sets no
  // longer ride this listener: they now live on the server and converge
  // through the `family-state-changed` signal above, so they follow a second
  // window AND a second machine. Scalar keys (groupBy, search, paneWidth,
  // motion, card transport, the per-dimension filter keys) are
  // last-write-wins by design: each write owns its whole key, so no hydration
  // is needed and none runs.
  const hydrateWallpaper = useCallback((_oldRaw: string | null, newRaw: string | null) => {
    setWallpaper(parseWallpaperStored(newRaw ?? ""));
  }, []);
  const hydrateCollapsedGroups = useCallback(
    (oldRaw: string | null, newRaw: string | null) => {
      setCollapsedGroups((current) =>
        applyStoredSetDelta(current, oldRaw, newRaw, parseCollapsedGroupsStored),
      );
    },
    [],
  );
  // Appearance tab: the board lane direction's read. Vertical keeps today's
  // column board; horizontal reads every lane as a row (issue #153). Backed
  // by the same tolerant store; the choice hands straight to the Board.
  const [laneDirection, setLaneDirection] = useState<LaneDirectionPref>(() =>
    parseLaneDirectionStored(readStoredText(LANE_DIRECTION_KEY, "")),
  );
  const persistLaneDirection = useCallback((value: LaneDirectionPref) => {
    setLaneDirection(value);
    writeStored(LANE_DIRECTION_KEY, laneDirectionStoredValue(value));
  }, []);
  // The ungrouped view's card-grid order (issue #416). One scalar preference
  // like the grouping beside it: the grid reads it, every lane view ignores
  // it, and the choice survives reloads and the harness seed
  // (`?gridSort=title:asc`). Default = the board's standing read, last
  // activity newest first.
  const [gridSort, setGridSort] = useState<GridSort>(() =>
    parseGridSortStored(readStoredText(GRID_SORT_KEY, "")),
  );
  const persistGridSort = useCallback((value: GridSort) => {
    setGridSort(value);
    writeStored(GRID_SORT_KEY, gridSortStoredValue(value));
  }, []);
  // Per-lane sort direction (the lane menu's sort pair): a columnRankKey →
  // "oldest-first" map, localStorage-backed like every other view preference.
  // The default (key absent) is the board's standing newest-first read; the
  // menu writes one key per pick, so the map stays operator-sized.
  const [laneOrderDirections, setLaneOrderDirections] = useState<
    Readonly<Record<string, LaneOrderDirection>>
  >(() => parseLaneOrderDirections(readStoredText(LANE_ORDER_DIRECTIONS_KEY, "")));
  const hydrateLaneOrderDirections = useCallback(() => {
    setLaneOrderDirections(parseLaneOrderDirections(readStoredText(LANE_ORDER_DIRECTIONS_KEY, "")));
  }, []);
  const persistLaneOrderDirection = useCallback(
    (columnKey: string, direction: LaneOrderDirection | null) => {
      // Optimistic: the pair's pick re-orders the lane at once, and the
      // stored write persists it. The menu's row state and the board's sort
      // engine read the same state object, so they cannot drift apart.
      setLaneOrderDirections((prev) => {
        const next = { ...prev };
        if (direction === null) {
          if (Object.hasOwn(next, columnKey)) delete next[columnKey];
        } else {
          next[columnKey] = direction;
        }
        writeStored(
          LANE_ORDER_DIRECTIONS_KEY,
          laneOrderDirectionsStoredValue(next),
        );
        return next;
      });
    },
    [],
  );
  useCrossWindowStorage([
    { key: COLLAPSED_GROUPS_KEY, onRemoteChange: hydrateCollapsedGroups },
    { key: WALLPAPER_KEY, onRemoteChange: hydrateWallpaper },
    { key: LANE_ORDER_DIRECTIONS_KEY, onRemoteChange: hydrateLaneOrderDirections },
  ]);
  // Scheme read for the wallpaper's dark variant: the hook lives with the
  // media-query hooks and flips live (a change listener, no reload).
  const darkScheme = usePrefersDarkScheme();
  // Do the open pane and the board share the room? The compact viewport's
  // pane covers the board as an opaque full-window sheet
  // (components/thread-pane.tsx), the same read the card spotlight uses
  // (components/pane-sheet-coverage.tsx) to withhold the recede marker on
  // exactly this condition. The board-behind-the-sheet work below keys on
  // it: the attention freeze (no visible board to hold a placement on) and
  // the chip snapshot's pane term (no visible row to refresh chips for)
  // skip while it holds, which is the measured open/close driver on a
  // phone (issue #406, docs/perf/pane-mobile-attribution-2026-11-06.md).
  const paneCoversBoard = useIsCompactViewport();
  // The gesture-time bridge for the covered-sheet reads (the ref, not the
  // closure): a memoized card fiber bails across a viewport flip and would
  // serve the click its open-time closure. Written every render beside the
  // other latest-value bridges below.
  const paneCoversRef = useRef(false);
  paneCoversRef.current = paneCoversBoard;
  // The open pane lives in the panel's URL subPath (`t/<threadId>`), not in
  // component state, so bb's back arrow, a reload, and deep links all land on
  // the pane the user left. The ref mirrors the last pushed thread id; sync
  // and push use it to tell an external route change from an echo of our own.
  const paneThreadId = paneThreadIdFromSubPath(subPath);
  const pushedThreadIdRef = useRef<string | null>(null);
  // Fallback pane id for hosts whose toPluginPanel cannot push (returns
  // false): pane state then lives in component state alone — no back-arrow
  // restoration, but the board stays fully usable.
  const [fallbackPaneThreadId, setFallbackPaneThreadId] = useState<string | null>(null);
  const openThreadId = paneThreadId ?? fallbackPaneThreadId;
  // The open thread's latest value as a ref: openThreadCard and
  // closeThreadPane only COMPARE against it (dedupe, fallback-close
  // ownership), so carrying it as a dep would churn both callbacks' identity
  // on every pane state flip and wake the memoized Board through their prop
  // handoff — the gesture the covered-sheet quiet open exists to silence.
  const openThreadIdRef = useRef(openThreadId);
  openThreadIdRef.current = openThreadId;
  const splitLayout = useSidebarSplitLayout();
  // The split layout the pane-cap guard reads, as a ref: the click callback
  // stays identity-stable (the same ref-holding lesson the openThreadId
  // bridge above is), so a layout churn — every native open re-focuses a
  // pane — never wakes the memoized Board through its prop handoff.
  const splitLayoutRef = useRef<Parameters<typeof nativeOpenWouldEvictBoard>[0]>(null);
  splitLayoutRef.current = splitLayout;
  // The same latest-value bridge for the fresh pane ask (lib/native-fresh-
  // pane.ts): the ask's deadline settles against the layout the board last
  // rendered, which is the only layout it can honestly judge.
  setFreshPaneAskLayout(splitLayout);
  // The host surfaces the board compensates for (lib/host-capabilities.ts).
  // Mounted here, and not only in the pane or the composer, because the
  // one-pane click reads the one-pane verdict with NO pane open: nothing else
  // in that state had started the version read. The ref keeps the click
  // callback identity-stable across the one settle.
  const hostCaps = useHostCapabilities();
  const hostCapsRef = useRef(hostCaps);
  hostCapsRef.current = hostCaps;
  const hostCapsSettled = useHostCapabilitiesSettled();
  // The pane the board opened, and the thread the board last put there
  // (lib/native-pane-ownership.ts carries the rule and its evidence). One
  // board-opened thread pane, replaced in place: without the record every
  // card click would split another pane off the board, which is the pane
  // column the operator rejected. Persisted beside the board's other
  // plugin-scoped keys because bb persists its split layout too — a reload
  // must not cost a second pane.
  const boardNativePaneKey = nativePaneStorageKey(pluginId);
  const [boardNativePane, setBoardNativePaneState] = useState<BoardNativePane | null>(
    () => {
      try {
        return parseBoardNativePaneStored(
          window.localStorage.getItem(boardNativePaneKey),
        );
      } catch {
        // localStorage can throw in embedded contexts; no record is the safe
        // answer (the click falls back to the host's opener).
        return null;
      }
    },
  );
  // The record as a ref for the identity-stable click callback, the same
  // latest-value bridge splitLayoutRef is.
  const boardNativePaneRef = useRef(boardNativePane);
  boardNativePaneRef.current = boardNativePane;
  const setBoardNativePane = useCallback(
    (pane: BoardNativePane | null) => {
      setBoardNativePaneState(pane);
      try {
        const stored = boardNativePaneStoredValue(pane);
        if (stored === "") {
          window.localStorage.removeItem(boardNativePaneKey);
        } else {
          window.localStorage.setItem(boardNativePaneKey, stored);
        }
      } catch {
        // A throw here costs the record's persistence, never the gesture.
      }
    },
    [boardNativePaneKey],
  );
  // The click's replacement in flight (see NativeReplaceIntent). The record is
  // written before the host is asked for anything, so the host re-creating
  // this panel — which it does when the layout changes — cannot lose it.
  const [nativeReplace, setNativeReplace] = useState<NativeReplaceIntent | null>(null);
  const nativeReplaceRef = useRef<NativeReplaceIntent | null>(nativeReplace);
  nativeReplaceRef.current = nativeReplace;
  // The intent whose landing navigation has already been issued: one
  // navigation per replacement, so a settled layout cannot push the same
  // route again and litter the history.
  const nativeNavigationRef = useRef<NativeReplaceIntent | null>(null);
  // The deadline that turns an unconfirmed replacement into the board's own
  // pane: one click always opens one surface.
  const replaceTimerRef = useRef<number | null>(null);
  // The sidebar rows themselves, as a ref for the identity-stable
  // callback: the card click reads the clicked thread's read state off this
  // one to decide whether opening it is a gesture that will relocate it.
  const liveThreadsRef = useRef<readonly PluginSidebarThread[]>([]);
  liveThreadsRef.current = threads;
  // bb's compact predicate, the one its opener gates splits on
  // (lib/native-pane-ownership.ts cites the renderer constant): where it is
  // true, a split request is a plain navigation that replaces the board.
  const compactViewportRef = useRef(false);
  compactViewportRef.current = paneCoversBoard;
  // The developer trace switch (server.ts's `nativeOpenDebug`).
  const nativeOpenDebugRef = useRef(false);
  nativeOpenDebugRef.current = settingValues?.nativeOpenDebug === true;
  // The operator's chosen card-click surface (lib/thread-open-target.ts), as a
  // ref for the same reason: the click callback stays identity-stable, so a
  // switch made in either settings surface changes where the NEXT click goes
  // without re-handing a new handler to the memoized Board (issue #406).
  const openTargetRef = useRef<ThreadOpenTarget>(openTarget);
  openTargetRef.current = openTarget;
  // Split-layout awareness (docs/plans/2026-11-17-native-thread-pane.md §3):
  // the board panel is itself a pane in bb’s split layout, and threads can
  // be open beside it in the host’s own native panes. The FOCUSED pane’s
  // thread is the native analogue of "the open thread": it drives the same
  // board behaviors the in-board pane’s open thread does — the keep-in-view
  // follow of its card, the attention freeze at its placement, and the
  // chip-repaint fingerprint’s open-thread term. Null when no native thread
  // pane is focused (single pane, a non-thread pane focused, compact —
  // where splits are off entirely).
  const nativeSplitThreadId = useMemo(() => {
    const focused = splitLayout?.panes.find((pane) => pane.isFocused);
    return focused?.threadId ?? null;
  }, [splitLayout]);
  // While a replacement lands, the board reads the clicked thread as the
  // pane's: the pane holds its previous thread until the landing navigation
  // runs, and following that one would scroll the board to a card the operator
  // already left, then back. The intent is the click's, so the board follows
  // it.
  const landingThreadId = nativeReplace === null ? null : nativeReplace.threadId;
  const nativePaneThreadId = landingThreadId ?? nativeSplitThreadId;
  // The thread the board treats as open: the in-board pane’s when it is
  // showing one (the denser surface, and the pane’s own capture flow owns
  // the freeze), else the focused native pane’s.
  const boardActiveThreadId = openThreadId ?? nativePaneThreadId;
  // The native open’s attention lifecycle, mirroring the pane’s own rules
  // (capture once per open or focus change, release on close) but only
  // while the in-board pane is closed, so the two owners never fight over
  // the pin. The ref names the thread THIS effect captured, so a release
  // strips exactly that thread’s freeze — never a pin the pane’s click-open
  // just wrote.
  const nativeCaptureRef = useRef<string | null>(null);
  const nativeAttentionThreadId = openThreadId === null ? nativePaneThreadId : null;
  // Sweep arm state: at most one armed column at a time. The candidate id
  // list is captured at arm time and frozen — late arrivals never join.
  const [armedSweep, setArmedSweep] = useState<ArmedSweep | null>(null);
  // A confirmed sweep in flight: batched writes with per-card progress
  // (throbber on the active card, highlight kept on the rest). Null when idle.
  const [sweepRun, setSweepRun] = useState<SweepRunView | null>(null);
  // Cancel flag for the live run: read by the runner between batches.
  // A ref, not state — cancelling must not re-render the loop's inputs.
  const sweepCancelRef = useRef(false);
  // The sweep's unread follow-ups, one serial queue: a done write marks its
  // card read, and the host's sidebar writes are single-slot (a new write
  // aborts the one in flight), so a batch's follow-ups must not overlap each
  // other. A ref — the queue is bookkeeping, never paint input.
  const sweepReadQueueRef = useRef<Promise<unknown>>(Promise.resolve());
  // A finished sweep's summary ("3 failed: ...", or a cancelled run's undo
  // offer). Null when nothing needs saying.
  const [sweepNotice, setSweepNotice] = useState<SweepNotice | null>(null);
  // Stable dismiss: the Board's auto-dismiss timer effect keys on it.
  const clearSweepNotice = useCallback(() => setSweepNotice(null), []);
  // The browser-reveal gesture's honest outcome (a thread with no
  // controlled tab, a stuck-hidden tab, a listing failure). Null when
  // everything surfaced — the side panel itself is that feedback.
  const [browserNotice, setBrowserNotice] = useState<BrowserRevealNotice | null>(null);
  const clearBrowserNotice = useCallback(() => setBrowserNotice(null), []);
  // The amber group highlight (issue #86): the feature group the last group
  // click marked. Split groups render a frame per lane; the highlight makes
  // the whole footprint legible in one gesture. Board state is not persisted:
  // a click elsewhere clears it (see Board's background click).
  const [highlightedGroupId, setHighlightedGroupId] = useState<string | null>(null);
  const disarmSweep = useCallback(() => setArmedSweep(null), []);
  // Click-away and Escape disarm only an idle arm — and only from outside
  // the armed column: its cards' clicks toggle the sweep selection, so the
  // hook needs the column id to spare them. A running sweep is not armed
  // for this hook at all; it cannot be dismissed out from under itself.
  useSweepClickAway(
    armedSweep !== null && sweepRun === null ? armedSweep.columnId : null,
    disarmSweep,
  );
  // Sweep mode is manual from here: arming pre-selects the past-threshold
  // candidates (armSweepFor), then every card click in the column flips its
  // membership. Live-child parents are refused by the Board itself and
  // never reach this toggle.
  const toggleSweepSelectionFor = useCallback((threadId: string) => {
    setArmedSweep((current) =>
      current === null ? current : toggleSweepSelection(current, threadId),
    );
  }, []);
  // A shift-click's range joins the live selection additively (lib/sweep's
  // addSweepSelection: union, curated membership untouched). The Board
  // computes the ids; this only applies them to the armed state.
  const addSweepSelectionFor = useCallback((threadIds: readonly string[]) => {
    setArmedSweep((current) =>
      current === null ? current : addSweepSelection(current, threadIds),
    );
  }, []);
  // The sweep's way out: during a run, stop before the next archive; in an
  // idle armed mode, exit. One X button serves both, labeled per state.
  const cancelSweepFor = useCallback(() => {
    if (sweepRun !== null) {
      sweepCancelRef.current = true;
      return;
    }
    setArmedSweep(null);
  }, [sweepRun]);
  // What's new: two "seen" models, picked by the running build. A stable
  // build compares versions: a fresh install (nothing stored) is stamped
  // silently — everything is new, so nothing counts as new — and an upgrade
  // pulses until the modal is opened. A prerelease build (dev's
  // "0.6.0-dev") keys "seen" to the [Unreleased] group's content instead:
  // its fingerprint is stamped silently on first load, and the button pulses
  // again whenever the group's bullets change (each merge to dev). Opening
  // marks seen; the button itself never leaves.
  const [lastSeenVersion, setLastSeenVersion] = useState<string | null>(
    () => readLastSeenVersion(),
  );
  const [lastSeenUnreleased, setLastSeenUnreleased] = useState<string | null>(
    () => readLastSeenUnreleased(),
  );
  // The one-time rotating-wallpaper offer: computed once before the effect
  // below stamps a fresh install's version, so an upgrade's earlier
  // lastSeenVersion and a fresh profile's empty store are both still visible.
  const [rotateOfferScene, setRotateOfferScene] = useState<WallpaperRotateOfferScene | null>(
    () => {
      const storedOffer = readStoredText(WALLPAPER_ROTATE_OFFER_KEY, "");
      if (parseWallpaperRotateOffer(storedOffer) !== null) return null;
      return wallpaperRotateOfferScene({
        storedOffer,
        storedKeys: readStoredKeys(),
        lastSeenVersion: readLastSeenVersion(),
      });
    },
  );
  const answerRotateWallpaperOffer = (
    answer: WallpaperRotateOfferAnswer,
    family: WallpaperColorFamily,
  ) => {
    writeStored(WALLPAPER_ROTATE_OFFER_KEY, wallpaperRotateOfferStoredValue(answer));
    if (answer === "accepted") {
      const next = enableWallpaperRotation(wallpaper, family, {
        rng: Math.random,
        version: APP_VERSION,
      }).settings;
      persistWallpaper(next);
    }
    setRotateOfferScene(null);
  };
  useEffect(() => {
    if (lastSeenVersion === null) {
      writeLastSeenVersion(APP_VERSION);
      setLastSeenVersion(APP_VERSION);
    }
  }, [lastSeenVersion]);
  // The unreleased fingerprint is NOT stamped at load: a fresh dev build
  // pulses its standing group until opened (see hasUnseenWhatsNew); only
  // opening the tab records it as seen (openSettings).
  const whatsNewUnseen = hasUnseenWhatsNew({
    runningVersion: APP_VERSION,
    lastSeenVersion,
    unreleasedFingerprint: CURRENT_UNRELEASED_FINGERPRINT,
    lastSeenUnreleasedFingerprint: lastSeenUnreleased,
  });
  // Opening the modal on What's new marks the changelog seen — the same
  // side effect the standalone What's-new modal owned before it became a
  // tab; opening on Behavior (the plain gear) touches nothing. The per-line
  // amber ground truth resolves BEFORE the baseline overwrite: the fresh
  // set (leads the stored per-item list had not yet seen) is held in state
  // so the deep-linked tab renders exactly the new lines amber, then the
  // store extends with every current lead.
  const [unreleasedNewLeads, setUnreleasedNewLeads] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const activateWhatsNew = () => {
    const leads = currentUnreleasedLeads();
    setUnreleasedNewLeads(unseenUnreleasedLeads(leads, readLastSeenUnreleasedItems()));
    writeLastSeenUnreleasedItems(unreleasedItemFingerprints(leads));
    writeLastSeenUnreleased(CURRENT_UNRELEASED_FINGERPRINT);
    setLastSeenUnreleased(CURRENT_UNRELEASED_FINGERPRINT);
    writeLastSeenVersion(APP_VERSION);
    setLastSeenVersion(APP_VERSION);
  };
  const openSettings = useCallback((tab: SettingsTab) => {
    if (tab === "whats-new") {
      activateWhatsNew();
    }
    setSettingsTab(tab);
    setSettingsOpen(true);
  }, []);
  const handleTabChange = useCallback((tab: SettingsTab) => {
    if (tab === "whats-new") {
      activateWhatsNew();
    }
    setSettingsTab(tab);
  }, []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>("behavior");
  // The delta is captured at load (before opening marks it seen): a dev
  // build leads with its unreleased group; stable builds show entries since
  // the stored version when one is pending, all recent entries otherwise.
  // The unreleased entry rides its per-line unseen set so amber marks only
  // what is genuinely new to this reader.
  const whatsNewEntries: readonly WhatsNewEntry[] = useMemo(
    () =>
      whatsNewEntriesFor(
        APP_VERSION,
        whatsNewUnseen,
        lastSeenVersion,
        unreleasedNewLeads,
      ),
    [whatsNewUnseen, lastSeenVersion, unreleasedNewLeads],
  );
  // ---- The setup question (components/open-preference-dialog.tsx).
  // A fresh install answers once where a card click opens its thread. The
  // marker for "asked" is the DECLARED SETTING ITSELF (server.ts
  // `threadOpenTarget`, no default): the host's settings store is the only
  // per-install truth the board already reads, so an unanswered install reads
  // `undefined` and an answered one — including the operator who kept the
  // split pane — reads a token. That makes the ask once per INSTALL, not once
  // per browser, and it needs no second key that could drift from the value it
  // guards.
  //
  // The dialog opens only once the board is usable (mountSettled, the
  // readiness gate's verdict), only after bb's settings surface has answered,
  // only where the choice can matter (a compact viewport is the board's own
  // pane whatever the answer says), and only once the host's version has
  // settled as one that may split — a host known older than 0.50 has nowhere
  // to put a second pane, so asking it would promise what it cannot do.
  const [openPreferenceOpen, setOpenPreferenceOpen] = useState(false);
  const [openPreferenceDone, setOpenPreferenceDone] = useState(false);
  const [openPreferenceError, setOpenPreferenceError] = useState<string | null>(null);
  // The write that records the answer, held so an answer waits behind it: the
  // dialog records the default when it OPENS (a reload mid-answer must never
  // ask twice), and the operator's pick has to land after that mark, never
  // race in front of it.
  const openPreferenceMarkRef = useRef<Promise<void>>(Promise.resolve());
  const shouldAskOpenTarget =
    !openPreferenceDone &&
    !openPreferenceOpen &&
    mountSettled &&
    settingValues !== undefined &&
    !threadOpenTargetAnswered(openTargetRaw) &&
    hostCapsSettled &&
    hostCaps.splitsFromOnePane !== "no" &&
    !paneCoversBoard;
  useEffect(() => {
    if (!shouldAskOpenTarget) return;
    // The mark IS the answer until the operator picks: today's behaviour, the
    // split pane. A failed mark is logged (the ask repeats on the next load,
    // which is the visible symptom) and never blocks the dialog.
    const mark = setPluginSettings({ threadOpenTarget: DEFAULT_THREAD_OPEN_TARGET });
    openPreferenceMarkRef.current = mark;
    mark.catch((error: unknown) => {
      console.warn(
        "[focus-board] could not record the thread-open choice; the setup dialog will ask again next load",
        error,
      );
    });
    setOpenPreferenceOpen(true);
  }, [shouldAskOpenTarget, setPluginSettings]);
  const answerOpenTarget = (choice: ThreadOpenTarget) => {
    setOpenPreferenceError(null);
    void openPreferenceMarkRef.current
      .catch(() => undefined)
      .then(() => setPluginSettings({ threadOpenTarget: choice }))
      .then(() => {
        setOpenPreferenceDone(true);
        setOpenPreferenceOpen(false);
      })
      .catch((error: unknown) => {
        // Fail loud at the point of choice: the write failed, so the dialog
        // stays open with the reason rather than closing on an answer the
        // host never stored.
        setOpenPreferenceError(error instanceof Error ? error.message : String(error));
      });
  };
  const dismissOpenTarget = () => {
    // Closing without choosing keeps the shipping behaviour, which is what
    // the mark already wrote when the dialog opened. Nothing else changes.
    void openPreferenceMarkRef.current
      .catch(() => undefined)
      .then(() => {
        setOpenPreferenceDone(true);
        setOpenPreferenceOpen(false);
      });
  };
  // ---- The attention freeze (components/attention-freeze).
  // A card the operator attends to — the pointer on it, or the pane open on
  // it — holds the placement captured at attention time: its slot, its
  // family's card slot, its row on the parent view. Live data churn re-sorts
  // the board AROUND the attended placement; the placement rules run again
  // the moment attention releases (mouse out / pane close). One claim is
  // live, not held: under the status grouping a lane IS the thread's state,
  // so a state flip re-lanes the attended card at once
  // (components/grouping.ts `frozenLaneHolds`, issue #338).
  // User-initiated placements (drops, rank moves, menu actions, pane
  // toggles) strip the pin first so the gesture's move lands; the recapture
  // effect below re-pins the settled result.
  // Pending state-claim writes (below, the one-shot lane-reveal claims):
  // armed at gesture time with the write's expected resulting state, and
  // consumed the commit the board reflects it. The attention recapture
  // reads them as its in-flight marker — see the recapture effect.
  const pendingStateClaimsRef = useRef<
    Map<string, { field: "isPinned" | "isUnread"; value: boolean }>
  >(new Map());
  const [paneCapture, setPaneCapture] = useState<AttentionCapture | null>(null);
  const [paneLaneCapture, setPaneLaneCapture] = useState<LaneCapture | null>(null);
  // Hover captures live in refs, never state (issue #186's frontend half). As
  // state, every pointer landing on a card rebuilt the board: the freeze plan
  // fed the assembly, `columns` got a fresh identity, and every card
  // re-rendered — measured 335 ThreadCard renders per hover enter on a
  // 478-card board, which dropped a phone to 4-13fps while idle held 60fps.
  // Idle held 60fps, so hovering WAS the whole per-frame cost.
  //
  // A hover is not board state: the board's order is a pure function of the
  // thread data, so a pointer landing on a card changes nothing the board
  // renders. These refs hold the pin each attended card captured at enter
  // time, and the board build (below) reads them and applies the pins as a
  // placement CONSTRAINT — so a data-driven build still keeps the attended
  // card in its captured slot, while the hover that CREATES the capture
  // renders zero cards. The pane's captures stay state on purpose: opening a
  // pane IS a render-worthy change.
  const hoverCapturesRef = useRef<Map<string, AttentionCapture>>(new Map());
  const hoverLaneCapturesRef = useRef<Map<string, LaneCapture>>(new Map());
  // The board build each hovered id last saw: the assembly object (column
  // board) or the lane list (parent board), read from the latest-value bridge
  // at enter time. Attention leave compares the recorded build against the
  // CURRENT one: if the board rebuilt while the pointer rested on the card,
  // that build applied the pin and the card may now sit at a stale slot, so
  // the release forces one rebuild to run the live placement rules again. If
  // the build is unchanged, the pin was never applied to a rendered board (it
  // equals the live placement), so the release renders nothing — the common
  // case a hover sweep wants cheap. Comparing the build OBJECT is the pure way
  // to ask "did the board rebuild": the build memos mint a fresh object
  // exactly when they recompute, so identity is the rebuild signal.
  const hoverEnterBuildRef = useRef<Map<string, unknown>>(new Map());
  const [hoverRebuildEpoch, setHoverRebuildEpoch] = useState(0);
  // The capture's inputs (assembly, parent lanes, family index) arrive later
  // in the render; the ref bridges them to the event-time capture callbacks —
  // the same latest-value pattern the scroll managers run.
  const attentionInputRef = useRef<{
    parent: boolean;
    view: GroupBy;
    assembly: ReturnType<typeof assembleBoard> | null;
    parentLanes: readonly ParentLane[] | null;
    parentOf: ReadonlyMap<string, string>;
  } | null>(null);
  // Capture one attention on the column board (components/attention-freeze's
  // captureColumnAttention): the focus card's rendered lane and slot and its
  // family root's card. Group members are deliberately absent — under the
  // split default the group renders across lanes on purpose.
  const captureThreadAttention = useCallback(
    (threadId: string, origin: AttentionOrigin): AttentionCapture | null => {
      const input = attentionInputRef.current;
      if (input === null) return null;
      return captureColumnAttention(threadId, input, origin, Date.now());
    },
    [],
  );
  const capturePaneAttention = useCallback((threadId: string): void => {
    // The covered sheet's skip (issue #406): on a compact viewport the pane
    // covers the board behind an opaque surface, so a captured placement
    // pins a board nobody can see — and runs the full board rebuild on every
    // open and close, the measured mobile cost. The read is the REF, not
    // this callback's closure: the ref carries the latest render's answer
    // (the same latest-value bridge attentionInputRef is), because a card's
    // memoized fiber bails across a viewport flip and would serve this
    // gesture its open-time closure — a covered open that later uncovers
    // would keep skipping every capture until some churn re-rendered the
    // card. Per open, never latched: the next open with the board visible
    // captures as it always did.
    if (paneCoversRef.current) return;
    const input = attentionInputRef.current;
    if (input === null) return;
    if (input.parent) {
      // The parent view's freeze is a lane-order capture, not a column one.
      setPaneCapture(null);
      setPaneLaneCapture(
        input.parentLanes === null
          ? null
          : laneCaptureOf(input.parentLanes, threadId, {
              origin: "selection",
              capturedAt: Date.now(),
            }),
      );
      return;
    }
    setPaneLaneCapture(null);
    setPaneCapture(captureThreadAttention(threadId, "selection"));
  }, [captureThreadAttention]);
  // Strip the pin for every thread a user-initiated placement touched, so
  // the gesture's write lands instead of snapping the attended card back.
  const releaseAttentionFor = useCallback((removedIds: ReadonlySet<string>) => {
    setPaneCapture((current) =>
      current === null ? null : stripCapturedIds(current, removedIds),
    );
    // The hover pins are stripped in place: the gesture's write lands
    // unpinned, so the relocated card lands where the placement rules put it
    // instead of snapping back to the slot it was hovered at.
    const hover = hoverCapturesRef.current;
    if (hover.size > 0) {
      const next = new Map<string, AttentionCapture>();
      for (const [threadId, capture] of hover) {
        next.set(threadId, stripCapturedIds(capture, removedIds));
      }
      hoverCapturesRef.current = next;
    }
    setPaneLaneCapture((current) =>
      current === null
        ? null
        : removedIds.has(current.focusId)
          ? // Keep the focus; the placement is void until the recapture pass
            // re-pins the gesture's settled result (an all-empty lane id
            // matches no lane, so the void capture pins nothing meanwhile).
            { ...current, laneId: "", laneIndex: -1, row: null }
          : current,
    );
    const hoverLanes = hoverLaneCapturesRef.current;
    if (hoverLanes.size > 0) {
      const next = new Map<string, LaneCapture>();
      for (const [threadId, capture] of hoverLanes) {
        next.set(
          threadId,
          removedIds.has(threadId) ? { ...capture, laneId: "", laneIndex: -1, row: null } : capture,
        );
      }
      hoverLaneCapturesRef.current = next;
    }
  }, []);
  // The native open's attention lifecycle, mirroring the pane's own rules
  // (capture once per open or focus change, release on close) but only while
  // the in-board pane is closed, so the two owners never fight over the
  // pin. The ref names the thread THIS effect captured, so a release strips
  // exactly that thread's freeze — never a pin the pane's click-open just
  // wrote.
  useEffect(() => {
    const captured = nativeCaptureRef.current;
    if (nativeAttentionThreadId !== null && nativeAttentionThreadId !== captured) {
      nativeCaptureRef.current = nativeAttentionThreadId;
      capturePaneAttention(nativeAttentionThreadId);
      return;
    }
    if (nativeAttentionThreadId === null && captured !== null) {
      nativeCaptureRef.current = null;
      // The pane's own settle-close semantics: a pruned capture, not a
      // strip — a strip is resurrected by the attention recapture pass
      // below (its contract is gesture in-flight holds, then re-pin the
      // settled placement), so the pin would survive the close. The guards
      // keep the pane's ownership intact: while the in-board pane is open
      // this branch fires for the pane's open, and the pane's own capture
      // (a different focus, or the same thread's replacement capture) must
      // survive it — the native pin already died in that replacement.
      setPaneCapture((current) =>
        current !== null && current.focusId === captured && openThreadId === null
          ? null
          : current,
      );
      setPaneLaneCapture((current) =>
        current !== null && current.focusId === captured && openThreadId === null
          ? null
          : current,
      );
    }
  }, [nativeAttentionThreadId, capturePaneAttention, openThreadId]);
  // The card click's replacement (lib/native-pane-ownership.ts): land the
  // clicked thread in Focus Board's pane, once the host focused that pane.
  //
  // The landing navigation replaces whatever pane is FOCUSED, and pressing a
  // card focuses the board (measured: probe-card-click-focus-trace.mjs), so
  // this waits for the focus to move before it navigates. It waits on the
  // LAYOUT, never on an object identity: a focus step that changed nothing
  // leaves an identity comparison equal forever, which is how an earlier
  // version swallowed clicks.
  //
  // SUCCESS is the pane's content, not its focus: the replacement landed when
  // the board's pane shows the clicked thread, whether or not it still holds
  // the focus. Focus gates the navigation below and nothing else, so a layout
  // that lands the thread and then loses the focus cannot leave the intent
  // stuck until the deadline opens a second surface.
  useEffect(() => {
    if (nativeReplace === null) return;
    const target =
      splitLayout?.panes.find((pane) => pane.paneId === nativeReplace.paneId) ?? null;
    if (target === null) return;
    if (target.threadId === nativeReplace.threadId) {
      // Landed: the board's pane shows the clicked thread.
      setNativeReplace(null);
      return;
    }
    if (!target.isFocused) return;
    if (nativeNavigationRef.current === nativeReplace) return;
    nativeNavigationRef.current = nativeReplace;
    // The clicked thread is in no pane, so this navigation replaces the
    // focused pane's content in place.
    navigate.toThread(nativeReplace.threadId);
  }, [nativeReplace, splitLayout, navigate]);
  // The click's deadline timer must not outlive the board: a fallback that
  // fires after unmount would push the board's route from a click that is
  // already gone.
  useEffect(
    () => () => {
      if (replaceTimerRef.current !== null) {
        window.clearTimeout(replaceTimerRef.current);
        replaceTimerRef.current = null;
      }
    },
    [],
  );
  // On attention: capture the entered card's rendered placement (its lane
  // and slot; on the parent view, its lane order slot and row). The capture
  // replaces nothing — a per-thread map, so sibling cards (nested rows
  // under an attended family card) hold their own pins independently.
  const attentionEnter = useCallback(
    (threadId: string) => {
      const input = attentionInputRef.current;
      if (input === null) return;
      if (input.parent) {
        const capture =
          input.parentLanes === null
            ? null
            : laneCaptureOf(input.parentLanes, threadId, {
                origin: "hover",
                capturedAt: Date.now(),
              });
        if (capture === null) return;
        hoverLaneCapturesRef.current.set(threadId, capture);
        hoverEnterBuildRef.current.set(threadId, input.parentLanes);
        return;
      }
      const capture = captureThreadAttention(threadId, "hover");
      if (capture === null) return;
      hoverCapturesRef.current.set(threadId, capture);
      hoverEnterBuildRef.current.set(threadId, input.assembly);
    },
    [captureThreadAttention],
  );
  // Off attention: release that card's pin. If the board rebuilt while the
  // pointer rested on the card, that build applied the pin and the card may
  // now sit at a stale slot, so the release forces one rebuild to run the live
  // placement rules again. If the build object is unchanged, the pin was never
  // applied to a rendered board, so the release renders nothing — the common
  // case for a hover sweep, and the one that keeps hovering phone-cheap.
  const attentionLeave = useCallback((threadId: string) => {
    hoverCapturesRef.current.delete(threadId);
    hoverLaneCapturesRef.current.delete(threadId);
    const enteredBuild = hoverEnterBuildRef.current.get(threadId);
    hoverEnterBuildRef.current.delete(threadId);
    const currentBuild = attentionInputRef.current?.parent
      ? attentionInputRef.current.parentLanes
      : attentionInputRef.current?.assembly;
    if (enteredBuild !== undefined && enteredBuild !== currentBuild) {
      setHoverRebuildEpoch((epoch) => epoch + 1);
    }
  }, []);

  const persistGroupBy = useCallback((value: GroupBy) => {
    setGroupBy(value);
    writeStored(GROUP_BY_KEY, value);
  }, []);
  const persistFilter = useCallback((next: FilterState) => {
    setFilter(next);
    writeStored(`${FILTER_KEY}:projects`, JSON.stringify([...next.projects]));
    writeStored(`${FILTER_KEY}:providers`, JSON.stringify([...next.providers]));
    writeStored(`${FILTER_KEY}:states`, JSON.stringify([...next.states]));
    writeStored(`${FILTER_KEY}:groups`, JSON.stringify([...(next.groups ?? [])]));
    // The family scope (Zoom to family) stores a bare id: a cleared scope
    // writes "" so the stored value keeps its single honest shape.
    writeStored(`${FILTER_KEY}:family`, next.familyRootId ?? "");
  }, []);
  const persistSearch = useCallback((value: string) => {
    setSearch(value);
    writeStored(SEARCH_KEY, value);
  }, []);
  // Zoom-to-group (a group box's context-menu entry) is a landing gesture,
  // not a chip write: it switches the view to the Group board AND restricts
  // the existing group-restrict set to exactly that group — the two
  // persisted surfaces the toolbar's View menu and group dropdown already
  // drive, never a second, parallel filter state.
  const zoomToGroup = useCallback(
    (groupId: string) => {
      persistGroupBy("group");
      persistFilter({ ...filter, groups: new Set([groupId]) });
    },
    [filter, persistFilter, persistGroupBy],
  );

  const persistNestChildren = useCallback((enabled: boolean) => {
    setNestChildren(enabled);
    writeStored(NEST_CHILDREN_KEY, nestStoredValue(enabled));
  }, []);
  const persistParentLaneOrder = useCallback((value: ParentLaneOrder) => {
    setParentLaneOrder(value);
    writeStored(PARENT_LANE_ORDER_KEY, value);
  }, []);
  // Deliberate-toggle sets: state is the UI's source of truth, the mount
  // run repairs a corrupt stored list once (repairStoredList), and every
  // local mutation writes its one-id delta against the stored list as it
  // stands at that instant (toggleStoredSetId), so a concurrent bb window's
  // unrelated fold survives. There is deliberately NO state-driven whole-set
  // write-back effect: one built from possibly stale state is exactly what
  // erased another bb window's fold (issue #245). This path now covers the
  // per-GROUP box fold only — the per-FAMILY fold and idle-hide sets moved to
  // the server row above (lib/family-state).
  useEffect(() => {
    repairStoredList(COLLAPSED_GROUPS_KEY, parseCollapsedGroupsStored, collapsedGroupsStoredValue);
  }, []);
  // The per-family fold: optimistic local state for an instant chevron, then
  // the server write. A rejected write rolls the toggle back to the server's
  // truth and names the failure (never a silent unsaved fold).
  const setFamilyCollapsed = useCallback(
    (parentId: string, collapsed: boolean) => {
      setCollapsedFamilies((current) => {
        const next = new Set(current);
        if (collapsed) next.add(parentId);
        else next.delete(parentId);
        return next;
      });
      rpc
        .call("family_state_set", { key: "collapsedFamilies", id: parentId, on: collapsed })
        .catch((error: unknown) => {
          refetchFamilyState();
          setFamilyStateSaveError(
            `The fold didn't save: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
    },
    [rpc, refetchFamilyState],
  );
  // The idle-children hide: same optimistic write and same rollback.
  const setFamilyHideIdle = useCallback(
    (parentId: string, hide: boolean) => {
      setHideIdleFamilies((current) => {
        const next = new Set(current);
        if (hide) next.add(parentId);
        else next.delete(parentId);
        return next;
      });
      rpc
        .call("family_state_set", { key: "hideIdleChildren", id: parentId, on: hide })
        .catch((error: unknown) => {
          refetchFamilyState();
          setFamilyStateSaveError(
            `The idle filter didn't save: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
    },
    [rpc, refetchFamilyState],
  );
  // The lane menu's bulk form of the two toggles above: one optimistic Set
  // per call (never one per key), then ONE `family_state_set_many` write, so
  // a lane of forty families costs one locked round trip instead of forty.
  // A rejected write rolls the whole lane back to the server's truth and
  // names the action that failed, never a silent partial fold.
  const setFamilyStateMany = useCallback(
    (key: FamilyStateKey, keys: readonly string[], on: boolean) => {
      const applied = (current: ReadonlySet<string>): ReadonlySet<string> => {
        const next = new Set(current);
        for (const id of keys) {
          if (on) next.add(id);
          else next.delete(id);
        }
        return next;
      };
      if (key === "collapsedFamilies") setCollapsedFamilies(applied);
      else setHideIdleFamilies(applied);
      rpc
        .call("family_state_set_many", { key, ids: [...keys], on })
        .catch((error: unknown) => {
          refetchFamilyState();
          setFamilyStateSaveError(
            `${familyStateBulkActionLabel(key, on)} didn't save: ${error instanceof Error ? error.message : String(error)}`,
          );
        });
    },
    [rpc, refetchFamilyState],
  );
  // The collapsed group boxes keep the localStorage write discipline: a local
  // toggle updates this window's state and writes its one-id delta against
  // the stored list (a concurrent bb window's fold survives), the mount run
  // repairs a corrupt stored list once, and a remote window's toggle hydrates
  // through the storage listener above. This per-GROUP fold is a deliberate
  // non-goal of the family-state move (see the pull request).
  const setGroupCollapsed = useCallback((groupId: string, collapsed: boolean) => {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (collapsed) next.add(groupId);
      else next.delete(groupId);
      return next;
    });
    toggleStoredSetId(
      COLLAPSED_GROUPS_KEY,
      groupId,
      collapsed,
      parseCollapsedGroupsStored,
      collapsedGroupsStoredValue,
    );
  }, []);

  // The sidebar view pushes fresh thread data continuously; this signal
  // additionally fires on host-side changes so cards never sit stale.
  useRealtime("thread-list-changed", () => {});

  // The family pipeline runs on the NON-HIDDEN set. Archived threads are
  // included here but are hidden by the pipeline itself: buildFamilyIndex —
  // the single authoritative hide — drops them, so an archived child renders
  // nowhere (in either board view) and a child of an archived parent
  // re-roots. assembleBoard keeps them out of the columns in both modes.
  const nonHiddenThreads = useMemo(
    () => threads.filter((thread) => !thread.isHidden),
    [threads],
  );
  const liveThreads = useMemo(
    () => nonHiddenThreads.filter((thread) => !thread.isArchived),
    [nonHiddenThreads],
  );

  // The Model view's lazy lookup (issue: model segmentation). The host's
  // resolved execution options are the only supported per-thread model
  // source (`sdk.threads.defaultExecutionOptions`, the same chain the
  // group-spawn seed uses; the row supplies providerId because bb 0.48.x
  // dropped it from that response). The hook is always called, but its
  // `enabled` gate means another view issues no host calls at all; cached
  // answers survive a switch away and back.
  const fetchThreadModel = useCallback(
    async (threadId: string): Promise<string | null> => {
      const options = await sdk.threads.defaultExecutionOptions({ threadId });
      return options?.model ?? null;
    },
    [sdk],
  );
  const threadModels = useThreadModels({
    enabled: groupBy === "model",
    threads: liveThreads,
    fetchModel: fetchThreadModel,
  });

  // The filter dropdowns' row sources, derived from the board's live set the
  // way the columns are: project and provider ids, and the Group filter's
  // buckets — every assigned id on the board (registry names, "Unknown
  // group" for a record-less assignment) plus the "No group" sentinel when
  // an unassigned thread sits on the board.
  const filterOptions = useMemo(() => {
    const projectIds = new Set<string>();
    const providerIds = new Set<string>();
    const buckets = new Set<string>();
    let unassigned = false;
    for (const thread of liveThreads) {
      projectIds.add(thread.projectId);
      providerIds.add(thread.providerId);
      const groupId = groupAssignments[thread.id];
      if (groupId === undefined) unassigned = true;
      else buckets.add(groupId);
    }
    const groupOptions: readonly { id: string; label: string }[] = [
      ...[...buckets].map((id) => ({
        id,
        label: groupRegistry[id]?.name ?? "Unknown group",
      })),
      ...(unassigned ? [{ id: NO_GROUP_BUCKET, label: "No group" }] : []),
    ].sort((a, b) => a.label.localeCompare(b.label));
    return { projectIds, providerIds, groupOptions };
  }, [liveThreads, groupAssignments, groupRegistry]);

  // The Board's hide-a-lane gesture (Project and Group views): the lane's
  // project (or group) leaves its filter's selection — the same write the
  // filter menu's checkbox for that bucket would make, so the menu restores
  // the lane. The Board carries the report; refusals (the board's only
  // known lane of its kind, or a lane standing outside the selection
  // through box overrides) say why. The Group filter's known buckets are
  // the menu's own row list, the No-group sentinel included (its lane
  // hides and restores like any other).
  const hideLane = useCallback(
    (columnId: string): LaneHideOutcome => {
      const isGroup = groupBy === "group";
      const outcome = filterBucketsWithoutLane(
        isGroup ? (filter.groups ?? new Set()) : filter.projects,
        isGroup
          ? filterOptions.groupOptions.map((option) => option.id)
          : projects.map((project) => project.id),
        columnId,
      );
      if (outcome.kind === "hidden") {
        persistFilter(
          isGroup ? { ...filter, groups: outcome.next } : { ...filter, projects: outcome.next },
        );
      }
      return outcome.kind === "hidden" ? { kind: "hidden" } : outcome;
    },
    [groupBy, filter, projects, filterOptions, persistFilter],
  );
  // The board card's label for a thread's project (lib/project-name): rows
  // from the sidebar's project list render their real name; bb's personal
  // project and unresolvable ids render "No project" — the term bb's own
  // New-thread picker uses for that state, so the board-card label and the
  // composer's picker name the same project state alike. The composer's
  // label text itself lives in bb core (get-bb/bb#5340).
  const projectNameFor = useCallback(
    (projectId: string) =>
      projectDisplayName(projectId, {
        personalProjectId: projects.find((project) => project.isPersonal)?.id,
        projects,
      }),
    [projects],
  );
  // The chip row each card shows, exactly as ThreadCard derives it
  // (cardTicketRefs): text refs after the tracker_validate gate, plus the
  // board's store links. Toolbar search matches this set, so typing "#38"
  // finds every card carrying a #38 chip — including the store-link case
  // whose title and branch never say #38.
  const ticketRefsFor = useCallback((thread: PluginSidebarThread) => {
    const branch = thread.environment?.branchName ?? thread.host?.name ?? "";
    return cardTicketRefs({
      title: thread.displayTitle,
      branch,
      ...(repoBaseByProject[thread.projectId] !== undefined
        ? { repoHrefBase: repoBaseByProject[thread.projectId] }
        : {}),
      linkedIssues: linksByThread[thread.id],
      validatedHrefs,
    });
  }, [repoBaseByProject, linksByThread, validatedHrefs]);
  // The feature-group name each card renders (registry + per-thread
  // assignment). Toolbar search matches it: typing a group's name surfaces
  // its member cards, exactly like typing a project or branch name does.
  const groupNameFor = useCallback(
    (thread: PluginSidebarThread): string => {
      const groupId = groupAssignments[thread.id];
      return groupId === undefined ? "" : (groupRegistry[groupId]?.name ?? "");
    },
    [groupAssignments, groupRegistry],
  );
  // Family-aware filtering replaces per-thread filtering when nesting is ON:
  // a family passes when any member matches, non-matching members render
  // dimmed (archived members are hidden outright by the family index, so
  // they never appear here at all) — except a project-filter miss, which
  // drops the member outright: project selection is a column gate, so a
  // dim-kept member in an unselected project never projects a column.
  // Nesting OFF means a fully flat board — per-thread filtering again. The
  // "parent" grouping overrides that (D11): the nesting toggle is inert
  // there, and lane mode always filters family-first (D10 keep-and-dim).
  const familyIndex = useMemo(() => buildFamilyIndex(nonHiddenThreads), [nonHiddenThreads]);
  // The feature-group assignment map (thread id → group id) as a stable Map
  // for the filter pass AND the grouping context below: the group filter
  // needs the bucket per thread everywhere the per-thread predicate runs,
  // in both board views.
  const groupsByThread = useMemo(
    () => new Map<string, string>(Object.entries(groupAssignments)),
    [groupAssignments],
  );
  // The feature-group plan (issue #86's split default): which groups render
  // a box, and each member's box identity. The plan claims NO lane —
  // members render where their own data places them, and the frame wraps
  // each lane's slice (a lone slice included). Computed over the FULL
  // non-hidden set — a member a search hid is dimmed inside its passing
  // box, never dropped from the group's count.
  // The FAMILY lane still beats the PANE's natural-lane capture ("family
  // wins") — EXCEPT while a card's attention freeze is live: an attended
  // card holds its rendered placement over every claim, and the family
  // lanes run again the moment the attention releases. A capture taken
  // under another grouping is inert here (its lane names a grouping that no
  // longer runs).
  // The attention freeze is compiled INSIDE the board builds below, from the
  // pane capture (state) plus the hover captures (refs). The pane capture is a
  // dep of those builds; the hover captures are read from their refs so a
  // hover alone never rebuilds — the pin lands at the next DATA-driven build,
  // which is exactly when it has something to hold against. `hoverRebuildEpoch`
  // is the one exception: a hover RELEASE that follows a build forces a
  // rebuild so the live placement rules can move the card back.
  //
  // The grouping context, extended once with the feature-group maps: under
  // the "group" grouping `columnFor` resolves a thread's column from its
  // assignment (so the split group's frames agree with the natural group
  // columns — no overrides needed). Other groupings ignore the extra fields.
  const groupContext = useMemo(
    () => ({
      projects,
      providers,
      groupsByThread,
      groupNames: new Map(Object.entries(groupRegistry).map(([id, group]) => [id, group.name])),
      // The Group filter's restriction rides the context so the assembly can
      // keep a filtered family card whole: a descendant carried by a thread
      // that passes the restriction renders as a row inside that card
      // (`groupFilterCarries`). Absent while the filter shows every bucket.
      ...(filter.groups !== undefined && filter.groups.size > 0
        ? { groupRestrict: filter.groups }
        : {}),
      // The Model view's resolved models ride only while that grouping runs
      // (`columnFor` reads them under "model" and nowhere else), so another
      // view's context and memo identity are untouched.
      ...(groupBy === "model" ? { modelsByThread: threadModels } : {}),
    }),
    [projects, providers, groupsByThread, groupRegistry, filter.groups, groupBy, threadModels],
  );
  const groupBoxPlan = useMemo(
    () =>
      planGroupBoxes(
        liveThreads,
        groupsByThread,
        groupContext.groupNames,
        groupBy,
        groupContext,
      ),
    [liveThreads, groupsByThread, groupContext, groupBy],
  );
  // One filter shape for both passes: family-first when nesting is on (or the
  // Parent grouping, which always keeps a family whole), per-thread otherwise.
  const familyFirst = nestChildren || groupBy === "parent";
  const isParentGroupBy = groupBy === "parent";
  // The no-query keep pass. Its only job is the board the search box does not
  // touch: what renders, and therefore which threads render as NESTED ROWS
  // (the search's scope, `nestedRowScope` below). Nothing in it reads the
  // query, so typing never recomputes it.
  const unsearchedFiltered = useMemo(
    () =>
      familyFirst
        ? filterFamilies(nonHiddenThreads, familyIndex, filter, "", projectNameFor, ticketRefsFor, groupNameFor, groupsByThread, Date.now(), errorAckIds)
        : filterIndividually(nonHiddenThreads, filter, "", projectNameFor, ticketRefsFor, groupNameFor, groupsByThread, Date.now(), errorAckIds),
    [familyFirst, nonHiddenThreads, familyIndex, filter, projectNameFor, ticketRefsFor, groupNameFor, groupsByThread, errorAckIds],
  );
  // buildColumns → nestUnderParents, in one builder the two passes share. The
  // nesting result's map (not the raw family index) drives which children
  // render as nested rows, so a promoted or cross-axis child appears only as
  // its standalone card — never both standalone AND nested.
  // `doneChildrenByParent` drives the Done projection cards. The chip counts
  // come from the assembly too, counted per card's own space (live children on
  // a live card; done rows on a Done card). With nesting OFF the board is
  // flat: no rows, no chips.
  const buildAssembly = useCallback(
    (threads: readonly PluginSidebarThread[]) =>
      isParentGroupBy
        ? null
        : assembleBoard(threads, groupBy, groupContext, EMPTY_FROZEN_COLUMNS, doneIds, Date.now(), {
            nestingEnabled: nestChildren,
            ranks,
            laneOrderDirections,
            doneTimes,
            attentionFreeze: compileAttentionFreezes([
              ...(paneCapture !== null && paneCapture.view === groupBy ? [paneCapture] : []),
              ...[...hoverCapturesRef.current.values()].filter((capture) => capture.view === groupBy),
            ]),
            errorAcks: errorAckIds,
          }),
    // `hoverRebuildEpoch` is a dep on purpose: a hover RELEASE that follows a
    // build forces one rebuild so the live placement rules can move the card
    // back (the hover captures themselves are read from their refs, so a
    // hover alone never rebuilds).
    [isParentGroupBy, groupBy, groupContext, doneIds, nestChildren, ranks, laneOrderDirections, doneTimes, paneCapture, errorAckIds, hoverRebuildEpoch],
  );
  // The search's scope, read off the assembly the no-query board renders: its
  // nested-row ids (and their sub-rows) are the threads that print a title and
  // nothing else of their own, so those match on the title alone. A thread the
  // assembly renders standalone — a root, a promoted or cross-axis child, one
  // whose parent a hard gate dropped, every card on a flat board — is absent
  // and keeps the full haystack.
  const scopeAssembly = useMemo(
    () => buildAssembly(unsearchedFiltered.kept),
    [buildAssembly, unsearchedFiltered],
  );
  const nestedRowScope = useMemo(
    () => (scopeAssembly === null ? EMPTY_ID_SET : nestedRowIds(scopeAssembly)),
    [scopeAssembly],
  );
  // The per-query match map: which visible threads the query hit, where in
  // their title it landed, and — through the nesting verdict it was computed
  // with — whether the thread was searched by title alone. ONE pass per query,
  // read by the keep pass below and by every card's reveal and mark, so a
  // family the board keeps and a child a card opens to cannot disagree.
  // Undefined while the box is empty, so the board renders exactly as stored.
  const searchResults = useMemo(
    () =>
      search.trim() === ""
        ? undefined
        : searchMatches(
            unsearchedFiltered.kept,
            search,
            nestedRowScope,
            projectNameFor,
            ticketRefsFor,
            groupNameFor,
          ),
    [unsearchedFiltered, search, nestedRowScope, projectNameFor, ticketRefsFor, groupNameFor],
  );
  const familyFiltered = useMemo(
    () =>
      familyFirst
        ? filterFamilies(nonHiddenThreads, familyIndex, filter, search.trim(), projectNameFor, ticketRefsFor, groupNameFor, groupsByThread, Date.now(), errorAckIds, searchResults)
        : filterIndividually(nonHiddenThreads, filter, search.trim(), projectNameFor, ticketRefsFor, groupNameFor, groupsByThread, Date.now(), errorAckIds, familyIndex, searchResults),
    [familyFirst, nonHiddenThreads, familyIndex, filter, search, projectNameFor, ticketRefsFor, groupNameFor, groupsByThread, errorAckIds, searchResults],
  );
  // ONE keep pass: the family filter is the board's only filter rule. The
  // retired group-box pass re-gated its input and dropped dimmed family
  // members whenever a frame existed (Defect 1 of the derived ruleset);
  // deletion restores the plan's decision 4 — a passing family renders
  // whole, misses dimmed, frames never re-gate.
  const filtered = familyFiltered.kept;
  const dimmedIds = familyFiltered.dimmedIds;

  const searchActive = search.trim() !== "";
  // Search runs inside filterFamilies (it keeps the whole family on a hit and
  // dims non-matching members), so `searched` is just the kept set.
  const searched = filtered;

  const parentLanes = useMemo(() => {
    if (!isParentGroupBy) return null;
    // The lane freezes are read HERE, not from a memo keyed on the captures
    // (issue #186): the pane's lane capture is state, the hovered cells are
    // refs, and a data-driven rebuild must see the captures as they stand now
    // — a memo that did not recompute on a hover would hand this build a stale
    // snapshot and silently drop the hovered lane's pin.
    const laneFreezes: LaneCapture[] = [];
    if (paneLaneCapture !== null) laneFreezes.push(paneLaneCapture);
    for (const capture of hoverLaneCapturesRef.current.values()) laneFreezes.push(capture);
    return applyLaneFreezes(
      buildParentLanes(searched, doneIds, Date.now(), doneTimes, errorAckIds),
      laneFreezes,
    );
  }, [isParentGroupBy, searched, doneIds, doneTimes, errorAckIds, paneLaneCapture, hoverRebuildEpoch]);
  const parentLaneChildrenByParent = useMemo(
    () => (isParentGroupBy ? familyIndex.childrenByParent : new Map<string, readonly PluginSidebarThread[]>()),
    [isParentGroupBy, familyIndex],
  );
  const assembly = useMemo(() => buildAssembly(searched), [buildAssembly, searched]);
  const columns = assembly?.columns ?? [];
  // The map that actually renders as nested rows (nesting rules applied, so a
  // promoted, un-nested, or cross-axis child is absent — expanding the card
  // could never reveal it). Stable across renders.
  const nestedChildrenByParent = assembly?.nestedChildrenByParent ?? EMPTY_NESTED;
  // The capture bridge (attention-freeze): refreshed every render, read at
  // attention events and in the recapture effect below.
  attentionInputRef.current = {
    parent: isParentGroupBy,
    view: groupBy,
    assembly,
    parentLanes,
    parentOf: familyIndex.parentOf,
  };
  // Attention recapture: re-resolve every live capture against the current
  // board. A user-initiated placement stripped its pin first (release-
  // AttentionFor above), so the strip's write lands unpinned and this pass
  // re-pins the settled placement. A pin nothing stripped rebuilds to its
  // pinned placement — the pass is a no-op (capturesEqual) — and a focus
  // whose card left the board prunes its capture.
  // The in-flight guard: a capture whose strip is a gesture's own write
  // (armed as a pendingStateClaim, consumed the commit the board reflects
  // the written value) must NOT rebuild yet — the board still renders the
  // pre-gesture placement, and rebuilding would re-pin the stale lane right
  // over the gesture's move (a read card's Mark Unread from the pane sat in
  // its idle lane until the pane closed — reported 2026-10-13). Keep the
  // strip; the landing consumes the claim and the next pass re-pins.
  useEffect(() => {
    const inFlight = pendingStateClaimsRef.current;
    const settled = (threadId: string): boolean => !inFlight.has(threadId);
    setPaneCapture((current) => {
      if (current === null) return current;
      if (!settled(current.focusId)) return current;
      const rebuilt = captureThreadAttention(current.focusId, current.origin);
      return capturesEqual(rebuilt, current) ? current : rebuilt;
    });
    // The hover captures live in refs (issue #186): re-resolve them in place
    // and force ONE rebuild only when the settled placement actually moved
    // (a gesture wrote a new lane). A pass that reproduces every capture is a
    // no-op, so a data refresh does not re-render the board through this path.
    let hoverChanged = false;
    const hover = hoverCapturesRef.current;
    for (const [threadId, capture] of hover) {
      if (!settled(threadId)) continue;
      const rebuilt = captureThreadAttention(threadId, capture.origin);
      if (rebuilt !== null && capturesEqual(rebuilt, capture)) continue;
      hoverChanged = true;
      if (rebuilt !== null) hover.set(threadId, rebuilt);
      else hover.delete(threadId);
    }
    setPaneLaneCapture((current) => {
      if (current === null) return current;
      if (!settled(current.focusId)) return current;
      const input = attentionInputRef.current;
      if (input === null || !input.parent || input.parentLanes === null) return current;
      const rebuilt = laneCaptureOf(input.parentLanes, current.focusId, {
        origin: current.origin,
        capturedAt: current.capturedAt,
      });
      return rebuilt !== null && rebuilt.laneId === current.laneId && rebuilt.laneIndex === current.laneIndex
        ? current
        : rebuilt ?? null;
    });
    let hoverLaneChanged = false;
    const input = attentionInputRef.current;
    const hoverLanes = hoverLaneCapturesRef.current;
    if (input !== null && input.parent && input.parentLanes !== null) {
      for (const [threadId, capture] of hoverLanes) {
        if (!settled(threadId)) continue;
        const rebuilt = laneCaptureOf(input.parentLanes, threadId, {
          origin: capture.origin,
          capturedAt: capture.capturedAt,
        });
        if (rebuilt === null) {
          hoverLanes.delete(threadId);
          hoverLaneChanged = true;
          continue;
        }
        if (
          rebuilt.laneId !== capture.laneId ||
          rebuilt.laneIndex !== capture.laneIndex ||
          rebuilt.row?.id !== capture.row?.id ||
          rebuilt.row?.index !== capture.row?.index
        ) {
          hoverLanes.set(threadId, rebuilt);
          hoverLaneChanged = true;
        }
      }
    }
    if (hoverChanged || hoverLaneChanged) {
      setHoverRebuildEpoch((epoch) => epoch + 1);
    }
  }, [captureThreadAttention, ranks, doneIds, threads, groupBy, paneCapture, paneLaneCapture]);

  // The old collapsed-family auto-expand is gone: an attention child now
  // un-nests (nesting.ts `childPlacement`) and surfaces as its own card
  // while the folded rows stay folded, so there is no expansion to fire and
  // the persisted collapse never fights the surfacing.

  // Sweep eligibility per sweepable column, computed from the current board
  // data. Arming (in armSweepFor) captures this list at arm time; while a
  // sweep is armed the FROZEN list is what Board displays and what confirm
  // applies — the live recompute is only for the next arm. Only the
  // aged-out arms (Done, A-while-ago) pre-select their past-threshold
  // candidates; Pinned, Unread, and the fresher idle buckets arm empty
  // (sweepArmPreselects) and the operator curates by clicking cards.
  //
  // Sweep-family contract: a thread with ≥1 live (non-archived) child is
  // never sweep-eligible in either aged-out arm; children stay eligible
  // independently. The parent set comes from the full live list, not the
  // column, so cross-column and flat-mode families are covered alike.
  const liveChildParentIds = useMemo(() => {
    const parents = new Set<string>();
    for (const thread of liveThreads) {
      if (thread.parentThreadId !== null) parents.add(thread.parentThreadId);
    }
    return parents;
  }, [liveThreads]);

  // ONE eligibility law for every sweep surface: the Focus view calls this
  // with each column's own threads, the Parent view with a row's cards
  // gathered across every lane (laneRowThreads) and narrowed to the cards the
  // layout renders. Same predicates, same config, same exclusions — so a
  // thread sweepable in one view is sweepable in the other, and one excluded
  // for a pinned/attention/live reason is excluded identically.
  const sweepCandidatesAmong = useCallback(
    (scopeId: string, threads: readonly PluginSidebarThread[]): readonly string[] => {
      const kind = sweepColumnKind(scopeId);
      if (kind === null) return [];
      const now = Date.now();
      // A snoozed thread sleeps through sweeps too: the wake is the whole
      // point of the snooze, so its card is not a sweep candidate — on any
      // arm, aged-out or manually curated (the server-side sweep skips
      // snoozed facts the same way).
      const sweepable = threads.filter(
        (candidate) => !snoozedIds.has(candidate.id),
      );
      switch (kind) {
        case "done":
          return sweepCandidatesForDoneColumn(
            sweepable,
            doneIds,
            doneAgeSource,
            { doneArchiveMs: sweepConfig.doneArchiveMs },
            now,
            liveChildParentIds,
          );
        case "idle-bucket":
          return sweepArmPreselects(scopeId)
            ? sweepCandidatesForIdleColumn(
                sweepable,
                doneIds,
                { idleArchiveMs: sweepConfig.idleArchiveMs, kept: idleKept },
                now,
                liveChildParentIds,
                errorAckIds,
              )
            : [];
        // Manual arms: arming enters sweep mode with nothing selected; the
        // operator curates the sweep by clicking cards.
        case "pinned":
        case "unread":
          return [];
        default:
          return [];
      }
    },
    [doneIds, doneAgeSource, idleKept, liveChildParentIds, snoozedIds, sweepConfig, errorAckIds],
  );

  // The Focus view's sweep, per COLUMN, over the cards the lane RENDERS
  // (`renderedIds`, which the board hands in): a member hidden inside a
  // folded group box has no card to highlight or click away, so it is outside
  // the scope. A lane that hides nothing passes every thread it holds.
  const sweepCandidatesFor = useCallback(
    (columnId: string, renderedIds: readonly string[]): readonly string[] => {
      const column = columns.find((candidate) => candidate.id === columnId);
      if (column === undefined) return [];
      const rendered = new Set(renderedIds);
      return sweepCandidatesAmong(
        columnId,
        column.threads.filter((thread) => rendered.has(thread.id)),
      );
    },
    [columns, sweepCandidatesAmong],
  );

  // The Parent view's sweep, per ROW: the same law over the row's cards that
  // the layout renders across every family lane (a card behind a lane's
  // "+N more" chip is not among them). A row exists on every lane, so this is
  // a union; a row that holds nothing sweepable still arms (manual sweep
  // mode), exactly as an empty Focus column does.
  const parentLaneSweepCandidatesFor = useCallback(
    (rowId: string, renderedIds: readonly string[]): readonly string[] => {
      if (parentLanes === null) return [];
      const rendered = new Set(renderedIds);
      return sweepCandidatesAmong(
        rowId,
        laneRowThreads(parentLanes, rowId).filter((thread) => rendered.has(thread.id)),
      );
    },
    [parentLanes, sweepCandidatesAmong],
  );


  // A Done-column projection card (a live family's Done card) cannot join a
  // sweep either: it is a rendering of a live parent, not a done thread.
  const doneProjectionParentIds = useMemo(
    () => new Set(assembly?.doneChildrenByParent.keys() ?? []),
    [assembly],
  );
  const sweepBlockedIds = useMemo(
    () => new Set([...liveChildParentIds, ...doneProjectionParentIds]),
    [liveChildParentIds, doneProjectionParentIds],
  );

  const armSweepFor = useCallback(
    (columnId: string, renderedIds: readonly string[]) => {
      // A running sweep owns the gesture: no re-arming mid-run. And a
      // non-sweepable column never arms — the pill is its only door, and
      // that pill exists only on sweepable lanes.
      if (sweepRun !== null) return;
      if (sweepColumnKind(columnId) === null) return;
      setArmedSweep(armSweep(columnId, sweepCandidatesFor(columnId, renderedIds)));
    },
    [sweepCandidatesFor, sweepRun],
  );

  // The Parent view's arm: the same gesture over the row's rendered cards
  // across every lane. The row id is the armed scope, so the Focus board's
  // confirm, toggle, range, cancel, and undo paths serve this arm unchanged —
  // one armed sweep, two boards that can show it.
  const armParentLaneSweepFor = useCallback(
    (rowId: string, renderedIds: readonly string[]) => {
      if (sweepRun !== null) return;
      if (sweepColumnKind(rowId) === null) return;
      setArmedSweep(armSweep(rowId, parentLaneSweepCandidatesFor(rowId, renderedIds)));
    },
    [parentLaneSweepCandidatesFor, sweepRun],
  );

  // visibleRefKey is a sorted, comma-joined snapshot ("owner/repo#42,...").
  // Safe to join: repo slugs cannot contain commas or hashes. It doubles as
  // the effect dependency (cheap string equality) and is re-parsed below.
  const visibleRefKey = useMemo(
    () =>
      liveThreads
        .flatMap((thread) => {
          const repoBase = repoBaseByProject[thread.projectId];
          const repo = repoBase === undefined ? null : resolveRepoSlug(repoBase);
          const branch = thread.environment?.branchName ?? thread.host?.name ?? "";
          // Text refs group under the thread's project repo; the board's own
          // links carry their repo slug, so a link still batches a status
          // lookup even when the project remote is not GitHub.
          return repo === null
            ? linkedRefKeys(linksByThread[thread.id])
            : [
                ...findTicketRefs(thread.displayTitle, { extraText: branch })
                  .filter((ref) => ref.number !== undefined)
                  .map((ref) => `${repo}#${ref.number}`),
                ...linkedRefKeys(linksByThread[thread.id]),
              ];
        })
        .sort()
        .join(","),
    [liveThreads, repoBaseByProject, linksByThread],
  );
  // The operator-moment fingerprint for the chip snapshot (issue #205):
  // pane open/close — the board's OWN open thread or the focused native
  // pane's, whichever the board is following — a card's lane (threadState
  // under the current error acks), and every display container's order —
  // the assembled columns, the nested and done child rows, and the parent
  // view's lanes. A lane transition or a re-sort changes the join, so the
  // hook refetches with the ref set unchanged; a fingerprint-equal render
  // (the common case) borrows the settled snapshot. "" mirrors the empty
  // ref set. The term skips under the covered sheet (issue #406): opening
  // and closing the pane behind the opaque sheet changes nothing any card
  // paints, but the term's flip refetched the whole snapshot — every open
  // and close paid its own tracker_status wave plus two whole-board
  // comparator sweeps on it. The poll, the focus catch-up, and the card's
  // state and order terms keep the dots live underneath.
  const chipRepaintSignal = useMemo(() => {
    if (visibleRefKey === "") return "";
    const parts: string[] = [];
    if (!paneCoversBoard) parts.push(`pane:${boardActiveThreadId ?? "closed"}`);
    const paint = (thread: PluginSidebarThread) => {
      parts.push(
        `${thread.id}:${threadState(thread, errorAckIds)}${doneIds.has(thread.id) ? ":done" : ""}`,
      );
    };
    for (const column of columns) {
      parts.push(`col:${column.id}`);
      for (const thread of column.threads) paint(thread);
    }
    nestedChildrenByParent.forEach((children, parentId) => {
      parts.push(`nested:${parentId}`);
      for (const thread of children) paint(thread);
    });
    const doneRowsByParent = assembly?.doneChildrenByParent ?? EMPTY_NESTED;
    doneRowsByParent.forEach((children, parentId) => {
      parts.push(`doneRow:${parentId}`);
      for (const thread of children) paint(thread);
    });
    if (parentLanes !== null) {
      for (const lane of parentLanes) {
        parts.push(`lane:${lane.id}`);
        for (const row of lane.rows) {
          parts.push(`row:${row.id}`);
          for (const thread of row.threads) paint(thread);
        }
      }
    }
    return parts.join(",");
  }, [visibleRefKey, columns, nestedChildrenByParent, parentLanes, boardActiveThreadId, errorAckIds, doneIds, assembly, paneCoversBoard]);
  // Text-ref hrefs across visible threads, the tracker_validate batch (the
  // chip rule: a #N/URL in text chips only when the item is confirmed).
  // Sorted-join mirrors visibleRefKey: cheap string equality as the effect
  // dep, safe join (https hrefs carry no commas).
  const textRefHrefsKey = useMemo(
    () =>
      Array.from(
        new Set(
          liveThreads.flatMap((thread) => {
            const repoBase = repoBaseByProject[thread.projectId];
            const branch = thread.environment?.branchName ?? thread.host?.name ?? "";
            return findTicketRefs(thread.displayTitle, {
              extraText: branch,
              ...(repoBase !== undefined ? { repoHrefBase: repoBase } : {}),
            })
              .map((ref) => ref.href)
              .filter((href): href is string => href !== undefined);
          }),
        ),
      )
        .sort()
        .join(","),
    [liveThreads, repoBaseByProject],
  );
  useEffect(() => {
    if (textRefHrefsKey === "") {
      setValidatedHrefs(new Set());
      return;
    }
    // The load's first validation rides idle (issue #373's attribution — the
    // validate landing was the post-paint churn's visible companion to the
    // status fetch): before the FIRST verdict set has landed, the fetch
    // schedules through the idle seam and its hard fallback ceiling; once a
    // verdict set has landed, a key change fetches immediately. A clear (the
    // empty key) is not a landing, so the load's own key churn rides the gate
    // whole; a failed validate never counts as landed, so the next trigger
    // still retries.
    let cancelled = false;
    const urls = textRefHrefsKey.split(",");
    const pendingCancels = new Set<() => void>();
    const fetchValidate = () => {
      rpc.call("tracker_validate", { urls }).then(
        (result) => {
          if (cancelled) return;
          validatedHrefsLandedRef.current = true;
          setValidatedHrefs(
            new Set(
              Object.entries(result.results)
                .filter(([, verdict]) => verdict.confirmed)
                .map(([url]) => url),
            ),
          );
        },
        () => {}, // Validation optional; an empty set just holds text chips back.
      );
    };
    if (validatedHrefsLandedRef.current) {
      fetchValidate();
    } else {
      const cancel = scheduleIdleCallback(fetchValidate);
      pendingCancels.add(cancel);
    }
    return () => {
      cancelled = true;
      for (const cancel of pendingCancels) cancel();
      pendingCancels.clear();
    };
  }, [rpc, textRefHrefsKey]);
  // Live tracker status for ticket chips. Batched: one RPC per visible-ref
  // snapshot (numeric refs grouped per repo), re-fetched when the visible
  // ref set changes, on a poll interval, on window focus, and on an
  // operator-moment bump (the repaint fingerprint below — no per-card
  // calls). Failures degrade to "no status known"; the board never breaks
  // on this path.
  const ticketStatuses = useTicketStatuses({ rpc, visibleRefKey, refreshSignal: chipRepaintSignal });

  const statusFor = useCallback(
    (repo: string | null, number: number | undefined) => {
      if (repo === null || number === undefined) return undefined;
      return ticketStatuses[repo]?.[number];
    },
    [ticketStatuses],
  );

  // Live token burn rates for the working dots' pulse (issue #279): one poll
  // for the whole board, nothing while the document is hidden. The lookup is a
  // per-id prop like `statusFor` above, and the card comparator probes its
  // results, so a poll only repaints the cards whose dots actually changed.
  const pulseRates = usePulseRates({ rpc });
  const pulseRateFor = useCallback(
    (threadId: string) => pulseRates.get(threadId),
    [pulseRates],
  );

  const anyFilterActive =
    filter.projects.size > 0 ||
    filter.providers.size > 0 ||
    filter.states.size > 0 ||
    (filter.groups?.size ?? 0) > 0 ||
    filter.familyRootId !== undefined ||
    searchActive;
  // The family scope's chip label (issue #170): the scoped family root's
  // own display title. A stale root (the family is gone) reads "Unknown
  // family" — the chip stays visible so the scope stays clearable.
  const familyScopeLabel = filter.familyRootId === undefined
    ? undefined
    : (sidebarThreads.find((thread) => thread.id === filter.familyRootId)?.displayTitle ??
      "Unknown family");
  // The board's own new-thread composer: a modal over the board and pane, so
  // composing never leaves the surface and bb's new-thread window stays out
  // of the way. The nonce re-focuses the composer editor on every open.
  const [newThreadOpen, setNewThreadOpen] = useState(false);
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  // The thread the composer will spawn a child of, or null for a plain
  // root thread: the "New child thread…" menu actions set it, the toolbar's
  // New Thread clears it. Held as an id, not a thread row — the sidebar
  // cache can refresh underneath and the title resolves fresh at render.
  const [newThreadParentId, setNewThreadParentId] = useState<string | null>(null);
  // The group the composer will spawn INTO and tag the result with ("New
  // thread in group…"): a preset like the parent-child one — the two are
  // mutually exclusive (each opener clears the other).
  const [newThreadGroupId, setNewThreadGroupId] = useState<string | null>(null);
  // The group preset's majority seed (lib/group-spawn-seed): the members'
  // most common project and provider/model pair, resolved by the effect
  // below. Undefined while loading or when no member voted.
  const [newThreadGroupSeed, setNewThreadGroupSeed] = useState<GroupSpawnSeed | undefined>(undefined);
  const openNewThread = useCallback(() => {
    setComposerFocusRequest((nonce) => nonce + 1);
    setNewThreadParentId(null);
    setNewThreadGroupId(null);
    setNewThreadGroupSeed(undefined);
    setNewThreadOpen(true);
  }, []);
  // The child-spawn entry point the card and pane menus share: same composer,
  // same pane-open flow after the spawn, just preset to nest the result
  // under the acted-on thread.
  const openNewChildThread = useCallback((threadId: string) => {
    setComposerFocusRequest((nonce) => nonce + 1);
    setNewThreadParentId(threadId);
    setNewThreadGroupId(null);
    setNewThreadGroupSeed(undefined);
    setNewThreadOpen(true);
  }, []);
  // The group-spawn entry point (the group box context menu): same composer,
  // preset to tag the result into the acted-on group.
  const openNewThreadInGroup = useCallback((groupId: string) => {
    setComposerFocusRequest((nonce) => nonce + 1);
    setNewThreadParentId(null);
    setNewThreadGroupId(groupId);
    setNewThreadGroupSeed(undefined);
    setNewThreadOpen(true);
  }, []);
  // The composer dialog's "will nest under" hint names where the card will
  // RENDER (issue #120): the display index carries the real edge through the
  // grandchild tier (a child-row preset nests there now), but a thread whose
  // own row is already a sub-row (display depth ≥ 2) shows its spawned thread
  // beside its siblings under the family root — promise where it lands. A
  // parent that left the board (deleted) while the modal is open falls back
  // to its id — the spelling degrades, the spawn still carries the parent.
  const newThreadParent = useMemo(() => {
    if (newThreadParentId === null) return undefined;
    return threads.find((candidate) => candidate.id === newThreadParentId);
  }, [newThreadParentId, threads]);
  const newThreadNest = useMemo(() => {
    if (newThreadParentId === null) return undefined;
    const parent = newThreadParent;
    const parentTitle = parent === undefined ? newThreadParentId : parent.displayTitle;
    const fallback = { nestTitle: parentTitle, spawnParentTitle: undefined as string | undefined };
    if (parent === undefined) return fallback;
    // Display chain walk: two or more displayed edges above the preset
    // parent mean its row is a sub-row tier; the spawned thread's row lands
    // under the family root, and the hint carries the spawn truth beside it.
    const first = familyIndex.parentOf.get(parent.id);
    if (first === undefined) return fallback;
    if (familyIndex.parentOf.get(first) === undefined) return fallback;
    let cursor = familyIndex.parentOf.get(first) as string;
    while (true) {
      const next = familyIndex.parentOf.get(cursor);
      if (next === undefined) break;
      cursor = next;
    }
    const root = threads.find((candidate) => candidate.id === cursor);
    return {
      nestTitle: root === undefined ? cursor : root.displayTitle,
      spawnParentTitle: parent.displayTitle,
    };
  }, [newThreadParentId, newThreadParent, familyIndex, threads]);
  const newThreadParentTitle = newThreadNest?.nestTitle;
  // The composer's project seed (lib/new-thread-seed): a child preset copies
  // its PARENT'S project, so the family keeps landing in one place; a group
  // preset copies the MEMBERS' MAJORITY project (the group's spawn seed) the
  // same way — a preset's copy beats the filter either way; without a preset
  // the rungs descend the ladder — the single filter-selected
  // project, then the board's unanimous project (the threads already here),
  // then the project this board's composer last spawned into (remembered,
  // plugin-scoped localStorage). Only a LOADED picker list may reject a
  // derived or remembered id — a slow project query never wipes the memory,
  // and the composer re-seeds on prop change when the list heals.
  const rememberedProjectKey = rememberedProjectStorageKey(pluginId);
  const [rememberedProjectId, setRememberedProjectId] = useState<
    string | undefined
  >(() => parseRememberedProjectStored(window.localStorage.getItem(rememberedProjectKey)));
  const newThreadProjectId = useMemo(
    () =>
      newThreadSeedProjectId({
        parentProjectId:
          newThreadGroupId !== null
            ? newThreadGroupSeed?.projectId
            : newThreadParent?.projectId,
        filterProjectId:
          filter.projects.size === 1 ? [...filter.projects][0] : undefined,
        derivedProjectId: newThreadDerivedProjectId(
          searched
            .filter((thread) => !thread.isArchived)
            .map((thread) => thread.projectId),
        ),
        rememberedProjectId,
        personalProjectId: projects.find((project) => project.isPersonal)?.id,
        knownProjectIds: projects.map((project) => project.id),
        knownProjectsLoaded: sidebarStatus === "ready",
      }),
    [newThreadParent, newThreadGroupId, newThreadGroupSeed, filter.projects, searched, rememberedProjectId, projects, sidebarStatus],
  );
  // The composer's environment seed (lib/new-thread-seed's full ladder): a
  // parent whose checkout is a worktree seeds the `reuse` variant so the
  // child starts in the parent's checkout (plain/unknown checkouts express
  // nothing from a row); otherwise the remembered-ENVIRONMENT rung — the
  // environment the composer resolved on the picked project's last
  // successful spawn (e.g. the "(new) worktree" pick), keyed per project in
  // plugin-scoped localStorage so a `reuse` memory of project A never seeds
  // project B. No project resolved: no memory read either — the environment
  // memory is a companion to the project memory, never a stand-alone pick.
  const rememberedEnvironmentsKey = rememberedEnvironmentStorageKey(pluginId);
  const [rememberedEnvironments, setRememberedEnvironments] = useState<
    Record<string, NewThreadEnvironmentArgs> | undefined
  >(() =>
    parseRememberedEnvironmentStored(
      window.localStorage.getItem(rememberedEnvironmentsKey),
    ),
  );
  // The write path merges from this mirror, so the callback can stay free of
  // stale-map closures regardless of how often it re-creates.
  const rememberedEnvironmentsRef = useRef(rememberedEnvironments);
  rememberedEnvironmentsRef.current = rememberedEnvironments;
  const rememberSpawnEnvironment = useCallback(
    (projectId: string, environment: NewThreadEnvironmentArgs) => {
      const next = {
        ...(rememberedEnvironmentsRef.current ?? {}),
        [projectId]: environment,
      };
      window.localStorage.setItem(
        rememberedEnvironmentsKey,
        rememberedEnvironmentStoredValue(next),
      );
      setRememberedEnvironments(next);
    },
    [rememberedEnvironmentsKey],
  );
  const newThreadEnvironmentSeed = useMemo(
    () =>
      newThreadSeedEnvironmentForProject({
        parentEnvironment: newThreadParent?.environment,
        rememberedEnvironment:
          newThreadProjectId !== undefined
            ? rememberedEnvironments?.[newThreadProjectId]
            : undefined,
      }),
    [newThreadParent, newThreadProjectId, rememberedEnvironments],
  );
  // The group preset's seed fetch: the members' votes (project + provider
  // from each row; model from the SDK's resolved defaultExecutionOptions —
  // the same chain the server's autotitle probe clones a spawn from),
  // majority-voted by lib/group-spawn-seed. A member that resolves nothing
  // casts no vote; a fetch failure leaves the composer's own defaults in
  // charge — a failed seed must not block the composer from opening. The
  // preset runs only while the modal is open; a closed modal clears it.
  useEffect(() => {
    if (!newThreadOpen || newThreadGroupId === null) {
      setNewThreadGroupSeed(undefined);
      return;
    }
    let cancelled = false;
    const members = threads.filter(
      (candidate) =>
        !candidate.isArchived && groupAssignments[candidate.id] === newThreadGroupId,
    );
    void Promise.all(
      members.map(async (member) => {
        let model: string | null = null;
        try {
          const options = await sdk.threads.defaultExecutionOptions({ threadId: member.id });
          model = options?.model ?? null;
        } catch {
          model = null; // a member that cannot resolve casts no vote
        }
        return {
          projectId: member.projectId,
          providerId: member.providerId,
          model,
        };
      }),
    ).then((votes) => {
      if (!cancelled) setNewThreadGroupSeed(majorityGroupSpawnSeed(votes));
    });
    return () => {
      cancelled = true;
    };
  }, [newThreadOpen, newThreadGroupId, threads, groupAssignments, sdk]);
  // Expand ("maximize") the board composer into bb's main new-thread view:
  // the seeds and the composer's stored prompt text ride along, the main
  // view focuses the prompt, and the board's own draft is KEPT — a maximize
  // is a close, not a spawn (lib/compose-maximize). A child preset cannot
  // follow — the main view cannot spawn a nested thread — so the modal only
  // gets the maximize button while no child preset is armed.
  const maximizeNewThread = useCallback(() => {
    maximizeComposerToMainView({
      navigate,
      storage: window.localStorage,
      projectId: newThreadProjectId,
      // The main view's hand-off only carries the `reuse` variant (an
      // environment id); a remembered `(new) worktree` pick has no id to
      // transfer, so the main view keeps its own environment default.
      environmentId:
        newThreadEnvironmentSeed?.type === "reuse"
          ? newThreadEnvironmentSeed.environmentId
          : undefined,
    });
    setNewThreadOpen(false);
  }, [navigate, newThreadProjectId, newThreadEnvironmentSeed]);
  // A freshly spawned thread is not in the sidebar cache on the tick the
  // pane route opens, and the pane only renders for a resolvable thread.
  // The spawn result stands in until the cache carries the thread (this row
  // then clears and the cached thread — with live status — wins).
  const [provisionalSpawn, setProvisionalSpawn] = useState<{
    id: string;
    displayTitle: string;
    status: ThreadPaneThread["status"];
  } | null>(null);
  useEffect(() => {
    if (
      provisionalSpawn !== null &&
      sidebarThreads.some((thread) => thread.id === provisionalSpawn.id)
    ) {
      setProvisionalSpawn(null);
    }
  }, [sidebarThreads, provisionalSpawn]);
  // Keep-and-dim retains a passing family's non-matching members (and any
  // archived riders) in `searched`; the toolbar's count names only the live
  // threads that matched the filters, never the dimmed context.
  const boardCount = useMemo(
    () => matchedThreadCount(searched, dimmedIds),
    [searched, dimmedIds],
  );
  const emptyBecauseFiltered = liveThreads.length > 0 && boardCount === 0 && anyFilterActive;

  // The open pane's thread can vanish from the active view (archived,
  // deleted); the archived list keeps it resolvable so the pane stays open
  // with an Unarchive button. Only deletion closes the pane.
  // The open pane's thread can vanish from the active view (archived,
  // deleted); the archived list keeps it resolvable so the pane stays open
  // with an Unarchive button. Only deletion closes the pane.
  const openThreadActive = threads.find((thread) => thread.id === openThreadId) ?? null;
  const openThreadArchived =
    openThreadActive === null && openThreadId !== null
      ? (archivedThreads.find((thread) => thread.id === openThreadId) ?? null)
      : null;
  const personalProjectId = projects.find((project) => project.isPersonal)?.id;
  const openThread: ThreadPaneThread | null =
    openThreadActive !== null
      ? {
          id: openThreadActive.id,
          displayTitle: openThreadActive.displayTitle,
          status: openThreadActive.status,
          isUnread: openThreadActive.isUnread,
          isPinned: openThreadActive.isPinned,
          href: openThreadActive.href,
          context: paneContextInfo(openThreadActive, {
            personalProjectId,
            projects,
          }),
        }
      : openThreadArchived !== null
        ? {
            id: openThreadArchived.id,
            displayTitle:
              openThreadArchived.title ?? openThreadArchived.titleFallback ?? openThreadArchived.id,
            status: "idle",
            isUnread: false,
            isPinned: false,
            // Older stored archived rows predate href; the app-relative
            // thread route is the same URL the sidebar row carries.
            href: openThreadArchived.href ?? `/threads/${openThreadArchived.id}`,
          }
        : provisionalSpawn !== null && provisionalSpawn.id === openThreadId
          ? {
              id: provisionalSpawn.id,
              displayTitle: provisionalSpawn.displayTitle,
              status: provisionalSpawn.status,
              isUnread: false,
              isPinned: false,
              href: `/threads/${provisionalSpawn.id}`,
            }
          : null;

  const openThreadIsArchived =
    openThreadId === null
      ? false
      : (threads.some(
          (thread) => thread.id === openThreadId && !thread.isArchived,
        )
          ? false
          : archivedThreads.some((thread) => thread.id === openThreadId));

  // Both board shortcuts are document listeners, and a document listener
  // hears every pane's typing. They are armed only while the board's own pane
  // is the focused pane in the host's split layout, so each one reads the
  // panel element and the latest layout at keystroke time rather than being
  // re-armed on every focus change (lib/shortcut-ownership.ts carries the
  // rule: the panel's pane container names the board's pane, and the layout
  // names the focused one). The in-board pane's `openThread` gate still drops
  // the New Thread key while that pane is open.

  // "/" is the board's search gesture, live only with no pane open (the
  // pane's chat input owns keystrokes while it is up).
  const searchInputRef = useRef<HTMLInputElement>(null);
  useSearchFocusOnSlash({
    enabled: openThread === null,
    searchInputRef,
    panelRef,
    splitLayoutRef,
  });

  // The configured New Thread shortcut key, live only from the overview
  // board with no pane open (the hotkey's guards own the rest: the focused
  // pane, editable targets, dialogs, modifier chords). While the composer
  // itself is open the hotkey drops, so a stray second press cannot reseed
  // the preset.
  useNewThreadComposerShortcut({
    enabled: openThread === null && !newThreadOpen,
    hotkey: newThreadShortcutKey ?? "",
    onActivate: openNewThread,
    panelRef,
    splitLayoutRef,
  });

  // Opening (or switching) a pane pushes a panel route, so every pane is one
  // history entry and the back arrow walks back through the cards the user
  // opened — reopening a trail of panes they lost track of. Closing replaces
  // instead, so × / Escape do not multiply entries. A failed push (host route
  // owner unavailable — older bb, exotic embeds) falls back to the pane still
  // opening locally, which keeps the board usable without URL state.
  //
  // This is the PRIMITIVE, not the way in. It renders the thread in the
  // board's own in-panel pane and decides nothing about where a thread
  // should open — not the operator's answer, not the host fallbacks. Every
  // gesture that opens a thread for interaction goes through
  // `openThreadForInteraction` below, which owns those decisions and calls
  // this only for the in-panel outcome. A new caller reaches for that
  // handler instead; if it seems to need this function directly, the
  // decision it is trying to skip belongs in the handler.
  const openThreadCard = useCallback(
    (threadId: string) => {
      pushedThreadIdRef.current = threadId;
      const rejected = pushRejected(() =>
        navigate.toPluginPanel(PANEL_PATH, {
          subPath: paneSubPathFor(threadId),
        }),
      );
      // The attention freeze: the pane's card captures its rendered
      // placement (lane, slot, family lane, lane view) at open time.
      capturePaneAttention(threadId);
      // The ref comparison (not the openThreadId dep): identity stability
      // keeps the Board prop's handoff quiet across pane flips (issue #406).
      if (rejected && openThreadIdRef.current !== threadId) {
        // Without a working history integration the subPath never changes, so
        // open locally: the pane opens now and closes via onClose below.
        setFallbackPaneThreadId(threadId);
      }
    },
    [navigate, capturePaneAttention],
  );

  // Loading a thread for interaction: the board's ONE routing entry. A card
  // click, a card menu's Open thread, a nested child row, a reference chip, a
  // thread the composer just spawned — every gesture that means "put this
  // thread in front of me" asks here, and nothing decides a surface on its
  // own. The bug that made this the only door (reported 2026-11-20): the New
  // Thread modal's own spawn path called the in-panel primitive directly, so a
  // thread created inside the board always landed in the board's pane and the
  // operator's answer to "where should threads open" was ignored.
  //
  // What the handler owns, in this order:
  //
  // 0. The operator's stored answer (lib/thread-open-target.ts). "panel" is
  //    the whole path: the board's own in-panel pane, and the host's opener is
  //    never asked, so a window that could split stays one pane. It is a gate
  //    on the shipped branches below, not a second switch beside them: with
  //    "beside", every host fallback still applies.
  // 1. The refusals: bb's pane cap (the opener would replace the FOCUSED pane,
  //    which at the cap can be the board itself), a compact viewport (the
  //    opener plainly navigates), a host known older than 0.50 (no layout to
  //    split), and a window with splits off (the ask's dance keeps the thread
  //    on screen when the host cannot split).
  // 2. The split pane the board already owns: focus it, and replace the thread
  //    in it when the gesture names another one. Ownership is the PANE ID (the
  //    operator's ruling of 2026-11-24, dec_okjt7e62rg2x): a recorded pane the
  //    live layout still holds is the board's whatever it shows, so the click
  //    replaces in it rather than buying another pane. Only a record whose pane
  //    is gone (or one naming the board's own pane) asks the host for a fresh
  //    pane beside the board and adopts it (lib/native-fresh-pane.ts) instead
  //    of retreating into the board's own in-panel pane.
  //    The focus step differs by what the pane shows: a thread is focused by
  //    opening it, a page by pressing the pane's own container
  //    (lib/native-pane-focus.ts). Either way the landing waits for the layout
  //    to show the focus moved, because a navigation while the board is still
  //    focused replaces the board.
  // 3. The two side effects the outcomes need: the attention freeze for a
  //    native pane (the in-panel primitive captures its own, because the
  //    pane's placement freeze belongs with the pane that reads it) and, for
  //    an UNREAD target, the one-shot reveal claim.
  //
  // The native placement's three questions live in the steps above, with
  // lib/native-one-pane-dance.ts carrying the one-pane measurement and
  // lib/native-pane-ownership.ts the host facts and their probes.
  const openThreadForInteraction = useCallback(
    (threadId: string) => {
      // A gesture aimed at an UNREAD thread relocates that card: bb marks a
      // thread read as its pane opens, and under the status grouping that
      // state flip re-lanes the card at once into its idle bucket
      // (components/grouping.ts `frozenLaneHolds`, issue #338) — a lane the
      // board can be scrolled far away from. Arm the one-shot reveal claim
      // here, at the gesture and not at the write: the read write lands in a
      // LATER commit than the gesture, so the claim is what makes the board
      // follow the card once it has actually moved (the same mechanism, and
      // the same reason, as the card menu's Pin/Done/Read entries).
      //
      // The claim carries the relocation for every open shape. A desktop
      // click beside a native pane keeps the board's active card, and the
      // board's own keep-in-view effect follows it there; the phone's covered
      // sheet deliberately hands Board `activeThreadId={null}` (the quiet-open
      // work), so only the claim can follow the card behind the sheet — the
      // operator lifts it onto a board already showing the card they opened
      // (reported 2026-11-18).
      const clicked = liveThreadsRef.current.find((thread) => thread.id === threadId);
      if (clicked?.isUnread === true) {
        pendingStateClaimsRef.current.set(threadId, { field: "isUnread", value: false });
      }
      const layout = splitLayoutRef.current;
      const debug = nativeOpenDebugRef.current;
      const trace = (branch: string, extra: Record<string, unknown> = {}) =>
        traceNativeOpen(debug, {
          threadId,
          branch,
          compactViewport: compactViewportRef.current,
          layout: splitLayoutTrace(layout),
          record: boardNativePaneRef.current,
          ...extra,
        });
      // The focus step of a replace, in the two shapes a pane has. A pane
      // showing a thread is focused by opening that thread: the host's opener
      // focuses the pane that already holds it, which is the lever this click
      // has always used. A pane showing NO thread (a route page) has nothing to
      // open, so its own container takes a press — the lever
      // scripts/screenshot/probe-pane-focus-lever.mjs measured on the installed
      // host (lib/native-pane-focus.ts carries the table).
      //
      // False means the focus cannot land: no thread to open AND no container
      // to press. The caller must not navigate on that answer.
      const focusBoardNativePane = (
        paneId: string,
        shownThreadId: string | null,
      ): boolean => {
        if (shownThreadId !== null) {
          actions.open(shownThreadId, { split: true });
          return true;
        }
        return pressPaneContainer(document, paneId) === "pressed";
      };
      // The one fallback: the thread opens in the board's own pane, and the
      // record is dropped so the next click re-plans from what the host holds.
      // Never a navigation here: a navigation while the board is still the
      // focused pane makes bb replace the BOARD, which is the single outcome
      // this click must never ship.
      const abandonReplace = (intent: NativeReplaceIntent, branch: string): void => {
        if (replaceTimerRef.current !== null) {
          window.clearTimeout(replaceTimerRef.current);
          replaceTimerRef.current = null;
        }
        setNativeReplace((current) => (current === intent ? null : current));
        setBoardNativePane(null);
        trace(branch);
        openThreadCard(intent.threadId);
      };
      // 0. The operator's chosen surface (the setup dialog or either settings
      //    surface).
      if (openTargetRef.current === "panel") {
        trace("in-board: the operator chose the board panel");
        openThreadCard(threadId);
        return;
      }
      // The one host outcome the board never accepts: at bb's pane cap the
      // opener replaces the FOCUSED pane, so a stale layout would hand it the
      // board itself (lib/split-pane-cap.ts carries the rule and its probe).
      if (nativeOpenWouldEvictBoard(layout)) {
        trace("in-board: pane cap");
        openThreadCard(threadId);
        return;
      }
      capturePaneAttention(threadId);
      // 1. A window bb will not split: compact. The board's own pane is the
      //    only surface that keeps the board in place.
      if (compactViewportRef.current) {
        trace("in-board: compact viewport");
        openThreadCard(threadId);
        return;
      }
      // 1b. ONE pane. bb's plugin-facing layout is null here, but the window's
      //     own layout is not: it holds the board's pane, so the host's opener
      //     splits it and nothing unmounts (measured on the installed host,
      //     docs/screenshots/probe-split-dance/). The request asks for the
      //     split and arms a dance that outlives this component, in case the
      //     host has no layout to split and plainly navigates instead
      //     (lib/native-one-pane-dance.ts).
      //
      //     With the board's own pane already open, this request is a
      //     replacement in it (the shipped rule for that pane): the operator is
      //     reading two surfaces already, and a second one would duplicate the
      //     thread they just left.
      if (layout === null) {
        if (openThreadIdRef.current !== null) {
          trace("in-board: the board's pane is open");
          openThreadCard(threadId);
          return;
        }
        // 1c. A host KNOWN to be older than 0.50: its opener has no layout to
        //     split, so the ask is a plain navigation that unmounts the board
        //     and only the dance brings it back (0.49.0, the one-board-pane
        //     plan §4/§7 and docs/screenshots/probe-native-one-click/). Skip
        //     the ask and the dance there: the board's own pane is the state
        //     that host would have reached, without the unmount and the route
        //     rewrite in between. Anything but a known "no" still asks
        //     (lib/host-capabilities.ts `splitsFromOnePane`: a version not
        //     read is not an old host).
        if (hostCapsRef.current.splitsFromOnePane === "no") {
          trace("in-board: the host cannot split one pane");
          openThreadCard(threadId);
          return;
        }
        // A second request for the same thread while the ask is in flight:
        // one dance, one ask. The host's answer will settle the first one. An
        // ask armed by another branch (a fresh pane, a replacement) is
        // replaced instead: this click's window has no layout, so its own
        // answer is the one that has to be repaired.
        const inFlightAsk = onePaneDance.pending();
        if (
          inFlightAsk?.threadId === threadId &&
          (inFlightAsk.repair ?? "in-board-pane") === "in-board-pane"
        ) {
          trace("one-pane: the ask is already in flight");
          return;
        }
        trace("one-pane: asking the opener for the split");
        onePaneDance.begin({ threadId, subPath: paneSubPathFor(threadId) });
        // The split's ratio is the host's, not the request's. bb inserts a
        // fresh split at halves (the persisted atom's sizes land at
        // [0.5, 0.5] — measured on 0.50.1, the record in
        // docs/screenshots/probe-split-ratio/), and `open` takes placement
        // only: no size option exists on the SDK's sidebar surface or in bb's
        // CLI, so the board asks for the pane and never for its width. A host
        // release that grows the lever fails
        // tests/host-split-ratio-surface.test.ts, which is the signal to pass
        // it here.
        actions.open(threadId, { split: true });
        return;
      }
      // A second request while a replacement is still waiting for the host's
      // focus step: the record already names the requested thread, so the
      // layout no longer resolves it. Re-ask the focus (idempotent: the same
      // pane, the same lever) and let the first request land. Re-planning here
      // would read a layout that is mid-replacement and stack a pane. Cheap
      // insurance for a slow landing: the harness's host lands inside the
      // request's own flush, so only a live window reaches this.
      const inFlight = nativeReplaceRef.current;
      if (inFlight !== null && inFlight.threadId === threadId) {
        trace("focus: replacement in flight");
        focusBoardNativePane(inFlight.paneId, inFlight.from);
        return;
      }
      // 2. A pane Focus Board opened. Ownership is the PANE ID (the operator's
      //    ruling of 2026-11-24, dec_okjt7e62rg2x): a recorded pane the live
      //    layout still holds is the board's whatever it shows — another
      //    thread the operator navigated to, a page like Decisions, or none.
      //    The thread half of the record is advisory, and the board's own pane
      //    is refused there so this can never navigate into the board itself
      //    (lib/native-pane-ownership.ts carries the ruling, its measurement
      //    and its residual risk).
      //
      //    A record whose pane is GONE does not resolve, and neither does a
      //    record that named the board's own pane. That is not a reason to
      //    leave the native surface, which is exactly what it used to do: the
      //    click re-plans from the host's rendered truth and asks the opener
      //    for the CLICKED thread, which splits beside the board, then adopts
      //    the pane that appeared (lib/native-fresh-pane.ts carries the rule,
      //    the live trace, and why a pane that was already there is never
      //    claimed).
      const owned = resolveBoardNativePane(
        layout,
        boardNativePaneRef.current,
        boardPaneId(panelRef.current),
      );
      if (owned === null) {
        // The board's own pane is up: the operator is already reading two
        // surfaces in one pane, and a fresh native pane would make three.
        // Their reading continues there, which is the shipped rule for it.
        if (openThreadIdRef.current !== null) {
          trace("in-board: the board's pane is open");
          openThreadCard(threadId);
          return;
        }
        // The panes the window holds now: the ask may adopt a pane showing the
        // clicked thread that is NOT one of these, and never one that is.
        const priorPaneIds = layout.panes.map((pane) => pane.paneId);
        trace("fresh pane: asking the opener beside the board", { priorPaneIds });
        // The same split ask as the one-pane branch, made from a window with a
        // layout, so the host is even less likely to navigate. Armed anyway:
        // the host's opener can answer by replacing the whole page (its own
        // compact predicate, a layout it cannot place into), and that answer
        // destroys this panel before the fresh-pane settlement can run. The
        // guard's restore is the only continuation left (the operator's
        // 2026-11-24 report, "just navs whole page").
        onePaneDance.begin({
          threadId,
          subPath: paneSubPathFor(threadId),
          repair: "restore-only",
        });
        freshPaneAsk.begin({ threadId, priorPaneIds });
        actions.open(threadId, { split: true });
        return;
      }
      // 3a. The requested thread is already in Focus Board's pane: the host's
      //     opener focuses that pane and nothing moves. The record's advisory
      //     thread follows what the pane actually holds.
      if (owned.shownThreadId === threadId) {
        trace("focus: already in the board's pane", { paneId: owned.paneId });
        if (owned.shownThreadId !== owned.threadId) {
          setBoardNativePane({ paneId: owned.paneId, threadId });
        }
        actions.open(threadId, { split: true });
        return;
      }
      // 3b. Replace: the record is written FIRST, because bb re-creates this
      //     panel's subtree when the layout changes, so anything kept only in
      //     React state can be gone before the host answers. Then the focus
      //     step, then the landing (the effect below, once the layout shows the
      //     focus moved), then the deadline if it never does.
      trace("replace", {
        paneId: owned.paneId,
        from: owned.threadId,
        shownThreadId: owned.shownThreadId,
      });
      // The replacement's ask, armed with the guard for the same reason as the
      // fresh pane's: this click asks the host twice (focus the board's pane,
      // then navigate into it), and both asks can be answered by a whole-page
      // navigation. The component's own net below dies with the panel; the
      // guard's restore does not, and it accepts a navigation to either thread
      // this click asked for.
      onePaneDance.begin({
        threadId,
        subPath: paneSubPathFor(threadId),
        askedThreadIds:
          owned.shownThreadId === null
            ? [threadId]
            : [threadId, owned.shownThreadId],
        repair: "restore-only",
      });
      setBoardNativePane({ paneId: owned.paneId, threadId });
      nativeNavigationRef.current = null;
      const intent: NativeReplaceIntent = {
        paneId: owned.paneId,
        from: owned.shownThreadId,
        threadId,
      };
      setNativeReplace(intent);
      if (replaceTimerRef.current !== null) window.clearTimeout(replaceTimerRef.current);
      replaceTimerRef.current = window.setTimeout(() => {
        replaceTimerRef.current = null;
        if (nativeReplaceRef.current !== intent) return;
        // The net settles against what the host RENDERS, never against the
        // intent alone. The click asked the host for two things (focus the
        // board's pane, then a navigation it reconciles into that pane), and on
        // a window the size of the operator's board either one can land after
        // this net fires. Opening the board's own pane on the intent alone is
        // what produced the operator's 2026-11-24 screenshot: the native pane
        // took the clicked thread a moment later and the board's own pane was
        // already open, so one click left two thread surfaces on screen.
        const target =
          splitLayoutRef.current?.panes.find((pane) => pane.paneId === intent.paneId) ??
          null;
        if (target !== null && target.threadId === intent.threadId) {
          // Landed after all: keep the record (the pane shows the clicked
          // thread) and open nothing.
          setNativeReplace(null);
          trace("replace: landed after the net", { paneId: intent.paneId });
          return;
        }
        if (target !== null && nativeNavigationRef.current === intent) {
          // The host already has the landing navigation and owes its commit.
          // A second surface now would be the reported double pane, so leave
          // the wait to the landing effect: it clears the intent when the pane
          // shows the clicked thread. A later click replaces the intent, and a
          // pane that disappears settles in the fallback below.
          trace("replace: the host still owes the landing", { paneId: intent.paneId });
          return;
        }
        // The host never answered: it never focused the board's pane (so the
        // navigation was never issued), or the pane is gone. The board's own
        // pane is the one surface left, and the record is dropped so the next
        // click re-plans from what the host holds.
        abandonReplace(
          intent,
          target === null
            ? "in-board: the board's pane is gone"
            : "in-board: the host never focused the pane",
        );
      }, REPLACE_CONFIRM_MS);
      // The focus step, and the one case where there is none: the pane already
      // holds the focus, so the landing effect navigates on its next commit.
      if (!owned.isFocused && !focusBoardNativePane(owned.paneId, owned.shownThreadId)) {
        // No container to press (or no thread to open): the focus CANNOT land,
        // so navigating now would replace the still-focused pane — the board.
        // Give the gesture the board's own pane instead, and say why.
        abandonReplace(intent, "in-board: the pane cannot be focused");
      }
    },
    [
      actions,
      capturePaneAttention,
      openThreadCard,
      setBoardNativePane,
    ],
  );

  // The one-pane request's two continuations, handed to the dance module
  // (lib/native-one-pane-dance.ts). Both live outside this component's state
  // because the request destroys the panel when the host has no layout to
  // split: the in-panel opener needs a mounted board, so it is released on
  // unmount, while the route restore only needs the host's router, which
  // outlives the panel — that is the half that puts the board's route back.
  //
  // The dance's in-panel half is the handler's own fallback, so it is the one
  // place outside `openThreadForInteraction` that uses the primitive: the ask
  // has already been made and answered, and re-running the handler would plan
  // the split it is repairing.
  useEffect(() => {
    onePaneDanceHost.openBoardPane = (threadId) => openThreadCard(threadId);
    onePaneDanceHost.restoreBoardRoute = (subPath) => {
      navigate.toPluginPanel(PANEL_PATH, { subPath });
    };
    return () => {
      onePaneDanceHost.openBoardPane = null;
    };
  }, [navigate, openThreadCard]);
  // The one-pane click's split landing: the host created a pane for the
  // clicked thread while the board stayed mounted, so the record adopts it.
  // Without this the next click would have no pane of the board's to replace
  // and would open the board's own pane beside a pane the board already owns.
  useEffect(() => {
    const dance = onePaneDance.pending();
    if (dance === null) return;
    const pane =
      splitLayout?.panes.find((candidate) => candidate.threadId === dance.threadId) ??
      null;
    if (pane === null) return;
    if (!onePaneDance.noteThreadInPane(dance.threadId)) return;
    setBoardNativePane({ paneId: pane.paneId, threadId: dance.threadId });
    traceNativeOpen(nativeOpenDebugRef.current, {
      threadId: dance.threadId,
      branch: "one-pane: the host split",
      paneId: pane.paneId,
    });
  }, [splitLayout, setBoardNativePane]);
  // The fresh pane ask's consequences (lib/native-fresh-pane.ts). The ask is
  // made by the click, settled by this board on every layout change and on
  // mount (bb re-creates the panel's subtree when the split lands, so the
  // instance that reads it is often not the one that asked), and its outcome
  // decides the record: adopt the pane the host created, drop a record that
  // turned out to name the operator's own pane, or — a host that gave the
  // thread no pane — open the board's own, which is the one surface left.
  useEffect(() => {
    freshPaneAskHost.onSettle = (ask, settlement) => {
      if (settlement.kind === "adopted") {
        setBoardNativePane({ paneId: settlement.paneId, threadId: ask.threadId });
        traceNativeOpen(nativeOpenDebugRef.current, {
          threadId: ask.threadId,
          branch: "fresh pane: the host split",
          paneId: settlement.paneId,
          priorPaneIds: ask.priorPaneIds,
        });
        return;
      }
      if (settlement.kind === "theirs") {
        setBoardNativePane(null);
        traceNativeOpen(nativeOpenDebugRef.current, {
          threadId: ask.threadId,
          branch: "fresh pane: the operator's pane, focused",
          paneId: settlement.paneId,
        });
        return;
      }
      if (settlement.kind === "unanswered") {
        traceNativeOpen(nativeOpenDebugRef.current, {
          threadId: ask.threadId,
          branch: "in-board: the host gave the thread no pane",
        });
        openThreadCard(ask.threadId);
      }
    };
    return () => {
      freshPaneAskHost.onSettle = null;
    };
  }, [openThreadCard, setBoardNativePane]);
  // The ask's settlement point: every layout the board renders, plus mount.
  useEffect(() => {
    if (freshPaneAsk.pending() === null) return;
    freshPaneAsk.settle();
  }, [splitLayout]);
  // The dance's own trace switch, so a live window shows the outcome line the
  // click could not: the developer setting is the same one the click uses.
  const nativeOpenDebugOn = settingValues?.nativeOpenDebug === true;
  useEffect(() => {
    setOnePaneDanceDebug(nativeOpenDebugOn);
    setFreshPaneAskDebug(nativeOpenDebugOn);
  }, [nativeOpenDebugOn]);
  // Reference chips in the pane (issue #161): labels resolve from the board's
  // current rows — live sidebar threads first, then the archived list — and
  // routing splits on what the board knows: a listed thread opens in the
  // pane (the surface the operator is already on), an unlisted one goes to
  // bb's main thread view (any thread id works there), and a project chip
  // opens that project. The memo keeps the pane's decoration effect from
  // re-firing on unrelated rerenders; unknown labels paint the raw id and
  // fill in on the next scan when the rows catch up.
  const referenceMentions = useMemo<ReferenceMentions>(
    () => ({
      labels: {
        threadLabel: (threadId) => {
          const archived = archivedThreads.find(
            (archived) => archived.id === threadId,
          );
          return (
            threads.find((thread) => thread.id === threadId)?.displayTitle ??
            archived?.title ??
            archived?.titleFallback ??
            null
          );
        },
        projectLabel: (projectId) => {
          const row = projects.find((project) => project.id === projectId);
          if (row === undefined) return null;
          return projectDisplayName(projectId, {
            personalProjectId: projects.find((project) => project.isPersonal)?.id,
            projects,
          });
        },
      },
      onOpen: (reference) => {
        if (reference.kind === "project") {
          navigate.toProject(reference.id);
          return;
        }
        const listed =
          threads.some((thread) => thread.id === reference.id) ||
          archivedThreads.some((archived) => archived.id === reference.id);
        // A thread the board lists goes through its one routing entry like
        // every other gesture; a thread it does not list has no card and no
        // pane to route from, so bb's main thread view is the only surface
        // that can show it (the deliberate half of this path).
        if (listed) openThreadForInteraction(reference.id);
        else navigate.toThread(reference.id);
      },
    }),
    [threads, archivedThreads, projects, navigate, openThreadForInteraction],
  );

  // The composer modal resolved a spawn: remember the project it landed in
  // (the remembered rung of the seed ladder, fed from the submit success
  // path — a failed spawn never writes), file the provisional row, then hand
  // the created thread to the board's one routing entry. The spawn gesture is
  // an open like any other: with the answer "beside the board" the host's
  // opener takes it, and with "in the board panel" the board's own pane does
  // (the bug this path carried until 2026-11-20: it called the in-panel
  // primitive directly and ignored the answer).
  const handleSpawnedThread = useCallback(
    (thread: SpawnedThread) => {
      const key = rememberedProjectStorageKey(pluginId);
      window.localStorage.setItem(key, rememberedProjectStoredValue(thread.projectId));
      setRememberedProjectId(thread.projectId);
      setProvisionalSpawn({
        id: thread.id,
        displayTitle: thread.title ?? thread.titleFallback ?? thread.id,
        status: thread.status,
      });
      openThreadForInteraction(thread.id);
    },
    [pluginId, openThreadForInteraction],
  );

  // The group tag every successful composer spawn carries, resolved from
  // the armed presets (lib/group-inheritance): the explicit "New thread in
  // group…" preset, or — the operator's decided design, metadata at spawn —
  // a child preset's inheritance of its parent's membership. A resolver
  // miss (root spawn, ungrouped parent) writes nothing: a plain spawn never
  // clears an assignment. The optimistic assign + the group-changed
  // refetch (setThreadGroup) settle the box on the board.
  const handleComposerSpawnedThread = useCallback(
    (thread: SpawnedThread) => {
      const groupId = spawnInheritedGroupId({
        presetGroupId: newThreadGroupId,
        parentThreadId: newThreadParentId,
        parentGroupId:
          newThreadParentId !== null ? groupAssignments[newThreadParentId] : undefined,
      });
      if (groupId !== undefined) {
        setThreadGroup(thread.id, groupId);
      }
      handleSpawnedThread(thread);
    },
    [
      newThreadGroupId,
      newThreadParentId,
      groupAssignments,
      setThreadGroup,
      handleSpawnedThread,
    ],
  );

  const closeThreadPane = useCallback(() => {
    pushedThreadIdRef.current = null;
    const rejected = pushRejected(() => navigate.toPluginPanel(PANEL_PATH, { subPath: "" }));
    // The ref comparison (same identity-stability contract as openThreadCard).
    if (rejected && openThreadIdRef.current !== null) {
      // The rejected push never settles, so the route effect's close branch
      // does not run: release the attention pin here instead — fallback mode
      // owns the pane without URL state, and this close is the whole story.
      setFallbackPaneThreadId(null);
      setPaneCapture(null);
      setPaneLaneCapture(null);
    }
  }, [navigate]);

  // The URL is the source of truth for the pane. A subPath change that our
  // own push did not cause — bb's back arrow, a shared deep link, a reload —
  // must move the pane, including closing it. The pushed-id ref identifies
  // echoes: a push is only settled once the subPath prop actually carries the
  // pushed id, so a dropped push (route owner said no) leaves no stale marker
  // and the next back navigation still wins.
  useEffect(() => {
    const action = paneRouteAction(paneThreadId, pushedThreadIdRef.current);
    if (action.kind === "settle-open") {
      pushedThreadIdRef.current = null;
      return;
    }
    if (action.kind === "settle-close") {
      // A close settle — ours (closeThreadPane's push landing) or the board's
      // back arrow walking to the plain board — releases the attention pin
      // the open captured; the placement rules run again from here on.
      pushedThreadIdRef.current = null;
      setFallbackPaneThreadId(null);
      setPaneCapture(null);
      setPaneLaneCapture(null);
      return;
    }
    // External navigation onto a thread the board has open elsewhere in its
    // history: adopt the URL's thread so the pane follows the route owner.
    // The freeze is captured once per adopted thread — live thread updates
    // must never re-freeze, or a thread that moved placements would slide the
    // card after the fact (the same contract a click-opened pane has); the
    // recapture pass below is the only re-pin, and it reads the pinned board.
    // The covered sheet skips the capture writes (issue #406): the board is
    // invisible behind it. The read is the ref, not this effect's closure
    // (the flip may commit without re-running this effect, and the effect
    // must not gain a viewport dep: its flip re-run would route-act a pane
    // whose truth lives in fallback state only; re-arming rides
    // capturePaneAttention's per-open read instead).
    if (paneCoversRef.current) return;
    const adoptId = action.threadId;
    setFallbackPaneThreadId(null);
    setPaneCapture((current) => {
      if (current !== null && current.focusId === adoptId) return current;
      const rebuilt = captureThreadAttention(adoptId, "selection");
      return rebuilt;
    });
    setPaneLaneCapture((current) => {
      if (current !== null && current.focusId === adoptId) return current;
      const input = attentionInputRef.current;
      if (input === null || !input.parent || input.parentLanes === null) return current;
      return laneCaptureOf(input.parentLanes, adoptId, {
        origin: "selection",
        capturedAt: Date.now(),
      });
    });
  }, [paneThreadId, captureThreadAttention]);

  // Project creation needs a host checkout path; the personal workspace's
  // host hosts every project, so create under the first known host. The
  // created project comes back so both callers (the toolbar's Project
  // filter and the composer dialog's New project option) can act on it —
  // the dialog selects it in the composer's picker.
  const createProject = useCallback(
    async (name: string) => {
      const hosts = await sdk.hosts.list();
      if (hosts.length === 0) {
        throw new Error("No connected host to create the project checkout on.");
      }
      const host = hosts.find((candidate) => candidate.lifecycle?.phase === "active") ?? hosts[0];
      return sdk.projects.create({
        name,
        source: {
          type: "local_path",
          hostId: host.id,
          path: `~/bb-projects/${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
        },
      });
    },
    [sdk],
  );

  // The dialog's New project button first follows bb's TYPICAL flow: the
  // native folder picker on the board's single connected persistent host
  // (the plugin cannot read bb's own client-host id, so one persistent
  // host is the only honest pick target — lib/project-create-flow), the
  // project named after the picked folder. The modal treats { id: null }
  // as a cancelled pick (rest) and a throw as "picker unavailable": it
  // arms its inline name field with the reason shown.
  const pickedFolderCreate = useCallback(
    () => createProjectFromPickedFolder(sdk),
    [sdk],
  );

  // One-shot lane-reveal claims (menu moves). Every menu action that
  // relocates a card — Pin/Unpin, Mark Done/Not Done, Mark Read/Unread —
  // moves a card the pane never opened, and the destination lane (Pinned
  // far left, Done far right) can sit offscreen in a scrolled board: the
  // action reads as the card silently vanishing from where it was.
  //
  // The board only follows the OPEN card (its keep-in-view effect), and it
  // must not follow the DATA (passive status flips and host-side changes
  // would yank the user's place) — so the board gets an intent CLAIM
  // instead. Pin/Read ride the host bridge: the state (with it, the
  // relocation) lands in a later render than the click, so rather than fire
  // the reveal at click time, the run arms a pending claim that the effect
  // below consumes the moment the thread's observable state matches — landing
  // the reveal request in the same commit the card relocates. Done/Unread
  // are local and optimistic: their runs fire the reveal directly, batched
  // with the state change (Board processes it post-relocation).
  //
  // A claim that outlives its action (the host never applies the requested
  // state) fires later, on the next state match — still the user's intent.
  const [revealRequest, setRevealRequest] = useState<{
    threadId: string;
    seq: number;
  } | null>(null);
  const revealSeqRef = useRef(0);
  const requestReveal = useCallback((threadId: string) => {
    revealSeqRef.current += 1;
    setRevealRequest({ threadId, seq: revealSeqRef.current });
  }, []);
  useEffect(() => {
    const claims = pendingStateClaimsRef.current;
    if (claims.size === 0) return;
    for (const [threadId, claim] of claims) {
      const thread = threads.find((candidate) => candidate.id === threadId);
      if (thread === undefined || thread[claim.field] !== claim.value) continue;
      claims.delete(threadId);
      requestReveal(threadId);
    }
    // Consumes per threads update while claims are armed; the deletion (and
    // requestReveal's own setState) is the re-run trigger.
  }, [threads, requestReveal]);

  // The Pinned lane-exit rule. A pinned card leaving the Pinned lane (a
  // cross-column drop or the menu's Mark Done) un-pins as part of the
  // gesture — column placement derives from the pin, so the pin must go
  // with it or the card bounces straight back into Pinned on the next
  // grouping pass. But the un-pinned pin is PARKED, not destroyed: the park
  // marker rides board-owned thread metadata (lib/pin-park), and the state
  // writes that bring the card back to the operator — Mark Not Done, Mark
  // Unread — restore the pin exactly as it stood before the gesture. A
  // same-lane reorder (including within Pinned) is claimed by the card's
  // reorder path and never reaches any of these helpers.
  const parkPin = useCallback(
    (threadId: string) => {
      setParkIds((current) => new Set(current).add(threadId));
      rpc
        .call("pin_park_set", { threadId, parked: true })
        .catch(() => {
          // Roll the optimistic park back when the server rejects: a pin
          // the server never parked must not be restorable.
          setParkIds((current) => {
            const next = new Set(current);
            next.delete(threadId);
            return next;
          });
        });
    },
    [rpc, setParkIds],
  );
  const clearParkPin = useCallback(
    (threadId: string) => {
      // An explicit board pin write expresses current intent and beats any
      // parked value, so every Pin/Unpin wipe clears it. No park, no write.
      if (!parkIds.has(threadId)) return;
      setParkIds((current) => {
        const next = new Set(current);
        next.delete(threadId);
        return next;
      });
      void rpc.call("pin_park_set", { threadId, parked: false }).catch(() => {});
    },
    [parkIds, rpc],
  );
  const restoreParkedPin = useCallback(
    (threadId: string) => {
      if (!parkIds.has(threadId)) return;
      const thread = threads.find((candidate) => candidate.id === threadId);
      if (thread === undefined) return;
      // Already pinned (the operator re-pinned before the restore ran, or a
      // foreign surface did): the park is stale — consume quietly, never
      // double-pin.
      if (thread.isPinned) {
        clearParkPin(threadId);
        return;
      }
      // The restore itself, then the park dies — one gesture, once. The
      // reveal claim rides along: the card moves back to Pinned (far left,
      // offscreen in a scrolled board) when the write lands, not when this
      // function runs, so the consumed-when-applied claim is what keeps the
      // board following it.
      pendingStateClaimsRef.current.set(threadId, {
        field: "isPinned",
        value: true,
      });
      void actions.setPinned(threadId, true);
      clearParkPin(threadId);
    },
    [actions, clearParkPin, parkIds, threads],
  );
  const exitPinnedLane = useCallback(
    (threadId: string): Promise<unknown> => {
      const thread = threads.find((candidate) => candidate.id === threadId);
      if (thread === undefined || !thread.isPinned) return Promise.resolve();
      // The unpin is the gesture; the park is a side record, never a
      // substitute for removing the pin itself. The unpin's promise returns
      // so the sweep's sequential runner can await the write (the fire-and-
      // forget drag paths ignore it).
      const unpin = actions.setPinned(threadId, false);
      parkPin(threadId);
      return unpin;
    },
    [actions, parkPin, threads],
  );

  // Confirm a sweep: apply the arm's per-thread gesture to the captured
  // selection, one batch at a time (the runner's contract — the host's
  // sidebar writes run one row at a time, so an unawaited loop applies only
  // the last candidate; observed 2026-10-01: a 4-thread sweep archived one).
  // Side effects stay out of the state updater: read the armed snapshot,
  // clear it, then sweep. React may re-invoke updaters; an action call must
  // never run twice. Lives below exitPinnedLane/parkPin because the Pinned
  // arm exits through the lane exit (unpin, pin parked).
  const confirmSweepFor = useCallback(
    (columnId: string, visibleIds: readonly string[]) => {
      const current = armedSweep;
      if (current === null || current.columnId !== columnId) return;
      if (sweepRun !== null) return; // one run at a time
      const armedIds = confirmSweep(current, true);
      // The arm freezes its list at arm time, but the layout can move under
      // it: panning the Parent view re-locks a lane and re-cuts its chips, and
      // folding a group box hides its members. `visibleIds` is every thread
      // the board renders a card for right now, any lane — a card that moved
      // to another lane since the arm is still there and still swept (the
      // arm-frozen race), while one with no card on screen is not: it stays
      // armed until a view shows it, and the notice says so.
      const rendered = new Set(visibleIds);
      const hiddenIds = armedIds.filter((threadId) => !rendered.has(threadId));
      const threadIds = armedIds.filter((threadId) => rendered.has(threadId));
      // The sweep's runner moves (or removes) the confirmed cards: release
      // their pins so the gestures land; the attention rules resume for
      // what remains on the board.
      releaseAttentionFor(new Set(threadIds));
      const destination = sweepDestination(columnId);
      if (destination === null) {
        // Not a sweepable column: a confirm here is a caller bug. Refuse —
        // never default to archiving — and drop the arm.
        setArmedSweep(null);
        return;
      }
      if (threadIds.length === 0) {
        if (hiddenIds.length === 0) {
          setArmedSweep(null);
          return;
        }
        // Every armed card is out of sight: nothing to confirm, and the
        // selection stays armed for the view that shows it again.
        setSweepNotice({ message: hiddenSweepNotice(hiddenIds.length, destination, 0) });
        return;
      }
      // The idle arm's exit is staged: mark Done (the same recipe as a drop
      // on the Done column), never archive a quiet-but-not-done thread. The
      // fresh doneAt stamp starts the Done arm's archive clock, so swept
      // threads resurface there in doneArchiveDays instead of vanishing.
      //
      // The gesture is just the write. Its state application — the `doneIds`
      // add and the unread follow-up — happens ONE per batch in
      // `applyDoneBatch` below, because the board recomputes its whole
      // assembly (and walks every card) on each `doneIds` identity: one write
      // per card made a lane sweep cost N full-board passes (measured: ~110ms
      // per card on a 1,394-card board, docs/perf/sweep-latency-2026-11-18.md).
      const markDone = async (threadId: string): Promise<void> => {
        await rpc.call("done_set", { threadId, done: true });
      };
      const applyDoneBatch = (settledIds: readonly string[]): void => {
        if (settledIds.length === 0) return;
        setDoneIds((currentDone) => {
          const next = new Set(currentDone);
          for (const threadId of settledIds) next.add(threadId);
          return next;
        });
        // Done implies read: a card must not land in Done still claiming
        // unread (the same rule the drop-on-Done path applies). The host's
        // sidebar writes are single-slot, so the batch's follow-ups go
        // through ONE serial queue instead of firing over each other; they
        // ride off the sweep's critical path either way.
        for (const threadId of settledIds) {
          const thread = threads.find((candidate) => candidate.id === threadId);
          if (thread === undefined || !thread.isUnread) continue;
          sweepReadQueueRef.current = sweepReadQueueRef.current
            .then(() => actions.setRead(threadId, true))
            .catch(() => {
              // A rejected read write leaves the card Done and unread: the
              // board shows that state truthfully, and the next sweep or
              // pane visit clears it. Never counted as swept-and-read.
            });
        }
      };
      // The Pinned arm exits through the lane exit: unpin, pin parked, so a
      // swept thread returns to Pinned the next time it calls for attention.
      const sweepOne = (threadId: string): Promise<unknown> => {
        switch (destination) {
          case "done":
            return markDone(threadId);
          case "unpinned":
            return exitPinnedLane(threadId);
          case "read":
            // The catch-up gesture: mark read, nothing else. Marking read
            // carries no state-truth reactions (parks ride unread, not read).
            return actions.setRead(threadId, true);
          default:
            return sdk.threads.archive({ threadId });
        }
      };
      const settledWord = SWEEP_SETTLED_WORDS[destination];
      setSweepNotice(null);
      setSweepRun({ columnId, total: threadIds.length, done: 0, activeId: null });
      sweepCancelRef.current = false;
      void runSweep(threadIds, {
        act: sweepOne,
        onActive: (activeId) =>
          setSweepRun((run) => (run === null ? run : { ...run, activeId })),
        onSettled: () =>
          setSweepRun((run) =>
            run === null ? run : { ...run, done: run.done + 1, activeId: null },
          ),
        // Cancel between batches; the batch in flight always finishes.
        shouldContinue: () => !sweepCancelRef.current,
        // Only the Done arm overlaps its writes (see SWEEP_BATCH_CONCURRENCY):
        // its gesture is the board's own RPC, and its state application is
        // the batch-wide `doneIds` write above. Every other arm drives host
        // sidebar actions, which are single-slot.
        concurrency: destination === "done" ? SWEEP_BATCH_CONCURRENCY : 1,
        onBatchSettled: destination === "done" ? applyDoneBatch : undefined,
      }).then((result) => {
        setSweepRun(null);
        const failedIds = result.failures.map((failure) => failure.threadId);
        // A cancelled run keeps whatever was never swept armed (plus any
        // failures) so it can be inspected, retried, or explicitly exited;
        // the pill flipping back to its count is the cancellation feedback.
        // Undo is OFFERED, never automatic: cancel means "stop", undo is a
        // deliberate second click. The hidden ids were never attempted, so
        // they stay armed with the rest.
        const stayArmed = result.cancelled
          ? [...failedIds, ...result.remaining, ...hiddenIds]
          : [...failedIds, ...hiddenIds];
        setArmedSweep(stayArmed.length > 0 ? { columnId, threadIds: stayArmed } : null);
        const hiddenCopy = hiddenIds.length > 0 ? ` ${hiddenSweepNotice(hiddenIds.length, destination, 0)}` : "";
        if (result.cancelled) {
          if (result.swept.length === 0 && result.failures.length === 0) return;
          const failedCopy =
            result.failures.length > 0
              ? ` ${result.failures.length} failed: ${result.failures
                  .map((failure) => failure.message)
                  .join(", ")}.`
              : "";
          setSweepNotice({
            message: `Sweep stopped. ${result.swept.length} ${settledWord}, ${result.remaining.length} not attempted.${failedCopy}${hiddenCopy}`,
            undo: { ids: result.swept, destination },
          });
          return;
        }
        if (result.failures.length === 0) {
          if (hiddenIds.length > 0) {
            setSweepNotice({
              message: hiddenSweepNotice(hiddenIds.length, destination, result.swept.length),
            });
          }
          return;
        }
        // Fail loud: the failed candidates stay armed (highlight) for a
        // one-click retry, and a banner says what happened.
        const failedTitles = result.failures.map((failure) => {
          const match = threads.find((candidate) => candidate.id === failure.threadId);
          return `"${match?.displayTitle ?? match?.titleFallback ?? failure.threadId}" (${failure.message})`;
        });
        const attempted = threadIds.length - result.remaining.length;
        setSweepNotice({
          message: `Sweep ${settledWord} ${attempted - result.failures.length} of ${threadIds.length}; ${result.failures.length} failed: ${failedTitles.join(", ")}. The failed cards stay highlighted. Click the broom to retry.${hiddenCopy}`,
        });
      });
    },
        [actions, armedSweep, exitPinnedLane, releaseAttentionFor, rpc, sdk, sweepRun, threads],
  );

  // Undo a cancelled run, reversing exactly what it settled: unarchive the
  // Done arm's ids, unmark Done the idle arm's ids (the thread was never
  // archived; a done_set(false) returns it to its column), re-pin the
  // Pinned arm's ids (consuming the park the sweep's lane exit wrote — a
  // re-pin supersedes it), and mark the Unread arm's ids unread again (the
  // write's own echo carries the state-truth reactions, as for any
  // deliberate mark-unread). Top-level selections only, never the server's
  // whole archivedThreadIds subtree, because a child already archived
  // before the sweep must stay archived. Sequential like the run itself;
  // failures surface in the banner, the successes quietly return to their
  // columns.
  const undoSweepFor = useCallback(
    (threadIds: readonly string[], destination: SweepDestination) => {
      void (async () => {
        // User-initiated: the undone cards return to their previous lanes;
        // release their pins so the restoration lands, then recapture.
        releaseAttentionFor(new Set(threadIds));
        const failed: string[] = [];
        for (const threadId of threadIds) {
          try {
            if (destination === "done") {
              await rpc.call("done_set", { threadId, done: false });
              setDoneIds((current) => {
                const next = new Set(current);
                next.delete(threadId);
                return next;
              });
            } else if (destination === "unpinned") {
              await actions.setPinned(threadId, true);
              clearParkPin(threadId);
            } else if (destination === "read") {
              await actions.setRead(threadId, false);
            } else {
              await sdk.threads.unarchive({ threadId });
            }
          } catch (error) {
            failed.push(
              error instanceof Error ? `${threadId} (${error.message})` : threadId,
            );
          }
        }
        if (failed.length === 0) {
          setSweepNotice(null);
          return;
        }
        setSweepNotice({
          message: `Undo restored ${threadIds.length - failed.length} of ${threadIds.length}; ${failed.length} could not be restored: ${failed.join(", ")}.`,
        });
      })();
    },
    [actions, clearParkPin, releaseAttentionFor, rpc, sdk],
  );

  // The state-truth reaction to a thread BECOMING unread — fired by our own
  // gesture paths (card menu, pane toggle, the non-exit drag onto Unread)
  // and, with the suppression token below, by the native feed when a
  // foreign surface marks the thread unread. The card's state, not the
  // actor, decides what happens beside the mark itself:
  //  - a parked pin returns — the operator is calling the card back up the
  //    attention ladder, and the pin it had before the exit comes with it;
  //  - done is undone — unread and done contradict on the card (the same
  //    ladder rule that lets attention outrank working placement), so a
  //    Done card the operator marks unread comes back un-done.
  // Every check is on CURRENT state, so the reaction is idempotent: our
  // gestures compose it directly for an immediate response, and the feed
  // echo of the same write re-runs it as a no-op. The one non-idempotent
  // case is the drag exit itself — marking unread there must not restore
  // the park the very gesture just wrote — which is what the suppression
  // token (consumed by the write's own echo) is for.
  const applyUnreadStateEffects = useCallback(
    (threadId: string, options: { suppressParkRestore?: boolean } = {}) => {
      if (options.suppressParkRestore !== true) restoreParkedPin(threadId);
      if (doneIds.has(threadId)) {
        setDoneIds((current) => {
          const next = new Set(current);
          next.delete(threadId);
          return next;
        });
        rpc.call("done_set", { threadId, done: false }).catch(() => {});
      }
    },
    [doneIds, restoreParkedPin, rpc, setDoneIds],
  );
  /**
   * Suppression token for the drag exit's own read echo: consumed by the
   * feed's first read-state-changed event for the thread, so the gesture
   * that parks does not immediately restore its own park. It guards only
   * the restore — the un-done path cannot fire for a card the exit never
   * marked done — and any foreign surfaced write racing into the same echo
   * slot would be consumed with it; the residual races are milliseconds
   * in scale, bounded by the echo latency rather than a timer.
   */
  const unreadEchoSuppressRef = useRef<ReadonlySet<string>>(new Set());

  // ── The board's own gesture handlers, hoisted for board-render stability
  // (issue #406's covered-sheet quiet open). The board call sites used
  // fresh closures per render; with memoized Board components every such
  // closure breaks the covered open/close's bailout and the board wakes
  // anyway. These bodies are the JSX's inline handlers moved verbatim —
  // same writes, same timing — into stable callbacks.
  const boardDropDone = useCallback(
    (threadId: string) => {
      // User-initiated: the pin releases for this gesture's move.
      releaseAttentionFor(new Set([threadId]));
      const thread = threads.find((candidate) => candidate.id === threadId);
      const next = new Set(doneIds);
      next.add(threadId);
      setDoneIds(next);
      rpc.call("done_set", { threadId, done: true }).catch(() => {});
      // Done implies read: the card must not land in Done still
      // claiming unread (or come back from Mark Not Done unread).
      if (thread !== undefined && thread.isUnread) {
        void actions.setRead(threadId, true);
      }
      exitPinnedLane(threadId);
    },
    [releaseAttentionFor, threads, doneIds, actions, exitPinnedLane, rpc],
  );
  const boardDropUnread = useCallback(
    (threadId: string) => {
      releaseAttentionFor(new Set([threadId]));
      const thread = threads.find((candidate) => candidate.id === threadId);
      if (thread === undefined) return;
      if (thread.isPinned) {
        // The exit: unpin + park, and register the echo suppression
        // BEFORE the gesture's own read write lands — the fresh park
        // must not be restored by the very gesture that parked it.
        unreadEchoSuppressRef.current = new Set(
          unreadEchoSuppressRef.current,
        ).add(threadId);
        exitPinnedLane(threadId);
      } else {
        // Marking unread on an unpinned card is the attention
        // signal: state-truth effects apply — a parked pin rides
        // the mark back into Pinned, and a Done card un-does.
        applyUnreadStateEffects(threadId);
      }
      if (!thread.isUnread) {
        // The read flip rides the host bridge: arm the claim the
        // same way the menu's toggleRead does — reveal intent, and
        // the attention recapture's in-flight guard.
        pendingStateClaimsRef.current.set(threadId, { field: "isUnread", value: true });
        void actions.setRead(threadId, false);
      }
    },
    [releaseAttentionFor, threads, exitPinnedLane, applyUnreadStateEffects, actions],
  );
  const boardDropPinned = useCallback(
    (threadId: string) => {
      releaseAttentionFor(new Set([threadId]));
      const thread = threads.find((candidate) => candidate.id === threadId);
      if (thread !== undefined && !thread.isPinned) {
        void actions.setPinned(threadId, true);
      }
    },
    [releaseAttentionFor, threads, actions],
  );
  const boardReparent = useCallback(
    (childId: string, parentThreadId: string | null) => {
      // User-initiated: a re-rooting re-places both ends; release
      // their pins so the gesture's placement lands.
      const touched = parentThreadId === null
        ? new Set([childId])
        : new Set([childId, parentThreadId]);
      releaseAttentionFor(touched);
      // The host owns the write (threads.update → thread:changed →
      // the sidebar hook refetches → nesting re-derives). The board
      // surfaces rejections; the guard re-checked fresh rows
      // server-side, so a rejection means stale UI data.
      return rpc.call("thread_reparent", { threadId: childId, parentThreadId }).then(
        () => undefined,
      );
    },
    [releaseAttentionFor, rpc],
  );
  const boardRankMove = useCallback(
    (columnKey: string, threadId: string, beforeId: string | null, toEnd: boolean, visibleIds: readonly string[], unitIds?: readonly string[]) => {
      // User-initiated movement: strip the affected column's pins
      // first, so the gesture's snap lands and the recapture pass
      // re-pins the settled order.
      releaseAttentionFor(new Set(visibleIds));
      setRankSaveError(null);
      // Optimistic: the card (or whole box, unitIds) snaps to its
      // slot immediately, and the rank-changed refetch confirms. A
      // rejected write settles back to the stored order on the next
      // refetch rather than sticking.
      setRanks((prev) => ({
        ...prev,
        [columnKey]:
          unitIds !== undefined && unitIds.length > 1
            ? applyUnitMoveVisible(
                orderForColumn(prev, columnKey),
                [...visibleIds],
                unitIds,
                beforeId,
                toEnd,
              )
            : applyMoveVisible(
                orderForColumn(prev, columnKey),
                [...visibleIds],
                threadId,
                beforeId,
                toEnd,
              ),
      }));
      rpc
        .call("rank_move", {
          columnKey,
          threadId,
          beforeId,
          toEnd,
          visibleIds: [...visibleIds],
          // Omit the member entirely when there is no unit: a literal
          // member set to `undefined` is an own property whose value
          // JSON has no equivalent, and the host's input validation
          // walks it as a JSON value and rejects — every solo drag
          // was refused at the bridge with "$input.unitIds is not a
          // JSON value" (issue #240). A spread writes nothing when
          // the unit is absent.
          ...(unitIds !== undefined && unitIds.length > 1
            ? { unitIds: [...unitIds] }
            : {}),
        })
        .catch((error: unknown) => {
          // Fail loud (issue #232): a rejected write used to revert
          // the landing silently.
          setRankSaveError(
            error instanceof Error ? error.message : "the host rejected the reorder.",
          );
          refetchRanks();
        });
    },
    [releaseAttentionFor, refetchRanks, rpc],
  );
  const boardRankClear = useCallback(
    (columnKey: string, visibleIds: readonly string[]) => {
      // The lane menu's remove-custom-order write: the optimistic drop
      // of the column's key (the lane reads recency at once), then
      // rank_clear on the host and the rank-changed echo confirms. A
      // rejected clear settles the stored order back on the refetch.
      releaseAttentionFor(new Set(visibleIds));
      setRankSaveError(null);
      setRanks((prev) => {
        const next = { ...prev };
        if (Object.hasOwn(next, columnKey)) delete next[columnKey];
        return next;
      });
      rpc
        .call("rank_clear", { columnKey })
        .catch((error: unknown) => {
          setRankSaveError(
            error instanceof Error ? error.message : "the host rejected the clear.",
          );
          refetchRanks();
        });
    },
    [releaseAttentionFor, refetchRanks, rpc],
  );
  const boardJoinGroup = useCallback(
    (droppedId: string, groupId: string) => {
      // User-initiated: joining a lane moves the card; the pin
      // releases for the gesture.
      releaseAttentionFor(new Set([droppedId]));
      setThreadGroup(droppedId, groupId);
    },
    [releaseAttentionFor, setThreadGroup],
  );
  const linkedIssuesFor = useCallback(
    (threadId: string) => linksByThread[threadId],
    [linksByThread],
  );
  const dismissRankSaveError = useCallback(() => setRankSaveError(null), []);
  const dismissFamilyStateSaveError = useCallback(() => setFamilyStateSaveError(null), []);

  // Park reconciliation over the same native cross-surface feed
  // (`sdk.subscribe`, "thread:changed"): EVERY pin write — bb's sidebar,
  // another panel instance, the CLI — publishes `pin-state-changed`, which
  // closes the one gap a park marker alone cannot see. A pin that some other
  // writer takes back supersedes the parked value; without this, a later
  // Mark Not Done / Mark Unread would resurrect a pin against that intent.
  // Attribution is not needed, because the rule keys on the RESULTING pin
  // state read fresh at reconcile time: pinned → supersede (clear the park;
  // this board's own restore echo lands here too, but its park is consumed
  // synchronously with its own pin write, so the clear is the same
  // idempotent no-op either way); unpinned → the lane exit's own unpin
  // echo — the write that CAUSED the park — leaves the park alone. Threads
  // without a park are never fetched. A foreign pin+unpin cycle landing
  // entirely inside one reconcile's fresh-read latency is the residual
  // race: milliseconds, versus the previous gap's "until whenever".
  const parkIdsRef = useRef(parkIds);
  parkIdsRef.current = parkIds;
  const clearParkPinRef = useRef(clearParkPin);
  clearParkPinRef.current = clearParkPin;
  useEffect(() => {
    let disposed = false;
    try {
      const unsubscribe = sdk.subscribe({
        event: "thread:changed",
        callback: (event) => {
          const threadId = pinStateChangeFromEvent(event);
          if (threadId === null || !parkIdsRef.current.has(threadId)) return;
          void sdk.threads
            .get({ threadId })
            .then(
              (row) => {
                if (disposed) return;
                if (row.pinnedAt !== null) clearParkPinRef.current(threadId);
              },
              () => {}, // A thread deleted while parked is a dead park; parks refetch prunes it.
            );
        },
      });
      return () => {
        disposed = true;
        unsubscribe();
      };
    } catch {
      // Embedded contexts (screenshot harness) have no subscribe; parks live
      // until their own gesture consumes them.
      return undefined;
    }
  }, [sdk]);

  // The surfaced read-write listener: `read-state-changed` reaches here for
  // a mark-unread landing from any surface — the native thread menu is the
  // case this exists for, and our own pane/menu gestures' echoes converge
  // idempotently. The drag exit's own echo is what the suppression token
  // is for: consumed, never decided-on. The direction is decided by a
  // fresh read, keyed on the single-writer fact (lib/pin-park): only the
  // deliberate mark-unread route writes `lastReadAt = null`; ambient
  // attention-after-last-read unread never publishes and never nulls, so
  // a park never fires on ordinary thread noise.
  useEffect(() => {
    let disposed = false;
    try {
      const unsubscribe = sdk.subscribe({
        event: "thread:changed",
        callback: (event) => {
          const threadId = readStateChangeFromEvent(event);
          if (threadId === null) return;
          if (unreadEchoSuppressRef.current.has(threadId)) {
            unreadEchoSuppressRef.current = new Set([
              ...unreadEchoSuppressRef.current,
            ].filter((id) => id !== threadId));
            return;
          }
          void sdk.threads
            .get({ threadId })
            .then(
              (row) => {
                if (disposed) return;
                // Deliberately marked unread, from any surface: the state
                // truth applies, whatever the actor.
                if (row.lastReadAt === null) {
                  applyUnreadStateEffects(threadId);
                }
              },
              () => {}, // Deleted while processing: nothing to react to.
            );
        },
      });
      return () => {
        disposed = true;
        unsubscribe();
      };
    } catch {
      // Embedded contexts (screenshot harness) have no subscribe; the
      // gestures carry the effects alone.
      return undefined;
    }
  }, [applyUnreadStateEffects, sdk]);

  // The one-step browser-tab reveal (issue #17): bb's reveal only opens
  // the side panel when the OWNING thread is already focused, and answers
  // {ok:true} even when it no-ops silently — unusable from the board, where
  // the owning thread is by definition not focused. The orchestrator
  // (lib/browser-reveal) discovers first, focuses the thread, settles, then
  // reveals in a single pass. Outcomes the operator must hear about (a
  // thread with no controlled tab, a listing failure) land on the board
  // banner; success says nothing, the side panel IS it.
  const runBrowserReveal = useCallback(
    // Param surface narrowed to the facts the orchestrator consumes, so both
    // entry points (card menu, pane open menu) can hand the thread straight
    // through whatever shape they hold — PluginSidebarThread and the pane's
    // ThreadPaneThread both satisfy it.
    async (thread: { id: string; displayTitle: string }) => {
      setBrowserNotice(null);
      const ports = buildBrowserRevealPorts(sdk, navigate);
      let result: BrowserRevealResult;
      try {
        result = await revealThreadBrowserTabs(ports, thread.id);
      } catch (error) {
        setBrowserNotice({ message: browserReachFailure(error) });
        return;
      }
      if (result.discovered.length === 0) {
        setBrowserNotice({
          message: `No controlled browser tab belongs to "${thread.displayTitle}" — start one with bb browser-automation.`,
        });
        return;
      }
      // No completion banner on purpose: bb gives no observable success
      // signal (list_tabs' `presentation` is a recorded creation
      // attribute, not live visibility — 2026-10-06 poll evidence), so
      // the plugin claims nothing; the opened side panel IS the
      // feedback.
    },
    [navigate, sdk],
  );

  const menuActionsFor = useCallback(
    (thread: PluginSidebarThread): readonly CardMenuAction[] => {
      const isThreadDone = doneIds.has(thread.id);
      const isThreadSnoozed = snoozedIds.has(thread.id);
      const isThreadKept = doneAgeSource.kept(thread.id);
      // Zoom to family (issue #170): the entry pays off only when the card's
      // family is more than itself — it renders nested child rows, or is
      // itself a nested row of one. A lone top-level card stays unscoped.
      const inFamily =
        (familyIndex.childrenByParent.get(thread.id)?.length ?? 0) > 0 ||
        familyIndex.parentOf.has(thread.id);
      // Current intent: any state-changing gesture on a snoozed card lifts
      // the snooze first — the wake recipe (read → unread later) would fire
      // under a read/pin/done/archive write that has already superseded it.
      const liftSnooze = () => {
        if (snoozedIds.has(thread.id)) clearSnooze(thread.id);
      };
      // app.tsx keeps the side effects; lib/card-menu owns the order,
      // labels, icons and dividers (the grouping contract the card-menu
      // tests pin). Bodies are the pre-extraction run code, verbatim.
      // Attention contract: these actions move (or re-lane) the card —
      // release its pin first so the gesture's placement lands; the
      // recapture pass re-pins the settled placement while attention holds.
      return cardMenuActions(
        {
          thread,
          isDone: isThreadDone,
          isSnoozed: isThreadSnoozed,
          isKept: isThreadKept,
          grouped: groupAssignments[thread.id] !== undefined,
          inFamily,
          // Retry and Ignore error (issues #405 and #157): offer only on
          // attention the error arms carry — threadState attention minus a
          // pending interaction, and not already acknowledged.
          canClearError:
            threadState(thread, errorAckIds) === "attention" &&
            !thread.hasPendingInteraction &&
            !errorAckIds.has(thread.id),
        },
        {
          revealBrowserTabs: () => {
            // Discover → focus → reveal → verify happens in
            // lib/browser-reveal; the board banner reports anything the
            // operator must hear about — even a throw, so the click never
            // reads as one the board ignored.
            runBrowserReveal(thread).catch((error) => {
              setBrowserNotice({ message: browserReachFailure(error) });
            });
          },
          openInBrowser: () => {
            // A raw open on purpose: on the desktop app bb's main-process
            // window guard denies the popup and funnels the http(s) URL to
            // the user's system browser (shell.openExternal), which is the
            // destination "Open in browser" names. openUrl() was tried for
            // this and lands in the app's in-app browser panel instead.
            const url = new URL(thread.href, window.location.origin).toString();
            void window.open(url, "_blank", "noopener");
          },
          openNewChild: () => openNewChildThread(thread.id),
          zoomToFamily: () => {
            // Zoom to family (issue #170): the Parent view scoped to the
            // card's OWN family root — a nested row's write names the
            // family's owner, never a sub-child of it. Two persisted
            // writes, the same way the View chip and the filter menu's
            // picks write their state.
            persistGroupBy("parent");
            persistFilter({
              ...filter,
              familyRootId: familyRootIdOf(thread.id, familyIndex),
            });
          },
          togglePinned: () => {
            liftSnooze();
            // Live intent beats the parked value: a park this gesture's
            // write supersedes must not resurrect on a later Mark Not Done
            // or Mark Unread.
            clearParkPin(thread.id);
            // Arm the reveal claim first, then ask the host: the applied
            // pin (and the card's relocation into or out of the Pinned
            // lane) lands in a later commit, so the claim's consumption
            // effect timing is what makes the reveal land AFTER the move.
            pendingStateClaimsRef.current.set(thread.id, {
              field: "isPinned",
              value: !thread.isPinned,
            });
            void actions.setPinned(thread.id, !thread.isPinned);
          },
          toggleRead: () => {
            liftSnooze();
            // Arm the reveal claim first — setRead also rides the host
            // bridge, and the requested observable state is the toggle's
            // flipped value (the applied result), not the arg passed
            // through.
            pendingStateClaimsRef.current.set(thread.id, {
              field: "isUnread",
              value: !thread.isUnread,
            });
            // Marking unread carries the state-truth effects (a parked pin
            // returns; a Done card un-does); marking read leaves the park in
            // place — a card read now that the operator marks unread later
            // still finds its pin.
            if (thread.isUnread) {
              void actions.setRead(thread.id, true);
            } else {
              applyUnreadStateEffects(thread.id);
              void actions.setRead(thread.id, false);
            }
          },
          retryError: () => {
            // Retry (issue #405): the host's real retry primitive —
            // sdk.threads.retry re-submits the failed turn (the default is
            // the thread's most recent turn, the one whose failure put it in
            // error), delivered or queued on exactly the same terms as a
            // send. A refusal surfaces on the board's notice banner with
            // bb's reason, the same shape the browser-reveal failure takes:
            // the click never reads as one the board ignored. Nothing to
            // write locally: the dispatch's own host updates re-lane the
            // card when the retry lands.
            void sdk.threads.retry({ threadId: thread.id }).catch((error) => {
              setBrowserNotice({ message: cardRetryFailure(error) });
            });
          },
          ignoreError: () => {
            // Optimistic local ack: the card settles out of Needs you in the
            // same commit (dot, accent, lane). The RPC records it (metadata
            // "errorAck") so the ack survives reloads, and its publish
            // refetches every other open board. bb's own thread view keeps
            // the error; only the board's attention claim lifts (issue #157).
            // The entry reads "Ignore error" now (issue #405) — a rename of
            // what the acknowledgment does, not a change of it.
            setErrorAckIds((current) => new Set(current).add(thread.id));
            rpc.call("error_ack_set", { threadId: thread.id, acked: true }).catch(() => {});
            requestReveal(thread.id);
          },
          toggleDone: () => {
            liftSnooze();
            setDoneIds((current) => {
              const next = new Set(current);
              if (isThreadDone) next.delete(thread.id);
              else next.add(thread.id);
              return next;
            });
            rpc.call("done_set", { threadId: thread.id, done: !isThreadDone }).catch(() => {});
            // Local and optimistic: the card relocates to the Done lane (or
            // back out of it) in the same commit as this batch, so the
            // one-shot reveal can fire now — Board's layout effect
            // processes it after the move, minimally (an already-visible
            // destination lane scrolls nothing).
            requestReveal(thread.id);
            if (!isThreadDone) {
              // Done implies read: a Done card must not still claim unread
              // (and a later Mark Not Done hands the card back read).
              if (thread.isUnread) {
                void actions.setRead(thread.id, true);
              }
              // The same lane-exit rule the drops compose: marking a pinned
              // card done parks its pin as it leaves the Pinned lane.
              exitPinnedLane(thread.id);
            } else {
              // Mark Not Done is the undo; a parked pin comes back with the
              // card.
              restoreParkedPin(thread.id);
            }
          },
          clearSnooze: () => clearSnooze(thread.id),
          openSnoozePicker: () => setSnoozeDialogFor(thread.id),
          openGroupPicker: () => setGroupDialogFor(thread.id),
          makeTopLevel: () => {
            // The drop-onto gesture's undo: detach from the family.
            // Failure mirrors the neighbors — silent — because bb's
            // own action errors ride the host toast, and a missed
            // detach write leaves the card exactly as it rendered.
            void rpc
              .call("thread_reparent", { threadId: thread.id, parentThreadId: null })
              .catch(() => {});
          },
          toggleSweepKeep: () => {
            const nextKeep = !isThreadKept;
            setDoneExtras((current) => ({
              ...current,
              [thread.id]: { ...current[thread.id], keep: nextKeep },
            }));
            rpc
              .call("sweep_keep_set", { threadId: thread.id, keep: nextKeep })
              .catch(() => {
                // Roll the optimistic update back when the server
                // rejects; the board must not show a keep the server
                // never recorded.
                setDoneExtras((current) => ({
                  ...current,
                  [thread.id]: { ...current[thread.id], keep: !nextKeep },
                }));
              });
          },
          archive: () => {
            liftSnooze();
            if (thread.isArchived) {
              sdk.threads.unarchive({ threadId: thread.id }).catch(() => {});
            } else {
              actions.archive(thread.id);
            }
          },
          requestDelete: () => actions.requestDelete(thread.id),
        },
      ).map((action) => ({
        ...action,
        run: () => {
          releaseAttentionFor(new Set([thread.id]));
          action.run();
        },
      }));
    },
    [actions, applyUnreadStateEffects, clearParkPin, clearSnooze, doneAgeSource, doneIds, exitPinnedLane, familyIndex, filter, groupAssignments, openNewChildThread, pendingStateClaimsRef, persistFilter, persistGroupBy, releaseAttentionFor, requestReveal, restoreParkedPin, runBrowserReveal, rpc, setBrowserNotice, setDoneExtras, setDoneIds, setGroupDialogFor, setSnoozeDialogFor, snoozedIds, sdk],
  );

  // The remount bridge's writer (lib/board-snapshot carries the measurement
  // and the host code that forces the re-creation): whatever this instance has
  // painted is what the next instance starts from. It runs only once the data
  // has settled, so a half-loaded board is never remembered as the truth, and
  // it holds no state of its own — one plain object per settled change, no
  // serialization, no storage quota.
  useEffect(() => {
    if (!mountSettled) return;
    rememberBoardData({
      doneIds: [...doneIds],
      doneExtras,
      parkIds: [...parkIds],
      linksByThread,
      errorAckIds: [...errorAckIds],
      snoozeRecords,
      ranks,
      groupRegistry,
      groupAssignments,
      collapsedFamilies: [...collapsedFamilies],
      hideIdleFamilies: [...hideIdleFamilies],
      sweepConfig,
    });
  }, [
    mountSettled,
    doneIds,
    doneExtras,
    parkIds,
    linksByThread,
    errorAckIds,
    snoozeRecords,
    ranks,
    groupRegistry,
    groupAssignments,
    collapsedFamilies,
    hideIdleFamilies,
    sweepConfig,
  ]);
  // The scroll half of the bridge: captured as the operator scrolls (a
  // passive capture listener on the panel root, which sees the board's own
  // scroller and every lane list through the bubble-free scroll event), plus
  // one last read in the cleanup. The listener is the load-bearing half —
  // React detaches an unmounting subtree's refs around the same commit as its
  // effect cleanups, so a cleanup-only read can find the ref already null —
  // and it costs one object per scroll, never a write per render.
  // `mountSettled` is the dep that matters: the panel root exists only once
  // the gate releases, and on a seeded mount that is the first commit.
  const scrollListenerRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const root = panelRef.current;
    if (root === null || scrollListenerRef.current === root) return undefined;
    scrollListenerRef.current = root;
    const capture = () => {
      const scroll = readBoardScroll(root);
      if (scroll !== null) rememberBoardScroll(scroll);
    };
    root.addEventListener("scroll", capture, { capture: true, passive: true });
    return () => {
      root.removeEventListener("scroll", capture, { capture: true });
      if (scrollListenerRef.current === root) scrollListenerRef.current = null;
      capture();
    };
  }, [mountSettled]);
  // Applied once, on the first commit that has a board to put it on: the gate
  // is already released on a seeded mount, so that is the first paint rather
  // than the commit that merely mounts the loading view.
  const scrollRestoredRef = useRef(false);
  useLayoutEffect(() => {
    if (scrollRestoredRef.current) return;
    const root = panelRef.current;
    if (root === null) return;
    const scroll = boardSeed === null ? null : boardSeed.scroll;
    if (scroll === null) {
      scrollRestoredRef.current = true;
      return;
    }
    // A board root with no scroller yet is not the paint that gets scrolled;
    // stay armed and take the next one.
    if (applyBoardScroll(root, scroll) === 0) return;
    scrollRestoredRef.current = true;
  });

  // The readiness gate (issue #403): the loading view holds until the mount
  // fan-in has settled (or the ceiling fires) — the board's first paint is
  // the settled board, not a board that re-renders moments later. The view it
  // returns carries a small quiet gesture (components/loading-view.tsx); the
  // gate's condition, exit, and readiness semantics are unchanged.
  if (!mountSettled || (sidebarStatus === "loading" && threads.length === 0)) {
    return <LoadingView />;
  }
  if (sidebarStatus === "error") {
    return (
      <div className="p-4">
        <EmptyState>Could not load threads. Reload the panel to retry.</EmptyState>
      </div>
    );
  }

  const activeWallpaper = wallpaperLayerOf(wallpaper);
  const activeWallpaperPhoto = activeRotationPhoto(wallpaper);
  return (
    <WallpaperActiveProvider active={activeWallpaper !== null}>
    {/* Publishes whether the compact pane covers the board, so the board can
        skip the card spotlight's whole-board recede while it cannot be seen
        (issue #310). */}
    <PaneSheetCoverageProvider>
    <div
      // Always relative: the panel-scoped pane sheet (a narrow panel on a
      // desktop window) anchors to this root, and so do the wallpaper
      // layers when a wallpaper is active. The ref feeds the paint's
      // window-frame measurement.
      ref={panelRef}
      className="relative flex h-full min-h-0"
      data-focus-board-panel=""
    >
      {activeWallpaper === null ? null : (
        // The wallpaper paints on a clipped child, not the root, so a zoom
        // > 1 can scale the image past the panel edge without ever
        // scrolling or resizing the board. The paint anchors to the window's
        // box (issue #201): the crop derives from the window's ratio, and a
        // thread pane toggle or sidebar drag only carves the porthole.
        <WallpaperPaintLayer layer={activeWallpaper} dark={darkScheme} panelRef={panelRef} />
      )}
      {activeWallpaper === null ? null : (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-0"
          style={{
            backgroundColor: "var(--background)",
            opacity: activeWallpaper.dim,
          }}
        />
      )}
      {activeWallpaperPhoto === null ? null : (
        <WallpaperPhotoCredit photo={activeWallpaperPhoto} />
      )}
      <div
        ref={boardRegionRef}
        className={
          (activeWallpaper === null ? "" : "relative z-10 ") +
          "flex h-full min-h-0 min-w-0 flex-1 flex-col"
        }
      >
        <BoardToolbar
          groupBy={groupBy}
          onGroupByChange={persistGroupBy}
          laneDirection={laneDirection}
          onLaneDirectionChange={persistLaneDirection}
          gridSort={gridSort}
          onGridSortChange={persistGridSort}
          filter={filter}
          onFilterChange={persistFilter}
          search={search}
          onSearchChange={persistSearch}
          projectIds={filterOptions.projectIds}
          providerIds={filterOptions.providerIds}
          groupOptions={filterOptions.groupOptions}
          familyScopeLabel={familyScopeLabel}
          projects={projects}
          providers={providers}
          onCreateProject={createProject}
          totalCount={boardCount}
          onClearFilters={() => {
            persistFilter({ projects: new Set(), providers: new Set(), states: new Set(), groups: new Set() });
            persistSearch("");
          }}
          anyFilterActive={anyFilterActive}
          onNewThread={openNewThread}
          whatsNewUnseen={whatsNewUnseen}
          onOpenSettings={openSettings}
          searchInputRef={searchInputRef}
          nestChildren={nestChildren}
          onNestChildrenChange={persistNestChildren}
          nestingLocked={isParentGroupBy}
        />
        {groupBy === "parent" ? (
          <ParentLaneBoard
            lanes={parentLanes ?? []}
            activeThreadId={paneCoversBoard ? null : boardActiveThreadId}
            doneIds={doneIds}
            doneMarkedAtFor={doneMarkedAtFor}
            errorAckIds={errorAckIds}
            dimmedIds={dimmedIds}
            childrenByParent={parentLaneChildrenByParent}
            projectNameFor={projectNameFor}
            repoBaseFor={repoBaseFor}
            statusFor={statusFor}
            pulseRateFor={pulseRateFor}
            linkedIssuesFor={linkedIssuesFor}
            validatedHrefs={validatedHrefs}
            parentLaneOrder={parentLaneOrder}
            onParentLaneOrderChange={persistParentLaneOrder}
            onOpenThread={openThreadForInteraction}
            onClosePane={closeThreadPane}
            onNewTask={openNewThread}
            menuActionsFor={menuActionsFor}
            snoozeFor={snoozeFor}
            onAttentionEnter={attentionEnter}
            onAttentionLeave={attentionLeave}
            sweepCandidatesFor={parentLaneSweepCandidatesFor}
            armedSweep={armedSweep}
            sweepRun={sweepRun}
            sweepNotice={sweepNotice}
            onDismissSweepNotice={clearSweepNotice}
            onSweepUndo={undoSweepFor}
            onSweepToggle={toggleSweepSelectionFor}
            onSweepRangeSelect={addSweepSelectionFor}
            sweepBlockedIds={sweepBlockedIds}
            onSweepArm={armParentLaneSweepFor}
            onSweepConfirm={confirmSweepFor}
            onSweepCancel={cancelSweepFor}
          />
        ) : boardCount === 0 ? (
          <div className="p-4">
            <EmptyState>
              {emptyBecauseFiltered
                ? "No threads match the current group, filter, and search."
                : "No threads to show yet."}
            </EmptyState>
          </div>
        ) : (
          <Board
            columns={columns}
            groupBy={groupBy}
            modelsByThread={groupBy === "model" ? threadModels : undefined}
            activeThreadId={paneCoversBoard ? null : boardActiveThreadId}
            // Only a position the operator actually had suppresses the mount
            // fit; a board that was resting at 0/0 has nothing to defend, and
            // the fit is what keeps the open card visible when a pane opens.
            restoredView={boardSeed !== null && boardSeed.scroll !== null && hasRestoredPosition(boardSeed.scroll)}
            // The width the restored scroll was captured at: a host
            // re-creation that also resized the board (bb's pane split) leaves
            // the position describing a viewport this mount no longer has, and
            // the keep-in-view effect refits the focused card for it.
            restoredViewportWidth={boardSeed?.scroll?.viewportWidth ?? null}
            cardTransport={cardTransport}
            motionPref={motionFollow ? "system" : "manual"}
            motionPacing={motionPacing}
            laneDirection={laneDirection}
            gridSort={gridSort}
            doneIds={doneIds}
            doneMarkedAtFor={doneMarkedAtFor}
            errorAckIds={errorAckIds}
            nestedChildrenByParent={nestedChildrenByParent}
            childCountByParent={assembly?.childCountByParent ?? EMPTY_CHILD_COUNTS}
            doneChildrenByParent={assembly?.doneChildrenByParent ?? EMPTY_NESTED}
            groupBoxOf={groupBoxPlan.groupBoxOf}
            highlightedGroupId={highlightedGroupId}
            onHighlightGroup={setHighlightedGroupId}
            onJoinGroup={boardJoinGroup}
            onRenameGroup={renameGroup}
            onDeleteGroup={deleteGroup}
            onNewThreadInGroup={openNewThreadInGroup}
            onZoomToGroup={zoomToGroup}
            collapsedFamilyIds={collapsedFamilies}
            onFamilyCollapsedChange={setFamilyCollapsed}
            hideIdleFamilyIds={hideIdleFamilies}
            onFamilyHideIdleChange={setFamilyHideIdle}
            onSetFamilyStateMany={setFamilyStateMany}
            searchMatches={searchResults}
            collapsedGroupIds={collapsedGroups}
            onGroupCollapsedChange={setGroupCollapsed}
            dimmedIds={dimmedIds}
            projectNameFor={projectNameFor}
            repoBaseFor={repoBaseFor}
            statusFor={statusFor}
            pulseRateFor={pulseRateFor}
            linkedIssuesFor={linkedIssuesFor}
            validatedHrefs={validatedHrefs}
            onOpenThread={openThreadForInteraction}
            onClosePane={closeThreadPane}
            onNewTask={openNewThread}
            snoozeFor={snoozeFor}
            onAttentionEnter={attentionEnter}
            onAttentionLeave={attentionLeave}
            onHideLane={groupBy === "project" || groupBy === "group" ? hideLane : undefined}
            sweepCandidatesFor={sweepCandidatesFor}
            armedSweep={armedSweep}
            sweepRun={sweepRun}
            sweepNotice={sweepNotice}
            onDismissSweepNotice={clearSweepNotice}
            rankSaveError={rankSaveError}
            onDismissRankSaveError={dismissRankSaveError}
            familyStateSaveError={familyStateSaveError}
            onDismissFamilyStateSaveError={dismissFamilyStateSaveError}
            browserNotice={browserNotice}
            onDismissBrowserNotice={clearBrowserNotice}
            onSweepUndo={undoSweepFor}
            onSweepToggle={toggleSweepSelectionFor}
            onSweepRangeSelect={addSweepSelectionFor}
            sweepBlockedIds={sweepBlockedIds}
            onSweepArm={armSweepFor}
            onSweepDisarm={disarmSweep}
            onSweepConfirm={confirmSweepFor}
            onSweepCancel={cancelSweepFor}
            onDropDone={boardDropDone}
            onDropUnread={boardDropUnread}
            onDropPinned={boardDropPinned}
            rankStore={ranks}
            rawParentOf={familyIndex.rawParentOf}
            onReparent={boardReparent}
            onRankMove={boardRankMove}
            onRankClear={boardRankClear}
            // The lane menu's sort pair: one key per pick, persisted with the
            // other view preferences and synced to another window's write
            // through the storage event the useCrossWindowStorage hook reads.
            laneOrderDirections={laneOrderDirections}
            onLaneOrderDirection={persistLaneOrderDirection}
            menuActionsFor={menuActionsFor}
            reveal={revealRequest}
          />
        )}
      </div>
      {openThread === null ? null : (
        <ThreadPane
          thread={openThread}
          isArchived={openThreadIsArchived}
          isDone={doneIds.has(openThreadId ?? "")}
          snoozeWakeAt={openThreadId === null ? null : snoozeFor(openThreadId)}
          onToggleDone={(done) => {
            if (openThreadId === null) return;
            // User-initiated: release this card's pin so the move lands.
            releaseAttentionFor(new Set([openThreadId]));
            // Current intent: a state change lifts any snooze first.
            if (snoozedIds.has(openThreadId)) clearSnooze(openThreadId);
            setDoneIds((current) => {
              const next = new Set(current);
              if (done) next.add(openThreadId);
              else next.delete(openThreadId);
              return next;
            });
            // Returned rather than dropped: after a Mark Done the pane header
            // closes itself, and it holds that close until this write settles
            // (components/focus-board-thread-menu.tsx). The rejection is
            // handled here exactly as before — this board's state writes are
            // silent and bb's own toast owns the failure — and the settle is
            // what the header reads, so a rejected mark leaves the pane open.
            const write = rpc.call("done_set", { threadId: openThreadId, done });
            write.catch(() => {});
            return write;
          }}
          onToggleArchived={() => {
            if (openThreadId === null) return;
            if (openThreadIsArchived) {
              sdk.threads.unarchive({ threadId: openThreadId }).catch(() => {});
            } else {
              actions.archive(openThreadId);
            }
          }}
          onTogglePinned={() => {
            if (openThreadId === null || openThreadActive === null) return;
            // User-initiated: release this card's pin so the move lands.
            releaseAttentionFor(new Set([openThreadId]));
            // Same semantics as the card menu's pin: a state change lifts any
            // snooze first, and a live intent beats the parked value.
            if (snoozedIds.has(openThreadId)) clearSnooze(openThreadId);
            clearParkPin(openThreadId);
            // Arm the reveal claim first, then ask the host: the applied pin
            // (and the card's relocation into or out of the Pinned lane) lands
            // in a later commit, so the claim's consumption effect timing is
            // what makes the reveal land AFTER the move.
            pendingStateClaimsRef.current.set(openThreadId, {
              field: "isPinned",
              value: !openThreadActive.isPinned,
            });
            void actions.setPinned(openThreadId, !openThreadActive.isPinned);
          }}
          // The header's Focus Board control opens the same snooze picker the
          // cards and bb's own thread page open (components/focus-board-thread-
          // menu.tsx), so the pane keeps ONE snooze path.
          onOpenSnoozePicker={() => setSnoozeDialogFor(openThread.id)}
          onNewChildThread={() => openNewChildThread(openThread.id)}
          onRevealBrowserTab={() => {
            // The card menu's same gesture (app.tsx menuActionsFor), wired to
            // the open thread; outcome reporting rides the board banner, the
            // single home both entry points share.
            runBrowserReveal(openThread).catch((error) => {
              setBrowserNotice({ message: browserReachFailure(error) });
            });
          }}
          onToggleUnread={() => {
            if (openThreadId === null || openThreadActive === null) return;
            // User-initiated: release this card's pin so the move lands.
            releaseAttentionFor(new Set([openThreadId]));
            // Current intent: a state change lifts any snooze first.
            if (snoozedIds.has(openThreadId)) clearSnooze(openThreadId);
            // Arm the reveal claim first, the card menu's toggleRead way —
            // and with it the attention recapture's in-flight guard (the
            // strip above must not be re-pinned from the pre-gesture board
            // while the flip rides the host bridge).
            pendingStateClaimsRef.current.set(openThreadId, {
              field: "isUnread",
              value: !openThreadActive.isUnread,
            });
            if (openThreadActive.isUnread) {
              void actions.setRead(openThreadId, true);
            } else {
              // Same state-truth effects as every other mark-unread path:
              // a parked pin returns, a Done card un-does.
              applyUnreadStateEffects(openThreadId);
              void actions.setRead(openThreadId, false);
            }
          }}
          onRename={(title) => actions.rename(openThread.id, title)}
          onMaximize={() => navigate.toThread(openThread.id)}
          onClose={closeThreadPane}
          escapeSuppressed={newThreadOpen}
          escStopsRunningThread={escStopsRunningThread}
          referenceMentions={referenceMentions}
        />
      )}
      <NewThreadModal
        open={newThreadOpen}
        onOpenChange={setNewThreadOpen}
        defaultProjectId={newThreadProjectId}
        defaultEnvironment={newThreadEnvironmentSeed}
        defaultProviderId={newThreadGroupSeed?.providerId}
        defaultModel={newThreadGroupSeed?.model}
        focusRequest={composerFocusRequest}
        parentThreadId={newThreadParentId ?? undefined}
        parentThreadTitle={newThreadParentTitle}
        spawnParentTitle={newThreadNest?.spawnParentTitle}
        // The preset parent's group name, when it has a membership: the
        // dialog announces the child's inheritance before the prompt is
        // spent (a plain root spawn or an ungrouped parent hides the hint).
        parentGroupName={
          newThreadParentId !== null
            ? (groupRegistry[groupAssignments[newThreadParentId] ?? ""]?.name ?? undefined)
            : undefined
        }
        groupName={
          newThreadGroupId === null
            ? undefined
            : (groupRegistry[newThreadGroupId]?.name ?? newThreadGroupId)
        }
        // A group preset cannot follow to the main view either: the main
        // view spawns the thread but the group tag write would be lost —
        // the promise the dialog made ("Will be tagged into…") breaks.
        onMaximize={
          newThreadParentId === null && newThreadGroupId === null ? maximizeNewThread : undefined
        }
        rememberEnvironment={rememberSpawnEnvironment}
        onCreateProject={createProject}
        onCreateProjectFromPicker={pickedFolderCreate}
        onSpawned={handleComposerSpawnedThread}
      />
      {rotateOfferScene !== null && mountSettled && !openPreferenceOpen ? (
        <RotateWallpaperOfferDialog
          open
          scene={rotateOfferScene}
          onAccept={(family) => answerRotateWallpaperOffer("accepted", family)}
          onDecline={() =>
            answerRotateWallpaperOffer("declined", DEFAULT_WALLPAPER_COLOR_FAMILY)
          }
        />
      ) : null}
      <SettingsModal
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        tab={settingsTab}
        onTabChange={handleTabChange}
        entries={whatsNewEntries}
        escStopsRunningThread={settingValues?.escStopsRunningThread}
        newThreadShortcutKey={settingValues?.newThreadShortcutKey}
        openTarget={openTargetRaw}
        sweep={{
          doneArchiveValue: settingValues?.doneArchiveValue,
          doneArchiveUnit: settingValues?.doneArchiveUnit,
          idleArchiveValue: settingValues?.idleArchiveValue,
          idleArchiveUnit: settingValues?.idleArchiveUnit,
        }}
        onSetSweep={setSweepThreshold}
        onSetEscStopsRunningThread={setEscStopsRunningThread}
        onSetNewThreadShortcutKey={setNewThreadShortcutKey}
        onSetOpenTarget={setOpenTarget}
        cardTransport={cardTransport}
        follow={motionFollow}
        motionPacing={motionPacing}
        laneDirection={laneDirection}
        wallpaper={wallpaper}
        onSetCardTransport={persistCardTransport}
        onSetMotionFollow={(value) => persistMotion(value, motionPacing)}
        onSetMotionPacing={(value) => persistMotion(motionFollow, value)}
        onSetLaneDirection={persistLaneDirection}
        onWallpaperChange={persistWallpaper}
      />
      <OpenPreferenceDialog
        open={openPreferenceOpen}
        onAnswer={answerOpenTarget}
        onDismiss={dismissOpenTarget}
        error={openPreferenceError}
      />
      {snoozeDialogFor === null ? null : (() => {
        const dialogThread = threads.find((candidate) => candidate.id === snoozeDialogFor);
        if (dialogThread === undefined) {
          // The thread left the board while the picker was open: close quietly.
          setSnoozeDialogFor(null);
          return null;
        }
        return (
          <SnoozeDialog
            threadTitle={dialogThread.displayTitle}
            currentWakeAt={snoozeFor(dialogThread.id)}
            onConfirm={(wakeAt) => {
              snoozeUntil(dialogThread.id, wakeAt);
              setSnoozeDialogFor(null);
            }}
            onRemove={() => {
              clearSnooze(dialogThread.id);
              setSnoozeDialogFor(null);
            }}
            onCancel={() => setSnoozeDialogFor(null)}
          />
        );
      })()}
      {groupDialogFor === null ? null : (() => {
        const dialogThread = threads.find((candidate) => candidate.id === groupDialogFor);
        if (dialogThread === undefined) {
          setGroupDialogFor(null);
          return null;
        }
        return (
          <GroupDialog
            threadTitle={dialogThread.displayTitle}
            groups={Object.entries(groupRegistry).map(([id, group]) => ({ id, name: group.name }))}
            currentGroupId={groupAssignments[dialogThread.id] ?? null}
            onPick={(groupId) => {
              setThreadGroup(dialogThread.id, groupId);
              setGroupDialogFor(null);
            }}
            onCreate={async (name) => {
              // Close only once the write settles: a rejection keeps the
              // picker open with the typed name and the reason inline.
              await createAndAssignGroup(dialogThread.id, name);
              setGroupDialogFor(null);
            }}
            onRemove={() => {
              setThreadGroup(dialogThread.id, null);
              setGroupDialogFor(null);
            }}
            onRename={renameGroup}
            onDelete={deleteGroup}
            onCancel={() => setGroupDialogFor(null)}
          />
        );
      })()}
    </div>
    </PaneSheetCoverageProvider>
    </WallpaperActiveProvider>
  );
}

export default definePluginApp((app) => {
  // The brand mark joins the host's app-wide icon registry under the name
  // "FocusBoard", so every host-rendered surface that takes a `BbIconName`
  // — the sidebar nav row and the pane's title-bar tab — can draw the same
  // mark the manifest's branding.icon shows on the Tools pages, instead of
  // the Columns2 placeholder this registration used to hardcode.
  app.experimental_icons.register({
    name: "FocusBoard",
    component: FocusBoardAppIcon,
  });
  app.slots.navPanel({
    id: "board",
    title: "Focus Board",
    icon: "FocusBoard",
    path: PANEL_PATH,
    // The pane's thread arrives through the `subPath` prop (`t/<id>`), so
    // the open pane participates in browser history — bb's back arrow
    // reopens the pane state the user left, and deep links restore it.
    component: BoardPage,
  });
  // The Focus Board actions in bb's own thread-page header
  // (experimental_threadAction with placement "header", the host's split
  // button: one instance per visible thread pane). The native-pane move's
  // additive half: the board's Done, Snooze and New child actions travel with
  // the thread onto every host-rendered thread page, on this host and a split
  // pane alike, while the board's own pane still exists
  // (docs/plans/2026-11-17-native-thread-pane.md §6.2 step 2). Three
  // registrations share one split button: Done is the main action and its
  // label flips from the thread's metadata; Snooze and New child thread are
  // the rows behind its menu. The dialogs they open mount through the
  // app-wide overlay below.
  for (const registration of focusBoardThreadActionRegistrations) {
    app.slots.experimental_threadAction(registration);
  }
  app.slots.experimental_appOverlay({
    id: "thread-action-dialogs",
    component: FocusBoardThreadHeaderOverlay,
  });
  // A gear icon in the sidebar footer (beside the built-in Settings and
  // bug-report buttons) that jumps to this plugin's detail page in Tools,
  // where its declarative settings — all six, plus the mirrored look prefs
  // once the configuration-page section lands — render. It takes the
  // "configuration" noun on purpose: the board's own gear opens the settings
  // modal, and two gears named settings with two destinations was the
  // ambiguity the sync design killed (docs/plans settings-surface-sync).
  // bb's sidebar entry context menu is host-owned with no plugin extension
  // point, so this footer gear is the plugin's own shortcut to the
  // configuration panel.
  app.slots.sidebarFooterAction({
    id: "open-settings",
    title: "Focus Board configuration",
    icon: "Settings",
    run: (context) => context.openSettings(),
  });
  // The configuration page (the footer gear's destination) also hosts the
  // Appearance rows as a plugin-rendered section beside the declared
  // settings: same controls, same localStorage truth, no second store (the
  // sync design's D3). The section reads once at mount; a board instance is
  // never mounted on this page, so the next board visit applies an edit.
  app.slots.settingsSection({
    id: "appearance",
    title: "Appearance",
    description:
      "Card animations, motion, and wallpaper. These follow this browser, not bb's settings store.",
    component: AppearanceSettingsSection,
  });
  // The host paints its own ExternalLink glyph inside linkified anchors
  // rendered in this panel's pane (ThreadChat's markdown) — an atomic
  // inline that can wrap onto its own line at wrap widths. Fix it where
  // it is ours, in the app shell, by fusing glyph and last character
  // (components/host-link-glue.ts). The host's own main-thread windows
  // stay untouched here; that is filed upstream.
  app.contentScripts.register({
    id: "host-link-glue",
    mount: (context) => installHostLinkGlue(context),
  });
});
