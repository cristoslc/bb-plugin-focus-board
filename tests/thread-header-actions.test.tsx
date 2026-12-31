// @vitest-environment jsdom
// The native-pane move's header actions, now the host's declarative split
// button (`app.slots.experimental_threadAction` with placement "header",
// replacing the retired `experimental_threadHeaderAction` component slot):
//
// - the registration: three header actions in one group and order — Done is
//   the main button, Snooze and New child thread are its menu rows — plus the
//   app-wide overlay that mounts their dialogs;
// - the labels: Done flips between Mark Done and Mark Not Done from the
//   thread's plugin metadata; Snooze flips between Snooze… and Edit snooze…;
// - the writes: Mark Done writes `done_set`, lifts a snooze first, moves
//   nothing else; Snooze writes `snooze_set`/`snooze_clear` through the
//   SnoozeDialog the overlay mounts; New child opens the board's modal preset
//   to this thread;
// - the realtime channels (`done-changed`, `snooze-changed`) refresh the
//   labels, so a flip on the board reaches bb's own thread page and back.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("@get-bb/plugin-sdk/app", async () => await import("./helpers/app-fake-sdk"));

import "../app";
import {
  fakePanelPushes,
  fakeRpcCalls,
  fakeThreadNavigations,
  fireRealtime,
  registeredAppOverlays,
  registeredThreadActions,
  resetFakePanelPushes,
  resetFakeRpcCalls,
  resetFakeThreadNavigations,
  seedFakeThreadMetadata,
  seedFakeThreads,
} from "./helpers/app-fake-sdk";
import {
  resetThreadHeaderActionsForTests,
  type HeaderActionData,
} from "../components/thread-header-actions";

const NOW = Date.now();
const headerActions = registeredThreadActions.filter(
  (registration) => registration.placement === "header",
);
const overlay = registeredAppOverlays.find(
  (registration) => registration.id === "thread-action-dialogs",
);

function targetFor(threadId: string, projectId: string) {
  return {
    id: threadId,
    projectId,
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
}

/** The host's own evaluation: call each header registration's `useData` hook
 *  for the on-screen thread header, then ask its pure `item` for the action the
 *  split button draws. The buttons stand in for the host's chrome; the actions
 *  and their overlay are the real plugin code. */
function HeaderActionHarness({ threadId = "thr_x", projectId = "proj_a" }: {
  threadId?: string;
  projectId?: string;
}) {
  const target = targetFor(threadId, projectId);
  const context = {
    sdk: {},
    navigate: { toThread: () => {}, toCompose: () => {}, toProject: () => {}, toPluginPanel: () => false },
    panel: {},
    composer: null,
    threadRequests: { requestArchive: async () => {}, requestDelete: async () => {} },
  };
  const evaluated = headerActions.map((registration) => {
    const data = registration.useData?.({
      threadIds: [threadId],
      experimental_threads: [target],
    }) as HeaderActionData | undefined;
    const action = registration.item?.({ ...context, thread: target, data }) ?? null;
    return { registration, data, action };
  });
  const title = evaluated[0]?.data?.states[threadId]?.title ?? "";
  const Overlay = overlay?.component;
  return (
    <>
      <span data-testid="header-title">{title}</span>
      <div role="group" aria-label="Focus Board thread actions">
        {evaluated.map(({ registration, action }) =>
          action === null ? null : (
            <button
              key={registration.id}
              type="button"
              data-header-action={registration.id}
              data-action-icon={action.icon}
              onClick={() => {
                void action.run({ requestRename: () => {} });
              }}
            >
              {action.label}
            </button>
          ),
        )}
      </div>
      {Overlay === undefined ? null : <Overlay />}
    </>
  );
}

function mountHeader(threadId = "thr_x"): void {
  render(<HeaderActionHarness threadId={threadId} />);
}

/** The picker's quick-pick buttons carry data-snooze-preset={kind}. */
function presetButton(dialog: HTMLElement, kind: string): HTMLElement {
  const button = dialog.querySelector(`[data-snooze-preset="${kind}"]`);
  if (button === null) throw new Error(`missing snooze preset ${kind}`);
  return button as HTMLElement;
}

/** The edit-mode footer's remove button (data-snooze-remove). */
function removeButton(dialog: HTMLElement): HTMLElement {
  const button = dialog.querySelector("[data-snooze-remove]");
  if (button === null) throw new Error("missing snooze remove button");
  return button as HTMLElement;
}

afterEach(() => {
  cleanup();
  resetFakeRpcCalls();
  resetFakeThreadNavigations();
  resetFakePanelPushes();
  resetThreadHeaderActionsForTests();
});

beforeEach(() => {
  window.localStorage.setItem("focus-board:wallpaperRotateOffer", "declined");
  resetThreadHeaderActionsForTests();
  seedFakeThreads([
    {
      id: "thr_x",
      projectId: "proj_a",
      providerId: "pi",
      status: "idle",
      isUnread: false,
      isPinned: false,
      isArchived: false,
      isHidden: false,
      parentThreadId: null,
      hasPendingInteraction: false,
      updatedAt: NOW - 60_000,
      displayTitle: "The header thread",
      lastReadAt: NOW,
      createdAt: 0,
    },
  ]);
  seedFakeThreadMetadata("thr_x", {});
});

describe("the thread-header action registrations", () => {
  it("registers three header actions on one split button and one dialog overlay", () => {
    expect(headerActions.map((registration) => registration.id)).toEqual([
      "thread-done",
      "thread-snooze",
      "thread-new-child",
    ]);
    expect(headerActions.map((registration) => registration.group)).toEqual([
      "focus-board",
      "focus-board",
      "focus-board",
    ]);
    expect(headerActions.map((registration) => registration.order)).toEqual([0, 1, 2]);
    expect(headerActions.every((registration) => registration.placement === "header")).toBe(true);
    expect(headerActions.map((registration) => registration.icon)).toEqual([
      "Check",
      "Clock",
      "Fork",
    ]);
    expect(overlay?.component).toBeTypeOf("function");
  });

  it("the main button's label flips from the thread's metadata", async () => {
    seedFakeThreadMetadata("thr_x", { done: { doneAt: new Date(NOW).toISOString() } });
    mountHeader();
    await waitFor(() => {
      const done = document.querySelector('[data-header-action="thread-done"]');
      expect(done?.textContent).toBe("Mark Not Done");
      expect(done?.getAttribute("data-action-icon")).toBe("CircleCheck");
    });
  });

  it("labels an unsnoozed thread Snooze… and a snoozed one Edit snooze…", async () => {
    seedFakeThreadMetadata("thr_x", {
      snooze: { wakeAt: new Date(NOW + 3_600_000).toISOString(), setAt: new Date(NOW).toISOString() },
    });
    mountHeader();
    await waitFor(() => {
      expect(document.querySelector('[data-header-action="thread-snooze"]')?.textContent).toBe(
        "Edit snooze…",
      );
    });
  });
});

describe("the actions on bb's native thread page", () => {
  it("shows the board-owned actions in split-button order", async () => {
    mountHeader();
    await waitFor(() => expect(screen.getByTestId("header-title").textContent).toBe("The header thread"));
    const group = screen.getByRole("group", { name: "Focus Board thread actions" });
    expect(
      within(group)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Mark Done", "Snooze…", "New child thread…"]);
  });

  it("marks done through the board's own RPC", async () => {
    mountHeader();
    fireEvent.click(screen.getByRole("button", { name: "Mark Done" }));
    await waitFor(() => {
      const call = fakeRpcCalls().find((entry) => entry.method === "done_set");
      expect(call).toMatchObject({ args: { threadId: "thr_x", done: true } });
    });
    await waitFor(() => {
      expect(document.querySelector('[data-header-action="thread-done"]')?.textContent).toBe(
        "Mark Not Done",
      );
    });
  });

  // bb's own thread page has no close lever a plugin may reach: the SDK's
  // `threads.paneAction` accepts only spotlight/maximize/restore/toggle, and
  // `useSidebarSplitLayout()` is a read. So the pane's new close-after-Mark-
  // Done stops at the board's own pane, and this surface keeps writing the
  // mark and nothing else. Pinned so a future host lever arrives as a
  // deliberate addition rather than a stray side effect.
  it("closes nothing on bb's own thread page: the mark is the whole gesture", async () => {
    mountHeader();
    fireEvent.click(screen.getByRole("button", { name: "Mark Done" }));
    await waitFor(() => {
      expect(fakeRpcCalls().some((entry) => entry.method === "done_set")).toBe(true);
    });
    // No route change, no panel push: nothing in the plugin moved the operator
    // off the page they were reading.
    expect(fakeThreadNavigations()).toEqual([]);
    expect(fakePanelPushes()).toEqual([]);
  });

  it("lifts a snooze on a done toggle, the pane header's own rule", async () => {
    seedFakeThreadMetadata("thr_x", {
      snooze: { wakeAt: new Date(NOW + 3_600_000).toISOString(), setAt: new Date(NOW).toISOString() },
    });
    mountHeader();
    await waitFor(() => {
      expect(document.querySelector('[data-header-action="thread-snooze"]')?.textContent).toBe(
        "Edit snooze…",
      );
    });
    fireEvent.click(screen.getByRole("button", { name: "Mark Done" }));
    await waitFor(() => {
      const methods = fakeRpcCalls().map((entry) => entry.method);
      expect(methods.indexOf("snooze_clear")).toBeGreaterThanOrEqual(0);
      expect(methods.indexOf("done_set")).toBeGreaterThan(methods.indexOf("snooze_clear"));
    });
  });

  it("snoozes through the overlay's picker: a preset confirm writes snooze_set with a future wake", async () => {
    mountHeader();
    await waitFor(() => expect(screen.getByTestId("header-title").textContent).toBe("The header thread"));
    fireEvent.click(screen.getByRole("button", { name: "Snooze…" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Snooze thread");
    fireEvent.click(presetButton(dialog, "1h"));
    await waitFor(() => {
      const call = fakeRpcCalls().find((entry) => entry.method === "snooze_set");
      const wakeAt = (call?.args as { wakeAt?: string } | undefined)?.wakeAt;
      expect(wakeAt).toBeDefined();
      expect(Date.parse(wakeAt!)).toBeGreaterThan(Date.now());
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("edits an existing snooze: remove clears it", async () => {
    seedFakeThreadMetadata("thr_x", {
      snooze: { wakeAt: new Date(NOW + 3_600_000).toISOString(), setAt: new Date(NOW).toISOString() },
    });
    mountHeader();
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Edit snooze…" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Edit snooze…" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Edit snooze");
    fireEvent.click(removeButton(dialog));
    await waitFor(() => {
      expect(fakeRpcCalls().some((entry) => entry.method === "snooze_clear")).toBe(true);
    });
  });

  it("opens the board's new-child modal preset to this thread", async () => {
    mountHeader();
    await waitFor(() => expect(screen.getByTestId("header-title").textContent).toBe("The header thread"));
    fireEvent.click(screen.getByRole("button", { name: "New child thread…" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("New child thread");
    // The parent preset names the thread whose header action opened it.
    expect(within(dialog).getByText("The header thread")).toBeTruthy();
  });

  it("refreshes its labels from the realtime channels: a board-side done flip reaches the page", async () => {
    mountHeader();
    await waitFor(() =>
      expect(document.querySelector('[data-header-action="thread-done"]')?.textContent).toBe(
        "Mark Done",
      ),
    );
    act(() => {
      seedFakeThreadMetadata("thr_x", {
        done: { doneAt: new Date(NOW).toISOString() },
      });
      fireRealtime("done-changed", { threadId: "thr_x" });
    });
    await waitFor(() => {
      expect(document.querySelector('[data-header-action="thread-done"]')?.textContent).toBe(
        "Mark Not Done",
      );
    });
  });
});
