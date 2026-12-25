# Tech debt

Each entry: what breaks or smells, where, why it is not fixed inline, and how
to verify it is still there.

## The thread header action is retired by the host, ahead of our SDK typings

`npm run build` prints this warning on every build, twice:

```
warning: experimental_threadHeaderAction is retired from SDK typings. Register a thread action with placement "header" instead: app.slots.experimental_threadAction({ id, title, icon, group, placement: "header", item }). Existing plugins remain supported. See bb-plugin-authoring, frontend-registration.md#a-button-in-the-thread-header.
```

Where: `app.tsx:5373` registers the board's thread header control through `app.slots.experimental_threadHeaderAction`, and `components/thread-header-actions.tsx` supplies its component. The host prints the warning once per build and once per source location, so the second copy names the registration site.

Why it is not fixed inline, in two halves. The replacement takes a declarative action instead of a component. The SDK we compile against has no such slot. The warning reads like a rename. It is not one.

### The replacement cannot mount a component

`app.slots.experimental_threadAction` is declarative. Its registration carries `id`, `title`, `icon` (a `BbIconName` string), `group`, `order?`, `placement?`, `useData?` and `item(input) → { label, icon, run } | null`. The host draws the button. The plugin renders nothing.

`placement: "header"` narrows that further, per the host's own reference (`bb-plugin-authoring`, `frontend-registration.md#a-button-in-the-thread-header`):

- The host draws an outline button carrying the action's icon and label, after the workspace's Open button, with `detail` as its tooltip.
- Several header actions share one split button: the first is the main button, the rest are rows in the menu behind it.
- Header buttons never show `choices`.
- At compact width and in narrow split panes the buttons fold into bb's own thread menu, at its top.

The board's control has no direct translation into that shape. It is one trigger carrying the plugin mark and a caret. It opens one popover with three rows, marks Done as a checked `menuitemradio`, and opens two dialogs. Under the new slot those three rows become three registrations on one split button. There is no checked state to draw: a dynamic `label` can flip between Mark Done and Mark Not Done, and `detail` reaches only a tooltip. The Snooze and New-child dialogs have no mount point inside `run`.

bb's own Git plugin shows how a dialog rides along. It registers a header action `{ id: "commit", placement: "header", group: "git", title: "Commit", icon: "GitBranch", useData, item }` beside `experimental_appOverlay({ id: "commit-dialog", component })`.

### The SDK gate

- `package-lock.json` pins `@get-bb/plugin-sdk` at `0.6.19` (the range is `^0.6.19`). That version declares `experimental_threadHeaderAction` and has no `experimental_threadAction` at all.
- Swapping the call against it fails the typecheck, measured 2026-12-07: `app.tsx(5373,13): error TS2551: Property 'experimental_threadAction' does not exist on type 'PluginAppSlots'. Did you mean 'experimental_threadHeaderAction'?`
- `0.6.150` declares `experimental_threadAction<Data = undefined>(registration: PluginThreadActionRegistration<Data>)` and no longer declares the old slot. Latest published is `0.6.329` (measured 2026-12-20), same shape.
- The host is not the gate. bb 0.51.0's frontend keeps the new slot, and its bundled Git, thread-list and push-notifications plugins already register actions through it.

### The pin freezes the whole lockfile (measured 2026-12-25, npm 12.2.2)

While the pin holds, no npm command moves `package-lock.json`. Any re-resolution (`npm install <pkg>`, `npm update <pkg>`, or a manifest-driven bump) fails ERESOLVE on the SDK's `peerOptional @types/better-sqlite3 ^7.6.12` against the root's `^9.0.0` (landed with the v13 better-sqlite3 wave, PR #594), and `--legacy-peer-deps` re-resolves by pruning roughly a thousand peer-lockfile lines, which is not a named-set diff. Range-safe bumps land as a surgical single-entry lockfile edit (version, resolved URL and integrity taken from the registry, dependency set unchanged) validated by a clean `npm ci` and the gate chain; cron-parser `5.12.0` (PR #595) landed that way. A breaking bump whose dependency tree changes needs this migration to land first.

So the warning stays until the upgrade lands. Bumping to `0.6.237` and running the typecheck, measured 2026-12-07, breaks six things in three files:

- `experimental_useSidebarThreadActions` is no longer exported (`app.tsx:6`).
- `experimental_threadHeaderAction` is gone (`app.tsx:5373`), which is the migration itself.
- `ThreadChatMessageAction` is no longer exported (`components/thread-pane.tsx:16`).
- `ThreadChatProps` no longer takes `messageActions` (`components/thread-pane.tsx:1390`).
- `ThreadTimelineArgs` no longer takes `afterSequence` (`server.ts:2244`), so the timeline paging call changes shape.
- One knock-on implicit `any` at `components/thread-pane.tsx:571`.

Each of those removals has behaviour behind it. The sidebar actions hook, the chat's message actions and the timeline's paging each need a replacement and its own tests, so the bump is its own task rather than a step inside this one.

The warning is honest noise today. The host supports the retired call ("Existing plugins remain supported"), the build succeeds, and nothing ships differently because of it.

Not the cause of the 2026-11-20 report. That report's control rendered but its menu opened off screen on macOS, because the popover rendered inline inside the header row and the desktop build translates that row (`transform` re-anchors `position: fixed` descendants to it). The slot was never the problem: the entries work as soon as the menu leaves that subtree (`components/menu-popover.tsx`, evidence in `docs/screenshots/thread-header-popover-macos/`).

How to verify it is still there: `npm run build` and read the two warning lines, or `grep -n "experimental_threadHeaderAction" app.tsx`.

How to close it, as one scoped task rather than a rename:

- Bump `@get-bb/plugin-sdk` to a version that declares `experimental_threadAction`. Audit the board's slots, RPC schemas and capability probes against it, and land the bump as its own reviewable change.
- Settle the control's new shape before writing it: three header-action registrations on one split button, or fewer, with Done's state in a flipping label.
- Mount `SnoozeDialog` and `NewThreadModal` from an `experimental_appOverlay`, the way bb's Git plugin mounts its commit dialog.
- Rewrite the surfaces that pin the current control: `tests/thread-header-actions.test.tsx`, `tests/thread-pane-header-board-menu.test.tsx`, the `experimental_threadHeaderAction` stub in `tests/helpers/app-fake-sdk.tsx`, the two coverage-matrix rows, and the `uat-pane-phone.yaml` and `uat-pane-archive.yaml` steps that tap Mark Done in the header.
- Then delete this entry.
