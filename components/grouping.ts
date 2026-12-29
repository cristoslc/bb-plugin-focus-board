import type { PluginSidebarProject, PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { TicketRef } from "../lib/tickets";
import { matchText, type MatchRange } from "../lib/search-match";
import type { LaneOrderDirection } from "./preferences";
import {
  columnRankKey,
  compareByRank,
  orderForColumn,
  type ColumnOrder,
  type RankStore,
} from "../lib/rank";

export type GroupBy =
  | "none"
  | "status"
  | "recency"
  | "project"
  | "provider"
  | "model"
  | "machine"
  | "parent"
  | "group";

export const GROUP_BY_OPTIONS: readonly { value: GroupBy; label: string }[] = [
  { value: "status", label: "Focus" },
  { value: "parent", label: "Parent thread" },
  { value: "group", label: "Group" },
  { value: "recency", label: "Last activity" },
  { value: "project", label: "Project" },
  { value: "provider", label: "Provider" },
  { value: "model", label: "Model" },
  { value: "machine", label: "Machine" },
  { value: "none", label: "No grouping" },
];

/** Every grouping's stored value, in menu order — the one allow-list the
 *  stored-preference parsers read (components/preferences, app.tsx). */
export const GROUP_BY_VALUES: readonly GroupBy[] = GROUP_BY_OPTIONS.map(
  (option) => option.value,
);

export type ThreadState = "working" | "attention" | "unread" | "idle";

/** A state-filter value: a plain thread state, a specific idle lane
 *  ("idle-today"…), or the "pinned" pseudo-state — pin state is orthogonal
 *  to thread states (a pinned card can be working or idle), so the arm
 *  matches `isPinned` directly, matching the board's far-left Pinned lane. */
export type StateFilterValue = ThreadState | IdleBucketState | "pinned";

export type FilterState = {
  /** Empty set means all projects; a non-empty set restricts to those ids. */
  projects: ReadonlySet<string>;
  /** Empty set means all providers; a non-empty set restricts to those ids. */
  providers: ReadonlySet<string>;
  /** Empty set means all states; a non-empty set restricts to those states —
   *  plain states, or specific idle buckets (the Attention board's idle
   *  lanes). The legacy bare "idle" value (stored before the split) still
   *  passes every idle thread until the stored filter is rewritten. */
  states: ReadonlySet<StateFilterValue>;
  /** Empty or absent set means all groups; a non-empty set restricts to
   *  those buckets — group ids (including the "Unknown group" buckets of
   *  record-less assignments), or NO_GROUP_BUCKET for unassigned threads.
   *  The assignment lookup rides the filter call's `groupsByThread`, not
   *  the state. The Group view's hide gesture writes this set (the lane's
   *  group leaves the selection). */
  groups?: ReadonlySet<string>;
  /**
   * The card menu's "Zoom to family" gesture (issue #170): the family root
   * the board is zoomed to — the Parent view shows only that family (the
   * root itself plus its nested children). Absent means unscoped. The root
   * id resolves the same families `filterFamilies` keys (`familyRootIdOf`,
   * components/nesting.ts); the toolbar's Family chip shows and clears the
   * scope, and a stale id (the family is gone) restricts to nothing until
   * cleared, exactly like every other persisted filter id.
   */
  familyRootId?: string;
};

export interface BoardColumn {
  id: string;
  label: string;
  threads: PluginSidebarThread[];
}

/**
 * A thread's model, as the Model view reads it.
 *
 * "pending" means the lookup has not answered yet (the view just opened, or
 * the thread's provider changed); "unknown" is the deterministic fallback for
 * a rejected or null lookup. The distinction is the board's: a pending card
 * waits in the Resolving lane, an unresolvable one settles in Unknown model.
 */
export type ThreadModelState =
  | { readonly status: "resolved"; readonly model: string }
  | { readonly status: "pending" }
  | { readonly status: "unknown" };

/** Lane id for threads whose model is still resolving. */
export const MODEL_PENDING_COLUMN = "model:pending";
/** Lane id for threads whose model could not be resolved. */
export const MODEL_UNKNOWN_COLUMN = "model:unknown";
export const MODEL_RESOLVING_LABEL = "Resolving…";
export const MODEL_UNKNOWN_LABEL = "Unknown model";

/**
 * The Model view's column id for one provider + model pair, the lane key
 * that keeps the same model id on two providers in two lanes.
 *
 * Both halves are percent-encoded, and "/" is encoded by encodeURIComponent,
 * so the separator can never appear inside either half: the encoding is
 * collision-free. The two reserved lanes above carry no "/", so no resolved
 * pair can ever land on them. Readability is kept for rank stores and the
 * lane's data-column-id (`model:claude-code/claude-sonnet-4-5`).
 */
export function modelColumnId(providerId: string, model: string): string {
  return `model:${encodeURIComponent(providerId)}/${encodeURIComponent(model)}`;
}

const MODEL_PENDING: ThreadModelState = { status: "pending" };
const MODEL_UNKNOWN: ThreadModelState = { status: "unknown" };

/**
 * The thread's model state under the current context. No models map means no
 * lookup is wired (a test, or a board that never opened the Model view): the
 * deterministic answer is Unknown model, never a guess. A map that is wired
 * but has no entry for the thread is pending — the request is on its way.
 */
export function threadModelState(
  thread: Pick<PluginSidebarThread, "id">,
  context: Pick<GroupingContext, "modelsByThread">,
): ThreadModelState {
  const models = context.modelsByThread;
  if (models === undefined) return MODEL_UNKNOWN;
  const entry = models.get(thread.id);
  if (entry === undefined) return MODEL_PENDING;
  return entry.status === "resolved" && entry.model === "" ? MODEL_UNKNOWN : entry;
}

/**
 * The resolved provider-model lane key, or null while either half is unknown.
 * Nesting reads it to decide whether a child shares its parent's model space;
 * an unresolved pair never splits a family, so the transient Resolving paint
 * cannot tear rows out of their cards.
 */
export function modelLaneKeyOf(
  thread: Pick<PluginSidebarThread, "id" | "providerId">,
  context: Pick<GroupingContext, "modelsByThread">,
): string | null {
  const state = threadModelState(thread, context);
  return state.status === "resolved"
    ? modelColumnId(thread.providerId, state.model)
    : null;
}

export interface GroupingContext {
  projects: readonly PluginSidebarProject[];
  providers: readonly { id: string; displayName?: string }[];
  /** Feature-group assignments (thread id → group id), read under the "group" grouping. */
  groupsByThread?: ReadonlyMap<string, string>;
  /** Feature-group registry names (group id → name), read under the "group" grouping. */
  groupNames?: ReadonlyMap<string, string>;
  /**
   * Resolved model per thread id, read under the "model" grouping only. The
   * app fills it lazily while that view is active; every other grouping
   * ignores it. Absent maps every thread to the Unknown model lane, so a
   * caller that never wired the lookup still gets a stable board.
   */
  modelsByThread?: ReadonlyMap<string, ThreadModelState>;
  /**
   * The Group filter's active restriction (the toolbar dropdown's set), when
   * it is non-empty. The assembly reads it — and only it — to keep a family
   * card whole: a descendant carried by a thread that passes the restriction
   * renders as a row inside that card whatever its own group is (see
   * `groupFilterCarries`). Absent while the filter shows every bucket, so
   * an unfiltered board keeps every grouping's standing placement.
   */
  groupRestrict?: ReadonlySet<string>;
}

/**
 * True while the thread has detached work in flight: a background agent, a
 * background command, or a workflow run. The provider ends its turn as soon
 * as it launches such work, so bb reports the thread "idle" even though it
 * will wake itself when the work lands; `activity` is the host's live count.
 */
export function hasBackgroundWork(thread: Pick<PluginSidebarThread, "activity">): boolean {
  const activity = thread.activity;
  if (activity === undefined || activity === null) return false;
  return activity.backgroundAgents > 0 || activity.backgroundCommands > 0 || activity.workflows > 0;
}

export function threadState(
  thread: PluginSidebarThread,
  errorAcks?: ReadonlySet<string>,
): ThreadState {
  // Attention outranks working: a turn that is paused waiting on the operator
  // (a pending interaction such as a secret request, or an unread error) still
  // reports a running status, but the card belongs in "Needs you" until the
  // operator acts. The same holds for the error signals: a hard-failed turn
  // (status "error") or a failed queued send (queuedWork / its host-resolved
  // unread-error-style indicator) needs the operator's eye, not a gray idle
  // dot — on the errored thread's own row everywhere, and on a collapsed
  // family's child-dot strip.
  //
  // The Clear-error acknowledgment (issue #157, lib/error-ack-metadata)
  // silences exactly those error arms: the operator said "seen, dealt with",
  // so the card settles out pending bb's own record unchanged. A pending
  // interaction is never ackable — a wait for the operator needs a real
  // answer, and lib/interaction-sync.ts would fight a fake clear.
  const errorAcked = errorAcks?.has(thread.id) === true;
  if (
    thread.hasPendingInteraction ||
    (!errorAcked &&
      (thread.indicator === "unread-error" ||
        thread.indicator === "queued-failed" ||
        thread.queuedWork === "failed" ||
        thread.status === "error"))
  ) {
    return "attention";
  }
  if (
    thread.status === "active" ||
    thread.status === "starting" ||
    thread.status === "stopping" ||
    thread.status === "pending" ||
    hasBackgroundWork(thread)
  ) {
    return "working";
  }
  if (thread.isUnread) {
    return "unread";
  }
  return "idle";
}

export const THREAD_STATE_LABELS: Record<ThreadState, string> = {
  working: "Working",
  attention: "Needs you",
  unread: "Unread",
  idle: "Idle",
};

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

// Age buckets for idle threads (Attention grouping) and for all
// threads (Last activity grouping). Ordered oldest-first for lookup; the
// column orders below reverse them so boards read newest-leftmost. The ids
// are const literals: the idle-bucket filter values derive from them.
const AGE_BUCKETS = [
  { id: "awhile", label: "A while ago", minAge: 7 * DAY, maxAge: Number.POSITIVE_INFINITY },
  { id: "earlier", label: "Earlier", minAge: DAY, maxAge: 7 * DAY },
  { id: "today", label: "Today", minAge: HOUR, maxAge: DAY },
  { id: "recent", label: "Recent", minAge: 0, maxAge: HOUR },
] as const;

/** A specific idle lane ("idle-recent", "idle-today"…) — the same buckets
 *  the Attention board lanes idle threads into, derived from AGE_BUCKETS. */
export type IdleBucketState = `idle-${(typeof AGE_BUCKETS)[number]["id"]}`;

// Column display order per grouping, left to right, derived from AGE_BUCKETS
// (most recent leftmost, least recent rightmost) so the board reads in order
// of attention/focus: Pinned (prepended in buildColumns), then lanes wanting
// the operator, then lanes to catch up on, then running, then recency buckets.
// Done (appended in buildColumns) trails far right.
const RECENCY_COLUMN_ORDER: readonly string[] = [...AGE_BUCKETS]
  .reverse()
  .map((bucket) => bucket.id);
export const STATUS_COLUMN_ORDER: readonly string[] = [
  "attention",
  "unread",
  "working",
  ...RECENCY_COLUMN_ORDER.map((id) => `idle-${id}`),
];

export const IDLE_BUCKETS: readonly {
  id: IdleBucketState;
  label: string;
  minAge: number;
  maxAge: number;
}[] = AGE_BUCKETS.map((bucket) => ({
  ...bucket,
  id: `idle-${bucket.id}`,
  label: `Idle · ${bucket.label}`,
}));

/**
 * The State filter's checkbox list: the Pinned pseudo-state (every state a
 * pinned card can carry, the far-left Pinned lane the board reads first),
 * then the three live states, then Idle split one checkbox per idle lane —
 * the same buckets, labels, and newest-first order the Attention board lays
 * its idle columns out in, so a checked box is exactly one lane.
 */
export const STATE_FILTER_OPTIONS: readonly {
  value: StateFilterValue;
  label: string;
}[] = [
  { value: "pinned", label: "Pinned" },
  { value: "working", label: THREAD_STATE_LABELS.working },
  { value: "attention", label: THREAD_STATE_LABELS.attention },
  { value: "unread", label: THREAD_STATE_LABELS.unread },
  ...[...IDLE_BUCKETS].reverse().map((bucket) => ({ value: bucket.id, label: bucket.label })),
];

export const STATE_FILTER_VALUES: readonly StateFilterValue[] = STATE_FILTER_OPTIONS.map(
  (option) => option.value,
);

export function isStateFilterValue(value: string): value is StateFilterValue {
  return (STATE_FILTER_VALUES as readonly string[]).includes(value);
}

/**
 * Stored-filter reader for the states list: known values pass through, the
 * legacy bare "idle" (a stored filter from before the Idle split) expands
 * to all four idle buckets — the same threads it used to pass — and unknown
 * ids drop. Returns in insertion order; the caller wraps it in a Set.
 */
export function parseStoredStateFilter(values: readonly string[]): StateFilterValue[] {
  const out = new Set<StateFilterValue>();
  for (const value of values) {
    if (value === "idle") {
      for (const bucket of IDLE_BUCKETS) out.add(bucket.id);
    } else if (isStateFilterValue(value)) {
      out.add(value);
    }
  }
  return [...out];
}

function ageBucketFor<B extends { id: string; label: string; minAge: number; maxAge: number }>(
  age: number,
  buckets: readonly B[],
): B {
  const match = buckets.find((candidate) => age >= candidate.minAge && age < candidate.maxAge);
  return match ?? buckets[buckets.length - 1];
}

/**
 * Which haystack a thread is searched against.
 *
 * "full" is every field the card prints: title, every id the thread carries,
 * the project name, the branch (or host name), the feature group's name, and
 * the ticket chips. "title" is the display title alone.
 */
export type SearchScope = "full" | "title";

/** What one thread's hit means for the card that renders it. */
export interface ThreadMatch {
  /**
   * Ranges of `displayTitle` the query matched, so the card can mark the run.
   * Empty when the title is not what matched — an id, project, branch, group,
   * or chip hit has nothing to mark on the title.
   */
  titleRanges: readonly MatchRange[];
}

/** One query's matches, by thread id — computed once and read by both the keep pass and the reveal. */
export type SearchResults = ReadonlyMap<string, ThreadMatch>;

const NO_NESTED_ROWS: ReadonlySet<string> = new Set<string>();

/**
 * The one search predicate, reporting WHERE the query landed as well as
 * whether it did. Matching the thread's own fields: its title, every id it
 * carries (thread, project, provider, environment plus its provider, host, and
 * the parent/owner/fork lineage thread ids, section included), the two fields
 * the card's footer line renders (ThreadCard's `{projectName} · {branch}`
 * strip), and its feature group's name. Every text surface matches
 * case-insensitively; ids stay literal, because a pasted id is a paste.
 *
 * Ticket chips are searchable too: when `ticketRefsFor` is wired, the refs
 * the card's chip row shows (text refs + store links, cardTicketRefs) are
 * matched by number — "38" and "#38" both hit a #38 chip — by chip label
 * ("proj-142" hits an external label), and by full item URL.
 *
 * Feature groups are searchable: when `groupNameFor` is wired, the thread's
 * assigned feature group's name (registry + per-thread assignment) matches
 * like any other printed field — typing a group's name surfaces its member
 * cards, even the ones whose titles never mention it.
 *
 * The scope is the operator's ruling of 2026-12-10: a thread rendered as a
 * NESTED row inside a visible parent card matches on its display title alone.
 * A project name, a branch, a group name, a parent id, or a family-wide chip
 * is shared by every child of that family, so on a row those haystacks are
 * duplicate signal from the card one line above it — typing one used to open
 * the whole family and mark nothing. The card that carries its own project,
 * branch, and chips (a parent, a promoted or filtered-out child's standalone
 * card) keeps the full haystack. The caller decides the scope from the
 * nesting the board actually rendered (`nestUnderParents`' map), never from
 * `parentThreadId` on the raw thread.
 */
export function matchThread(
  thread: PluginSidebarThread,
  query: string,
  scope: SearchScope = "full",
  projectNameFor?: (projectId: string) => string,
  ticketRefsFor?: (thread: PluginSidebarThread) => readonly TicketRef[],
  groupNameFor?: (thread: PluginSidebarThread) => string,
): ThreadMatch | null {
  const q = query.trim().toLowerCase();
  if (q === "") return null;
  const title = matchText(thread.displayTitle, q);
  if (scope === "title") return title === null ? null : { titleRanges: title.ranges };
  if (title !== null) return { titleRanges: title.ranges };
  // Every id the thread carries (thread, project + provider, environment
  // + its provider, host, parent/owner/fork lineage, section) joins into
  // one haystack, so pasting any id a card knows about finds the card.
  const ids = [
    thread.id,
    thread.projectId,
    thread.providerId,
    thread.environment?.id ?? null,
    thread.environment?.providerId ?? null,
    thread.host?.id ?? null,
    thread.parentThreadId,
    thread.lifecycleOwnerThreadId,
    thread.sourceThreadId,
    thread.sectionId,
  ].filter((id): id is string => typeof id === "string");
  if (ids.some((id) => id.toLowerCase().includes(q))) {
    return { titleRanges: [] };
  }
  const project = projectNameFor?.(thread.projectId) ?? "";
  if (matchText(project, q) !== null) return { titleRanges: [] };
  const branch = thread.environment?.branchName ?? thread.host?.name ?? "";
  if (matchText(branch, q) !== null) return { titleRanges: [] };
  const group = groupNameFor?.(thread) ?? "";
  if (matchText(group, q) !== null) return { titleRanges: [] };
  if (ticketRefsFor !== undefined && ticketRefsFor(thread).some((ref) => chipHit(ref, q))) {
    return { titleRanges: [] };
  }
  return null;
}

function chipHit(ref: TicketRef, q: string): boolean {
  if (matchText(ref.raw, q) !== null) return true;
  if (ref.number !== undefined && (q === String(ref.number) || q === `#${ref.number}`)) {
    return true;
  }
  return ref.href !== undefined && matchText(ref.href, q) !== null;
}

/**
 * The search predicate, as a boolean: does this thread match, and on what?
 * `matchThread` answers the second half. `scope` is the caller's nesting
 * verdict (see `matchThread`); it defaults to the full haystack.
 */
export function matchesFilter(
  thread: PluginSidebarThread,
  query: string,
  projectNameFor?: (projectId: string) => string,
  ticketRefsFor?: (thread: PluginSidebarThread) => readonly TicketRef[],
  groupNameFor?: (thread: PluginSidebarThread) => string,
  scope: SearchScope = "full",
): boolean {
  return (
    matchThread(thread, query, scope, projectNameFor, ticketRefsFor, groupNameFor) !== null
  );
}

/**
 * One query's matches over the caller's visible set, computed in ONE pass:
 * the keep pass (`threadPassesFilter`) and the reveal both read this map, so
 * the family that stays on the board and the child a card opens to can never
 * disagree.
 *
 * `nestedRowIds` names the threads that render as nested rows under a visible
 * parent — `nestedRowIds` in components/nesting, read off the assembly's own
 * map. Those search by title alone; every other id keeps the full haystack.
 * An empty or blank query yields an empty map: the caller keeps the board
 * folded and unmarked.
 */
export function searchMatches(
  threads: readonly PluginSidebarThread[],
  query: string,
  nestedRowIds: ReadonlySet<string> = NO_NESTED_ROWS,
  projectNameFor?: (projectId: string) => string,
  ticketRefsFor?: (thread: PluginSidebarThread) => readonly TicketRef[],
  groupNameFor?: (thread: PluginSidebarThread) => string,
): SearchResults {
  const trimmed = query.trim();
  const matches = new Map<string, ThreadMatch>();
  if (trimmed === "") return matches;
  for (const thread of threads) {
    const match = matchThread(
      thread,
      trimmed,
      nestedRowIds.has(thread.id) ? "title" : "full",
      projectNameFor,
      ticketRefsFor,
      groupNameFor,
    );
    if (match !== null) matches.set(thread.id, match);
  }
  return matches;
}

/**
 * The state-filter half of a thread's pass check, shared by every filter
 * entry point (filterThreads, nesting's threadPassesFilter): an EMPTY
 * selection shows every state; the "pinned" value matches a pinned thread
 * whatever its state (pin state is orthogonal, unlike every other value);
 * a plain state value matches that state; an idle-bucket value matches an
 * idle thread whose updatedAt falls in that age bucket — the same bucketing
 * the Attention board's idle lanes use, so a checked box is exactly one lane.
 * The legacy bare "idle" value still matches every idle thread.
 */
export function stateFilterPasses(
  thread: PluginSidebarThread,
  selected: ReadonlySet<StateFilterValue>,
  now: number = Date.now(),
  errorAcks?: ReadonlySet<string>,
): boolean {
  if (selected.size === 0) return true;
  if (selected.has("pinned") && thread.isPinned) return true;
  const state = threadState(thread, errorAcks);
  if (selected.has(state)) return true;
  if (state !== "idle") return false;
  return selected.has(ageBucketFor(now - thread.updatedAt, IDLE_BUCKETS).id);
}

/**
 * The single per-thread pass predicate, the board's one filter rule:
 * state/project/provider filters plus the group gate plus search, archived
 * never passing. Every filter entry point (filterFamilies,
 * filterIndividually, filterThreads) rides this one function — a rule the
 * derived ruleset names "one match test". Search passes through its
 * arguments so each caller keeps its own wiring.
 */
export function threadPassesFilter(
  thread: PluginSidebarThread,
  filter: FilterState,
  searchQuery: string,
  projectNameFor?: (projectId: string) => string,
  ticketRefsFor?: (thread: PluginSidebarThread) => readonly TicketRef[],
  groupNameFor?: (thread: PluginSidebarThread) => string,
  groupsByThread?: ReadonlyMap<string, string>,
  now: number = Date.now(),
  errorAcks?: ReadonlySet<string>,
  searchResults?: SearchResults,
): boolean {
  if (thread.isArchived) return false;
  if (filter.projects.size > 0 && !filter.projects.has(thread.projectId)) return false;
  if (filter.providers.size > 0 && !filter.providers.has(thread.providerId)) return false;
  if (!stateFilterPasses(thread, filter.states, now, errorAcks)) return false;
  if (groupFilterMisses(thread, filter, groupsByThread)) return false;
  if (searchQuery.trim() !== "") {
    // A precomputed map (app.tsx's one pass per query) decides the arm when
    // it is supplied; otherwise the predicate matches on its own, for callers
    // (and tests) that have no nesting verdict to hand in.
    if (searchResults !== undefined) {
      if (!searchResults.has(thread.id)) return false;
    } else if (
      !matchesFilter(thread, searchQuery.trim(), projectNameFor, ticketRefsFor, groupNameFor)
    ) {
      return false;
    }
  }
  return true;
}

export function filterThreads(
  threads: readonly PluginSidebarThread[],
  filter: FilterState,
  groupsByThread?: ReadonlyMap<string, string>,
  now: number = Date.now(),
): PluginSidebarThread[] {
  return threads.filter((thread) =>
    threadPassesFilter(thread, filter, "", undefined, undefined, undefined, groupsByThread, now),
  );
}

/** The bucket id the "No group" column uses — shared by columnFor, the
 *  filter machinery, and the toolbar's option list (sentinel value: group
 *  ids from the RPCs never collide). */
export const NO_GROUP_BUCKET = "none";

/** The thread's group-filter bucket: its feature-group assignment, or the
 *  "No group" sentinel when unassigned (or no assignment map is wired). */
export function groupBucketFor(
  thread: PluginSidebarThread,
  groupsByThread?: ReadonlyMap<string, string>,
): string {
  return groupsByThread?.get(thread.id) ?? NO_GROUP_BUCKET;
}

/**
 * The group-filter half of a thread's pass check, shared by every filter
 * entry point (filterThreads, threadPassesFilter): an EMPTY (or absent — a
 * legacy stored filter) restrict shows every bucket; a non-empty restrict
 * misses buckets outside the selection, the No-group sentinel included. */
export function groupFilterMisses(
  thread: PluginSidebarThread,
  filter: FilterState,
  groupsByThread?: ReadonlyMap<string, string>,
): boolean {
  const bucket = groupBucketFor(thread, groupsByThread);
  if (filter.groups !== undefined && filter.groups.size > 0 && !filter.groups.has(bucket)) {
    return true;
  }
  return false;
}

/**
 * Does the Group filter's restriction carry `threadId` into its family card?
 *
 * The operator's ruling (2026-11-11): a family card on a filtered Group board
 * shows the whole family. When a thread passes the restriction, every
 * descendant of it renders inside that thread's card — its row, its state
 * dot, its actions — whatever group the descendant belongs to. So a
 * descendant is "carried" when one of its ancestors' buckets is in the
 * restriction; nothing else about the descendant's own bucket matters.
 *
 * `stopsAt` lets a caller break the walk on an ancestor that cannot render
 * (the family filter's project column gate), so a carried row never rides a
 * card the board dropped. A thread with no ancestor is never carried: the
 * inverse is deliberate — children alone do not pull a parent onto a
 * filtered board.
 */
export function groupFilterCarries(
  threadId: string,
  parentOf: ReadonlyMap<string, string>,
  restrict: ReadonlySet<string> | undefined,
  groupsByThread?: ReadonlyMap<string, string>,
  stopsAt?: (ancestorId: string) => boolean,
): boolean {
  if (restrict === undefined || restrict.size === 0) return false;
  const seen = new Set<string>();
  let cursor = parentOf.get(threadId);
  while (cursor !== undefined && !seen.has(cursor)) {
    seen.add(cursor);
    if (stopsAt !== undefined && stopsAt(cursor)) return false;
    if (restrict.has(groupsByThread?.get(cursor) ?? NO_GROUP_BUCKET)) return true;
    cursor = parentOf.get(cursor);
  }
  return false;
}

/** The board's hide-a-lane gesture's result: the filter write that must
 *  follow, or why the click changed nothing (the report the banner carries). */
export type LaneHideOutcome =
  | { kind: "hidden" }
  | { kind: "refused"; reason: "sole-lane" | "outside-filter" };

/**
 * The project selection after hiding the lane `hiddenColumnId` names. The
 * selection holds the projects that PASS the filter; an EMPTY set shows
 * every project. So hiding a lane means:
 * - already filtered (any selection size > 1): the project leaves the set;
 * - the lane's project is the only checked one (the set is empty, or only
 *   this project): an empty result would read as "show all" — the exact
 *   opposite of the click — so the write becomes "every other KNOWN project
 *   checked, this one out" (the menu row the gesture would have produced);
 * - the project's lane already sits outside the selection, and the set has
 *   other entries: nothing to write (a bare lane can still stand on the
 *   board through box overrides). Refused.
 * Returns `null`-free: a refusal returns the reason instead.
 *
 * The algorithm is bucket-agnostic — the Group view's hide gesture runs the
 * same core over the group filter's selection and known buckets (the pinned
 * project-helpers below name the two views for their wiring).
 */
export function filterBucketsWithoutLane(
  selected: ReadonlySet<string>,
  knownBucketIds: readonly string[],
  hiddenColumnId: string,
): { kind: "hidden"; next: ReadonlySet<string> } | { kind: "refused"; reason: "sole-lane" | "outside-filter" } {
  if (!selected.has(hiddenColumnId)) {
    if (selected.size === 0) {
      const next = new Set(knownBucketIds);
      next.delete(hiddenColumnId);
      return next.size === 0
        ? { kind: "refused", reason: "sole-lane" }
        : { kind: "hidden", next };
    }
    // The lane stands without its bucket passing the filter (box
    // overrides): the gesture cannot change what it shows.
    return { kind: "refused", reason: "outside-filter" };
  }
  if (selected.size > 1) {
    const next = new Set(selected);
    next.delete(hiddenColumnId);
    return { kind: "hidden", next: next as ReadonlySet<string> };
  }
  const next = new Set(knownBucketIds);
  next.delete(hiddenColumnId);
  return next.size === 0
    ? { kind: "refused", reason: "sole-lane" }
    : { kind: "hidden", next };
}

/** The Project view's hide wiring name for the shared core (pinned by
 *  `tests/grouping.test.ts`; the Project filter's menu restores the lane). */
export const filterProjectsWithoutLane = filterBucketsWithoutLane;

/** The Group view's hide wiring name for the shared core (the Group
 *  filter's menu restores the lane). */
export const filterGroupsWithoutLane = filterBucketsWithoutLane;

/** The board's derived order: pinned first, then newest-first. This is the
 *  tiebreak under a manual rank AND the whole order for an unranked column.
 *  Exported so the nesting pass sorts a family in the same order its column
 *  does — a parent honouring a rank with children that ignore it is a lie. */
export function derivedCompare(
  a: PluginSidebarThread,
  b: PluginSidebarThread,
): number {
  const aPinned = a.isPinned ? 0 : 1;
  const bPinned = b.isPinned ? 0 : 1;
  if (aPinned !== bPinned) return aPinned - bPinned;
  return b.updatedAt - a.updatedAt;
}

/**
 * The board's derived order under a lane's stored direction. Absent (the
 * default) is the standing newest-first order; "oldest-first" runs the same
 * pinned-lead shape the other way, so a lane's ascending read never demotes
 * a pinned card below an unpinned one — the direction flips the recency
 * dimension only, never lane membership (the lane menu's sort pair is the
 * amendment of the per-lane menu ruling).
 */
export function derivedCompareForDirection(
  direction: LaneOrderDirection | undefined,
): (a: PluginSidebarThread, b: PluginSidebarThread) => number {
  if (direction === undefined) return derivedCompare;
  return (a: PluginSidebarThread, b: PluginSidebarThread): number => {
    const aPinned = a.isPinned ? 0 : 1;
    const bPinned = b.isPinned ? 0 : 1;
    if (aPinned !== bPinned) return aPinned - bPinned;
    return a.updatedAt - b.updatedAt;
  };
}

function sorted(
  threads: readonly PluginSidebarThread[],
  order: ColumnOrder = [],
  derived: (a: PluginSidebarThread, b: PluginSidebarThread) => number = derivedCompare,
): PluginSidebarThread[] {
  return [...threads].sort(compareByRank(order, derived));
}

/**
 * Most recently done first: the done-children rows under a done parent's
 * card, and the parent-lane board's Done row (D9). The main board's Done
 * column does not sort this way — its default is the board's derived order
 * (activity recency), because the idle sweep stamps a fresh `doneAt` on
 * long-idle threads and a stamp-based order would vault those quiet threads
 * to the top of the column.
 */
export function doneRecencyCompare(
  doneTimes: ReadonlyMap<string, number>,
): (a: PluginSidebarThread, b: PluginSidebarThread) => number {
  return (a, b) => {
    const aDone = doneTimes.get(a.id);
    const bDone = doneTimes.get(b.id);
    if (aDone !== undefined && bDone !== undefined) return bDone - aDone;
    if (aDone !== undefined) return -1;
    if (bDone !== undefined) return 1;
    return derivedCompare(a, b);
  };
}

/**
 * Which column a thread naturally belongs to under the current grouping.
 * Single source of truth: buildColumns groups by it, and a selected thread's
 * column is frozen by remembering this value when it was selected.
 */
export function columnFor(
  thread: PluginSidebarThread,
  groupBy: GroupBy,
  context: GroupingContext,
  now: number = Date.now(),
  errorAcks?: ReadonlySet<string>,
): { id: string; label: string } {
  if (groupBy === "none") return { id: "all", label: "Threads" };
  if (groupBy === "status") {
    const state = threadState(thread, errorAcks);
    if (state !== "idle") return { id: state, label: THREAD_STATE_LABELS[state] };
    const age = now - thread.updatedAt;
    return ageBucketFor(age, IDLE_BUCKETS);
  }
  if (groupBy === "recency") {
    const age = now - thread.updatedAt;
    return ageBucketFor(age, AGE_BUCKETS);
  }
  // Feature groups are an assignment lookup: the column is the group the
  // thread belongs to (registry name for the label). Assignments ride the
  // optional context fields, so every other grouping is untouched.
  if (groupBy === "group") {
    const groupId = context.groupsByThread?.get(thread.id);
    if (groupId === undefined) return { id: NO_GROUP_BUCKET, label: "No group" };
    return { id: groupId, label: context.groupNames?.get(groupId) ?? "Unknown group" };
  }
  // Machine comes from the thread payload itself: the SDK resolves the host's
  // display name for us, so no context lookup is needed.
  if (groupBy === "machine") {
    return thread.host
      ? { id: thread.host.id, label: thread.host.name }
      : { id: "none", label: "No machine" };
  }
  // The Model view lanes by the resolved provider + model pair (see
  // modelColumnId for why the pair, not the bare model). Labels read as the
  // bare model; buildColumns adds the provider only where two providers
  // share one model label.
  if (groupBy === "model") {
    const state = threadModelState(thread, context);
    if (state.status === "pending") {
      return { id: MODEL_PENDING_COLUMN, label: MODEL_RESOLVING_LABEL };
    }
    if (state.status === "unknown") {
      return { id: MODEL_UNKNOWN_COLUMN, label: MODEL_UNKNOWN_LABEL };
    }
    return { id: modelColumnId(thread.providerId, state.model), label: state.model };
  }
  const key = groupBy === "project" ? thread.projectId : thread.providerId;
  const label = labelFor(groupBy, key, context);
  return { id: key === "" ? "none" : key, label };
}

function labelFor(groupBy: GroupBy, key: string, context: GroupingContext): string {
  if (groupBy === "project") {
    return context.projects.find((project) => project.id === key)?.name ?? "Unknown project";
  }
  return context.providers.find((entry) => entry.id === key)?.displayName ?? key;
}

function providerDisplayName(providerId: string, context: GroupingContext): string {
  const entry = context.providers.find((provider) => provider.id === providerId);
  if (entry?.displayName !== undefined) return entry.displayName;
  return providerId === "" ? "Unknown provider" : providerId;
}

/**
 * Add the provider's name to every model label shared by two or more
 * providers. The buckets are one-per-pair already (modelColumnId), so a
 * repeated BARE label is the only ambiguity a reader can see; the lane ids
 * never collide either way. Reserved provisional lanes carry no model label
 * and are skipped.
 */
function disambiguateModelLabels(
  buckets: Map<string, { label: string; threads: PluginSidebarThread[] }>,
  context: GroupingContext,
): void {
  const providersByLabel = new Map<string, Set<string>>();
  for (const [id, bucket] of buckets) {
    if (id === MODEL_PENDING_COLUMN || id === MODEL_UNKNOWN_COLUMN) continue;
    const providerId = bucket.threads[0]?.providerId ?? "";
    const providers = providersByLabel.get(bucket.label) ?? new Set<string>();
    providers.add(providerId);
    providersByLabel.set(bucket.label, providers);
  }
  for (const bucket of buckets.values()) {
    if ((providersByLabel.get(bucket.label)?.size ?? 0) < 2) continue;
    const providerId = bucket.threads[0]?.providerId ?? "";
    bucket.label = `${bucket.label} · ${providerDisplayName(providerId, context)}`;
  }
}

/** Column display order: fixed lanes first (where applicable), then others. */
function columnSortKey(groupBy: GroupBy, columnId: string): number {
  // The Model view's two provisional lanes trail the resolved model lanes:
  // a lane that is still resolving should not lead the board past lanes
  // whose cards the operator can actually read, and Unknown model is the
  // terminal bucket. Resolved lanes tie at 0 and sort by label below.
  if (groupBy === "model") {
    if (columnId === MODEL_PENDING_COLUMN) return 1;
    if (columnId === MODEL_UNKNOWN_COLUMN) return 2;
    return 0;
  }
  const fixedOrder =
    groupBy === "status"
      ? STATUS_COLUMN_ORDER
      : groupBy === "recency"
        ? RECENCY_COLUMN_ORDER
        : groupBy === "none"
          ? ["all"]
          : []
  const index = fixedOrder.indexOf(columnId);
  return index === -1 ? fixedOrder.length : index;
}

/**
 * Does an attended card's captured lane still hold?
 *
 * The freeze exists so live churn re-sorts the board AROUND the card the
 * operator is looking at instead of sliding it away. Under the status
 * grouping a lane is not order, it is the thread's STATE — Needs you,
 * Working, Unread — the one signal the board exists to carry. A card whose
 * state flips while the operator attends it must re-lane at once, even with
 * its pane open or the pointer on it: a running thread parked in Unread, or a
 * card that just started needing the operator hidden in a quiet lane, is the
 * board lying about exactly what the operator opened the card to learn
 * (reported 2026-10-31, thr_cyyyqxsvix: a working orchestrator read Unread
 * for as long as its pane stayed open).
 *
 * What the freeze keeps: the card's SLOT inside whatever lane its state picks
 * (so sibling activity, a rank write from another surface, or a nested row's
 * position never moves it), and the idle buckets, which age on the clock
 * rather than flipping state — an attended card does not hop from Idle ·
 * Today to Idle · Yesterday under the pointer.
 *
 * Every other grouping buckets by data or by time (project, provider,
 * machine, group, recency, none), never by a live state, so a captured lane
 * holds there as before.
 */
function frozenLaneHolds(
  captured: { id: string },
  natural: { id: string },
  groupBy: GroupBy,
): boolean {
  if (groupBy !== "status") return true;
  if (captured.id === natural.id) return true;
  return captured.id.startsWith("idle-") && natural.id.startsWith("idle-");
}

export function buildColumns(
  threads: readonly PluginSidebarThread[],
  groupBy: GroupBy,
  context: GroupingContext,
  frozenColumns: ReadonlyMap<string, { id: string; label: string }> = new Map(),
  doneIds: ReadonlySet<string> = new Set(),
  now: number = Date.now(),
  ranks: RankStore = {},
  columnOverrides: ReadonlyMap<string, { id: string; label: string }> = new Map(),
  /**
   * The attention freeze's lane pins (components/attention-freeze): the
   * rendered lane a card under attention held at capture time. A pin holds
   * its lane against time and data churn — age buckets moving, ranks
   * rewritten from another surface, siblings sorting around the attended
   * card — but never against a STATE flip under the status grouping: see
   * `frozenLaneHolds` for why a working thread may not stay parked in Unread.
   */
  attentionColumns: ReadonlyMap<string, { id: string; label: string }> = new Map(),
  /**
   * The Clear-error acknowledgment ids (issue #157, lib/error-ack-metadata):
   * threads whose error signals the operator acknowledged. Rides beside
   * doneIds to every lane decision below — an acked errored card settles
   * into its state column (or nests quiet) instead of Needs you.
   */
  errorAcks: ReadonlySet<string> = new Set(),
  /**
   * Per-lane sort direction (the lane menu's sort pair): a columnRankKey →
   * "oldest-first" map. Absent = the standing newest-first read. A stored
   * hand-order still leads — the direction runs the recency compare, which
   * is the unranked tail's order under a rank and the whole lane's order
   * without one.
   */
  laneOrderDirections: Readonly<Record<string, LaneOrderDirection>> = {},
): BoardColumn[] {
  // Threads marked Done form their own column, always farthest right on the
  // Attention board and present (dimmed) on every other grouping.
  const active = threads.filter((thread) => !doneIds.has(thread.id));
  const done = threads.filter((thread) => doneIds.has(thread.id));

  // Pinned threads (bb's own pin state) lead every board in a far-left
  // column, exactly as they lead bb's own sidebar list.
  const unpinned = active.filter((thread) => !thread.isPinned);
  const pinned = active.filter((thread) => thread.isPinned);

  // A thread whose column was frozen at selection time (because it is open in
  // the pane, the pointer rests on it, or its context menu is up) keeps that
  // column while the freeze holds — see `frozenLaneHolds` for the one rule
  // that outranks it. R4 family and group-overrides feed the live placement
  // below, so the freeze only ever pins a card no family lane claims (a quiet
  // family keeps the parent's own bucket — the all-idle family override is
  // empty) or one whose family lane has not moved.
  const assignments = new Map<string, { id: string; label: string }>();
  for (const thread of unpinned) {
    const natural =
      columnOverrides.get(thread.id) ??
      frozenColumns.get(thread.id) ??
      columnFor(thread, groupBy, context, now, errorAcks);
    const captured = attentionColumns.get(thread.id);
    assignments.set(
      thread.id,
      captured !== undefined && frozenLaneHolds(captured, natural, groupBy)
        ? captured
        : natural,
    );
  }

  const buckets = new Map<string, { label: string; threads: PluginSidebarThread[] }>();
  for (const thread of unpinned) {
    const target = assignments.get(thread.id);
    if (target === undefined) continue;
    const bucket = buckets.get(target.id);
    if (bucket === undefined) {
      buckets.set(target.id, { label: target.label, threads: [thread] });
    } else {
      bucket.threads.push(thread);
    }
  }
  // The Model view's lane labels read as the bare model, and gain the
  // provider's name only where the same label spans two providers — so
  // "claude-sonnet-4-5" stays short while the same model served by two
  // providers stays tellable apart.
  if (groupBy === "model") disambiguateModelLabels(buckets, context);

  const columns: BoardColumn[] = [...buckets.entries()]
    .sort((a, b) => {
      const keyDiff = columnSortKey(groupBy, a[0]) - columnSortKey(groupBy, b[0]);
      if (keyDiff !== 0) return keyDiff;
      return a[1].label.localeCompare(b[1].label);
    })
    .map(([id, bucket]) => {
      const rankKey = columnRankKey(groupBy, id);
      return {
        id,
        label: bucket.label,
        threads: sorted(
          bucket.threads,
          orderForColumn(ranks, rankKey),
          derivedCompareForDirection(laneOrderDirections[rankKey]),
        ),
      };
    });

  // "Working" never leaves the attention board: a board whose every thread
  // has gone idle still carries the lane, empty, where the UI reads
  // "No work in progress". Every other lane keeps the "columns exist only
  // while they hold cards" rule, so the lane is inserted where a populated
  // working bucket would sit — before the idle buckets.
  if (groupBy === "status" && !columns.some((column) => column.id === "working")) {
    const idleStart = columns.findIndex((column) => column.id.startsWith("idle-"));
    columns.splice(idleStart === -1 ? columns.length : idleStart, 0, {
      id: "working",
      label: THREAD_STATE_LABELS.working,
      threads: [],
    });
  }

  // The Pinned column renders whenever a card has entered it, at the far
  // left, before every other column.
  if (pinned.length > 0) {
    columns.unshift({
      id: "pinned",
      label: "Pinned",
      threads: sorted(
        pinned,
        orderForColumn(ranks, columnRankKey(groupBy, "pinned")),
        derivedCompareForDirection(laneOrderDirections[columnRankKey(groupBy, "pinned")]),
      ),
    });
  }

  // The Done column renders whenever a card has entered it, at the far right.
  // Default order is the board's derived order — pinned first, then most
  // recently active at top — matching every other column, rather than the
  // done stamp: the idle sweep marks long-idle threads Done with a fresh
  // stamp, and a stamp-based order would vault those quiet threads above
  // recently active ones. A stored drag order (rank key "done") rides on top
  // of that default, exactly as in every other column.
  if (done.length > 0) {
    columns.push({
      id: "done",
      label: "Done",
      threads: sorted(
        done,
        orderForColumn(ranks, columnRankKey(groupBy, "done")),
        derivedCompareForDirection(laneOrderDirections["done"]),
      ),
    });
  }
  // A grouping with no buckets at all still shows the flat column.
  if (groupBy === "none" && columns.length === 0) {
    return [{ id: "all", label: "Threads", threads: [] }];
  }
  return columns;
}

// RETIRED 2026-10-01: `withSweepGather` (selected cards sorted to the top
// while a sweep is armed) is gone. With manual click-to-toggle selection,
// re-sorting on every toggle made cards jump around the column — deselecting
// sent a card back down the list mid-gesture, which read as disorienting
// shuffling. Sweep state never reorders the column now; the highlight and
// the selected count carry the blast radius.