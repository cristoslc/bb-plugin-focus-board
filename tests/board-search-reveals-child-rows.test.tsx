// @vitest-environment jsdom
// Search must surface a matching child, not just its parent (operator
// report, 2026-12-08). The family keep pass already keeps a family whose
// descendant matches; the fold is what hid the hit: a parent card renders
// its rows folded from the persisted `collapsedFamilies` set, so typing
// "INC-15" left the matching child behind a click. These cases pin the
// render-time reveal: the card opens the path to a matching child or
// grandchild without ever writing the stored fold.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { Board } from "../components/board";
import { buildColumns, searchMatchedIds } from "../components/grouping";
import { thread } from "./thread-fixture";

const NOW = 10_000_000;
const context = { projects: [{ id: "proj_a", name: "Alpha" }], providers: [{ id: "pi" }] };

const parent = thread({ id: "thr_parent", displayTitle: "Parent orchestrator", updatedAt: NOW - 5000 });
const childHit = thread({
  id: "thr_child_hit",
  parentThreadId: "thr_parent",
  displayTitle: "Fix INC-15 crash",
  updatedAt: NOW - 4000,
});
const childHitTwo = thread({
  id: "thr_child_hit_two",
  parentThreadId: "thr_parent",
  displayTitle: "INC-15 follow-up",
  updatedAt: NOW - 3000,
});
const sibling = thread({
  id: "thr_child_sibling",
  parentThreadId: "thr_parent",
  displayTitle: "Unrelated share",
  updatedAt: NOW - 2000,
});
const grandchild = thread({
  id: "thr_grandchild",
  parentThreadId: "thr_child_sibling",
  displayTitle: "INC-15 nested probe",
  updatedAt: NOW - 1000,
});

type BoardProps = Parameters<typeof Board>[0];

function renderBoard(overrides: Partial<BoardProps> = {}) {
  const nested = new Map<string, readonly PluginSidebarThread[]>([
    ["thr_parent", [childHit, childHitTwo, sibling]],
  ]);
  const props = {
    columns: buildColumns([parent], "status", context, new Map(), new Set(), NOW, {}),
    groupBy: "status" as const,
    activeThreadId: null,
    doneIds: new Set<string>(),
    nestedChildrenByParent: nested,
    childCountByParent: new Map([["thr_parent", 3]]),
    doneChildrenByParent: new Map<string, readonly PluginSidebarThread[]>(),
    dimmedIds: new Set<string>(),
    projectNameFor: () => "Alpha",
    repoBaseFor: () => null,
    onOpenThread: vi.fn(),
    onClosePane: vi.fn(),
    onNewTask: vi.fn(),
    menuActionsFor: () => [],
    ...overrides,
  } as unknown as BoardProps;
  return render(<Board {...props} />);
}

/** The fold the family is stored with: the board must reveal past it. */
const COLLAPSED = new Set<string>(["thr_parent"]);

function searchSet(query: string, threads: readonly PluginSidebarThread[]): ReadonlySet<string> {
  return searchMatchedIds(threads, query);
}

function row(id: string): HTMLElement | null {
  return document.querySelector(`[data-thread-card="${id}"]`);
}

function dotStrip(): HTMLElement | null {
  return document.querySelector("[data-child-thread-dots]");
}

afterEach(cleanup);

describe("search reveals the matching child's row", () => {
  it("renders the matching child row with the query typed, and folds it back when cleared", () => {
    const { unmount } = renderBoard({
      collapsedFamilyIds: COLLAPSED,
      searchMatchIds: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
    });
    expect(row("thr_child_hit")).not.toBeNull();

    unmount();
    renderBoard({ collapsedFamilyIds: COLLAPSED });
    expect(row("thr_child_hit")).toBeNull();
    expect(dotStrip()).not.toBeNull();
  });

  it("renders every matching child when several match", () => {
    renderBoard({
      collapsedFamilyIds: COLLAPSED,
      searchMatchIds: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
    });
    expect(row("thr_child_hit")).not.toBeNull();
    expect(row("thr_child_hit_two")).not.toBeNull();
  });

  it("renders a matching grandchild and the intermediate child row above it", () => {
    renderBoard({
      collapsedFamilyIds: COLLAPSED,
      searchMatchIds: searchSet("INC-15", [parent, childHit, childHitTwo, sibling, grandchild]),
      nestedChildrenByParent: new Map<string, readonly PluginSidebarThread[]>([
        ["thr_parent", [childHit, sibling]],
        ["thr_child_sibling", [grandchild]],
      ]),
      childCountByParent: new Map([["thr_parent", 2]]),
    });
    // The ancestor row and the matching sub-row both render: the path reads.
    expect(row("thr_child_sibling")).not.toBeNull();
    expect(row("thr_grandchild")).not.toBeNull();
  });

  it("shows a non-matching sibling with the family unfolded (allowed by the contract)", () => {
    renderBoard({
      collapsedFamilyIds: COLLAPSED,
      searchMatchIds: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
    });
    expect(row("thr_child_sibling")).not.toBeNull();
  });

  it("leaves the empty-query board exactly as it was: folded, no write", () => {
    const onFamilyCollapsedChange = vi.fn();
    const stored = new Set(COLLAPSED);
    renderBoard({
      collapsedFamilyIds: stored,
      onFamilyCollapsedChange,
    });
    expect(row("thr_child_hit")).toBeNull();
    expect(dotStrip()).not.toBeNull();
    expect(onFamilyCollapsedChange).not.toHaveBeenCalled();
    expect([...stored]).toEqual(["thr_parent"]);
  });

  it("never writes the stored fold while revealing", () => {
    const onFamilyCollapsedChange = vi.fn();
    const stored = new Set(COLLAPSED);
    renderBoard({
      collapsedFamilyIds: stored,
      onFamilyCollapsedChange,
      searchMatchIds: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
    });
    expect(row("thr_child_hit")).not.toBeNull();
    expect(onFamilyCollapsedChange).not.toHaveBeenCalled();
    expect([...stored]).toEqual(["thr_parent"]);
  });

  it("surfaces a matching idle child through the idle-children fold", () => {
    renderBoard({
      collapsedFamilyIds: COLLAPSED,
      hideIdleFamilyIds: new Set(["thr_parent"]),
      searchMatchIds: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
    });
    expect(row("thr_child_hit")).not.toBeNull();
    // A non-matching idle sibling stays hidden by the idle filter.
    expect(row("thr_child_sibling")).toBeNull();
  });

  it("leaves a flat board flat: nesting off renders no rows to reveal", () => {
    // Flat mode gives the assembly no nested rows at all; every thread is its
    // own card, so there is no fold a search could open.
    renderBoard({
      columns: buildColumns([parent, childHit], "status", context, new Map(), new Set(), NOW, {}),
      nestedChildrenByParent: new Map(),
      childCountByParent: new Map(),
      collapsedFamilyIds: COLLAPSED,
      searchMatchIds: searchSet("INC-15", [parent, childHit]),
    });
    expect(dotStrip()).toBeNull();
    expect(
      document.querySelector('[data-thread-card="thr_child_hit"]'),
    ).not.toBeNull();
  });
});
