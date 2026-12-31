// @vitest-environment jsdom
// The operator's report (2026-12-08), pinned through the REAL app: a search
// typed into the toolbar box must surface a matching CHILD row inside its
// parent's card, not just pull the parent onto the board. The family keep pass
// already kept the family; the card rendered its rows folded, so the matching
// child sat behind the fold until the operator expanded it by hand. The app
// half wires the query's match set into the board; the board-level cases live
// in tests/board-search-reveals-child-rows.test.tsx.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@get-bb/plugin-sdk/app", async () => await import("./helpers/app-fake-sdk"));

import "../app";
import { registeredNavPanel, seedFakeThreads } from "./helpers/app-fake-sdk";

const HOUR = 3_600_000;

/** jsdom has no ResizeObserver; the board's fit effects need one to exist. */
class StubResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function fixtureThreads() {
  const now = Date.now();
  return [
    {
      id: "thr_parent",
      projectId: "proj_a",
      providerId: "pi",
      status: "idle",
      isUnread: false,
      isPinned: false,
      isArchived: false,
      isHidden: false,
      parentThreadId: null,
      hasPendingInteraction: false,
      updatedAt: now - HOUR,
      displayTitle: "Parent orchestrator",
      lastReadAt: now - 2 * HOUR,
      createdAt: 0,
    },
    {
      id: "thr_child_hit",
      projectId: "proj_a",
      providerId: "pi",
      status: "idle",
      isUnread: false,
      isPinned: false,
      isArchived: false,
      isHidden: false,
      parentThreadId: "thr_parent",
      hasPendingInteraction: false,
      updatedAt: now - 2 * HOUR,
      displayTitle: "Fix INC-15 crash",
      lastReadAt: now - 2 * HOUR,
      createdAt: 0,
    },
    {
      id: "thr_child_sibling",
      projectId: "proj_a",
      providerId: "pi",
      status: "idle",
      isUnread: false,
      isPinned: false,
      isArchived: false,
      isHidden: false,
      parentThreadId: "thr_parent",
      hasPendingInteraction: false,
      updatedAt: now - 3 * HOUR,
      displayTitle: "Unrelated share",
      lastReadAt: now - 3 * HOUR,
      createdAt: 0,
    },
    {
      // A root card whose title is the fuzzy case: the query's words are there,
      // the exact phrase is not.
      id: "thr_focus_board",
      projectId: "proj_a",
      providerId: "pi",
      status: "idle",
      isUnread: false,
      isPinned: false,
      isArchived: false,
      isHidden: false,
      parentThreadId: null,
      hasPendingInteraction: false,
      updatedAt: now - 4 * HOUR,
      displayTitle: "Focus x Board",
      lastReadAt: now - 4 * HOUR,
      createdAt: 0,
    },
  ];
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  window.localStorage.clear();
  // The rotating-wallpaper first-launch offer is already answered so this suite tests its own surfaces.
  window.localStorage.setItem("focus-board:wallpaperRotateOffer", "declined");
  seedFakeThreads(fixtureThreads());
  // The family is stored folded: the exact state the report describes.
  window.localStorage.setItem("focus-board:collapsedFamilies", JSON.stringify(["thr_parent"]));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const card = (id: string): Element | null => document.querySelector(`[data-thread-card="${id}"]`);

function dotStrip(): Element | null {
  return document.querySelector("[data-child-thread-dots]");
}

async function mountApp({ folded = true }: { folded?: boolean } = {}): Promise<void> {
  const Component = registeredNavPanel.component;
  if (Component === undefined) throw new Error("app-fake-sdk: no nav panel registered");
  render(<Component subPath="" />);
  await waitFor(() => {
    if (card("thr_parent") === null) throw new Error("board not mounted yet");
    if (folded && dotStrip() === null) throw new Error("stored fold not applied yet");
  });
}

describe("search surfaces a matching child through the stored fold", () => {
  it("renders the matching child row with the query typed and folds it back when cleared", async () => {
    await mountApp();
    // The stored fold holds: no row, dots instead.
    expect(card("thr_child_hit")).toBeNull();

    fireEvent.change(screen.getByLabelText("Search threads"), { target: { value: "INC-15" } });
    await waitFor(() => expect(card("thr_child_hit")).not.toBeNull());
    // The parent stayed on the board and now carries the matching child row.
    expect(card("thr_parent")).not.toBeNull();
    expect(dotStrip()).toBeNull();

    fireEvent.change(screen.getByLabelText("Search threads"), { target: { value: "" } });
    await waitFor(() => expect(card("thr_child_hit")).toBeNull());
    expect(dotStrip()).not.toBeNull();
  });

  it("keeps the family folded when the fold toggle is clicked during a reveal", async () => {
    await mountApp();
    fireEvent.change(screen.getByLabelText("Search threads"), { target: { value: "INC-15" } });
    await waitFor(() => expect(card("thr_child_hit")).not.toBeNull());

    // The chevron reads "Collapse subthreads": clicking it must record a fold.
    const toggle = document.querySelector("[data-child-threads-toggle]");
    if (!(toggle instanceof HTMLElement)) throw new Error("missing child-section toggle");
    expect(toggle.getAttribute("aria-label")).toBe("Collapse subthreads");
    fireEvent.click(toggle);

    fireEvent.change(screen.getByLabelText("Search threads"), { target: { value: "" } });
    await waitFor(() => expect(dotStrip()).not.toBeNull());
    expect(card("thr_child_hit")).toBeNull();
  });
});

describe("search scopes a nested row to its title through the real app", () => {
  // Every fixture thread is in project Alpha, so a project-name query is the
  // exact shape of the bug: it belongs to the parent card, not to each row.
  async function type(value: string): Promise<void> {
    fireEvent.change(screen.getByLabelText("Search threads"), { target: { value } });
    // Let the one-pass match map and the keep pass land.
    await waitFor(() => {
      if (card("thr_parent") === null) throw new Error("parent card missing");
    });
  }

  it("a project name matches the parent card, not the nested rows under it", async () => {
    await mountApp();
    await type("alpha");
    // The parent keeps the full haystack, so it matches and stays on the board.
    expect(card("thr_parent")).not.toBeNull();
    // Its children matched nothing of their own, so the family renders as a
    // leaf while the query is on: no rows, and no strip of unrelated dots.
    expect(dotStrip()).toBeNull();
    expect(card("thr_child_hit")).toBeNull();
    expect(card("thr_child_sibling")).toBeNull();

    // A word from one child's own title still reveals that child.
    await type("INC-15");
    await waitFor(() => expect(card("thr_child_hit")).not.toBeNull());
    expect(card("thr_child_sibling")).toBeNull();
  });

  it("a parent thread id matches the parent card, not the nested rows under it", async () => {
    await mountApp();
    await type("thr_parent");
    expect(card("thr_parent")).not.toBeNull();
    expect(dotStrip()).toBeNull();
    expect(card("thr_child_hit")).toBeNull();
  });

  it("keeps the whole haystack on a flat board, where nothing renders as a row", async () => {
    // Nesting off: every thread is its own card, so every card carries its own
    // ids and project and keeps the full haystack (requirement 1 does not
    // apply). The child's card matches on its parent's id here.
    window.localStorage.setItem("focus-board:nestChildren", "off");
    await mountApp({ folded: false });
    await type("thr_parent");
    expect(card("thr_parent")).not.toBeNull();
    expect(card("thr_child_hit")).not.toBeNull();
    expect(dotStrip()).toBeNull();
  });
});

describe("the matched run is marked through the real app", () => {
  // The mark has to come from the search's own matcher: a highlighter that
  // recomputes the match drifts from the predicate. This drives the real
  // toolbar, so the ranges are the ones the app's map produced.
  it("marks the matched run in the child row's title and clears it with the query", async () => {
    const Component = registeredNavPanel.component;
    if (Component === undefined) throw new Error("app-fake-sdk: no nav panel registered");
    render(<Component subPath="" />);
    await waitFor(() => expect(card("thr_parent")).not.toBeNull());

    fireEvent.change(screen.getByLabelText("Search threads"), { target: { value: "INC-15" } });
    await waitFor(() => {
      const mark = card("thr_child_hit")?.querySelector("[data-search-hit]");
      if (mark === null || mark === undefined) throw new Error("no mark yet");
      expect(mark.textContent).toBe("INC-15");
    });
    // The title still reads whole around the mark.
    expect(card("thr_child_hit")?.textContent).toContain("Fix INC-15 crash");

    fireEvent.change(screen.getByLabelText("Search threads"), { target: { value: "" } });
    await waitFor(() => expect(document.querySelector("[data-search-hit]")).toBeNull());
  });

  it("marks both words of a fuzzy phrase hit the literal search would have missed", async () => {
    const Component = registeredNavPanel.component;
    if (Component === undefined) throw new Error("app-fake-sdk: no nav panel registered");
    render(<Component subPath="" />);
    await waitFor(() => expect(card("thr_focus_board")).not.toBeNull());

    fireEvent.change(screen.getByLabelText("Search threads"), {
      target: { value: "Focus Board" },
    });
    await waitFor(() => {
      const marks = card("thr_focus_board")?.querySelectorAll("[data-search-hit]");
      if (marks === undefined || marks.length === 0) throw new Error("no mark yet");
      expect([...marks].map((node) => node.textContent)).toEqual(["Focus", "Board"]);
    });
    // The card survived the search, which the old literal predicate could not do.
    expect(card("thr_focus_board")).not.toBeNull();
  });
});
