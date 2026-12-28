// The board's sidebar-thread actions, rebuilt on the SDK surfaces that replaced
// the retired `experimental_useSidebarThreadActions` hook:
//
// - `open` rides `useBbNavigate().toThread(threadId, { split: true })`, which
//   applies bb's split placement rules (right split, focus when already open,
//   replace at the pane cap, plain navigation where splits are off);
// - `setPinned` and `setRead` ride `sdk.threads.pin/unpin` and
//   `sdk.threads.markRead/markUnread`, which are optimistic in bb's surfaces
//   like the old hook's writes were;
// - `rename` rides `sdk.threads.update`, the silent inline-edit write;
// - `archive` and `requestDelete` ride `experimental_useThreadRequests()`,
//   bb's own flows with confirmation, child counts, pane cleanup and Undo.
//
// The shape matches the board's existing call sites so every gesture keeps its
// single-slot ordering and its host-owned behavior.
import { useMemo } from "react";
import {
  experimental_useThreadRequests,
  useBbNavigate,
  useSdk,
} from "@get-bb/plugin-sdk/app";

export interface SidebarThreadActions {
  open(threadId: string, options?: { split?: boolean }): void;
  setPinned(threadId: string, pinned: boolean): Promise<unknown>;
  setRead(threadId: string, read: boolean): Promise<unknown>;
  rename(threadId: string, title: string): Promise<void>;
  archive(threadId: string): Promise<void>;
  requestDelete(threadId: string): Promise<void>;
}

export function useSidebarThreadActions(): SidebarThreadActions {
  const navigate = useBbNavigate();
  const sdk = useSdk();
  const threadRequests = experimental_useThreadRequests();
  return useMemo<SidebarThreadActions>(
    () => ({
      open: (threadId, options) => {
        navigate.toThread(threadId, options?.split === true ? { split: true } : undefined);
      },
      setPinned: (threadId, pinned) =>
        pinned ? sdk.threads.pin({ threadId }) : sdk.threads.unpin({ threadId }),
      setRead: (threadId, read) =>
        read ? sdk.threads.markRead({ threadId }) : sdk.threads.markUnread({ threadId }),
      rename: (threadId, title) =>
        sdk.threads.update({ threadId, title }).then(() => undefined),
      archive: (threadId) => threadRequests.requestArchive([threadId]),
      requestDelete: (threadId) => threadRequests.requestDelete([threadId]),
    }),
    [navigate, sdk, threadRequests],
  );
}
