// @vitest-environment jsdom
// The pane-parity audit's Gap 5: plugin panels' chats run with
// `includePluginMessageActions: false`, so the host excludes every plugin's
// message actions there; the SDK lets the consumer pass its OWN per-instance
// actions through `experimental_messageActions` (the item-form registration),
// which the pane passes two of: copy the message's text, and open the thread
// in the main view (the pane's maximize, where the pane's boundary surfaces
// live).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ExperimentalMessageAction,
  ExperimentalThreadChatMessageAction,
  ThreadChatMessageReference,
} from "@get-bb/plugin-sdk/app";
import { createElement, type ReactNode } from "react";
import { cleanup, render } from "@testing-library/react";
import { ThreadPane } from "../components/thread-pane";
import { CompactViewportOverrideProvider } from "../components/ui/hooks/use-compact-viewport";

const mockMessageActions: Array<readonly ExperimentalThreadChatMessageAction[] | undefined> = [];

vi.mock("@get-bb/plugin-sdk/app", () => ({
  ThreadChat: (props: {
    experimental_messageActions?: readonly ExperimentalThreadChatMessageAction[];
  }): ReactNode => {
    mockMessageActions.push(props.experimental_messageActions);
    return null;
  },
  useSdk: () => ({ threads: { get: async () => ({}) } }),
  useRpc: () => ({ call: async () => ({ existence: {} }) }),
  useBbNavigate: () => ({ toThread: () => {} }),
  useSettings: () => ({ values: undefined, isLoading: false }),
}));

const noop = () => {};
const onMaximize = vi.fn();
const writeText = vi.fn(async () => {});

function messageReference(overrides: Partial<ThreadChatMessageReference> = {}): ThreadChatMessageReference {
  return {
    id: "m1",
    threadId: "thr_test",
    role: "assistant",
    text: "line one\nline two",
    sourceSeqEnd: 5,
    experimental_messageSeq: 5,
    experimental_settled: true,
    experimental_attachments: [],
    experimental_imageUrls: [],
    ...overrides,
  };
}

/** The host's item-form evaluation for one message: derive the action from
 *  the registration, then run it with the invocation context. */
function evaluateAction(
  action: ExperimentalThreadChatMessageAction,
  message: ThreadChatMessageReference,
): ExperimentalMessageAction {
  const derived = action.experimental_item?.({
    message,
    requestEdit: null,
    data: undefined,
    sdk: {},
    navigate: {},
    panel: {},
    composer: null,
    threadRequests: { requestArchive: async () => {}, requestDelete: async () => {} },
  });
  if (derived === undefined || derived === null) {
    throw new Error(`action ${action.id} did not derive for this message`);
  }
  return derived;
}

beforeEach(() => {
  onMaximize.mockClear();
  writeText.mockClear();
  Object.defineProperty(window.navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  mockMessageActions.length = 0;
});

function renderPane() {
  return render(
    createElement(
      CompactViewportOverrideProvider,
      { isCompactViewport: false },
      createElement(ThreadPane, {
        thread: {
          id: "thr_test",
          displayTitle: "Test thread",
          status: "idle",
          isUnread: false,
          isPinned: false,
          href: "/threads/thr_test",
        },
        isArchived: false,
        isDone: false,
        onToggleDone: noop,
        onToggleArchived: noop,
        onTogglePinned: noop,
        onToggleUnread: noop,
        onRename: async () => {},
        onMaximize,
        onClose: noop,
        escStopsRunningThread: false,
      }),
    ),
  );
}

describe("the pane's board-owned message actions", () => {
  it("the pane passes its own actions to the embedded chat", () => {
    renderPane();
    expect(mockMessageActions[0]).toBeDefined();
    const actions = mockMessageActions[0] ?? [];
    expect(actions.map((action) => action.id)).toEqual(["copy-message", "open-in-main-view"]);
    expect(actions.map((action) => action.title)).toEqual(["Copy message", "Open in main view"]);
  });

  it("Copy message derives an action that writes the message's text to the clipboard", async () => {
    renderPane();
    const action = (mockMessageActions[0] ?? []).find((entry) => entry.id === "copy-message");
    expect(action).toBeDefined();
    const derived = evaluateAction(action!, messageReference());
    expect(derived.label).toBe("Copy message");
    await derived.run({ invokedFrom: "button", confirm: () => {} });
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith("line one\nline two");
  });

  it("Open in main view derives an action that runs the pane's maximize", () => {
    renderPane();
    const action = (mockMessageActions[0] ?? []).find((entry) => entry.id === "open-in-main-view");
    expect(action).toBeDefined();
    const derived = evaluateAction(action!, messageReference({ id: "m2", role: "user", text: "go", sourceSeqEnd: 7 }));
    expect(derived.label).toBe("Open in main view");
    derived.run({ invokedFrom: "button", confirm: () => {} });
    expect(onMaximize).toHaveBeenCalledTimes(1);
  });
});
