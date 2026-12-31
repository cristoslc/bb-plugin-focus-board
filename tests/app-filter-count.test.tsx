// @vitest-environment jsdom
// The operator's 2026-12-21 report: two State filter sets that should
// partition the live population both read 260+ threads. The family-aware
// filter keeps a whole family when any member matches, dimming the misses;
// the toolbar's "N threads" used to count the dimmed family context too.
// This drives the real app over two mixed-age families and pins the count to
// the threads that actually matched each filter.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

vi.mock("@get-bb/plugin-sdk/app", async () => await import("./helpers/app-fake-sdk"));

import "../app";
import { registeredNavPanel, seedFakeThreads } from "./helpers/app-fake-sdk";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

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
    // Family A: an old parent with a fresh child.
    {
      id: "thr_a_parent",
      projectId: "proj_a",
      providerId: "pi",
      status: "idle",
      isUnread: false,
      isPinned: false,
      isArchived: false,
      isHidden: false,
      parentThreadId: null,
      hasPendingInteraction: false,
      updatedAt: now - 2 * DAY,
      displayTitle: "A parent",
      lastReadAt: now - 2 * DAY,
      createdAt: 0,
    },
    {
      id: "thr_a_child",
      projectId: "proj_a",
      providerId: "pi",
      status: "idle",
      isUnread: false,
      isPinned: false,
      isArchived: false,
      isHidden: false,
      parentThreadId: "thr_a_parent",
      hasPendingInteraction: false,
      updatedAt: now - 2 * HOUR,
      displayTitle: "A child",
      lastReadAt: now - 2 * HOUR,
      createdAt: 0,
    },
    // Family B: a fresh parent with an old child.
    {
      id: "thr_b_parent",
      projectId: "proj_a",
      providerId: "pi",
      status: "idle",
      isUnread: false,
      isPinned: false,
      isArchived: false,
      isHidden: false,
      parentThreadId: null,
      hasPendingInteraction: false,
      updatedAt: now - 3 * HOUR,
      displayTitle: "B parent",
      lastReadAt: now - 3 * HOUR,
      createdAt: 0,
    },
    {
      id: "thr_b_child",
      projectId: "proj_a",
      providerId: "pi",
      status: "idle",
      isUnread: false,
      isPinned: false,
      isArchived: false,
      isHidden: false,
      parentThreadId: "thr_b_parent",
      hasPendingInteraction: false,
      updatedAt: now - 8 * DAY,
      displayTitle: "B child",
      lastReadAt: now - 8 * DAY,
      createdAt: 0,
    },
  ];
}

function mountWithStateFilter(states: readonly string[]): void {
  window.localStorage.setItem("focus-board:filter:states", JSON.stringify(states));
  const Component = registeredNavPanel.component;
  if (Component === undefined) throw new Error("app-fake-sdk: no nav panel registered");
  render(<Component subPath="" />);
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  window.localStorage.clear();
  // The rotating-wallpaper first-launch offer is already answered so this suite tests its own surfaces.
  window.localStorage.setItem("focus-board:wallpaperRotateOffer", "declined");
  seedFakeThreads(fixtureThreads());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the toolbar thread count under a family-kept State filter", () => {
  it("counts only the matching threads for Earlier + A while ago, not the dimmed family context", async () => {
    // Matching: thr_a_parent (2 days, earlier) and thr_b_child (8 days,
    // awhile) = 2. The family keep also retains dimmed thr_a_child and
    // thr_b_parent = 4 kept threads.
    mountWithStateFilter(["idle-earlier", "idle-awhile"]);
    await waitFor(() => {
      expect(document.body.textContent).toContain("2 threads");
    });
    expect(document.body.textContent).not.toContain("4 threads");
  });

  it("counts only the matching threads for Unread + Working + Recent + Today", async () => {
    // Matching: thr_a_child (2 hours, today) and thr_b_parent (3 hours,
    // today) = 2. The same two dimmed family members ride along = 4 kept.
    mountWithStateFilter(["unread", "working", "idle-recent", "idle-today"]);
    await waitFor(() => {
      expect(document.body.textContent).toContain("2 threads");
    });
    expect(document.body.textContent).not.toContain("4 threads");
  });
});
