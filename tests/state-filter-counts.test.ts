// Regression coverage for the operator's 2026-12-21 count report and the
// bucket/state math behind it: the two State filter sets partition the
// non-attention live population, exact age boundaries land in the right idle
// bucket, state precedence keeps old unread/working/attention threads out of
// the idle-age sets, and the toolbar's matched count ignores the dimmed family
// context the family-aware filter keeps whole.
import { describe, expect, it } from "vitest";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import {
  IDLE_BUCKETS,
  filterThreads,
  stateFilterPasses,
  threadState,
  type FilterState,
  type StateFilterValue,
} from "../components/grouping";
import {
  buildFamilyIndex,
  filterFamilies,
  filterIndividually,
  matchedThreadCount,
} from "../components/nesting";
import { thread } from "./thread-fixture";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = 10 * DAY;

const states = (...values: StateFilterValue[]): ReadonlySet<StateFilterValue> =>
  new Set(values);

const filterWithStates = (...values: StateFilterValue[]): FilterState => ({
  projects: new Set(),
  providers: new Set(),
  states: states(...values),
});

const OLD_SET: StateFilterValue[] = ["idle-earlier", "idle-awhile"];
const NEW_SET: StateFilterValue[] = ["unread", "working", "idle-recent", "idle-today"];

describe("idle age bucket boundaries", () => {
  it.each([
    [0, "idle-recent"],
    [HOUR - 1, "idle-recent"],
    [HOUR, "idle-today"],
    [DAY - 1, "idle-today"],
    [DAY, "idle-earlier"],
    [7 * DAY - 1, "idle-earlier"],
    [7 * DAY, "idle-awhile"],
    [30 * DAY, "idle-awhile"],
  ] as const)("an idle thread aged %d ms matches %s only", (age, expected) => {
    const fresh = thread({ id: "t", updatedAt: NOW - age });
    for (const bucket of IDLE_BUCKETS) {
      expect(stateFilterPasses(fresh, states(bucket.id), NOW)).toBe(bucket.id === expected);
    }
  });

  it("does not accumulate older buckets: an idle-awhile thread misses every younger bucket", () => {
    const stale = thread({ updatedAt: NOW - 30 * DAY });
    for (const bucket of ["idle-recent", "idle-today", "idle-earlier"] as const) {
      expect(stateFilterPasses(stale, states(bucket), NOW)).toBe(false);
    }
    expect(stateFilterPasses(stale, states("idle-awhile"), NOW)).toBe(true);
  });
});

describe("state precedence under the State filter", () => {
  it("keeps old attention, working, and unread threads out of the idle-age buckets", () => {
    const oldAttention = thread({ status: "error", updatedAt: NOW - 30 * DAY });
    const oldWorking = thread({ status: "active", updatedAt: NOW - 30 * DAY });
    const oldUnread = thread({ isUnread: true, updatedAt: NOW - 30 * DAY });
    for (const t of [oldAttention, oldWorking, oldUnread]) {
      expect(stateFilterPasses(t, states(...OLD_SET), NOW)).toBe(false);
    }
    // Attention is its own state; the two operator sets cover the rest.
    expect(stateFilterPasses(oldAttention, states(...NEW_SET), NOW)).toBe(false);
    expect(stateFilterPasses(oldWorking, states(...NEW_SET), NOW)).toBe(true);
    expect(stateFilterPasses(oldUnread, states(...NEW_SET), NOW)).toBe(true);
  });

  it("ranks attention over working and unread, and working over unread", () => {
    expect(
      threadState(thread({ status: "active", hasPendingInteraction: true, isUnread: true })),
    ).toBe("attention");
    expect(threadState(thread({ status: "active", isUnread: true }))).toBe("working");
    expect(threadState(thread({ isUnread: true }))).toBe("unread");
  });

  it("matches a pinned thread by its state when Pinned is not selected, and by pin when it is", () => {
    const pinnedOld = thread({ isPinned: true, updatedAt: NOW - 2 * DAY });
    const pinnedUnread = thread({ isPinned: true, isUnread: true, updatedAt: NOW - 2 * DAY });
    expect(stateFilterPasses(pinnedOld, states(...OLD_SET), NOW)).toBe(true);
    expect(stateFilterPasses(pinnedUnread, states(...NEW_SET), NOW)).toBe(true);
    expect(stateFilterPasses(pinnedOld, states("pinned"), NOW)).toBe(true);
    expect(stateFilterPasses(pinnedUnread, states("pinned"), NOW)).toBe(true);
    expect(stateFilterPasses(thread({}), states("pinned"), NOW)).toBe(false);
  });
});

describe("the operator's two sets partition the non-attention live population", () => {
  const mixed = [
    // Family A: old parent with a fresh child.
    thread({ id: "a_parent", updatedAt: NOW - 2 * DAY }),
    thread({ id: "a_child", parentThreadId: "a_parent", updatedAt: NOW - 2 * HOUR }),
    // Family B: fresh parent with an old child.
    thread({ id: "b_parent", updatedAt: NOW - 3 * HOUR }),
    thread({ id: "b_child", parentThreadId: "b_parent", updatedAt: NOW - 8 * DAY }),
    thread({ id: "lone_old", updatedAt: NOW - 2 * DAY }),
    thread({ id: "pinned_old", isPinned: true, updatedAt: NOW - 2 * DAY }),
    thread({ id: "working_old", status: "active", updatedAt: NOW - 30 * DAY }),
    thread({ id: "unread_old", isUnread: true, updatedAt: NOW - 30 * DAY }),
    thread({ id: "attention_old", status: "error", updatedAt: NOW - 30 * DAY }),
  ];

  const filterOnce = (set: StateFilterValue[]) => {
    const index = buildFamilyIndex(mixed);
    const family = filterFamilies(mixed, index, filterWithStates(...set), "", undefined, undefined, undefined, undefined, NOW);
    const flat = filterIndividually(mixed, filterWithStates(...set), "", undefined, undefined, undefined, undefined, NOW);
    const direct = filterThreads(mixed, filterWithStates(...set), undefined, NOW);
    return { family, flat, direct };
  };

  it("matches disjoint sets whose sizes sum to every non-attention thread", () => {
    const old = filterOnce(OLD_SET);
    const fresh = filterOnce(NEW_SET);
    const oldMatched = old.family.kept.filter((t) => !old.family.dimmedIds.has(t.id));
    const freshMatched = fresh.family.kept.filter((t) => !fresh.family.dimmedIds.has(t.id));
    const oldIds = new Set(oldMatched.map((t) => t.id));
    const freshIds = new Set(freshMatched.map((t) => t.id));

    expect([...oldIds].sort()).toEqual(["a_parent", "b_child", "lone_old", "pinned_old"]);
    expect([...freshIds].sort()).toEqual(["a_child", "b_parent", "unread_old", "working_old"]);
    expect([...oldIds].filter((id) => freshIds.has(id))).toEqual([]);
    expect(oldIds.size + freshIds.size).toBe(
      mixed.filter((t) => threadState(t) !== "attention").length,
    );
    // The flat pass and direct predicate agree with the family pass's matches.
    expect(old.direct.map((t) => t.id).sort()).toEqual([...oldIds].sort());
    expect(fresh.direct.map((t) => t.id).sort()).toEqual([...freshIds].sort());
    expect(old.flat.kept.map((t) => t.id).sort()).toEqual([...oldIds].sort());
    expect(fresh.flat.kept.map((t) => t.id).sort()).toEqual([...freshIds].sort());
  });

  it("keeps dimmed family context in the kept set but out of the matched count", () => {
    const old = filterOnce(OLD_SET);
    const fresh = filterOnce(NEW_SET);
    // Families A and B stay whole on both sides, so each kept set is 6 while
    // only 4 threads matched. The dimmed siblings are not double-counted.
    expect(old.family.kept).toHaveLength(6);
    expect(fresh.family.kept).toHaveLength(6);
    expect(matchedThreadCount(old.family.kept, old.family.dimmedIds)).toBe(4);
    expect(matchedThreadCount(fresh.family.kept, fresh.family.dimmedIds)).toBe(4);
    expect([...old.family.dimmedIds].sort()).toEqual(["a_child", "b_parent"]);
    expect([...fresh.family.dimmedIds].sort()).toEqual(["a_parent", "b_child"]);
    // Four threads ride along in BOTH kept sets even though they matched one.
    const overlap = old.family.kept.filter((t) => fresh.family.kept.some((f) => f.id === t.id));
    expect(overlap.map((t) => t.id).sort()).toEqual(["a_child", "a_parent", "b_child", "b_parent"]);
  });

  it("never counts an archived thread", () => {
    const archived = thread({ id: "archived", isArchived: true });
    const live = thread({ id: "live" });
    expect(matchedThreadCount([archived, live], new Set())).toBe(1);
    expect(matchedThreadCount([archived, live], new Set(["live"]))).toBe(0);
  });
});
