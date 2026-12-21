// @vitest-environment jsdom
// The bulk sweep is the animation unit, not the commit. A sweep run whose
// total candidate count exceeds TRANSPORT_BATCH_CAP suppresses the per-card
// lane transport (ghost, wipe, grow/collapse reflow) for the whole run;
// a small sweep, a single card move, and the commits after a bulk run keep
// today's dissolve. Pinned at the Board seam, plus the pure threshold helper.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import { Board } from "../components/board";
import { buildColumns } from "../components/grouping";
import {
  LOAD_TRANSPORT_MOUNT_GUARD_MS,
  TRANSPORT_BATCH_CAP,
  sweepSuppressesTransport,
} from "../components/card-transport";
import type { SweepRunView } from "../lib/sweep";
import { thread } from "./thread-fixture";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const NOW = 30 * 24 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const context = { projects: [], providers: [] };
type BoardProps = Parameters<typeof Board>[0];

function idleThread(id: string): PluginSidebarThread {
  return thread({
    id,
    isUnread: false,
    updatedAt: NOW - 9 * DAY,
    createdAt: NOW - 20 * DAY,
  });
}

function boardFor(
  threads: PluginSidebarThread[],
  doneIds: Set<string>,
  overrides: Partial<BoardProps> = {},
): BoardProps {
  return {
    groupBy: "status" as const,
    columns: buildColumns(threads, "status", context, new Map(), doneIds, NOW, {}),
    activeThreadId: null,
    doneIds,
    nestedChildrenByParent: new Map(),
    doneChildrenByParent: new Map(),
    childCountByParent: new Map(),
    dimmedIds: new Set<string>(),
    projectNameFor: () => "",
    repoBaseFor: () => null,
    onOpenThread: vi.fn(),
    onClosePane: vi.fn(),
    onNewTask: vi.fn(),
    menuActionsFor: () => [],
    ...overrides,
  } as unknown as BoardProps;
}

function transportNodes(): Element[] {
  return [...document.querySelectorAll("[data-transport-ghost], [data-transport-arrival]")];
}

function clippedSlots(): Element[] {
  return [...document.querySelectorAll('[style*="max-height"]')];
}

async function pastLoadEcho(): Promise<void> {
  await act(async () => {
    vi.advanceTimersByTime(LOAD_TRANSPORT_MOUNT_GUARD_MS + 50);
  });
}

describe("sweepSuppressesTransport threshold", () => {
  it("caps at TRANSPORT_BATCH_CAP: 12 in flight suppresses, a 12-card run keeps its dissolve", () => {
    expect(TRANSPORT_BATCH_CAP).toBeGreaterThan(1);
    expect(sweepSuppressesTransport(null)).toBe(false);
    expect(sweepSuppressesTransport({ total: 1 })).toBe(false);
    expect(sweepSuppressesTransport({ total: TRANSPORT_BATCH_CAP })).toBe(false);
    expect(sweepSuppressesTransport({ total: TRANSPORT_BATCH_CAP + 1 })).toBe(true);
    expect(sweepSuppressesTransport({ total: 50 })).toBe(true);
  });
});

describe("a bulk sweep suppresses per-card transports across every batch", () => {
  const run = (total: number): SweepRunView => ({
    columnId: "idle-awhile",
    total,
    done: 0,
    activeId: null,
  });

  it("plays zero transports across every batch of the run (20 cards, four commits)", async () => {
    vi.useFakeTimers();
    const threads = Array.from({ length: 20 }, (_, index) => idleThread(`thr_bulk_${index}`));
    const done = new Set<string>();
    const { rerender } = render(
      <Board
        {...boardFor(threads, done, {
          sweepRun: run(20),
          transportVariant: "dissolve",
        })}
      />,
    );
    await pastLoadEcho();

    // Four settled batches of 6/6/6/2: each one relocates cards from the
    // idle lane to Done. The old board planned six moves per commit; the
    // bulk run plans none, so no ghost, no arrival, and no clipped slot.
    const batches = [
      [0, 1, 2, 3, 4, 5],
      [6, 7, 8, 9, 10, 11],
      [12, 13, 14, 15, 16, 17],
      [18, 19],
    ];
    for (const batch of batches) {
      for (const index of batch) done.add(`thr_bulk_${index}`);
      rerender(
        <Board
          {...boardFor(threads, done, {
            sweepRun: run(20),
            transportVariant: "dissolve",
          })}
        />,
      );
      expect(transportNodes()).toEqual([]);
      expect(clippedSlots()).toEqual([]);
      // The moved cards are really in Done (the suppression withheld the
      // animation, not the move).
      for (const index of batch) {
        expect(
          document.querySelector(`[data-column-id="done"] [data-thread-card="thr_bulk_${index}"]`),
        ).not.toBeNull();
      }
    }
  });

  it("the dispatch commit after a tiny hand-armed run stays suppressed (no lone dissolve)", async () => {
    vi.useFakeTimers();
    // 21 cards: a 20-card bulk run sweeps 20, leaving one idle card for the
    // single-move check that follows.
    const threads = Array.from({ length: 21 }, (_, index) => idleThread(`thr_bulk_${index}`));
    const done = new Set<string>();
    const { rerender } = render(
      <Board
        {...boardFor(threads, done, { sweepRun: run(20), transportVariant: "dissolve" })}
      />,
    );
    await pastLoadEcho();

    // 18 cards land while the run is live.
    for (let index = 0; index < 18; index += 1) done.add(`thr_bulk_${index}`);
    rerender(
      <Board
        {...boardFor(threads, done, { sweepRun: run(20), transportVariant: "dissolve" })}
      />,
    );
    expect(transportNodes()).toEqual([]);

    // The final two cards land in the SAME React commit that clears
    // sweepRun (the app's setDoneIds + setSweepRun(null) batch together).
    done.add("thr_bulk_18");
    done.add("thr_bulk_19");
    rerender(
      <Board {...boardFor(threads, done, { sweepRun: null, transportVariant: "dissolve" })} />,
    );
    expect(transportNodes()).toEqual([]);
    expect(clippedSlots()).toEqual([]);

    // The run is over and a later single move dissolves again.
    done.add("thr_bulk_20");
    rerender(
      <Board {...boardFor(threads, done, { sweepRun: null, transportVariant: "dissolve" })} />,
    );
    expect(document.querySelector("[data-transport-out]")).not.toBeNull();
    expect(document.querySelector("[data-transport-arrival]")).not.toBeNull();
  });

  it("a run that crosses the threshold mid-flight suppresses the rest and leaves no lone dissolve", async () => {
    vi.useFakeTimers();
    const threads = Array.from({ length: 16 }, (_, index) => idleThread(`thr_cross_${index}`));
    const done = new Set<string>();
    // Under the cap at first: a small hand-armed run of 5.
    const { rerender } = render(
      <Board
        {...boardFor(threads, done, { sweepRun: run(5), transportVariant: "dissolve" })}
      />,
    );
    await pastLoadEcho();
    done.add("thr_cross_0");
    rerender(
      <Board
        {...boardFor(threads, done, { sweepRun: run(5), transportVariant: "dissolve" })}
      />,
    );
    expect(transportNodes().length).toBeGreaterThan(0);

    // More cards arrive with the same run (its frozen total grows past the
    // cap): the latch flips, the in-flight play is cleared, and every later
    // batch is silent — including the final render that clears sweepRun.
    done.add("thr_cross_1");
    rerender(
      <Board
        {...boardFor(threads, done, { sweepRun: run(13), transportVariant: "dissolve" })}
      />,
    );
    expect(transportNodes()).toEqual([]);
    for (let index = 2; index < 12; index += 1) done.add(`thr_cross_${index}`);
    rerender(
      <Board
        {...boardFor(threads, done, { sweepRun: run(13), transportVariant: "dissolve" })}
      />,
    );
    expect(transportNodes()).toEqual([]);
    done.add("thr_cross_12");
    rerender(
      <Board {...boardFor(threads, done, { sweepRun: null, transportVariant: "dissolve" })} />,
    );
    expect(transportNodes()).toEqual([]);
    expect(clippedSlots()).toEqual([]);
  });

  it("a live bulk run cancels a transport that was already playing when it starts", async () => {
    vi.useFakeTimers();
    const threads = Array.from({ length: 14 }, (_, index) => idleThread(`thr_bulk_${index}`));
    const done = new Set<string>();
    const { rerender } = render(
      <Board
        {...boardFor(threads, done, { sweepRun: null, transportVariant: "dissolve" })}
      />,
    );
    await pastLoadEcho();
    done.add("thr_bulk_0");
    rerender(
      <Board
        {...boardFor(threads, done, { sweepRun: null, transportVariant: "dissolve" })}
      />,
    );
    expect(transportNodes().length).toBeGreaterThan(0);

    // A bulk run starts while that play is still mid-flight: the play is
    // cleared, not left to finish as a stray dissolve inside the run.
    done.add("thr_bulk_1");
    rerender(
      <Board
        {...boardFor(threads, done, {
          sweepRun: run(13),
          transportVariant: "dissolve",
        })}
      />,
    );
    expect(transportNodes()).toEqual([]);
    expect(document.querySelectorAll("[data-transport-out]").length).toBe(0);
  });
});

describe("small sweeps and single moves keep today's dissolve", () => {
  const smallRun = (total: number): SweepRunView => ({
    columnId: "idle-awhile",
    total,
    done: 0,
    activeId: null,
  });

  it("a run at the cap (12) still plays the ghost, arrival wipe, and slot grow", async () => {
    vi.useFakeTimers();
    const threads = Array.from({ length: 12 }, (_, index) => idleThread(`thr_small_${index}`));
    const done = new Set<string>();
    const { rerender } = render(
      <Board
        {...boardFor(threads, done, { sweepRun: smallRun(12), transportVariant: "dissolve" })}
      />,
    );
    await pastLoadEcho();
    for (let index = 0; index < 6; index += 1) done.add(`thr_small_${index}`);
    rerender(
      <Board
        {...boardFor(threads, done, { sweepRun: smallRun(12), transportVariant: "dissolve" })}
      />,
    );
    expect(document.querySelector("[data-transport-out]")).not.toBeNull();
    expect(document.querySelector("[data-transport-arrival]")).not.toBeNull();
    // The arrival slot is clipped and the ghost is present: the reflow slide
    // stays for a small sweep exactly as it does today.
    expect(clippedSlots().length).toBeGreaterThan(0);
  });

  it("a single isolated move with no run keeps its dissolve", async () => {
    vi.useFakeTimers();
    const threads = [idleThread("thr_one"), idleThread("thr_two"), idleThread("thr_three")];
    const done = new Set<string>();
    const { rerender } = render(
      <Board
        {...boardFor(threads, done, { sweepRun: null, transportVariant: "dissolve" })}
      />,
    );
    await pastLoadEcho();
    done.add("thr_one");
    rerender(
      <Board
        {...boardFor(threads, done, { sweepRun: null, transportVariant: "dissolve" })}
      />,
    );
    expect(document.querySelector("[data-transport-out]")).not.toBeNull();
    expect(document.querySelector("[data-transport-arrival]")).not.toBeNull();
  });
});
