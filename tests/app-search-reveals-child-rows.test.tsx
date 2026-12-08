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
  ];
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  window.localStorage.clear();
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

async function mountApp(): Promise<void> {
  const Component = registeredNavPanel.component;
  if (Component === undefined) throw new Error("app-fake-sdk: no nav panel registered");
  render(<Component subPath="" />);
  await waitFor(() => {
    if (card("thr_parent") === null) throw new Error("board not mounted yet");
    if (dotStrip() === null) throw new Error("stored fold not applied yet");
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
