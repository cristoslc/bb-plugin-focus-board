// @vitest-environment jsdom
// Search must surface a matching child, not just its parent (operator
// report, 2026-12-08). The family keep pass already keeps a family whose
// descendant matches; the fold is what hid the hit: a parent card renders
// its rows folded from the persisted `collapsedFamilies` set, so typing
// "INC-15" left the matching child behind a click. These cases pin the
// render-time reveal: the card opens the path to a matching child or
// grandchild without ever writing the stored fold.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { Board } from "../components/board";
import { buildColumns, searchMatches, type SearchResults } from "../components/grouping";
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

function boardProps(overrides: Partial<BoardProps> = {}) {
  const nested = new Map<string, readonly PluginSidebarThread[]>([
    ["thr_parent", [childHit, childHitTwo, sibling]],
  ]);
  return {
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
}

function renderBoard(overrides: Partial<BoardProps> = {}) {
  return render(<Board {...boardProps(overrides)} />);
}

/** The fold the family is stored with: the board must reveal past it. */
const COLLAPSED = new Set<string>(["thr_parent"]);

function searchSet(query: string, threads: readonly PluginSidebarThread[]): SearchResults {
  return searchMatches(threads, query);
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
      searchMatches: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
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
      searchMatches: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
    });
    expect(row("thr_child_hit")).not.toBeNull();
    expect(row("thr_child_hit_two")).not.toBeNull();
  });

  it("renders a matching grandchild and the intermediate child row above it", () => {
    renderBoard({
      collapsedFamilyIds: COLLAPSED,
      searchMatches: searchSet("INC-15", [parent, childHit, childHitTwo, sibling, grandchild]),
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

  it("renders no non-matching sibling while the query is active", () => {
    // Requirement 2 (2026-12-10): a family with the query on renders its hits
    // and nothing else. The old contract kept the misses on screen, dimmed.
    renderBoard({
      collapsedFamilyIds: COLLAPSED,
      searchMatches: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
    });
    expect(row("thr_child_hit")).not.toBeNull();
    expect(row("thr_child_sibling")).toBeNull();
  });

  it("renders a card as a leaf when its family matched nothing of its own", () => {
    // The parent matched on a field only it carries, so none of its children is
    // a hit: no rows, and no strip of unrelated dots either.
    renderBoard({
      collapsedFamilyIds: new Set<string>(),
      searchMatches: searchSet("orchestrator", [parent, childHit, childHitTwo, sibling]),
    });
    expect(row("thr_parent")).not.toBeNull();
    expect(dotStrip()).toBeNull();
    expect(document.querySelector("[data-child-threads-toggle]")).toBeNull();
    expect(row("thr_child_hit")).toBeNull();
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
      searchMatches: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
    });
    expect(row("thr_child_hit")).not.toBeNull();
    expect(onFamilyCollapsedChange).not.toHaveBeenCalled();
    expect([...stored]).toEqual(["thr_parent"]);
  });

  it("surfaces a matching idle child through the idle-children fold", () => {
    renderBoard({
      collapsedFamilyIds: COLLAPSED,
      hideIdleFamilyIds: new Set(["thr_parent"]),
      searchMatches: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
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
      searchMatches: searchSet("INC-15", [parent, childHit]),
    });
    expect(dotStrip()).toBeNull();
    expect(
      document.querySelector('[data-thread-card="thr_child_hit"]'),
    ).not.toBeNull();
  });
});

describe("the matched run is marked in the title", () => {
  // Requirement 3 (2026-12-10): the characters the query matched carry a rule
  // under them. The ranges come from the same match map that decided the hit,
  // so a mark can never disagree with the reveal.
  function marks(): HTMLElement[] {
    return [...document.querySelectorAll<HTMLElement>("[data-search-hit]")];
  }

  it("marks exactly the matched run inside the matching child row's title", () => {
    renderBoard({
      collapsedFamilyIds: COLLAPSED,
      searchMatches: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
    });
    // Both matching rows mark their own run, from the map the reveal read.
    const marked = marks().map((node) => node.textContent);
    expect(marked).toEqual(["INC-15", "INC-15"]);
    expect(row("thr_child_hit")?.textContent).toContain("Fix INC-15 crash");
  });

  it("marks the parent card's own title when the query hit it", () => {
    renderBoard({
      collapsedFamilyIds: new Set<string>(),
      searchMatches: searchSet("orchestrator", [parent, childHit, childHitTwo, sibling]),
    });
    const card = document.querySelector('[data-thread-card="thr_parent"]');
    const marked = [...(card?.querySelectorAll("[data-search-hit]") ?? [])].map(
      (node) => node.textContent,
    );
    expect(marked).toEqual(["orchestrator"]);
  });

  it("leaves an unmatched card unmarked", () => {
    // A family kept on the board by a chip hit on one child leaves the other
    // rows' titles alone, and the query box's own text is never marked.
    renderBoard({
      collapsedFamilyIds: new Set<string>(),
      searchMatches: searchSet("thr_child_hit", [parent, childHit, childHitTwo, sibling]),
    });
    expect(marks().map((node) => node.textContent)).toEqual([]);
  });

  it("keeps the mark legible on a dimmed card: a rule under the text, never a fill", () => {
    // The dimmed family member's whole card fades through opacity, so the
    // marked text and its rule dim together instead of the mark glowing over
    // faded text. A filled block would out-shout the title it marks.
    renderBoard({
      collapsedFamilyIds: new Set<string>(),
      dimmedIds: new Set<string>(["thr_parent"]),
      searchMatches: searchSet("orchestrator", [parent, childHit, childHitTwo, sibling]),
    });
    const card = document.querySelector('[data-thread-card="thr_parent"]');
    expect(card?.className).toContain("opacity-50");
    const mark = marks()[0];
    expect(mark).toBeDefined();
    expect(mark.className).toContain("bg-transparent");
    expect(mark.className).toContain("text-inherit");
    expect(mark.className).toContain("underline");
  });
});

describe("the fold toggle tells the truth while a search reveal holds", () => {
  // The reveal opens a stored fold, and the header chevron still reads
  // "Collapse subthreads". Routing the click to the STORED state wrote the
  // opposite of the label (stored folded → write expanded), so the operator
  // saw nothing move and cleared the query into a permanently unfolded
  // family. The click must record what the label names.
  //
  // Requirement 2 (2026-12-10) went further: the click must ALSO act, at
  // once, mid-reveal. The reveal used to win every render, so the operator's
  // click on a chevron reading "Collapse subthreads" left the rows open (the
  // old assertion here said so). The fold is now the reveal's override, so
  // label, click, immediate result, and stored value agree on every path.
  function foldToggle(): HTMLElement {
    const button = document.querySelector("[data-child-threads-toggle]");
    if (!(button instanceof HTMLElement)) throw new Error("missing child-section toggle");
    return button;
  }

  it("collapses at once and records the fold its label named (controlled)", () => {
    const onFamilyCollapsedChange = vi.fn();
    const view = render(
      <Board
        {...boardProps({
          collapsedFamilyIds: COLLAPSED,
          onFamilyCollapsedChange,
          searchMatches: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
        })}
      />,
    );
    expect(row("thr_child_hit")).not.toBeNull();
    expect(foldToggle().getAttribute("aria-label")).toBe("Collapse subthreads");

    fireEvent.click(foldToggle());
    // The click's own result lands inside this reveal, not after it.
    expect(row("thr_child_hit")).toBeNull();
    expect(foldToggle().getAttribute("aria-label")).toBe("Expand subthreads");
    // The write follows the label: this family stays folded.
    expect(onFamilyCollapsedChange).toHaveBeenCalledTimes(1);
    const [parentId, nextCollapsed] = onFamilyCollapsedChange.mock.calls[0];
    expect(parentId).toBe("thr_parent");
    expect(nextCollapsed).toBe(true);

    // Apply the write the way the app does, then clear the query.
    const stored = new Set(COLLAPSED);
    if (nextCollapsed) stored.add("thr_parent");
    else stored.delete("thr_parent");
    view.rerender(<Board {...boardProps({ collapsedFamilyIds: stored })} />);
    expect(row("thr_child_hit")).toBeNull();
    expect(dotStrip()).not.toBeNull();
  });

  it("opens the rows again on a second click during the reveal (controlled)", () => {
    const onFamilyCollapsedChange = vi.fn();
    const view = render(
      <Board
        {...boardProps({
          collapsedFamilyIds: COLLAPSED,
          onFamilyCollapsedChange,
          searchMatches: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
        })}
      />,
    );
    fireEvent.click(foldToggle());
    expect(row("thr_child_hit")).toBeNull();

    view.rerender(
      <Board
        {...boardProps({
          collapsedFamilyIds: new Set<string>(["thr_parent"]),
          onFamilyCollapsedChange,
          searchMatches: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
        })}
      />,
    );
    fireEvent.click(foldToggle());
    expect(row("thr_child_hit")).not.toBeNull();
    expect(foldToggle().getAttribute("aria-label")).toBe("Collapse subthreads");
    expect(onFamilyCollapsedChange.mock.calls[1]).toEqual(["thr_parent", false]);
  });

  it("keeps the family folded after a reveal toggle on the uncontrolled path", () => {
    const view = render(<Board {...boardProps()} />);
    // Fold it by hand, then type a query that reveals the hit.
    fireEvent.click(foldToggle());
    expect(row("thr_child_hit")).toBeNull();
    view.rerender(
      <Board
        {...boardProps({
          searchMatches: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
        })}
      />,
    );
    expect(row("thr_child_hit")).not.toBeNull();
    expect(foldToggle().getAttribute("aria-label")).toBe("Collapse subthreads");

    // The click collapses the reveal immediately, and writes the same fold.
    fireEvent.click(foldToggle());
    expect(row("thr_child_hit")).toBeNull();
    expect(dotStrip()).not.toBeNull();

    // Clearing the query lands on the folded state the click chose.
    view.rerender(<Board {...boardProps()} />);
    expect(row("thr_child_hit")).toBeNull();
    expect(dotStrip()).not.toBeNull();
  });

  it("restores an untouched stored fold when the query clears, with no write", () => {
    // The operator never clicked: the reveal's open was render-only, so the
    // cleared board is the board they left.
    const onFamilyCollapsedChange = vi.fn();
    const view = render(
      <Board
        {...boardProps({
          collapsedFamilyIds: COLLAPSED,
          onFamilyCollapsedChange,
          searchMatches: searchSet("INC-15", [parent, childHit, childHitTwo, sibling]),
        })}
      />,
    );
    expect(row("thr_child_hit")).not.toBeNull();

    view.rerender(
      <Board
        {...boardProps({ collapsedFamilyIds: COLLAPSED, onFamilyCollapsedChange })}
      />,
    );
    expect(row("thr_child_hit")).toBeNull();
    expect(dotStrip()).not.toBeNull();
    expect(onFamilyCollapsedChange).not.toHaveBeenCalled();
  });

  it("a click during a reveal persists on the controlled path after the query clears", () => {
    // Opening a stored-folded family by hand DURING a reveal must survive the
    // clear: the click is the operator's choice, not a render-only reveal.
    const onFamilyCollapsedChange = vi.fn();
    const revealed = searchSet("INC-15", [parent, childHit, childHitTwo, sibling]);
    const view = render(
      <Board
        {...boardProps({
          collapsedFamilyIds: new Set<string>(),
          onFamilyCollapsedChange,
          searchMatches: revealed,
        })}
      />,
    );
    expect(row("thr_child_hit")).not.toBeNull();
    // Collapse, then expand again: the last click is the stored fold.
    fireEvent.click(foldToggle());
    expect(onFamilyCollapsedChange.mock.calls[0]).toEqual(["thr_parent", true]);
    view.rerender(
      <Board
        {...boardProps({
          collapsedFamilyIds: new Set<string>(["thr_parent"]),
          onFamilyCollapsedChange,
          searchMatches: revealed,
        })}
      />,
    );
    fireEvent.click(foldToggle());
    expect(onFamilyCollapsedChange.mock.calls[1]).toEqual(["thr_parent", false]);

    view.rerender(
      <Board
        {...boardProps({
          collapsedFamilyIds: new Set<string>(),
          onFamilyCollapsedChange,
        })}
      />,
    );
    expect(row("thr_child_hit")).not.toBeNull();
    expect(dotStrip()).toBeNull();
  });
});
