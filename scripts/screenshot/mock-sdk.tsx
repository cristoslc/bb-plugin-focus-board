/**
 * Stand-in for `@get-bb/plugin-sdk/app` used only by the screenshot harness.
 * Vite aliases the SDK specifier to this module, so the real app code
 * (app.tsx + components/) renders unmodified against simulated data.
 *
 * Styling here uses inline styles exclusively: dist/app.css is the plugin's
 * compiled Tailwind output and only contains classes the plugin's own source
 * uses, so utility classes invented here would silently not exist.
 */
import { useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { ComponentType, ReactNode } from "react";
import { SIM_ATTENTION_THREADS, SIM_BULK_DONE_IDS, SIM_BULK_DONE_RECORDS, SIM_BULK_DONE_THREADS, SIM_BULK_THREADS, SIM_DEMO_THREADS, SIM_DESC_GROUP, SIM_DESC_GROUP_THREADS, SIM_DONE_IDS, SIM_DONE_MORE_THREADS, SIM_DONE_RECORDS, SIM_DONE_YOUNG_THREADS, SIM_DUAL_GROUPS, SIM_DUAL_GROUP_THREADS, SIM_GROUP_FAMILY_GROUPS, SIM_GROUP_FAMILY_THREADS, SIM_IDLE_BUSY_THREADS, SIM_ORCH_FAMILY_THREADS, SIM_OVERVIEW_GROUPS, SIM_OVERVIEW_LINKS, SIM_OVERVIEW_THREADS, SIM_PINNED_GROUP, SIM_PINNED_GROUP_THREADS, SIM_PROJECTS, SIM_PROVIDERS, SIM_SECTIONS, SIM_THREADS, SIM_WORKSPACE_FILES, SIM_WORK_PULSE_GROUPS, SIM_ZOOM_FAMILY_THREADS, type SimProject, type SimThread } from "./data";
import {
  type FractionColumn,
  mintLegacyColumn,
  ordersFromFractionStore,
} from "../../lib/rank-fractions";
// Pure constants only — lib/sweep would drag components/grouping into the
// mock, whose SDK-app import this file itself stands in for (cycle).
import { DAY_MS } from "../../lib/duration";
import { environmentNotSpawnableReason } from "../../lib/autotitle-thread-model";
// The host row's write semantics, shared with the second window
// (`?sharedHost=<token>`) and with the unit tests, so a received write applies
// the same function the writing window applied (scripts/screenshot/host-state.ts).
import { applyHostOp, type HostOp, type HostSignal, type HostState } from "./host-state";
import { createHostLog, hostLogPrefix } from "./host-log";
import { Icon as SharedIcon } from "../../components/ui/icon";

const Icon = SharedIcon;

export const registeredNavPanel: {
  path?: string;
  component?: ComponentType<{ subPath: string }>;
} = {};

export const registeredContentScripts: Array<{
  id: string;
  mount: (context: { signal: AbortSignal; pluginId: string; generation: number }) => unknown;
}> = [];

interface MockThreadActionRegistration {
  id: string;
  title: string;
  icon: string;
  group: string;
  order?: number;
  placement?: "header" | "menu";
  useData?: (input: {
    threadIds: readonly string[];
    experimental_threads: readonly unknown[];
  }) => unknown;
  item?: (input: Record<string, unknown>) => {
    label: string;
    detail?: string;
    icon: string;
    run: (input: { requestRename?: (threadId: string) => void }) => void | Promise<void>;
  } | null;
}

const mockThreadActions: MockThreadActionRegistration[] = [];
const mockAppOverlays = new Map<string, ComponentType<Record<string, never>>>();

export function definePluginApp(setup: (app: unknown) => void): unknown {
  setup({
    contentScripts: {
      register: (registration: { id: string; mount: unknown }) => {
        registeredContentScripts.push(registration as never);
      },
    },
    slots: {
      navPanel: (config: {
        path: string;
        component: ComponentType<{ subPath: string }>;
      }) => {
        registeredNavPanel.path = config.path;
        registeredNavPanel.component = config.component;
      },
      // The thread-header actions (the native-pane move's split-button
      // registrations): captured so `?page=thread-header` can draw a host
      // replica and verify scripts can inspect them. The board panel itself
      // renders no native thread page header.
      experimental_threadAction: (config: MockThreadActionRegistration) => {
        mockThreadActions.push(config);
      },
      experimental_appOverlay: (config: {
        id: string;
        component: ComponentType<Record<string, never>>;
      }) => {
        mockAppOverlays.set(config.id, config.component);
      },
      // The sidebar-footer settings gear (0.5.21): no sidebar renders in
      // the harness, but the registration is captured so the verify script
      // can assert the title (the "configuration" noun rule).
      sidebarFooterAction: (config: { id: string; title: string }) => {
        registeredSidebarFooterAction = { ...config };
      },
      // The plugin detail page's configuration section (the Appearance
      // mirror): captured so `?page=configuration` can mount it standalone
      // for the headless verify (the harness has no host plugin page).
      settingsSection: (
        config: {
          id: string;
          title?: string;
          description?: string;
          component: ComponentType<Record<string, never>>;
        },
      ) => {
        registeredSettingsSections[config.id] = { ...config };
      },
    },
    // The brand-icon registration (app.tsx FocusBoardAppIcon): no host
    // surface renders icons in the harness, so accept and drop it.
    experimental_icons: {
      register: (_registration: { name: string; component: ComponentType }) => undefined,
    },
  });
  return { id: "screenshot-mock" };
}

const MOCK_PLUGIN_ID = "focus-board";
let mockSubPath = "";
let mockRoot: ReturnType<typeof createRoot> | null = null;

// ── Load-path instrumentation (bench-only, inert) ─────────────────────────
// `__perfMarks` is one monotonic (performance.now) timeline the load bench
// (scripts/perf/load-bench.mjs) reads after load. Every mark below is
// pushed unconditionally: a plain array write has no observable effect on a
// board run, so UAT suites and screenshots carry zero cost — the bench is
// the only reader.
const perfMarks: { label: string; t: number }[] = [];
const pushPerfMark = (label: string): void => {
  perfMarks.push({ label, t: performance.now() });
};
pushPerfMark("fb:mock-sdk-eval");
(globalThis as unknown as { __perfMarks: typeof perfMarks }).__perfMarks = perfMarks;

// The bench's staged-load knobs, each defaulting to EXACTLY today's
// behavior: no parameter, no mark-affecting, no timing change.
//
// - `?sidebarDelay=<ms>` models the host's async first sidebar fetch: the
//   mock initially answers `loading` (the app's own loading view), then
//   flips ready after the delay. Absent → the sidebar is ready at the first
//   read, like every UAT suite has always seen.
// - `?rpcLatency=<ms>` models the plugin bridge's per-RPC round trip.
// - `?metaScanMs=<ms>` models the production server's per-thread metadata
//   scan inside the list handlers (the getPluginMetadata hops the
//   real server pays): it widens ONLY the modeled *_list calls to the
//   parallel-scan wall the production shape costs (16 concurrent reads —
//   see modeledScanDelayMs below). Absent → 0, so the mock
//   stays the instant in-memory reader.
const PAGE_PARAMS = new URLSearchParams(window.location.search);
const SIDEBAR_DELAY_MS = Math.max(0, Number(PAGE_PARAMS.get("sidebarDelay") ?? "0") || 0);
const RPC_LATENCY_MS = Math.max(0, Number(PAGE_PARAMS.get("rpcLatency") ?? "0") || 0);
const META_SCAN_MS = Math.max(0, Number(PAGE_PARAMS.get("metaScanMs") ?? "0") || 0);
const perfSleep = (ms: number): Promise<void> =>
  ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();

/**
 * The modeled production scan wall for one list call, in ms. The shape this
 * models is the REAL server's (server.ts): the four per-thread state lists
 * scan the thread list and read one `getPluginMetadata` hop per row, and
 * done_list reads per done id. Since the bounded parallel fan-out
 * (LIST_READ_CONCURRENCY in server.ts, issue #369) those reads run 16 at a
 * time in chunked `Promise.all`s: a handler's wall is
 * `ceil(N / LIST_READ_CONCURRENCY) * META_SCAN_MS` — one hop per chunk
 * (N=500 → 32 chunk walls ≈ 48ms), not N serial hops. The serial shape's
 * `N * META_SCAN_MS` is gone; a future reshape (batched / server-side
 * read) updates the modeled cost for THAT handler in the same pull
 * request — the model is the mock's stand-in for the handler's real
 * wall-time shape, not a permanent accusation.
 */
/** Mirrors server.ts's LIST_READ_CONCURRENCY. */
const LIST_READ_CONCURRENCY = 16;

function modeledScanDelayMs(method: string, threadCount: number): number {
  if (META_SCAN_MS <= 0) return 0;
  if (method === "link_list" || method === "pin_parks_list" || method === "error_acks_list" || method === "snooze_list") {
    return Math.ceil(threadCount / LIST_READ_CONCURRENCY) * META_SCAN_MS;
  }
  if (method === "done_list") {
    return Math.ceil(simDoneIds.size / LIST_READ_CONCURRENCY) * META_SCAN_MS;
  }
  // The mount aggregate (issue #424) reads each thread's namespace ONCE and
  // projects every list from it, so it pays one scan wall for the six lists
  // the individual handlers above price separately. A model that left it at
  // zero would price the fix as free and the bench would stop measuring it.
  if (method === "board_state_get") {
    return Math.ceil(threadCount / LIST_READ_CONCURRENCY) * META_SCAN_MS;
  }
  return 0;
}

function mockRender(): void {
  const Component = registeredNavPanel.component;
  const rootElement = document.getElementById("root");
  if (!Component || !rootElement) return;
  if (mockRoot === null) mockRoot = createRoot(rootElement);
  mockRoot.render(<Component subPath={mockSubPath} />);
  // Mount the plugin's content scripts once, like the real host does per
  // frontend generation; the board's glue sweep runs against the mock DOM.
  if (!mount.contentScripts) {
    mount.contentScripts = true;
    for (const script of registeredContentScripts) {
      const disposer = script.mount({
        pluginId: MOCK_PLUGIN_ID,
        generation: 1,
        signal: new AbortController().signal,
      });
      mount.dispose.push(typeof disposer === "function" ? disposer : null);
    }
  }
}

/** Mount bookkeeping for the mock generation above. */
const mount: { contentScripts: boolean; dispose: Array<(() => void) | null> } = {
  contentScripts: false,
  dispose: [],
};

/**
 * A minimal real-history router for the panel route, so UAT steps can drive
 * genuine browser back/forward against the app's pane-history behavior.
 *
 * Mirrors the two contract clauses the app is written against:
 * - a push re-renders the panel with the new `subPath`;
 * - an external history change (back/forward, popstate) re-renders it too.
 */
function installMockRouter(panelPath: string): void {
  const base = `${window.location.pathname}#/plugins/${MOCK_PLUGIN_ID}/${panelPath}`;
  const subPathFromUrl = (): string => {
    const prefix = `#/plugins/${MOCK_PLUGIN_ID}/${panelPath}`;
    const hash = window.location.hash;
    if (!hash.startsWith(prefix)) return "";
    const rest = hash.slice(prefix.length);
    return rest.startsWith("/") ? rest.slice(1) : rest;
  };
  mockSubPath = subPathFromUrl();
  window.addEventListener("popstate", () => {
    mockSubPath = subPathFromUrl();
    mockRender();
  });
  (window as unknown as {
    __mockRouter: { push: (subPath: string, replace: boolean) => void };
  }).__mockRouter = {
    push: (subPath, replace) => {
      const next = subPath === "" ? base : `${base}/${subPath}`;
      const before = history.length;
      if (replace) history.replaceState(null, "", next);
      else history.pushState(null, "", next);
      console.log("ROUTER", JSON.stringify({ subPath, replace, lenBefore: before, lenAfter: history.length }));
      mockSubPath = subPath;
      mockRender();
    },
  };
}

/** Mount (once) the panel the app registered, under the mock router. */
export function mountRegisteredPanel(): void {
  const panelPath = registeredNavPanel.path;
  if (panelPath === undefined) throw new Error("harness: no nav panel registered");
  installMockRouter(panelPath);
  // A window that OPENS with a split (`?staleNativePane=1`, `?pageNativePane=1`)
  // renders bb's pane chrome before the first layout change: the click's focus
  // lever for a pane showing no thread is a press on that chrome, so it has to
  // exist before the click, not only after one.
  applyMockSplitChrome();
  mockRender();
}

/**
 * Standalone config-page mount (`?page=configuration`): the harness has no
 * host plugin-detail page, so this renders the registered settings section
 * bare. The headless verify drives the mirrored Appearance rows against the
 * same mock SDK the board runs on.
 */
export function mountRegisteredConfigSection(): void {
  const section = registeredSettingsSections["appearance"];
  if (section === undefined) throw new Error("harness: no settings section registered");
  const rootElement = document.createElement("div");
  rootElement.setAttribute("data-focus-board-config-section", "");
  rootElement.className = "p-6";
  document.body.append(rootElement);
  // Render through JSX (an element, never a direct call): the section uses
  // hooks, which only work inside the renderer's component context.
  const Section = section.component;
  createRoot(rootElement).render(<Section {...( {} as Record<string, never>)} />);
}

/**
 * `?page=thread-header`: the harness renders no host thread page, so this
 * draws a replica of bb's header action row (48px tall, right-aligned 28px
 * controls) from the registered `experimental_threadAction` header actions,
 * calling each registration's `useData` and `item` the way the host does. The
 * live host's split button is the host's own chrome; this replica only lets the
 * harness photo the registered action data and dialogs on the real compiled CSS.
 */
export function mountRegisteredThreadHeaderAction(options: {
  threadId: string;
  compact: boolean;
}): void {
  const registrations = mockThreadActions
    .filter((registration) => registration.placement === "header")
    .sort((left, right) => {
      if (left.group !== right.group) return left.group < right.group ? -1 : 1;
      return (left.order ?? Number.MAX_SAFE_INTEGER) - (right.order ?? Number.MAX_SAFE_INTEGER);
    });
  if (registrations.length === 0) throw new Error("harness: no thread header actions registered");
  const Overlay = mockAppOverlays.get("thread-action-dialogs");
  const surface = document.createElement("div");
  surface.setAttribute("data-focus-board-thread-header-row", "");
  // The plugin's compiled CSS is scoped to the plugin's host attribute
  // (`:where([data-bb-plugin=focus-board], [data-bb-plugin-root]:not(...))
  // .class`), and the harness root carries it. This mount sits outside that
  // root, so the replica row carries the scope itself — exactly what the host
  // puts on a portalled surface — or every utility on the control silently
  // drops and the trigger measures as an unstyled button.
  surface.setAttribute("data-bb-plugin", "focus-board");
  // Inline styles, not utilities: the harness renders the plugin's compiled
  // CSS, which carries only the classes the app itself uses, so a host row
  // spelled in utilities would silently lose the ones nobody wrote.
  surface.style.cssText = [
    "height:48px",
    "display:flex",
    "align-items:center",
    "justify-content:flex-end",
    "gap:4px",
    "padding:0 16px",
    "border-bottom:1px solid var(--border)",
    "background:var(--background)",
  ].join(";");
  const slot = document.createElement("span");
  slot.setAttribute("role", "group");
  slot.style.cssText = "display:inline-flex;align-items:center;gap:4px";
  surface.append(slot);
  // Prepended: the harness root is a full-height empty div in this page mode,
  // so appending would park the row off the bottom of the viewport.
  document.body.prepend(surface);
  const target = {
    id: options.threadId,
    projectId: "proj_1",
    parentThreadId: null,
    parentNotifications: "all",
    archivedAt: null,
    pinnedAt: null,
    sectionId: null,
    isUnread: false,
    isHidden: false,
    status: "idle",
    environment: null,
  };
  function MockHeaderActions() {
    const navigate = useBbNavigate();
    const context = {
      sdk: mockSdk,
      navigate,
      panel: {},
      composer: null,
      threadRequests: mockThreadRequests,
    };
    const evaluated = registrations.map((registration) => {
      const data = registration.useData
        ? registration.useData({
            threadIds: [options.threadId],
            experimental_threads: [target],
          })
        : undefined;
      const action = registration.item
        ? registration.item({ ...context, thread: target, data })
        : null;
      return { registration, action };
    });
    return (
      <>
        {evaluated.map(({ registration, action }) =>
          action === null ? null : (
            <button
              key={registration.id}
              type="button"
              className="inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-sm"
              onClick={() => {
                void action.run({ requestRename: () => {} });
              }}
            >
              <Icon name={action.icon} className="size-4" aria-hidden />
              <span>{action.label}</span>
            </button>
          ),
        )}
        {Overlay === undefined ? null : <Overlay {...( {} as Record<string, never>)} />}
      </>
    );
  }
  createRoot(slot).render(<MockHeaderActions />);
}

export function useBbNavigate(): unknown {
  return {
    // bb's route reconciliation lands the route's content in the pane that
    // already holds it (focusing it), else in the focused pane — the rule the
    // board's one-pane replacement is built on. Two properties of the real
    // router matter and are modelled here: a navigation to the route the app
    // is already on is a no-op (no reconciliation, no focus change), and a
    // thread the host cannot resolve leaves the app on its fallback route.
    toThread: (threadId: string, options?: { split?: boolean }) => {
      // The retired sidebar-actions hook's `open(threadId, { split: true })`
      // now rides `toThread`'s own split option: it records the native open
      // and places the pane, with the route following without plain navigation.
      if (options?.split === true) {
        nativeOpenLog.push({ threadId, split: true });
        mockRouteThreadId = threadId;
        mockRouteFellBack = false;
        mockPlaceSplitOpen(threadId);
        return;
      }
      if (threadId === mockRouteThreadId) return;
      if (!simThreads.some((thread) => thread.id === threadId)) {
        mockRouteThreadId = null;
        mockRouteFellBack = true;
        return;
      }
      mockRouteThreadId = threadId;
      mockRouteFellBack = false;
      mockReconcileRoute(threadId);
    },
    toProject: () => {},
    toPluginPanel: (
      _path: string,
      options?: { subPath?: string; replace?: boolean },
    ): boolean => {
      const router = (
        window as unknown as {
          __mockRouter?: { push: (subPath: string, replace: boolean) => void };
        }
      ).__mockRouter;
      if (router === undefined) return false;
      router.push(options?.subPath ?? "", options?.replace === true);
      return true;
    },
  };
}

/** The plugin id the real SDK resolves from the host registration. */
export function experimental_usePluginId(): string {
  return MOCK_PLUGIN_ID;
}

/**
 * The split layout the board's native-pane awareness reads. The harness
 * mounts the board as the only pane, and simulates bb's placement rules on
 * top of it: `useBbNavigate().toThread(id, { split: true })` inserts a
 * right-hand pane beside the focused one (the board, at first) and
 * `useBbNavigate().toThread(id)` runs bb's route reconciliation — a thread
 * already in a pane focuses it, any other replaces the FOCUSED pane. That is
 * the machinery the board's one-pane rule drives
 * (lib/native-pane-ownership.ts), so the harness can assert how many panes a
 * click leaves behind, not only which host call it made.
 */
interface MockSplitPane {
  paneId: string;
  threadId: string | null;
  isFocused: boolean;
}
const BOARD_ONLY_PANES: readonly MockSplitPane[] = [
  { paneId: "pane-1", threadId: null, isFocused: true },
];
/** The harness window has no split unless a suite asks for one
 *  (`?nativeSplit=1`): every other suite was written against a single-pane
 *  window, and bb reports no layout there either. */
const mockSplitsEnabled = new URLSearchParams(
  typeof location === "undefined" ? "" : location.search,
).has("nativeSplit");
/**
 * The stale-record shape the operator reported (2026-11-21): the board's
 * record names a pane that the operator has since navigated to another thread,
 * so `resolveBoardNativePane` cannot match it. `?staleNativePane=1` (with
 * `?nativeSplit=1`) opens the window with the board focused, the operator's
 * pane showing `STALE_PANE_THREAD`, and the record naming `STALE_RECORD_THREAD`
 * in that same pane. The record is seeded into localStorage because the board
 * reads it at mount (lib/native-pane-ownership.ts `nativePaneStorageKey`), and
 * a suite cannot write it in time from the outside.
 */
const mockStaleNativePane = new URLSearchParams(
  typeof location === "undefined" ? "" : location.search,
).has("staleNativePane");
/**
 * The page-route shape the operator reported on 2026-11-23 ("mostly when I
 * navigate the native pane to a different location (like Decisions)"): the
 * board's pane has been navigated to a PAGE, which the host reports with
 * `threadId: null`, so there is no thread to open in order to focus that pane.
 * `?pageNativePane=1` (with `?nativeSplit=1`) opens the window that way: the
 * board focused, its pane showing no thread at all, and the record naming that
 * pane. The click's focus lever there is a press on the pane's own container
 * (lib/native-pane-focus.ts), which this harness models like bb's pane chrome.
 */
const mockPageNativePane = new URLSearchParams(
  typeof location === "undefined" ? "" : location.search,
).has("pageNativePane");
const STALE_PANE_THREAD = "thr_review_pr";
const STALE_RECORD_THREAD = "thr_rpc_auth";
let mockHostPanes: readonly MockSplitPane[] =
  mockStaleNativePane || mockPageNativePane
    ? [
        { paneId: "pane-1", threadId: null, isFocused: true },
        {
          paneId: "pane-2",
          threadId: mockPageNativePane ? null : STALE_PANE_THREAD,
          isFocused: false,
        },
      ]
    : BOARD_ONLY_PANES;
if (mockStaleNativePane || mockPageNativePane) {
  try {
    window.localStorage.setItem(
      "focus-board:boardNativeThreadPane",
      JSON.stringify({ paneId: "pane-2", threadId: STALE_RECORD_THREAD }),
    );
  } catch {
    // A storage-less context has no record: the suite then reads "no pane of
    // the board's" from an absent record instead of a stale one.
  }
}
/** The app's route thread, and whether a navigation fell back because the
 *  host could not resolve the thread. */
let mockRouteThreadId: string | null = null;
let mockRouteFellBack = false;
let mockSplitSnapshot: { panes: readonly MockSplitPane[] } | null = null;
const splitLayoutListenerSet = new Set<() => void>();
function refreshMockSplit(): void {
  mockSplitSnapshot =
    !mockSplitsEnabled || mockHostPanes.length < 2 ? null : { panes: mockHostPanes };
  for (const listener of [...splitLayoutListenerSet]) listener();
}
// A window that opens WITH a split (`?staleNativePane=1`, `?pageNativePane=1`)
// publishes its layout before the board mounts: every other suite starts at one
// pane and lets the click do the splitting, which reads null through this hook.
if (mockStaleNativePane || mockPageNativePane) refreshMockSplit();
/**
 * The host's split chrome, which the harness otherwise leaves out. bb places
 * the board's pane and a thread pane side by side at equal widths, so a split
 * halves the board. Without this the harness's layout never narrows and a
 * keep-in-view assertion after a native open would pass without measuring the
 * thing the split does. The pane element is a bare stand-in: the suites assert
 * the mock's pane records (`__uat.nativePanes()`), never this DOM.
 *
 * Both panes carry what bb's pane containers carry on the installed 0.50.1
 * build (`scripts/screenshot/probe-board-shortcut-focus.mjs`): the
 * `data-split-pane-id` the layout reports, `tabindex="-1"`, and
 * `data-focused`. The board's own container matters most: bb focuses it on
 * pointerdown, so a keystroke after a click inside the board is aimed at the
 * container AROUND the plugin panel. Without the attribute and the tabindex the
 * harness's board always sits outside any pane container, which is exactly the
 * state in which the board's single-key shortcuts stand down — the shape that
 * let the 2026-11-23 "/" bug live in the harness and only in the harness.
 */
function applyMockSplitChrome(): void {
  const rootElement = document.getElementById("root");
  if (rootElement === null) return;
  const split = mockSplitsEnabled && mockHostPanes.length >= 2;
  const boardContainer = document.getElementById("mock-split-board-pane");
  if (!split) {
    document.getElementById("mock-split-pane")?.remove();
    if (boardContainer !== null) {
      boardContainer.parentElement?.insertBefore(rootElement, boardContainer);
      boardContainer.remove();
    }
    rootElement.style.cssText = "";
    return;
  }
  let host = document.getElementById("mock-split-host");
  if (host === null) {
    host = document.createElement("div");
    host.id = "mock-split-host";
    host.style.cssText = "display:flex;height:100%;width:100%;min-height:0;";
    rootElement.parentElement?.insertBefore(host, rootElement);
    host.append(rootElement);
  }
  let boardPane = boardContainer;
  if (boardPane === null) {
    boardPane = document.createElement("div");
    boardPane.id = "mock-split-board-pane";
    boardPane.setAttribute("data-split-pane-id", "pane-1");
    boardPane.setAttribute("tabindex", "-1");
    host.insertBefore(boardPane, rootElement);
    boardPane.append(rootElement);
  }
  boardPane.style.cssText = "flex:1 1 0;min-width:0;height:100%;overflow:hidden;";
  rootElement.style.cssText = "width:100%;height:100%;overflow:hidden;";
  let pane = document.getElementById("mock-split-pane");
  if (pane === null) {
    pane = document.createElement("div");
    pane.id = "mock-split-pane";
    pane.setAttribute("data-split-pane-id", "pane-2");
    pane.setAttribute("tabindex", "-1");
    pane.setAttribute("data-probe-mock-pane", "");
    pane.style.cssText =
      "flex:1 1 0;min-width:0;height:100%;border-left:1px solid var(--border);";
    host.append(pane);
  }
  // The host's focus styling, from the layout the board reads: one pane is
  // focused, and its container says so.
  for (const [container, paneId] of [
    [boardPane, "pane-1"],
    [pane, "pane-2"],
  ] as const) {
    const record = mockHostPanes.find((candidate) => candidate.paneId === paneId);
    container.setAttribute("data-focused", record?.isFocused === true ? "true" : "false");
  }
}

/**
 * bb re-creates the panel's React subtree on the first split and the last
 * unsplit (its workspace split renderer swaps parent element types at the same
 * position; lib/board-snapshot quotes it). The harness models that re-creation
 * on the same transitions, so a suite can prove the remount bridge and the
 * keep-in-view fit against the layout a split really produces. Module state
 * (threads, panes, the plugin's snapshot slot) outlives the unmount, exactly as
 * it does in the host's document.
 */
function mockHostRemount(): void {
  const rootElement = document.getElementById("root");
  if (rootElement === null) return;
  if (mockRoot !== null) {
    mockRoot.unmount();
    mockRoot = null;
  }
  rootElement.replaceChildren();
  mockRender();
}

function setMockHostPanes(panes: readonly MockSplitPane[]): void {
  const wasSplit = mockHostPanes.length >= 2;
  mockHostPanes = panes;
  const isSplit = panes.length >= 2;
  refreshMockSplit();
  applyMockSplitChrome();
  if (wasSplit !== isSplit) {
    // A microtask, not the same tick: the click's own handler is still
    // running, and the app has not rendered the pane yet. The host tears the
    // subtree down after its layout commit, which is one task later here.
    queueMicrotask(() => mockHostRemount());
  }
}
function focusedMockPane(
  panes: readonly MockSplitPane[],
): MockSplitPane | undefined {
  return panes.find((pane) => pane.isFocused) ?? panes[0];
}
function focusMockPane(
  panes: readonly MockSplitPane[],
  paneId: string,
): MockSplitPane[] {
  return panes.map((pane) => ({ ...pane, isFocused: pane.paneId === paneId }));
}
/**
 * bb moves pane focus on pointerdown: its pane container is the focusable
 * element, and the layout's focused pane follows the click. The harness has to
 * move it too, or a click on the board leaves the layout naming the OTHER pane
 * while the board's container holds the keyboard — a state bb never reaches,
 * and the state in which the board's single-key shortcuts correctly stand
 * down. The DOM focus itself comes from the container's `tabindex="-1"`; this
 * only brings the layout's focus record along.
 */
if (typeof document !== "undefined") {
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (!mockSplitsEnabled || mockHostPanes.length < 2) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const paneId =
        target.closest("[data-split-pane-id]")?.getAttribute("data-split-pane-id") ?? null;
      if (paneId === null) return;
      const focused = mockHostPanes.find((pane) => pane.isFocused);
      if (focused !== undefined && focused.paneId === paneId) return;
      setMockHostPanes(focusMockPane(mockHostPanes, paneId));
    },
    { capture: true },
  );
}
/** bb's `openThreadInSplit`, placement only. */
function mockPlaceSplitOpen(threadId: string): void {
  if (!mockSplitsEnabled) return; // a single-pane window: plain navigation
  const panes = mockHostPanes;
  const existing = panes.find((pane) => pane.threadId === threadId);
  if (existing !== undefined) {
    setMockHostPanes(focusMockPane(panes, existing.paneId));
    return;
  }
  const focused = focusedMockPane(panes);
  if (focused === undefined) return;
  if (panes.length >= 8) {
    setMockHostPanes(
      panes.map((pane) =>
        pane.paneId === focused.paneId
          ? { ...pane, threadId, isFocused: true }
          : { ...pane, isFocused: false },
      ),
    );
    return;
  }
  const ids = new Set(panes.map((pane) => pane.paneId));
  let sequence = 1;
  while (ids.has(`pane-${sequence}`)) sequence += 1;
  const inserted: MockSplitPane = {
    paneId: `pane-${sequence}`,
    threadId,
    isFocused: true,
  };
  const unfocused = focusMockPane(panes, inserted.paneId);
  const index = unfocused.findIndex((pane) => pane.paneId === focused.paneId);
  setMockHostPanes([
    ...unfocused.slice(0, index + 1),
    inserted,
    ...unfocused.slice(index + 1),
  ]);
}
/** bb's route reconciliation: focus the pane holding the content, else
 *  replace the focused pane. */
function mockReconcileRoute(threadId: string): void {
  if (!mockSplitsEnabled || mockHostPanes.length < 2) return; // plain navigation
  const panes = mockHostPanes;
  const existing = panes.find((pane) => pane.threadId === threadId);
  if (existing !== undefined) {
    setMockHostPanes(focusMockPane(panes, existing.paneId));
    return;
  }
  const focused = focusedMockPane(panes);
  if (focused === undefined) return;
  setMockHostPanes(
    panes.map((pane) =>
      pane.paneId === focused.paneId
        ? { ...pane, threadId, isFocused: true }
        : { ...pane, isFocused: false },
    ),
  );
}
export function useSidebarSplitLayout(): unknown {
  useSyncExternalStore(
    (onStoreChange) => {
      splitLayoutListenerSet.add(onStoreChange);
      return () => {
        splitLayoutListenerSet.delete(onStoreChange);
      };
    },
    () => mockSplitSnapshot,
  );
  return mockSplitSnapshot;
}

export function experimental_useSidebarThreads(): unknown {
  // Subscribe to the sidebar's revision so a host push re-renders the board.
  useSyncExternalStore(
    (onStoreChange) => {
      sidebarListenerSet.add(onStoreChange);
      return () => {
        sidebarListenerSet.delete(onStoreChange);
      };
    },
    () => simThreadsRevision,
  );
  // The staged host fetch (`?sidebarDelay=`): "loading" until the timer
  // flips the store ready, exactly the shape the app's own loading view
  // renders against. Rev 0 with no threads is the loading read; the flip
  // bumps the revision and re-renders the board with thread data.
  if (!sidebarReady) {
    return {
      status: "loading",
      threads: SIDEBAR_LOADING_THREADS,
      projects: SIDEBAR_LOADING_PROJECTS,
      sections: SIM_SECTIONS,
      experimental_archived: null,
    };
  }
  return {
    status: "ready",
    // The live array, not the constant: setPinned rewrites it, and the app's
    // memo chain keyed on this identity must see a fresh object to re-sort
    // the Pinned lane.
    threads: simThreads,
    projects: simProjects,
    sections: SIM_SECTIONS,
    experimental_archived: null,
  };
}

/**
 * The simulated sidebar's readiness, and the one-time `fb-sidebar-ready`
 * mark: the load bench's stage fence between "the host has not answered
 * with threads yet" and "the board's own render is driving". Fires on the
 * first ready read in the default (immediate) mode and at the flip in the
 * staged mode; the once-flag keeps repeated hook reads from double-marking.
 */
let sidebarReady = SIDEBAR_DELAY_MS <= 0;
let sidebarReadyAnnounced = false;
/** Stable identity empties for the staged loading answer: a fresh literal per
 *  render would churn every memo chain keyed on the sidebar arrays' identity
 *  (a render loop with unstable effects), so the staged loading read shares
 *  one immutable pair. */
const SIDEBAR_LOADING_THREADS: readonly SimThread[] = [];
const SIDEBAR_LOADING_PROJECTS: readonly SimProject[] = [];
function announceSidebarReady(): void {
  if (sidebarReadyAnnounced) return;
  sidebarReadyAnnounced = true;
  pushPerfMark("fb-sidebar-ready");
}
/**
 * The mark's actual firing points: in the immediate mode at module init (the
 * sidebar's data IS ready when this module has evaluated), and at the flip's
 * completion in the staged mode, where threadsWait prices the modeled host
 * fetch. Never at a hook read: a render-time read precedes the first commit
 * and would price a negative wait — the unconditional module-init announce
 * this block once had did exactly that in the staged mode too.
 */
if (SIDEBAR_DELAY_MS > 0) {
  setTimeout(() => {
    sidebarReady = true;
    simThreadsRevision += 1;
    for (const listener of sidebarListenerSet) listener();
    announceSidebarReady();
  }, SIDEBAR_DELAY_MS);
} else {
  announceSidebarReady();
}

/** A copy the mock actions can rewrite; the constant stays pristine. In
 *  screenshot demo mode (`?demo=1`) it also gains the fresh demo families
 *  (data.ts SIM_DEMO_THREADS) so shots show nested child threads folded and
 *  unfolded in the attention lanes. UAT suites never set the flag, so their
 *  lane and column-order assertions see exactly the base fixture. The empty
 *  flag (`?empty=1`) takes precedence over both: simThreads starts as an
 *  empty array, so the release-safety gate can photograph and judge the
 *  empty-workspace board a first-run operator sees. */
const EMPTY_MODE = new URLSearchParams(window.location.search).get("empty") === "1";
const DEMO_MODE = new URLSearchParams(window.location.search).get("demo") === "1";
// `?overview=1` (the README overview GIF and stills): the purpose-built
// six-lane board in data.ts SIM_OVERVIEW_THREADS, with its three feature
// groups registered below. It replaces the base fixture rather than adding
// to it — the base board's nine lanes push Done off-screen and scatter the
// states the storyboard needs adjacent. Never set by UAT.
const OVERVIEW_MODE = new URLSearchParams(window.location.search).get("overview") === "1";
// `?scale=N` (performance probes only): append N synthetic bulk threads
// (data.ts SIM_BULK_THREADS) so a probe measures a board the size a
// long-lived workspace reaches, where the ~50-thread fixture is too small to
// show a bottleneck. 0 (the default) leaves every fixture byte-for-byte what
// the UAT suites and screenshots depend on.
const SCALE = Math.max(0, Number(new URLSearchParams(window.location.search).get("scale") ?? "0") || 0);
// `?attention=N` (the pulse probe, #260): append N all-attention threads
// (data.ts SIM_ATTENTION_THREADS), each rendering the REAL pulsing treatment.
// Unlike the probe's injected clones, these exercise the shipped card's pulse
// path, so the pulse cliff is measured on genuine board pulses.
const ATTENTION = Math.max(0, Number(new URLSearchParams(window.location.search).get("attention") ?? "0") || 0);
// `?done=N` (the sweep-latency probe): append N threads already marked Done,
// so the Done column carries the card count a long-lived workspace reaches
// (the operator's own board: 1,363 live Done cards beside 390 live threads).
// The Done lane is rebuilt by every board assembly, so a probe that leaves it
// nearly empty prices an assembly nobody has. 0 (the default) leaves every
// fixture byte-for-byte what the UAT suites and screenshots depend on.
const DONE_BULK = Math.max(0, Number(new URLSearchParams(window.location.search).get("done") ?? "0") || 0);
// `?doneEligible=N` (this probe and the bulk-archive UAT): among the `?done=`
// fixture, only the first N carry past-threshold Done records; the rest are
// stamped 6h ago so they render densely in Done but the broom proposes just
// N — the long-lived workspace where a 50-card sweep runs beside 1,250
// recently retired cards. Absent => every bulk Done card is eligible.
const DONE_BULK_ELIGIBLE_PARAM = new URLSearchParams(window.location.search).get("doneEligible");
const DONE_BULK_ELIGIBLE =
  DONE_BULK_ELIGIBLE_PARAM === null
    ? DONE_BULK
    : Math.max(0, Math.min(DONE_BULK, Number(DONE_BULK_ELIGIBLE_PARAM) || 0));
// `?zoomfamily=1` (the family-zoom GIF capture only): append the 24-child
// zoom fixture (data.ts SIM_ZOOM_FAMILY_THREADS) — a parent with far more
// children than the standard demo families carry, so the right-click →
// "Zoom to family" sequence reads on a family whose size is the point.
const ZOOM_FAMILY_MODE = new URLSearchParams(window.location.search).get("zoomfamily") === "1";
// `?workpulse=N` (the rate-pulse probe, #279): append N feature groups of three
// active members each, and answer `pulse_rates` for those ids with a spread of
// rates — so a probe measures genuine `working` dots breathing through the
// shipped rate pulse. The probe also passes `?collapsedGroups=` listing these
// group ids, which is what folds the boxes into dot strips.
const WORKPULSE = Math.max(
  0,
  Number(new URLSearchParams(window.location.search).get("workpulse") ?? "0") || 0,
);
const WORKPULSE_DATA =
  WORKPULSE > 0
    ? SIM_WORK_PULSE_GROUPS(WORKPULSE)
    : { threads: [] as SimThread[], groups: [] as { groupId: string; name: string; memberIds: string[] }[] };
// `?descgroup=1` (issue #321, the folded group card's descendant dots): append
// the SIM_DESC_GROUP fixture (data.ts), a feature group whose first member is a
// family root with children and grandchildren, so passing
// `?collapsedGroups=grp_desc` paints the three-tier dot grid on a real board.
const DESCGROUP_MODE = new URLSearchParams(window.location.search).get("descgroup") === "1";
// `?orchestrator=1` (the "grandchildren don't pop out" repro): append the
// orchestrator fixture (data.ts SIM_ORCH_FAMILY_THREADS) — a root with nine
// lieutenants and 77 grandchildren, the shape the operator screenshotted.
const ORCH_MODE = new URLSearchParams(window.location.search).get("orchestrator") === "1";
// The three release-demo fixtures the base demo board could not stage
// (data.ts), each its own flag so no UAT suite or still picks them up by
// accident:
// - `?idlebusy=1`: a family whose idle child carries a running grandchild.
// - `?dualgroups=1`: a pinned parent whose child sits in another group.
// - `?pinnedgroup=1`: a feature group whose only member is pinned.
const IDLE_BUSY_MODE = new URLSearchParams(window.location.search).get("idlebusy") === "1";
// `?envgate=1`: the thread-model row's environment gate (v1.7.7's demo
// fixture) — the row-blocked availability a destroyed environment produces,
// with the gate's own refusal wording imported verbatim so the filmed row
// cannot drift from the shipped helper.
const ENVGATE_MODE = new URLSearchParams(window.location.search).get("envgate") === "1";
const DUAL_GROUPS_MODE = new URLSearchParams(window.location.search).get("dualgroups") === "1";
const PINNED_GROUP_MODE = new URLSearchParams(window.location.search).get("pinnedgroup") === "1";
// `?groupfamily=1`: the cross-group family the Group filter keeps whole — a
// parent in one group with a child in another (the operator's 2026-11-11
// ruling), plus a member of the other group so its lane has a reason to stand.
const GROUP_FAMILY_MODE = new URLSearchParams(window.location.search).get("groupfamily") === "1";
// `?donemore=1` (the Done-row rendered-sweep GIF capture only): append the
// done-more fixture (data.ts SIM_DONE_MORE_THREADS) — a family whose eight
// Done children overflow a context lane's Done row, so the row's tail hides
// behind the lane's "+N more" chip and the sweep pill's rendered-only count
// is the story.
const DONE_MORE_MODE = new URLSearchParams(window.location.search).get("donemore") === "1";
// `?doneyoung=1` (the v1.8.6 Done-arm gif capture only): append the single
// young Done thread (data.ts SIM_DONE_YOUNG_THREADS) — marked Done inside the
// sweep threshold — so an armed Done lane paints only the cards it will
// archive and the young card's chip reads the Done stamp, not last activity.
const DONE_YOUNG_MODE = new URLSearchParams(window.location.search).get("doneyoung") === "1";
// `?failautotitle=` (comma list): autotitle call kinds that fail ONCE, then
// succeed — the UAT suite walks a failure into the fallback modal and out
// through an alternative. Kinds: "plain" (the bare ✨ call), "threadmodel"
// (the useThreadModel probe), "pair:<pluginId>/<serviceId>" (an override).
const FAIL_AUTOTITLE_KINDS = new Set(
  (new URLSearchParams(window.location.search).get("failautotitle") ?? "")
    .split(",")
    .map((kind) => kind.trim())
    .filter(Boolean),
);

let simThreads: readonly SimThread[] = EMPTY_MODE
  ? []
  : [
      ...(OVERVIEW_MODE
        ? SIM_OVERVIEW_THREADS
        : DEMO_MODE
          ? [...SIM_THREADS, ...SIM_DEMO_THREADS]
          : SIM_THREADS),
      ...(SCALE > 0 ? SIM_BULK_THREADS(SCALE) : []),
      ...(DONE_BULK > 0 ? SIM_BULK_DONE_THREADS(DONE_BULK) : []),
      ...(ATTENTION > 0 ? SIM_ATTENTION_THREADS(ATTENTION) : []),
      ...(ZOOM_FAMILY_MODE ? SIM_ZOOM_FAMILY_THREADS : []),
      ...WORKPULSE_DATA.threads,
      ...(DESCGROUP_MODE ? SIM_DESC_GROUP_THREADS : []),
      ...(ORCH_MODE ? SIM_ORCH_FAMILY_THREADS : []),
      ...(IDLE_BUSY_MODE ? SIM_IDLE_BUSY_THREADS : []),
      ...(DUAL_GROUPS_MODE ? SIM_DUAL_GROUP_THREADS : []),
      ...(PINNED_GROUP_MODE ? SIM_PINNED_GROUP_THREADS : []),
      ...(GROUP_FAMILY_MODE ? SIM_GROUP_FAMILY_THREADS : []),
      ...(DONE_MORE_MODE ? SIM_DONE_MORE_THREADS : []),
      ...(DONE_YOUNG_MODE ? SIM_DONE_YOUNG_THREADS : []),
    ];

/**
 * The sidebar store's revision: the React hook subscribes to it, so a host
 * push (or a mock action's rewrite) re-renders the board against the fresh
 * array — the way real bb's sidebar hook re-reads over its subscription.
 * Without this, a simulated push only re-rendered surfaces the app happened
 * to re-render for its own reasons, so UAT could never race a live update
 * against an in-flight gesture.
 */
let simThreadsRevision = 0;
const sidebarListenerSet = new Set<() => void>();

/** The sidebar's project list the mock serves. A mutable copy of the data
 *  constant (thread seeding keeps reading the constant, so a late project
 *  never re-seeds existing threads), returned by LIVE reference like
 *  simThreads: the identity stays stable across renders, and projects.create
 *  replaces the array and bumps the revision below, so the board's Project
 *  filter lists the created project — the way the real host's sidebar would. */
let simProjects: SimProject[] = [...SIM_PROJECTS];

/** Rewrite the simulated sidebar and wake every reader (the hook, the realtime subscribers). */
function bumpSimThreads(
  next: readonly SimThread[],
  changes: readonly string[] = ["updated"],
): void {
  simThreads = next;
  simThreadsRevision += 1;
  for (const listener of sidebarListenerSet) listener();
  for (const subscriber of mockSubscribers) {
    subscriber.callback({ entity: "thread", changes: [...changes] });
  }
}

/** The thread patch a UAT driver or the fuzz engine pushes mid-suite. */
function pushThreadUpdate(
  threadId: string,
  patch: Record<string, unknown>,
): { ok: boolean; revision: number } {
  const next = simThreads.map((thread) =>
    thread.id === threadId ? ({ ...thread, ...patch } as SimThread) : thread,
  );
  bumpSimThreads(next);
  return { ok: true, revision: simThreadsRevision };
}

/** Threads archived in the harness; `threads.list({ archived: true })` serves these. */
let simArchived: readonly SimThread[] = [];

/** Ticket-chip store links (the app's link_list): the chip probe's card of
 * long external labels in demo mode — the overflow case that a wide label
 * ("cove 0dac60e") poses; empty runs keep the UAT fixtures pinned. */
const github = (issue: number, kind: "issue" | "pull") => ({
  tracker: "github" as const,
  repo: "cristoslc/bb-plugin-focus-board",
  issue,
  kind,
  href: `https://github.com/cristoslc/bb-plugin-focus-board/${kind === "pull" ? "pull" : "issues"}/${issue}`,
  createdAt: "2026-10-20T00:00:00.000Z",
  source: "agent" as const,
});
/** An external tracker ITEM: an item URL plus a WORD-123 display label. */
const externalItem = (label: string, number: number) => ({
  tracker: "external" as const,
  url: `https://forge.example/org/app/issues/${number}`,
  hostname: "forge.example",
  label,
  createdAt: "2026-10-20T00:00:00.000Z",
  source: "agent" as const,
});
/** A free-text label chip: no item number, no tracker key shape. */
const externalTag = (label: string) => ({
  tracker: "external" as const,
  url: `https://linear.app/t/${label}`,
  hostname: "linear.app",
  label,
  createdAt: "2026-10-20T00:00:00.000Z",
  source: "operator" as const,
});

const simLinks: Record<string, unknown> = DEMO_MODE
  ? {
      thr_chips_cove: [
        {
          tracker: "external",
          url: "https://git.cove.local/cove/cove/issues/101",
          hostname: "git.cove.local",
          label: "cove 0dac60e",
          createdAt: "2026-10-14T00:00:00.000Z",
          source: "operator",
        },
        {
          tracker: "external",
          url: "https://git.cove.local/cove/cove/issues/102",
          hostname: "git.cove.local",
          label: "cove 9271bac",
          createdAt: "2026-10-14T00:00:00.000Z",
          source: "operator",
        },
        {
          tracker: "external",
          url: "https://git.cove.local/cove/cove/issues/103",
          hostname: "git.cove.local",
          label: "cove f7c3b2e1",
          createdAt: "2026-10-14T00:00:00.000Z",
          source: "operator",
        },
        {
          tracker: "external",
          url: "https://git.cove.local/cove/cove/issues/104",
          hostname: "git.cove.local",
          label: "cove 4d1e88a0",
          createdAt: "2026-10-14T00:00:00.000Z",
          source: "operator",
        },
      ],
      // Issue #104's placement fixtures — see SIM_DEMO_THREADS.
      thr_chip_typical: [github(142, "issue"), github(87, "pull"), externalTag("focus-board")],
      thr_chip_cluster: [github(142, "issue"), github(102, "issue"), github(87, "pull")],
      thr_chip_wrap: [
        github(1420, "issue"),
        github(23841, "issue"),
        github(8675309, "issue"),
        github(4418, "issue"),
        github(87, "pull"),
      ],
      thr_chip_long: [externalItem("MOBDEVLONGPLATFORM-100323", 100323), github(87, "pull")],
      thr_chip_shrink: [
        externalItem("MOBDEVSERVICENOTIFICATIONSPREFERENCES-100323", 100323),
      ],
      thr_chip_tags: [
        github(142, "issue"),
        github(87, "pull"),
        externalTag("mobile-notifications-badging-rollout-v12-alpha"),
        externalTag("triage"),
      ],
      thr_chip_tag_row: [github(142, "issue"), externalTag("badging")],
    }
  : OVERVIEW_MODE
    ? structuredClone(SIM_OVERVIEW_LINKS)
    : {};

/** Realtime subscribers (the app subscribes with `{ event, callback }`). */
type MockSubscribeArgs = { event: string; callback: (event: { entity: string; changes: string[] }) => void };
const mockSubscribers = new Set<MockSubscribeArgs>();
function mockPublishArchivedChanged(): void {
  for (const subscriber of mockSubscribers) {
    subscriber.callback({ entity: "thread", changes: ["archived-changed"] });
  }
}

// The native-pane move's click switch: the card click calls the host's own
// opener (`useBbNavigate().toThread(threadId, { split: true })`), and the
// harness has no native pane to render, so the observable is the recorded
// call — what the uat-native-open suite asserts.
const nativeOpenLog: Array<{ threadId: string; split?: boolean }> = [];

/** The pin write the retired sidebar hook's setPinned made: log it, update the
 *  simulated sidebar row, validate the thread, and repaint. */
function mockSetPinned(threadId: string, pinned: boolean): void {
  (globalThis as unknown as { __pinLog?: Array<{ threadId: string; pinned: boolean }> }).__pinLog =
    [
      ...((globalThis as unknown as { __pinLog?: Array<{ threadId: string; pinned: boolean }> }).__pinLog ?? []),
      { threadId, pinned },
    ];
  const before = simThreads.length;
  simThreads = simThreads.map((candidate) =>
    candidate.id === threadId ? { ...candidate, isPinned: pinned } : candidate,
  );
  const after = simThreads.length;
  if (before !== after) throw new Error(`setPinned changed the thread count (${before} → ${after})`);
  const moved = simThreads.find((candidate) => candidate.id === threadId);
  if (moved === undefined) throw new Error(`setPinned: unknown thread ${threadId}`);
  mockRender();
}

/** bb's Archive and Delete flows, the retired sidebar-actions hook's
 *  archive/requestDelete replacement. Archive mirrors the real host's visible
 *  effect: move the thread into the simulated archived set and re-render. */
const mockThreadRequests = {
  requestArchive: async (threadIds: readonly string[]) => {
    for (const threadId of threadIds) {
      (globalThis as unknown as { __mockArchives?: number }).__mockArchives =
        ((globalThis as unknown as { __mockArchives?: number }).__mockArchives ?? 0) + 1;
      const moved = simThreads.find((candidate) => candidate.id === threadId);
      simThreads = simThreads.filter((candidate) => candidate.id !== threadId);
      if (moved !== undefined) {
        simArchived = [...simArchived, moved];
      }
    }
    mockPublishArchivedChanged();
    mockRender();
  },
  requestDelete: async (_threadIds: readonly string[]) => {},
};

export function experimental_useThreadRequests(): unknown {
  return mockThreadRequests;
}

export function experimental_useProviders(): unknown {
  return { status: "ready", providers: SIM_PROVIDERS };
}

// One stable object across renders: the app holds `sdk` in effect deps
// ([sdk]) and its handlers setState on resolve, so a per-render object here
// is an endless setState→render→new-sdk→setState loop (~1000 renders/s) that
// eventually wedges the page. The real host returns a stable client; the
// mock must too.
// The Model view's fixture (sdk.threads.defaultExecutionOptions): one
// readable model per provider, distinct across providers so each lane reads
// as its bare model with no disambiguation suffix. Keyed by providerId
// because bb 0.48.x's response carries only the provider-scoped model.
const MOCK_MODEL_BY_PROVIDER: Record<string, string> = {
  pi: "glm-4.6",
  "claude-code": "claude-sonnet-4-5",
  codex: "gpt-5.1-codex",
};

const mockSdk = {
  subscribe: (args: MockSubscribeArgs) => {
    mockSubscribers.add(args);
    return () => mockSubscribers.delete(args);
  },
  threads: {
    // The app's archived lookup calls `list({ archived: true })` to keep an
    // archived thread's pane resolvable; the rows carry the sidebar's
    // title/titleFallback/href shape. Everything else keeps the historic
    // empty list (the board reads the sidebar through the hooks above).
    // `limit`/`offset` are honoured exactly as bb's own page honours them
    // (issue #504): the caller pages until a short page, so a mock that
    // ignored the offset would loop or throw rather than serve a list.
    list: async (args?: { archived?: boolean; limit?: number; offset?: number }) => {
      if (args?.archived !== true) return [];
      const offset = args.offset ?? 0;
      const limit = args.limit ?? 200;
      return simArchived.slice(offset, offset + limit).map((thread) => ({
        id: thread.id,
        title: thread.displayTitle,
        titleFallback: null,
        href: null,
      }));
    },
    // The pane resolves the thread's environment once (the inline-code
    // decoration gates on it); mirror the fixture's own environment id. The
    // display title rides along because the native-header control labels its
    // popover with it, exactly as bb's own page does.
    get: async ({ threadId }: { threadId: string }) => {
      const sim = simThreads.find((candidate) => candidate.id === threadId);
      const environment = sim?.environment as { id?: string } | null;
      return { environmentId: environment?.id ?? null, displayTitle: sim?.displayTitle ?? null };
    },
    // The Model view's resolved execution options: the provider's fixture
    // model, paired by the board with the row's own providerId. An unknown
    // thread answers null (the board's Unknown model lane).
    defaultExecutionOptions: async ({ threadId }: { threadId: string }) => {
      const sim = simThreads.find((candidate) => candidate.id === threadId);
      const model =
        sim === undefined ? undefined : MOCK_MODEL_BY_PROVIDER[String(sim.providerId)];
      return model === undefined ? null : { model };
    },
    // The board's own metadata namespace for one thread: the read the
    // native-header control makes on mount and per realtime signal
    // (components/thread-header-actions.tsx, `readThreadBoardState`). The
    // harness's done fixtures answer it, so `?page=thread-header` can
    // photograph the menu's checked row as well as its unchecked one.
    getPluginMetadata: async ({ threadId }: { threadId: string }) =>
      simDoneIds.has(threadId)
        ? { done: simDoneRecords()[threadId] ?? { doneAt: new Date().toISOString() } }
        : {},
    // Restore the most recent archived copy of the thread to the live list.
    unarchive: async ({ threadId }: { threadId: string }) => {
      const restored = [...simArchived].reverse().find((candidate) => candidate.id === threadId);
      if (restored !== undefined) {
        simArchived = simArchived.filter((candidate) => candidate.id !== threadId);
        simThreads = [...simThreads, restored];
        mockPublishArchivedChanged();
        mockRender();
      }
      return { ok: true as const };
    },
    // The awaited archive the sweep runner uses; the mock moves the thread
    // to the archived set so the harness sweep visibly empties.
    archive: async ({ threadId }: { threadId: string }) => {
      // The host sidebar action carries the same modeled bridge round trip
      // as the plugin RPCs when `?rpcLatency=` is set: without it a harness
      // archive sweep settles every card in one microtask batch, and the
      // probe (or a UAT) never sees the per-card sequence a live host pays.
      await perfSleep(RPC_LATENCY_MS);
      const moved = simThreads.find((candidate) => candidate.id === threadId);
      simThreads = simThreads.filter((candidate) => candidate.id !== threadId);
      if (moved !== undefined) {
        simArchived = [...simArchived, moved];
      }
      mockPublishArchivedChanged();
      mockRender();
      return { ok: true as const, archivedThreadIds: [threadId] };
    },
    pin: async ({ threadId }: { threadId: string }) => {
      mockSetPinned(threadId, true);
      return { ok: true as const };
    },
    unpin: async ({ threadId }: { threadId: string }) => {
      mockSetPinned(threadId, false);
      return { ok: true as const };
    },
    // The retired sidebar-actions hook's setRead was a no-op in this harness;
    // keep that model so a drag's read write never re-renders the board mid-
    // gesture (read-state placement is covered by the jsdom suites).
    markRead: async () => ({ ok: true as const }),
    markUnread: async () => ({ ok: true as const }),
    // Mirror the real host: the rename lands in the simulated sidebar and
    // re-renders, so a ✨ commit (thread-pane's commit path) is visibly the
    // new title on the closed editor — what the UAT suite asserts.
    update: async ({ threadId, title }: { threadId: string; title?: string }) => {
      if (typeof title === "string") {
        const before = simThreads.find((candidate) => candidate.id === threadId);
        if (before === undefined) throw new Error(`update: unknown thread ${threadId}`);
        simThreads = simThreads.map((candidate) =>
          candidate.id === threadId ? { ...candidate, displayTitle: title } : candidate,
        );
        mockRender();
      }
      return { ok: true as const };
    },
    interactions: {
      // ?pendingQuestion=1 mounts a host-faithful pending user_question row
      // so the pane's above-chat cards can be shot: the pane-parity audit's
      // Gap 1 frames (the PendingInteractionCard form on the pane, gone from
      // the pane once the host banner owns the surface).
      list: async () =>
        PENDING_QUESTION_FIXTURE
          ? [
              {
                id: "int_probe_pending",
                status: "pending",
                createdAt: Date.now(),
                payload: {
                  kind: "user_question",
                  questions: [
                    {
                      id: "probe_q1",
                      prompt: "Which surface owns the pending question form?",
                      shortLabel: "Surface",
                      multiSelect: false,
                      options: [
                        { value: "host-banner", label: "The host banner" },
                        { value: "pane-card", label: "The plugin card" },
                      ],
                    },
                  ],
                },
                origin: { kind: "provider" },
              },
            ]
          : [],
      respond: async () => ({}),
      cancel: async () => ({}),
    },
    events: {
      list: async () => [],
    },
    // The errored card's Retry entry (issue #405): recorded in `uatCalls` as
    // `threads.retry` (the SDK level the real call rides, the same recording
    // seam `hosts.pickFolder` uses), with `?retryFails=<reason>` arming a
    // refusal so a suite can pin the board surfacing bb's reason.
    retry: async (args?: { threadId: string }) => {
      uatCalls.push({ method: "threads.retry", args });
      const reason = PAGE_PARAMS.get("retryFails");
      if (reason !== null) throw new Error(reason);
      return {
        ok: true as const,
        attempt: 1,
        delivery: "sent" as const,
        turnRequestId: "trq_uat_retry",
      };
    },
    // The board's own composer spawn (components/new-thread-modal): recorded in
    // `uatCalls` as `threads.spawn`, and the spawned thread joins the simulated
    // sidebar so the board paints its card the way a live spawn's row does. The
    // row the modal opens is this result, which is what the pane renders until
    // the sidebar catches up.
    spawn: async (args?: { projectId?: string; parentThreadId?: string }) => {
      uatCalls.push({ method: "threads.spawn", args });
      const spawned: SimThread = {
        id: "thr_uat_spawned",
        projectId: args?.projectId ?? "proj_board",
        parentThreadId: args?.parentThreadId ?? null,
        title: "Spawned from the board",
        titleFallback: null,
        displayTitle: "Spawned from the board",
        providerId: "pi",
        status: "idle",
        runtimeStatus: "idle",
        queuedWork: "none",
        hasPendingInteraction: false,
        isUnread: false,
        isPinned: false,
        isArchived: false,
        isHidden: false,
        indicator: "none",
        indicatorLabel: null,
        lastReadAt: Date.now(),
        updatedAt: Date.now(),
      };
      bumpSimThreads([spawned, ...simThreads]);
      return {
        id: spawned.id,
        title: spawned.title,
        titleFallback: null,
        status: "idle",
        projectId: spawned.projectId,
      };
    },
  },
  hosts: {
    // The fields the plugin's create flows read: the dialog's picked-folder
    // create (lib/project-create-flow) filters on a connected persistent
    // host, the toolbar's name-create on an active lifecycle.
    list: async () => [
      {
        id: "host_local",
        name: "MacBook Pro",
        lifecycle: { phase: "active" },
        status: "connected",
        type: "persistent",
      },
    ],
    // bb's native folder picker, mocked: a fixed picked folder by default so
    // the dialog's typical-flow create can be driven end to end and
    // screenshotted without an OS dialog. `?folderPick=cancel` (null path —
    // the operator's cancel answer) and `?folderPick=unavailable` (a refused
    // picker — the dialog's name-field fallback with the reason) cover the
    // other two answers the flow must survive.
    pickFolder: async () => {
      const mode = new URLSearchParams(window.location.search).get("folderPick");
      uatCalls.push({ method: "hosts.pickFolder", args: { mode } });
      if (mode === "cancel") return { path: null };
      if (mode === "unavailable") throw new Error("the client's folder picker is not available here");
      return { path: "/Users/cristos/code/auth-rework-fixture" };
    },
  },
  plugins: {
    // The settings modal's Behavior tab writes the plugin's declarative
    // settings; the mock merges the patch into the simulated store below and
    // re-renders, so the reactive read side reflects the write the way the
    // real host confirms one. Records the patch in `uatCalls` too, so a UAT
    // driver can assert the write shape.
    updateSettings: async (args: { pluginId: string; values: Record<string, unknown> }) => {
      uatCalls.push({ method: "plugins.updateSettings", args });
      simSettings = { ...simSettings, ...(args.values as Record<string, string | number | boolean>) };
      mockRender();
      return { ok: true as const };
    },
  },
  projects: {
    list: async () =>
      simProjects.map((project) => ({
        ...project,
        // The Focus Board sim project carries the real repo so ticket chips
        // build hrefs and the status batch finds a repo to ask.
        gitRemoteUrl: project.id === "proj_board" ? "https://github.com/cristoslc/bb-plugin-focus-board.git" : null,
      })),
    // The dialog's New project option (issue #355) and the toolbar's Project
    // filter share this create path. The mock mirrors the host's contract:
    // the created project comes back so the dialog can seed its composer's
    // picker with it, a blank or duplicate name refuses with the reason, and
    // the sidebar wakes so the board's filter lists the new project. The
    // picked-folder flow's create carries the full local_path source; the
    // mock records that shape too (the probe asserts it) and derives the
    // slug either way.
    create: async (args: { name: string; source?: { type: string; hostId: string; path: string } }) => {
      const name = (args?.name ?? "").trim();
      if (name === "") throw new Error("Project name is required.");
      uatCalls.push({ method: "projects.create", args });
      const duplicate = simProjects.find(
        (project) => project.name.toLowerCase() === name.toLowerCase(),
      );
      if (duplicate !== undefined) throw new Error(`A project named "${name}" already exists.`);
      const slug =
        name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project";
      const created: SimProject = {
        id: `proj_sim_${slug}`,
        name,
        isPersonal: false,
        href: `/projects/${slug}`,
        settingsHref: `/projects/${slug}/settings`,
      };
      simProjects = [...simProjects, created];
      simThreadsRevision += 1;
      for (const listener of sidebarListenerSet) listener();
      return created;
    },
  },
};

export function useSdk(): unknown {
  return mockSdk;
}

/**
 * A replica of bb's host composer for the harness: the real one is bb's
 * bundled NewThreadComposer (its DOM lives in bb's own renderer), which the
 * harness has no host for. The replica keeps the structure the New project
 * button's work needs evidence about: the promptbox (the rounded "Ask
 * anything." area with its model row and send button — the send button keeps
 * the old mock's recording contract, firing onSubmit with a minimal request)
 * and, under it, the pickers row bb's shared compose component renders as
 * `data-new-thread-footer` with its class recipe and the three pickers ("No
 * project ⌄" on the left; ⌄-pickers "Default" and the accent-colored "Full
 * Access" on the right, the operator's screenshot's row). The row's classes
 * are bb's own; where bb's narrow variants sit on classes the plugin's
 * compiled CSS does not carry (`max-md:gap-1`, `max-md:mt-0` — a mock that
 * invents utilities gets silent no-ops), the replica leaves them off: the
 * row's narrow padding shifts a hair, never the geometry the placement
 * proof asserts.
 *
 * The mock SDK must track every specifier app.tsx imports from
 * '@get-bb/plugin-sdk/app' or the harness fails to boot (it did: the ✨
 * child-thread composer import was missing here and the harness rendered an
 * empty root).
 */
export function experimental_NewThreadComposer(props: Record<string, unknown>): ReactNode {
  // The seeded project's own name when the dialog seeds one (the created
  // project's id after a picked-folder create), else bb's projectless
  // "No project" — the picker's label, so the harness can prove the
  // spawn-project selection the modal's seed drives.
  const seededName =
    typeof props.defaultProjectId === "string"
      ? (simProjects.find((project) => project.id === props.defaultProjectId)?.name ?? "No project")
      : "No project";
  return (
    <div data-app-composer="" data-promptbox-shell="" className="w-full flex flex-col">
      <div className="rounded-lg border border-border" style={{ background: "var(--card)" }}>
        <div style={{ padding: "12px 14px 3px", fontSize: 13, color: "var(--muted-foreground)" }}>
          Ask anything.
        </div>
        <div className="flex items-center justify-between px-1.5" style={{ paddingBottom: 6 }}>
          <button
            type="button"
            data-mock-composer=""
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-sm"
            style={{ color: "var(--muted-foreground)" }}
          >
            <Icon name="Plus" className="size-4" aria-hidden />
            <span>
              Standard Medium
            </span>
            <Icon name="ChevronDown" className="size-3.5" aria-hidden />
          </button>
          <div className="flex items-center gap-1">
            <button
              type="button"
              className="inline-flex h-7 items-center justify-center rounded-md"
              style={{ color: "var(--muted-foreground)", padding: "0 4px" }}
            >
              <Icon name="Mic" className="size-4" aria-hidden />
            </button>
            {/* The send button submits, the way bb's own composer does: the
                modal forwards the request to `threads.spawn`. A labelled
                affordance so a UAT step can create a thread through the board
                (`click_aria: "Create thread"`). */}
            <button
              type="button"
              aria-label="Create thread"
              onClick={() => {
                const submit = props.onSubmit as ((request: unknown) => void) | undefined;
                void submit?.({ projectId: "proj_1", input: [] });
              }}
              className="inline-flex size-7 items-center justify-center rounded-md"
              style={{ background: "var(--primary)", color: "var(--primary-foreground)" }}
            >
              <Icon name="ArrowUp" className="size-4" aria-hidden />
            </button>
          </div>
        </div>
      </div>
      <div
        data-new-thread-footer=""
        className="mt-1 flex select-none items-center justify-between gap-2 px-3.5 max-md:px-1"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <button
            type="button"
            data-mock-project-picker=""
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-sm"
            style={{ color: "var(--muted-foreground)" }}
          >
            <Icon name="Folder" className="size-4" aria-hidden />
            <span>{seededName}</span>
            <Icon name="ChevronDown" className="size-3.5" aria-hidden />
          </button>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            data-mock-environment-picker=""
            className="inline-flex h-7 items-center gap-1 rounded-md px-1 text-sm"
            style={{ color: "var(--muted-foreground)" }}
          >
            <span>Default</span>
            <Icon name="ChevronDown" className="size-3" aria-hidden />
          </button>
          <button
            type="button"
            data-mock-permission-picker=""
            className="inline-flex h-7 items-center gap-1 rounded-md px-1 text-sm"
            style={{ color: "var(--primary)" }}
          >
            <span>Full Access</span>
            <Icon name="ChevronDown" className="size-3" aria-hidden />
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * In-memory rank store for the harness, mirroring the server's KV row:
 * columnKey → { threadId → fraction } (the per-card fraction model,
 * lib/rank-fractions.ts). Seeded from `?ranks=` (a JSON object of ordered
 * lists) so a UAT pass can start from a ranked column — the lists convert
 * losslessly, the same migration the server does on its first read — and
 * mutated by rank_move through the REAL shared move op
 * (applyRankMoveFractions), not a re-spelled copy. `__uat.ranks()` exposes
 * the DERIVED ordered-list projection so a driver asserts orders the way
 * it always has.
 */
let simRanks: Record<string, FractionColumn> = {};
const uatCalls: { method: string; args?: unknown }[] = [];
// The bench log (issue #186): every rpc method the sim serves, in order —
// the burst probe counts refetch passes through it.
const simRpcLog: string[] = [];
// Threads marked done in the harness: the SIM_DONE_IDS fixture seeds it and
// done_set mutates it (the real server's KV is the same shape).
const simDoneIds = new Set<string>([
  ...SIM_DONE_IDS,
  ...SIM_BULK_DONE_IDS(DONE_BULK),
]);
// The Done-age records the board reads for eligibility and card labels: the
// base fixtures' records plus the bulk Done fixture's own past-threshold
// stamps, so `?done=N` is a sweepable lane and not just a dense one.
const simDoneRecords = (): Record<string, { doneAt: string }> => ({
  ...SIM_DONE_RECORDS,
  ...SIM_BULK_DONE_RECORDS(DONE_BULK, undefined, DONE_BULK_ELIGIBLE),
});
// Family fold + idle-hide server state, mirroring the server's one KV row
// (`focus-board:family-state`): { collapsedFamilies, hideIdleChildren },
// seeded from `?familyState=` (JSON) and mutated by family_state_set/merge.
// `__uat.familyState()` reads it, so a suite can assert the server row the
// fold gesture wrote, not the deprecated localStorage keys.
let simFamilyState: { collapsedFamilies: string[]; hideIdleChildren: string[] } = {
  collapsedFamilies: [],
  hideIdleChildren: [],
};

/** Fire the registered realtime handlers for a channel (the host echo the sim fabricates). */
function simFireRealtime(channel: string, payload: unknown = { entity: "thread", changes: [] }): void {
  for (const handler of [...simRealtimeChannels.get(channel) ?? []]) handler(payload);
}
// The simulated declared-settings store the plugins.updateSettings mock
// merges into and useSettings reads back; `?settings=` (main.tsx) seeds it
// so a verify run can prove the modal renders previously-written values.
//
// `threadOpenTarget` starts ANSWERED (`beside`, the shipping split pane): every
// board in this harness models an install that has already met the setup
// dialog, which is the state all of its suites and screenshots were written
// against. `?firstRun=1` (main.tsx) drops the key instead, the one thing a
// fresh install has: no answer, so the dialog owes it one.
let simSettings: Record<string, string | number | boolean> = { threadOpenTarget: "beside" };
export function seedSimSettings(seed: Record<string, string | number | boolean>) {
  // Merge, the way the host's partial patch lands: `?settings=` seeds the keys
  // a run cares about and leaves the rest of an answered install alone (notably
  // `threadOpenTarget`, so no run meets the setup dialog by accident).
  simSettings = { ...simSettings, ...seed };
}
/** Drop one declared key, the shape of an install that never answered it. */
export function clearSimSetting(key: string) {
  delete simSettings[key];
  mockRender();
}
// The sidebar-footer action's captured registration (its title is the
 // "configuration" noun the verify script asserts).
let registeredSidebarFooterAction: Record<string, unknown> | null = null;
// The thread-header action registrations live in `mockThreadActions` above.
// The captured settings sections (the Appearance mirror), keyed by id, so
// `?page=configuration` can mount one standalone for the headless verify.
const registeredSettingsSections: Record<
  string,
  { title?: string; description?: string; component: (props: Record<string, never>) => unknown }
> = {};
// Feature groups: the registry (id → name stamps) and the per-thread
// assignments, module state mutated by group_* writes. The default box
// wraps the two active threads ("chat-imagegent", the live report's group).
let simGroupRegistry: Record<string, { name: string; createdAt: string }> = {
  grp_chat_imagegent: { name: "chat-imagegent", createdAt: "2026-10-09T22:00:00.000Z" },
};
let simGroupAssignments: Record<string, string> = {
  thr_column_sort: "grp_chat_imagegent",
  thr_drag_done: "grp_chat_imagegent",
};
// The workpulse fixtures (`?workpulse=N`) own their groups: the registry gets
// a named record per group and the assignment map gets one row per member, so
// the board renders them as real boxes without any group_* write.
for (const group of WORKPULSE_DATA.groups) {
  simGroupRegistry[group.groupId] = { name: group.name, createdAt: "2026-10-22T00:00:00.000Z" };
  for (const memberId of group.memberIds) simGroupAssignments[memberId] = group.groupId;
}
// The descendant-dots fixture (`?descgroup=1`) owns its group the same way.
if (DESCGROUP_MODE) {
  simGroupRegistry[SIM_DESC_GROUP.groupId] = {
    name: SIM_DESC_GROUP.name,
    createdAt: "2026-10-31T00:00:00.000Z",
  };
  for (const memberId of SIM_DESC_GROUP.memberIds) {
    simGroupAssignments[memberId] = SIM_DESC_GROUP.groupId;
  }
}
// The dual-group fixture (`?dualgroups=1`): two groups, one thread each — the
// parent's and the child's — so the child renders under its parent AND inside
// its own group's frame.
if (DUAL_GROUPS_MODE) {
  for (const group of SIM_DUAL_GROUPS) {
    simGroupRegistry[group.id] = { name: group.name, createdAt: "2026-10-31T00:00:00.000Z" };
    for (const memberId of group.memberIds) simGroupAssignments[memberId] = group.id;
  }
}
// The group-family fixture (`?groupfamily=1`): two groups, the parent and one
// child in Alpha, the other child and a loner in Beta — so a filtered Alpha
// board proves the cross-group child rides the family card.
if (GROUP_FAMILY_MODE) {
  for (const group of SIM_GROUP_FAMILY_GROUPS) {
    simGroupRegistry[group.id] = { name: group.name, createdAt: "2026-11-11T00:00:00.000Z" };
    for (const memberId of group.memberIds) simGroupAssignments[memberId] = group.id;
  }
}
// The pinned-only fixture (`?pinnedgroup=1`): a group of one, and that member
// is pinned, so the Pinned lane frames a single card.
if (PINNED_GROUP_MODE) {
  simGroupRegistry[SIM_PINNED_GROUP.groupId] = {
    name: SIM_PINNED_GROUP.name,
    createdAt: "2026-10-31T00:00:00.000Z",
  };
  for (const memberId of SIM_PINNED_GROUP.memberIds) {
    simGroupAssignments[memberId] = SIM_PINNED_GROUP.groupId;
  }
}
// The overview fixture (`?overview=1`) seeds three real groups — an expanded
// one spanning two lanes, a collapsed one beside it, and a group of one — so
// the storyboard can demonstrate every box state without a group_* write.
if (OVERVIEW_MODE) {
  // The overview board is a closed universe: drop the base fixture's
  // "chat-imagegent" group (the two active threads it wraps are not on this
  // board) so the picker lists only the four groups the board actually
  // carries.
  simGroupRegistry = {};
  simGroupAssignments = {};
  for (const group of SIM_OVERVIEW_GROUPS) {
    simGroupRegistry[group.id] = {
      name: group.name,
      createdAt: "2026-10-31T00:00:00.000Z",
    };
    for (const memberId of group.memberIds) simGroupAssignments[memberId] = group.id;
  }
}
/* ── The shared host row (`?sharedHost=<token>`) ──────────────────────────
 *
 * Every module variable above is one window's copy of a row the REAL host
 * owns once. With two pages open, each page needs the other's writes: bb's
 * second window learns about a fold, a done mark, a rank move or a group
 * write through a realtime signal and a refetch, never through page memory.
 *
 * The `sharedHost` token gives the pair that channel over localStorage (the
 * store two same-origin documents already share) and the browser's `storage`
 * event, which fires in every OTHER document when a key changes. The token is
 * the pair's own log prefix, so an earlier capture's records cannot replay. Writes travel as `HostOp`
 * records (host-log.ts) and both sides apply them through `applyHostOp`
 * (host-state.ts), so the writing window and the receiving window run the same
 * function — one copy of the semantics, never a look-alike.
 *
 * Off by default: the single-page demos and every UAT suite keep exactly the
 * fixtures and the reset-per-goto behavior they had.
 */
const SHARED_HOST_TOKEN = new URLSearchParams(window.location.search).get("sharedHost");
const hostLog =
  SHARED_HOST_TOKEN === null || SHARED_HOST_TOKEN === "0"
    ? null
    : createHostLog({ storage: window.localStorage, prefix: hostLogPrefix(SHARED_HOST_TOKEN) });

/** The row as the mock holds it right now, in the shared shape. */
function readHostState(): HostState {
  return {
    ranks: simRanks,
    doneIds: [...simDoneIds],
    family: {
      collapsedFamilies: [...simFamilyState.collapsedFamilies],
      hideIdleChildren: [...simFamilyState.hideIdleChildren],
    },
    groups: {
      registry: structuredClone(simGroupRegistry),
      assignments: structuredClone(simGroupAssignments),
    },
  };
}

/** Write a row back into the module variables the mock's readers use. */
function writeHostState(state: HostState): void {
  simRanks = state.ranks;
  simDoneIds.clear();
  for (const id of state.doneIds) simDoneIds.add(id);
  simFamilyState = state.family;
  simGroupRegistry = state.groups.registry;
  simGroupAssignments = state.groups.assignments;
}

/**
 * A write THIS window made: apply it locally, publish it to the other windows,
 * then fire the echo the real server publishes, so this window refetches
 * through the same path the other one does.
 */
function commitHostOp(op: HostOp): { signal: HostSignal | null; order?: string[] } {
  const { state, signal, order } = applyHostOp(readHostState(), op);
  writeHostState(state);
  // Published after the local row is written: a peer replaying the record at
  // once must find the writer's row consistent with it.
  hostLog?.publish(op);
  if (signal !== null) simFireRealtime(signal.channel, signal.payload);
  return { signal, order };
}

/** A write ANOTHER window made: same function, same echo, plus a repaint. */
function adoptHostOp(op: HostOp): void {
  const { state, signal } = applyHostOp(readHostState(), op);
  writeHostState(state);
  if (signal !== null) simFireRealtime(signal.channel, signal.payload);
  mockRender();
}

(globalThis as unknown as { __uat?: unknown }).__uat = {
  seedRanks: (orders: Record<string, string[]>) => {
    simRanks = Object.fromEntries(
      Object.entries(orders).map(([columnKey, order]) => [
        columnKey,
        mintLegacyColumn(order),
      ]),
    );
  },
  ranks: () => structuredClone(ordersFromFractionStore(simRanks)),
  calls: () => structuredClone(uatCalls),
  /** The card clicks' native opens (the native-pane move): the last open
   *  call first — the freshest gesture is what a step asserts. */
  nativeOpens: () => [...nativeOpenLog].reverse(),
  /** The simulated host's panes, in layout order: what the one-pane rule is
   *  about (how many thread panes a click leaves beside the board). */
  nativePanes: () => structuredClone([...mockHostPanes]),
  /** True when a navigation landed on the host's unresolved-thread fallback,
   *  the state that reads as "switched to home". */
  nativeRouteFellBack: () => mockRouteFellBack,
  /** The thread ids the harness's mock moved into the archived set — the
   *  sweep's visible write, for the parent-view sweep suite. */
  sweepArchived: () => simArchived.map((thread) => thread.id),
  sidebarFooterAction: () => {
    const registration = registeredSidebarFooterAction;
    if (registration === null) return null;
    const { id, title } = registration as { id: unknown; title: unknown };
    return { id, title };
  },
  /** The thread-header action registrations (the native-pane move), so the
   *  verify script can assert the split-button slots registered with their
   *  ids, titles and placement. */
  threadHeaderAction: () => {
    const headerActions = mockThreadActions
      .filter((registration) => registration.placement === "header")
      .map((registration) => ({
        id: registration.id,
        title: registration.title,
        icon: registration.icon,
        group: registration.group,
        order: registration.order,
      }));
    if (headerActions.length === 0) return null;
    return headerActions[0];
  },
  resetCalls: () => {
    uatCalls.length = 0;
  },
  seedFamilyState: (state: { collapsedFamilies?: string[]; hideIdleChildren?: string[] }) => {
    simFamilyState = {
      collapsedFamilies: [...(state.collapsedFamilies ?? [])],
      hideIdleChildren: [...(state.hideIdleChildren ?? [])],
    };
  },
  familyState: () => structuredClone(simFamilyState),
  simRpcLog: {
    calls: () => structuredClone(simRpcLog),
    clear: () => {
      simRpcLog.length = 0;
    },
  },
  /** Fire the registered realtime handlers for a channel (the burst driver). */
  simSignal: (channel: string) => simFireRealtime(channel),
  // A mid-suite thread patch: rewrites the simulated sidebar (fresh array
  // identity, so the app's memo chain re-derives every lane) and wakes both
  // the React hook and the realtime subscribers — the shape of a real host
  // push, which races whatever gesture the driver has in flight.
  pushThreadUpdate,
};

const simRpcBase = async (method: string, args?: unknown): Promise<unknown> => {
  if (method === "board_state_get") {
    // The mount aggregate (issue #424): the same six bodies the per-list
    // handlers below answer with, so the harness's board hydrates through one
    // round trip exactly as the live board does.
    return {
      done: { doneIds: [...simDoneIds], records: structuredClone(simDoneRecords()) },
      parks: { parks: {} },
      links: { links: structuredClone(simLinks) },
      acks: { ackIds: [], records: {} },
      snoozes: OVERVIEW_MODE
        ? {
            snoozes: {
              thr_ov_snooze_card: {
                wakeAt: new Date(Date.now() + 18 * 60 * 60 * 1000).toISOString(),
                setAt: new Date(Date.now()).toISOString(),
              },
            },
          }
        : { snoozes: {} },
      groups: {
        groups: simGroupRegistry,
        memberships: structuredClone(simGroupAssignments),
      },
    };
  }
  if (method === "done_list") {
    return { doneIds: [...simDoneIds], records: structuredClone(simDoneRecords()) };
  }
  if (method === "done_set") {
    // The mark-done write mirrors the real server: the done set mutates,
    // every open panel hears the echo through its realtime registration, and
    // a second window writing its own mark appends to the same set rather
    // than replacing it.
    const { threadId, done } = args as { threadId: string; done: boolean };
    commitHostOp({ kind: "done_set", threadId, done });
    return { threadId, done };
  }
  if (method === "sweep_config_get") {
    // Resolved ms, mirroring the real server: defaults are 2 days per arm.
    return {
      doneArchiveMs: 2 * DAY_MS,
      idleArchiveMs: 2 * DAY_MS,
    };
  }
  if (method === "rank_list")
    return { orders: structuredClone(ordersFromFractionStore(simRanks)) };
  if (method === "pin_parks_list") return { parks: {} };
  if (method === "snooze_list") {
    // The overview board carries one sleeping card so the dimmed card and
    // its "Snoozed · wakes …" chip render without a set gesture.
    if (!OVERVIEW_MODE) return { snoozes: {} };
    const setAt = new Date(Date.now()).toISOString();
    const wakeAt = new Date(Date.now() + 18 * 60 * 60 * 1000).toISOString();
    return { snoozes: { thr_ov_snooze_card: { wakeAt, setAt } } };
  }
  // The working dots' rate pulse (issue #279). Three rates per group so every
  // folded box paints the slow, middle, and fast period together; the app
  // derives the periods through the real lib/pulse-rate mapping.
  if (method === "pulse_rates") {
    const rates: Record<string, number> = {};
    for (const group of WORKPULSE_DATA.groups) {
      group.memberIds.forEach((memberId, index) => {
        rates[memberId] = [0.5, 4, 40][index] ?? 4;
      });
    }
    // The descendant-dots fixture's working dots breathe at distinct rates, so
    // a shot of the folded card shows measured periods at two depths.
    if (DESCGROUP_MODE) {
      rates.thr_desc_root = 0.5;
      rates.thr_desc_c1 = 4;
      rates.thr_desc_c2_a = 40;
    }
    return { rates, generatedAt: Date.now() };
  }
  // The mock previously fell through to `{}` here, and the app's links
  // reader (`Object.entries(result.links)`) recorded an unhandled rejection
  // on every harness boot and every "link-changed" wake.
  if (method === "link_list") {
    return { links: structuredClone(simLinks) };
  }
  // Live chip status: the sim answers merged for the chip-probe card's PR
  // run and a couple of open/closed items for the follow-up card, so dark
  // and light screenshots show every state treatment.
  if (method === "tracker_status") {
    const { repo, numbers } = args as { repo: string; numbers: number[] };
    const statuses: Record<string, { kind: string; state: string }> = {};
    if (repo === "cristoslc/bb-plugin-focus-board") {
      for (const n of numbers) {
        if (n >= 43 && n <= 59) statuses[String(n)] = { kind: "pull", state: "MERGED" };
        else if (n === 17 || n === 21) statuses[String(n)] = { kind: "issue", state: "OPEN" };
        else if (n === 30) statuses[String(n)] = { kind: "issue", state: "CLOSED" };
        else if (OVERVIEW_MODE && n === 142) statuses[String(n)] = { kind: "issue", state: "OPEN" };
        else if (OVERVIEW_MODE && n === 87) statuses[String(n)] = { kind: "pull", state: "MERGED" };
        else if (OVERVIEW_MODE && n === 331) statuses[String(n)] = { kind: "pull", state: "MERGED" };
        else if (OVERVIEW_MODE && n === 273) statuses[String(n)] = { kind: "issue", state: "OPEN" };
        else if (OVERVIEW_MODE && n === 14) statuses[String(n)] = { kind: "pull", state: "OPEN" };
      }
    }
    return { statuses };
  }
  // Validation gates the text-ref chips in the real app; the sim confirms
  // everything asked of it so the probe cards render their chip rows.
  if (method === "tracker_validate") {
    const { urls } = args as { urls: string[] };
    const results: Record<string, { confirmed: boolean }> = {};
    for (const url of urls) results[url] = { confirmed: true };
    return { results };
  }
  // Feature groups (components/group-boxes): the harness renders one box
  // ("chat-imagegent") around the two active threads by default, and its
  // group writes mutate the module map + re-render, the way thread_reparent
  // does — the real app code renders unmodified against the simulation.
  if (method === "link_list") {
    return { links: structuredClone(simLinks) };
  }
  if (method === "groups_list") {
    return {
      groups: simGroupRegistry,
      memberships: structuredClone(simGroupAssignments),
    };
  }
  if (method === "group_create") {
    const { name } = args as { name: string };
    // Server semantics, abbreviated: an exact existing name resolves to that
    // record (create is idempotent), so a second "Create & assign" with the
    // same name joins the group instead of minting a twin.
    const existing = Object.entries(simGroupRegistry).find(([, record]) => record.name === name);
    if (existing !== undefined) {
      const [id, record] = existing;
      return { group: { id, ...record } };
    }
    const id = `grp_${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
    const createdAt = new Date().toISOString();
    commitHostOp({ kind: "group_create", group: { id, name, createdAt } });
    return { group: { id, name, createdAt } };
  }
  if (method === "group_rename") {
    const { groupId, name } = args as { groupId: string; name: string };
    // Names are unique across the registry (server.ts owns that rule): a
    // rename onto another group's exact name refuses with the same message
    // the real RPC raises, so the picker's inline error path is what the
    // suite exercises.
    const taken = Object.entries(simGroupRegistry).find(
      ([id, record]) => id !== groupId && record.name === name,
    );
    if (taken !== undefined) {
      throw new Error(`group name ${JSON.stringify(name)} is already taken by group ${taken[0]}`);
    }
    commitHostOp({ kind: "group_rename", groupId, name });
    mockRender();
    return { group: { id: groupId, ...simGroupRegistry[groupId] } };
  }
  if (method === "group_set") {
    const { threadId, groupId } = args as { threadId: string; groupId: string | null };
    commitHostOp({ kind: "group_set", threadId, groupId });
    mockRender();
    return { threadId, groupId };
  }
  if (method === "thread_reparent") {
    // The server's semantics, abbreviated for the harness: the real handler
    // re-checks lib/reparent against fresh rows, then calls threads.update
    // and bb's host pushes the changed thread back over the sidebar bridge.
    // The mock IS the whole chain, so it rewrites the simulated sidebar row
    // and re-renders — the board then nests the card via the normal
    // buildFamilyIndex pass. Refusals throw, the way the real RPC's
    // PluginCliError does.
    const { threadId, parentThreadId } = args as {
      threadId: string;
      parentThreadId: string | null;
    };
    const target = simThreads.find((candidate) => candidate.id === parentThreadId);
    if (parentThreadId !== null && target === undefined) {
      throw new Error("the target card is no longer on the board.");
    }
    simThreads = simThreads.map((candidate) =>
      candidate.id === threadId ? { ...candidate, parentThreadId } : candidate,
    );
    mockRender();
    return { threadId, parentThreadId };
  }
  if (method === "thread_autotitle") {
    // Deterministic canned reply: the real server builds the title from the
    // thread's first prompt over bb's selected AI service; a UAT pass
    // exercises the editor's commit-on-return flow with this. The override
    // targets name the path the fallback modal simulated with.
    const { pluginId, serviceId, useThreadModel } = (args ?? {}) as {
      pluginId?: string;
      serviceId?: string;
      useThreadModel?: boolean;
    };
    // `?failautotitle=` seeds ONE failing call per named kind, so a suite
    // step can walk a failure (the modal opens), then a success. Kinds map
    // onto the failure shapes found LIVE on the operator's board: `plain`
    // throws the unset title-task selection error every first click saw;
    // `openrouter` throws the bridge-overflow 400 the long-opener pick saw.
    const kind =
      useThreadModel === true
        ? "threadmodel"
        : pluginId === undefined && serviceId === undefined
          ? "plain"
          : `pair:${pluginId}/${serviceId}`;
    if (FAIL_AUTOTITLE_KINDS.delete(kind)) {
      if (kind === "plain") {
        throw new Error(
          "Title task is not set to a plugin AI service. Choose one under Settings → AI services → thread-title (bb cloud and automatic run inside bb and cannot be invoked from plugins).",
        );
      }
      if (useThreadModel === true) {
        throw new Error(
          "thread_autotitle: the title probe turn did not finish within 120s on sim-provider/sim-model",
        );
      }
      throw new Error("HTTP 400: rpc input validation failed");
    }
    if (useThreadModel === true) {
      return { title: "Simulated thread-model title" };
    }
    return {
      title:
        pluginId !== undefined && serviceId !== undefined
          ? `Simulated ${serviceId} title`
          : "Simulated auto title",
    };
  }
  if (method === "thread_autotitle_services") {
    // The fallback modal's menu: one ready alternative (the simulated
    // selection itself is excluded), one disabled with its blocker, and the
    // thread-model probe available. `sim-nobridge` mirrors the live shape
    // the real board carries (bb cloud / provider-codex): ready, but
    // without the complete bridge — it must render BLOCKED, because a pick
    // routes thread_autotitle at a plugin whose RPC surface has no method.
    return {
      selected: { pluginId: "openrouter-inference", serviceId: "default" },
      services: [
        { pluginId: "openrouter-inference", serviceId: "default", displayName: "OpenRouter", ready: true, message: null, bridge: true, bridgeReason: null },
        { pluginId: "sim-alternative", serviceId: "other", displayName: "Simulated other service", ready: true, message: null, bridge: true, bridgeReason: null },
        { pluginId: "sim-nobridge", serviceId: "x", displayName: "Simulated unbridged service", ready: true, message: null, bridge: false, bridgeReason: "sim-nobridge does not expose the complete bridge focus-board calls (only plugins implementing one can serve the ✨)" },
        { pluginId: "sim-offline", serviceId: "down", displayName: "Simulated offline service", ready: false, message: "Simulated sign-in needed", bridge: false, bridgeReason: null },
      ],
      threadModel: ENVGATE_MODE
        ? { available: false, reason: environmentNotSpawnableReason("destroyed") }
        : { available: true, reason: null },
    };
  }
  if (method === "workspace_files_exist") {
    // The decoration's existence gate (components/decorate-inline-code.ts):
    // a path the workspace has verifies true, everything else stays plain.
    const { paths } = args as { paths: string[] };
    const known = new Set(SIM_WORKSPACE_FILES);
    return { existence: Object.fromEntries(paths.map((path) => [path, known.has(path)])) };
  }
  if (method === "workspace_path_kind") {
    // The pane's `file://` anchor classification (2026-11-17): the fixture
    // directory reads as a directory, the markdown fixture as a file, and
    // anything else as outside the workspace.
    const { href } = args as { href: string };
    if (href.endsWith("/.worktrees")) return { kind: "directory", path: ".worktrees" };
    if (href.includes("/docs/")) {
      return {
        kind: "file",
        path: "docs/rfcs/rfc-support-triage-process-workflow-acceptance-checklist.md",
      };
    }
    return { kind: "outside", path: null };
  }
  if (method === "workspace_open_targets") {
    return {
      status: "available",
      reason: null,
      root: "/Users/sim/projects/web",
      targets: [
        {
          id: "vscode",
          label: "Visual Studio Code",
          kind: "editor",
          icon: null,
          capabilities: {
            openDirectory: true,
            openFile: true,
            openFileAtLine: true,
            openFileAtColumn: true,
          },
        },
        {
          id: "finder",
          label: "Finder",
          kind: "file-manager",
          icon: null,
          capabilities: {
            openDirectory: true,
            openFile: false,
            openFileAtLine: false,
            openFileAtColumn: null,
          },
        },
      ],
    };
  }
  if (method === "workspace_open_in_target") {
    return { ok: true, message: null };
  }
  if (method === "rank_move") {
    // The server's move semantics via the REAL shared op —
    // applyRankMoveFractions (lib/rank-fractions.ts), the function the live
    // server calls, not a re-spelled copy. The list-model copy in this file
    // drifted the first time the move semantics changed (the
    // rank-everything-above-the-drop-point fix) and the suite caught it;
    // importing the shared op removes the copy entirely.
    const { columnKey, threadId, beforeId, toEnd, visibleIds, unitIds } = args as {
      columnKey: string;
      threadId: string;
      beforeId: string | null;
      toEnd: boolean;
      visibleIds: string[];
      unitIds?: string[];
    };
    const result = commitHostOp({
      kind: "rank_move",
      args: { columnKey, threadId, beforeId, toEnd, visibleIds, unitIds },
    });
    return { columnKey, order: result.order };
  }
  if (method === "rank_clear") {
    // The lane-header menu's remove-custom-order write, through the same
    // shared op the server runs (applyRankClearFractions).
    const { columnKey } = args as { columnKey: string };
    commitHostOp({ kind: "rank_clear", columnKey });
    return { columnKey, order: [] };
  }
  if (method === "family_state_list") {
    return {
      collapsedFamilies: [...simFamilyState.collapsedFamilies],
      hideIdleChildren: [...simFamilyState.hideIdleChildren],
    };
  }
  if (method === "family_state_set") {
    const { key, id, on } = args as {
      key: "collapsedFamilies" | "hideIdleChildren";
      id: string;
      on: boolean;
    };
    commitHostOp({ kind: "family_state_set", key, id, on });
    return { key, id, on };
  }
  if (method === "family_state_set_many") {
    const { key, ids, on } = args as {
      key: "collapsedFamilies" | "hideIdleChildren";
      ids: string[];
      on: boolean;
    };
    commitHostOp({ kind: "family_state_set_many", key, ids, on });
    return { key, ids, on };
  }
  if (method === "family_state_merge") {
    const incoming = args as { collapsedFamilies: string[]; hideIdleChildren: string[] };
    commitHostOp({ kind: "family_state_merge", ...incoming });
    return structuredClone(simFamilyState);
  }
  return {};
};

/**
 * The instrumented call the app consumes: the sim's answer, wrapped in the
 * bench's marks (one start + one end per call) and the staged-load knobs'
 * modeled cost. The modeled production scan rides BEFORE the resolution so
 * the call's wall mirrors the real handler's bounded-parallel shape
 * (modeledScanDelayMs); throws keep
 * their end mark via the finally, so a rejected mount call is never an
 * unclosed fan-in pair.
 */
const rpcCall = async (method: string, args?: unknown): Promise<unknown> => {
  uatCalls.push({ method, args });
  simRpcLog.push(method);
  pushPerfMark(`fb-rpc-start:${method}`);
  try {
    const result = await simRpcBase(method, args);
    await perfSleep(RPC_LATENCY_MS + modeledScanDelayMs(method, simThreads.length));
    return result;
  } finally {
    pushPerfMark(`fb-rpc-end:${method}`);
  }
};

// Module-level singleton: app.tsx's mount effect depends on the rpc object
// identity, so a fresh object per render would re-run the effect forever.
const rpc = { call: rpcCall };

export function useRpc(): { call: (method: string, args?: unknown) => Promise<unknown> } {
  return rpc;
}

export function useRealtime(channel: string, handler: (payload: unknown) => void): void {
  // The harness has no host realtime stream of its own, but the bench
  // needs the signals deliverable: registered handlers fire through the
  // page-level `__simSignal(channel)` hook (below).
  if (!simRealtimeChannels.has(channel)) simRealtimeChannels.set(channel, new Set());
  simRealtimeChannels.get(channel)?.add(handler);
}

const simRealtimeChannels = new Map<string, Set<(payload: unknown) => void>>();

/**
 * The reactive plugin-settings hook: the harness simulates the host's
 * declared-settings store — `updateSettings` merges into `simSettings`, and
 * this hook reads it back so a write re-renders through the app. `?settings=`
 * (main.tsx) seeds the store, so a verify run can prove the modal renders
 * previously-written values. An empty store shows every setting's default.
 */
export function useSettings(): {
  values: Record<string, unknown> | null;
  isLoading: boolean;
} {
  return { values: structuredClone(simSettings), isLoading: false };
}

interface MockMessage {
  role: "user" | "agent";
  text: string;
}

const CONVERSATIONS: Record<string, MockMessage[]> = {
  // Reference-token fixture (issue #161): the exact agent-written shapes the
  // live pane renders as dead text. The chip labels resolve from the board's
  // own rows — "API Gateway" from SIM_PROJECTS, the Wrap check card's title
  // from the thread list — and the thread chip's click opens that thread in
  // the pane (tests/manual/uat-pane-reference-chips.yaml).
  thr_review_pr: [
    {
      role: "agent",
      text:
        "Remote: registered as @project:proj_api; packaging thread: @thread:thr_glyph_glue#msg=12 is now active, so its tokens are chips here.",
    },
    {
      role: "agent",
      // The bare id forms agents abbreviate to (issue #178): the id prefix
      // alone must paint the same chips the full forms do.
      text:
        "Bare forms: vision stays on @proj_api, and the twin @thr_glyph_glue#msg=3 is catching up. The numeric @21@ marker is not a reference.",
    },
  ],
  thr_glyph_glue: [
    {
      role: "agent",
      text:
        "Sync design is settled. ADR-0004 (`docs/rfcs/rfc-support-triage-process-workflow-acceptance-checklist.md`) accepts background sync through cloud storage scoped to the household — an append-only record log of week statuses, ledger lines, and setup revisions.",
    },
  ],
  thr_permissions: [
    { role: "user", text: "The environment connect flow shows the permission prompt twice on macOS hosts. Can you dig in?" },
    { role: "agent", text: "Found it — the connect handler awaits the scope grant twice: once in connectEnvironment() and again in the retry wrapper, so the host rejects the second prompt and loops. I have a fix drafted in fix/permission-loop." },
    { role: "agent", text: "Before I commit: should the retry wrapper re-prompt, or reuse the first grant silently? Re-prompting is safer but noisier." },
  ],
  default: [
    { role: "user", text: "Morning! Continuing from yesterday — the column ordering fix is on main." },
    { role: "agent", text: "Confirmed: State lanes now read Needs you → Unread → Working, and the idle buckets run newest-leftmost, derived from the same AGE_BUCKETS as the Last activity board. 19 tests green." },
    { role: "user", text: "Nice. Next up: lock the order in with an ordering test and bump to 0.1.1." },
  ],
};

/**
 * Markdown-lite agent text: backtick spans become real `<code>` elements, the
 * shape the host's markdown preview renders and the pane's inline-code
 * decoration scans. The harness chat used to render plain text, which meant
 * the decoration never had a candidate in a UAT run. Inline styles only —
 * invented utility classes do not exist in the compiled app.css.
 */
function inlineMarkup(text: string): ReactNode {
  const parts = text.split(/`([^`]+)`/g);
  if (parts.length === 1) return text;
  return parts.map((part, index) =>
    index % 2 === 1 ? (
      <code
        key={index}
        style={{
          fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
          fontSize: "0.92em",
          background: "var(--secondary)",
          borderRadius: 4,
          padding: "1px 4px",
        }}
      >
        {part}
      </code>
    ) : (
      part
    ),
  );
}

/**
 * Does this harness run ask for the host-faithful queued-send row? Captured
 * once at module load, before the app's router rewrites the URL to its hash
 * route (which drops the query), so `?queuedSend=1` is still readable here.
 */
const QUEUED_SEND_FIXTURE =
  typeof window !== "undefined" && new URLSearchParams(window.location.search).has("queuedSend");

/**
 * Does this harness run carry the pending-question fixture? Captured at
 * module load like QUEUED_SEND_FIXTURE; `?pendingQuestion=1` mounts one
 * pending provider user_question row for the pane-gap screenshot frames.
 */
const PENDING_QUESTION_FIXTURE =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("pendingQuestion");

/**
 * A host-faithful queued-message row, pinned to bb's own QueuedMessagesList
 * markup and classes (issue #296). The point is the classes: bb's row control
 * is `opacity-0 pointer-events-none` at rest and leans on the host's
 * `@media (hover:none)` reveal utilities to become tappable on a touch device,
 * while the Send control lives in a container hidden below `md` until the "…"
 * control reveals it. The harness loads the plugin's compiled `app.css`,
 * scoped to the plugin root exactly as bb scopes it, so a row built with the
 * host's classes exercises the real collision. Rendered only with
 * `?queuedSend=1`; Send removes the row so a suite can prove the whole tap
 * path.
 *
 * The two touch-reveal utilities are assembled from pieces on purpose: were
 * they written literally here, the plugin build's Tailwind pass (it scans the
 * harness too) would emit them into app.css, and the UAT would pass on a tree
 * that never re-asserts them. Assembled, the shipped sheet can only carry them
 * because the pane does (src of truth: components/thread-pane.tsx).
 */
const HOST_TOUCH_REVEAL = ["[@media(hover:none)]:", "pointer-events-auto ", "[@media(hover:none)]:", "opacity-100"].join("");

function MockQueuedSendRow(): ReactNode {
  const [sent, setSent] = useState(false);
  const [revealed, setRevealed] = useState(false);
  if (sent) {
    return (
      <div data-queued-send-sent="" className="px-1 text-2xs text-muted-foreground">
        Queued message sent
      </div>
    );
  }
  return (
    <div
      data-queued-messages-mode="drawer"
      className="relative z-10 flex flex-col overflow-hidden rounded-xl border border-border bg-card"
    >
      <header className="shrink-0">
        <button
          type="button"
          aria-label="Toggle queued messages"
          aria-expanded={revealed}
          onClick={() => setRevealed((value) => !value)}
          className="flex w-full items-center gap-2 px-3 py-2 text-xs"
        >
          <span className="font-normal">Queue</span>
          <span className="ml-auto text-subtle-foreground">1</span>
        </button>
      </header>
      <ul className="group/queue pt-1">
        <li
          data-queued-message-row="1"
          className="group/dispatch-row relative border-b border-border/35 px-2.5 py-0.5 last:border-b-0"
        >
          <div className="flex items-center gap-1.5">
            <div className="min-w-0 flex-1 py-1">
              <div className="truncate text-xs text-foreground">Queued probe message</div>
            </div>
            <div
              data-queued-message-actions=""
              className={`pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 items-center gap-0.5 rounded-md opacity-0 transition-opacity duration-[120ms] ease-out md:flex ${
                revealed
                  ? "flex max-md:pointer-events-auto max-md:opacity-100"
                  : "max-md:hidden"
              }`}
            >
              <button
                type="button"
                aria-label="Send queued message 1 now"
                onClick={() => setSent(true)}
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground"
              >
                Send now
              </button>
            </div>
            <button
              type="button"
              aria-label="Queued message 1 actions"
              aria-expanded={revealed}
              onClick={() => setRevealed((value) => !value)}
              className={`pointer-events-none absolute right-2.5 top-1/2 inline-flex size-7 shrink-0 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity duration-[120ms] ease-out md:hidden ${HOST_TOUCH_REVEAL}`}
            >
              ⋯
            </button>
          </div>
        </li>
      </ul>
    </div>
  );
}

/**
 * Does this harness run carry the file-change-title fixture? Captured at
 * module load like QUEUED_SEND_FIXTURE; `?fileChange=1` renders one
 * host-faithful file-change row title (the file-accent path segment inside
 * TimelineTitleView's tooltip wrapper, as bb 0.48.1 renders it in the pane
 * with no title-action resolver) for the pane-gap frames.
 */
const FILE_CHANGE_FIXTURE =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("fileChange");

/**
 * Does this harness run carry the host mention-anchor fixture? Captured at
 * module load like the other fixtures; `?mentionAnchor=1`. The frame behind
 * the "File not found." regression (2026-11-17): bb 0.49.0 renders an
 * agent-written `@thread:…` token as an anchor whose href is the
 * percent-encoded token resolved into a `file://` URL under the workspace
 * root, and its own click routing opens that "path" in the file preview.
 * The pane's click capture must claim the anchor and open the thread.
 */
const MENTION_ANCHOR_FIXTURE =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("mentionAnchor");

/**
 * Does this harness run carry the directory-anchor fixture? `?directoryAnchor=1`.
 * The operator's 2026-11-16 report: bb links an inline code path that exists
 * as a directory into a `file://` anchor, and its file preview answers
 * "Path is not a regular file". The pane claims the click, classifies the
 * destination, and opens the folder in the preferred editor instead.
 */
const DIRECTORY_ANCHOR_FIXTURE =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).has("directoryAnchor");

/** The host's directory anchor, the shape bb 0.49.0 renders for an inline
 *  code path that exists on disk as a folder (captured live on the
 *  chat-relay orchestrator pane). */
function MockDirectoryAnchor(): ReactNode {
  return (
    <div
      style={{
        borderRadius: 10,
        padding: "7px 10px",
        fontSize: 12.5,
        lineHeight: 1.45,
        background: "var(--secondary)",
        color: "var(--secondary-foreground)",
      }}
    >
      Branches live in{" "}
      <a
        href="file:///Users/sim/projects/web/.worktrees"
        rel="noopener noreferrer"
        target="_blank"
        style={{ textDecoration: "underline" }}
      >
        .worktrees
        <span style={{ whiteSpace: "nowrap" }}>
          <span data-focus-board-host-glue="">
            s
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              aria-hidden="true"
              data-icon="ExternalLink"
              data-icon-root=""
              style={{ marginLeft: 4, display: "inline", width: 12, height: 12 }}
            />
          </span>
        </span>
      </a>{" "}
      today.
    </div>
  );
}

/**
 * The host's mention anchor, shaped from the live bb 0.49.0 DOM (captured on
 * the thr_msyjn52jwr pane): the label is the resolved thread title, the
 * href is the encoded token under the workspace root, and the host's
 * ExternalLink icon sits inside its own nowrap glue unit. The fixture is a
 * harness fixture only; the board's stored threads are untouched.
 */
function MockMentionAnchor(): ReactNode {
  return (
    <div
      style={{
        borderRadius: 10,
        padding: "7px 10px",
        fontSize: 12.5,
        lineHeight: 1.45,
        background: "var(--secondary)",
        color: "var(--secondary-foreground)",
      }}
    >
      Open{" "}
      <a
        href="file:///Users/sim/projects/web/%40thread%3Athr_glyph_glue"
        rel="noopener noreferrer"
        target="_blank"
        style={{ textDecoration: "underline" }}
      >
        Wrap check: long path with the open glyph
        <span style={{ whiteSpace: "nowrap" }}>
          <span data-focus-board-host-glue="">
            h
            <svg
              xmlns="http://www.w3.org/2000/svg"
              width="24"
              height="24"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              aria-hidden="true"
              data-icon="ExternalLink"
              data-icon-root=""
              style={{ marginLeft: 4, display: "inline", width: 12, height: 12 }}
            />
          </span>
        </span>
      </a>{" "}
      next.
    </div>
  );
}

/**
 * A host-faithful file-change row title (the pane-parity audit's Gap 4
 * frames): the path segment is a plain span with the timeline's file accent
 * class inside the title view's tooltip wrapper — the dead-click shape the
 * pane had before it claimed the click for the maximize fallback.
 */
function MockFileChangeTitle(): ReactNode {
  return (
    <div
      data-timeline-row-id="row_file_change_1"
      className="flex items-center gap-2 px-3 py-1 text-sm leading-5"
    >
      <span className="shrink-0 whitespace-pre text-muted-foreground">Updated</span>
      <span title="docs/erd.mmd" className="min-w-0 max-w-full overflow-hidden whitespace-nowrap">
        <span className="min-w-0 truncate whitespace-pre text-timeline-accent">
          docs/erd.mmd
        </span>
      </span>
    </div>
  );
}

function MockChat({ threadId, focusRequest }: { threadId: string; focusRequest?: number }): ReactNode {
  const messages = CONVERSATIONS[threadId] ?? CONVERSATIONS.default;
  const bubble = (role: "user" | "agent", content: ReactNode, key: string): ReactNode => (
    <div
      key={key}
      style={{
        alignSelf: role === "user" ? "flex-end" : "flex-start",
        maxWidth: "85%",
        borderRadius: 10,
        padding: "7px 10px",
        fontSize: 12.5,
        lineHeight: 1.45,
        whiteSpace: "pre-wrap",
        ...(role === "user"
          ? { background: "var(--primary)", color: "var(--primary-foreground)" }
          : { background: "var(--secondary)", color: "var(--secondary-foreground)" }),
      }}
    >
      {content}
    </div>
  );
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        minHeight: 0,
        padding: 12,
        gap: 8,
      }}
    >
      <div style={{ display: "flex", flexDirection: "column", gap: 8, flex: 1, overflow: "auto" }}>
        <div style={{ textAlign: "center", fontSize: 10.5, color: "var(--muted-foreground)", padding: "4px 0" }}>
          Today
        </div>
        {messages.map((message, index) => bubble(message.role, inlineMarkup(message.text), String(index)))}
        {MENTION_ANCHOR_FIXTURE ? <MockMentionAnchor /> : null}
        {DIRECTORY_ANCHOR_FIXTURE ? <MockDirectoryAnchor /> : null}
        {FILE_CHANGE_FIXTURE ? <MockFileChangeTitle /> : null}
      </div>
      {QUEUED_SEND_FIXTURE ? <MockQueuedSendRow /> : null}
      <div
        data-pane-mock-composer=""
        data-pane-mock-composer-focus={focusRequest === undefined ? undefined : focusRequest > 0 ? "1" : "0"}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          borderRadius: 10,
          border: "1px solid var(--border)",
          background: "var(--card)",
          padding: "8px 10px",
          color: "var(--muted-foreground)",
          fontSize: 12.5,
          outline: (focusRequest ?? 0) > 0 ? "2px solid var(--ring)" : undefined,
          outlineOffset: "1px",
        }}
      >
        <span style={{ flex: 1 }}>Reply to thread…</span>
        <span
          style={{
            display: "inline-block",
            width: 22,
            height: 22,
            borderRadius: 6,
            background: "var(--primary)",
            color: "var(--primary-foreground)",
            textAlign: "center",
            lineHeight: "22px",
            fontSize: 11,
          }}
        >
          ↑
        </span>
      </div>
    </div>
  );
}

// The mock ThreadChat mirrors the SDK's focusRequest prop (the audit's Gap
// 8 frames): any positive counter is "the composer is focused now", painted
// as a ring on the mock composer so a frame can show the bump.
export function ThreadChat(props: { threadId: string; variant?: string; layout?: string; focusRequest?: number }): ReactNode {
  return <MockChat threadId={props.threadId} focusRequest={props.focusRequest} />;
}

/*
 * The shared host's join at module load: replay every write this page missed,
 * then follow the browser's `storage` events for the ones that follow. This
 * runs LAST in the module on purpose — the replay fires realtime signals, and
 * the signal registry (`simRealtimeChannels`) plus the app's mount are only
 * ready once the whole module has evaluated.
 */
if (hostLog !== null) {
  const log = hostLog;
  let seen: string | null = null;
  // Records are drained in write order, from the newest key this page has
  // applied: a page that opens after another window's write replays it, and a
  // burst of events coalesces into one pass.
  const drain = (): void => {
    for (const record of log.records(seen)) adoptHostOp(record.op);
    seen = log.lastKey();
  };
  drain();
  window.addEventListener("storage", (event) => {
    // A wholesale clear (another window calling localStorage.clear()) has no
    // key to match; the row itself is the fixtures again, which is what the
    // capture sequence wants at the start of the next demo.
    if (event.key === null || !log.isHostRecord(event.key)) return;
    drain();
  });
}
