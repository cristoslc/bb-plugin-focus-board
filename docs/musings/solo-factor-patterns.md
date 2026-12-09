# Solo Factor's overwhelm patterns, read against Focus Board

*2026-12-08. Bluework: a reading of [Solo Factor](https://getbb.app/marketplace/solo-factor) ([source](https://github.com/gmemmanuel/solo-factor), commit `79f90dd`) against this repo's board, for the operator's report that the board is overwhelming because unread things outnumber what can be processed and pinned things stack up. No code changed.*

## Recommendation

The overwhelm is a folding and counting failure, not a volume failure, and the board's own code proves it: 441 live threads already collapse to about 84 cards through nesting, so the board is not showing too many things, it is showing them at equal weight with no number to trust. Every exit the operator has (snooze, Done, the sweep arms, a parked pin) leaves the card on the same board in another lane, and only Archive removes it. Steal one thing first, in half a day: a single computed count of what is left, taken from the columns the board actually renders, shown in the toolbar and on the rail. Then fold quiet into one countable row instead of four equal lanes, which is the same idiom the family card already uses one level down.

## The diagnosis first: volume or collapse

Both theories have a foothold, and one dominates by a wide margin. Measured on the operator's own bb (`bb thread list --json`, 2026-12-08, plus the read-state columns in `~/.bb/bb.db`):

| Fact | Number |
| --- | --- |
| Live threads | 441 |
| Top-level threads (lineage roots, so no fewer than this many cards) | 84 |
| Threads living inside a family card | 357 |
| Largest six families | 60, 49, 43, 39, 36, 26 members |
| Cards in Pinned | 12 (15 pinned threads) |
| Cards in the idle buckets | 69 of 84 (34 earlier, 19 today, 16 a while ago) |
| Cards working | 2 |
| Threads whose attention is newer than their last read | 44, aged 0 to 20.9 days, 14 of them over a week |
| Median thread age | 4.3 days |

Read those as two separate questions. How many cards does the board show? 84, which is a browsable number, and nesting is doing the heavy lifting at a 5:1 ratio. How many of those cards can the operator conclude anything about? Almost none, because 82 percent sit in age-driven buckets that no gesture ends, and the pile that leads the board is Pinned, which never shrinks.

That is the collapse signature, and the code names each part of it:

- **A card leaves the board through exactly one door.** `lib/sweep.ts:sweepDestination` maps Done to archive and everything else to a re-stamp in place: Pinned sweeps to unpinned, Unread sweeps to read, every idle bucket sweeps to Done. The comment on `sweepRemovesThreads` says it outright: "Unpinning and marking read leave the thread live in place." Done keeps the card on the board and starts a two-day clock (`lib/duration.ts:DEFAULT_ARCHIVE_VALUE`), and `components/grouping.ts:threadPassesFilter` excludes archived threads only. So the pile is conserved and redistributed between lanes.
- **Snooze is paint, not a move.** `components/card-status.ts:deriveCardStatus` sets `faded` for a snoozed thread. The card dims inside the lane it was already in and still counts in that lane's header.
- **A parked pin is not a shelf.** `lib/pin-park.ts` opens by saying what it is for: a pinned card that leaves the Pinned lane is un-pinned as part of the gesture, and the park record restores the pin later. The card lands in its state lane, still on the board.
- **The exits cost clicks per item while arrivals cost nothing.** `lib/sweep.ts`'s header records the ruling: only the aged-out arms (Done, the oldest idle bucket) pre-select their candidates, and "Pinned, Unread, and the fresher idle buckets arm empty and are curated by clicking cards". A queue whose entry rate is set by bb and whose service rate is one deliberate click per item has a predictable outcome.
- **No idle bucket can empty.** `components/grouping.ts:columnFor` derives the bucket from `now - thread.updatedAt`, so a card can only move from a fresher bucket to an older one. The oldest bucket, seven days and up, is an absorber with no floor.
- **The board has no total.** The only counts are per lane, in each header (`components/board.tsx`, the header's `column.threads.length`). There is no number anywhere that answers "how much is left", and the plugin registers no nav badge at all.

The volume theory is not wrong about the mechanism, it is wrong about the lever. Yes, every visible thread earns a card. But the board has no admission decision to make: the thread list is bb's, the unread flag is bb's, and 24 projects feed it. The one volume move the board could make is to hide unread threads, which would make its most important lane lie. Collapse is what the board owns, and collapse is what the evidence shows.

The confirming detail is that filtering already exists and did not help. `components/grouping.ts` carries state, project, provider, group, search and family-zoom filters, and the idle split into four filterable buckets exists precisely so a checked box equals one lane. Filters answer "find the thing I mean". They cannot answer "tell me how much is left", which is the question the operator is actually asking.

## 1. What Solo Factor does differently

Five mechanics differ in kind rather than in name. Each one is a shape the operator's complaint implies and this board does not have.

### 1.1 The board's shape is fixed; the data flows through it

**The mechanic.** The Board page is a table with three fixed columns, "Track / Next up / In Progress / Done", one row per lane (`app.tsx:Swimlanes`, the `thead` beside the `Next up` heading). Lanes come from the tickets' own `lane` field (`app.tsx:Swimlanes`, the `lanes` derivation). A lane is an area, not a queue, and that is stated in the ASCII diagram in `docs/ARCHITECTURE.md`: "a lane is an area, not a queue". Nothing in the data can add a column, so the board cannot grow in structure no matter how many tickets exist.

**Focus Board surface.** The Focus view's eight lanes (`components/grouping.ts:STATUS_COLUMN_ORDER`, plus Pinned prepended and Done appended in `buildColumns`). Here the columns are thread states, so the board's structure is a function of the data: four idle buckets, unread, attention, working, Pinned, Done. Every new state pattern the operator's threads fall into buys another lane at full weight.

### 1.2 What needs a person is a typed queue, split by the action

**The mechanic.** Inbox entries carry one of nine kinds (`src/factory/model.ts:INBOX_KINDS`), each rendered with a label that names the action: Decision, Answer in the thread, Stopped, Failed, Blocked, Not released yet, Released, To do, FYI (`app.tsx:KIND_LABEL`). The page splits them into two columns by what the operator does with them, "Decisions" and "Founder QA", with an FYI band below and outside the count (`app.tsx:COLUMNS`, `FYI_COLUMN`, `waiting`). The shape is enforced where the entry is created, not by prose: only a decision carries options and a recommendation, and `src/factory/engine.ts:askShape` strips both from anything else.

**Focus Board surface.** The Needs you lane, which merges four different causes into one red dot: a pending interaction, an unread error, a failed queued send, a hard-failed turn (`components/grouping.ts:threadState`). The board knows which arm fired and paints them identically.

### 1.3 A count in the operator's words, on the rail

**The mechanic.** The Inbox panel carries a badge of `waiting(state.inbox)` labelled "N waiting on you" with warning tone (`app.tsx:useInboxBadge`). The Board panel carries a second, differently worded badge: "N finished to archive" and "N tickets moving" (`lib/board-badge.ts`). The count is deliberately not a raw total: FYI is excluded so the number means "things that need you".

**Focus Board surface.** None. The plugin's single nav panel registration (`app.tsx`, `app.slots.navPanel`) carries no badge. The closest thing is the per-lane header number.

### 1.4 Work that is not in flight lives off the board

**The mechanic.** Four rail pages split by state class: Inbox, Board, Backlog, Done (`app.tsx`, the `navPanel` registrations). The Board holds filed, in-flight and parked work. The Backlog holds `status: backlog` only, one column per category, one row per priority, empty rows hidden (`docs/ARCHITECTURE.md` "Screens"; `src/app/tickets.tsx:BacklogBoard`). In progress is derived from the lanes and never stored (`docs/ARCHITECTURE.md` "Tickets").

**Focus Board surface.** The four idle buckets and the Done lane. A quiet thread has no state that takes it off the board except Archive, which is bb's own retirement, so "not now" and "never" share one surface.

### 1.5 Back-pressure upstream of the board

**The mechanic.** The factory caps what is in flight: `maxActiveItems: 8` (`src/factory/defaults.ts`), plus `maxRunningStages: 16` and `minFreeMemoryPercent: 20` in `src/factory/model.ts:configSchema`. The ship stage carries `founderGate: true` (`src/factory/defaults.ts`), and a ticket sitting at the founder's check holds no slot, so the operator's queue is not a bottleneck on the machine (`src/factory/engine.ts`, the check gate and its `scheduleLocked` call). Every ticket state except queued, done and cancelled holds its lane (`docs/ARCHITECTURE.md` "Ticket lifecycle").

**Focus Board surface.** Nothing, and this is the right answer. Section 3 says why the board must not imitate it.

### What I killed as a rename

- **Swimlanes by area.** Focus Board already ships Project, Group, Machine, Provider and Parent lanes (`components/grouping.ts:GROUP_BY_OPTIONS`). Same idea, more views.
- **Priority plus manual rank inside a lane.** Focus Board has per-card fractional ranks with a rank store per column (`lib/rank.ts`, `docs/plans/2026-10-16-per-card-fractional-ranks-thr_2swwkxd8v5.md`). The ticket board's `rank` integer is the weaker version.
- **Options plus a recommendation on a decision.** The board already has an interaction surface for agent questions (`docs/plans/2026-10-28-interaction-surface-decision-picker-thr_hxiyebt8z7.md`). Nothing to take.
- **The Done-to-archive sweep.** Focus Board's broom is richer than the factory's "the founder archives done tickets": per-lane destinations, arm-then-confirm, and a rendered-scope rule that refuses to archive cards hidden behind `+N more` (CHANGELOG `[1.8.5]`). Take nothing.
- **Standing agents as pinned threads with memory files, and ticket files in a planning repository.** Neither addresses overwhelm. They are a workflow shape for a different plugin's job.
- **Parked tickets, "Later".** Almost a rename of snooze plus Done, and the intent does collapse into them. The mechanism does not: a parked ticket is stored state that keeps it out of the scheduler, while a snoozed Focus Board card stays in its lane at full count. That gap is the finding, not a duplicate to discard. The four existing mitigations are the right intents wired to mechanisms that conserve the pile.

## 2. What Focus Board should steal, ranked by evidence strength

### 2.1 Quiet becomes one counted row, not four equal lanes

**Why it ranks first.** The board already runs this idiom one level down and it works: `components/thread-card.tsx:foldFamilyRows` shows five whole rows behind `FAMILY_ROWS_BEFORE_FOLD` and a "Show all N" handle, and a folded family still reports its child count in its chip. The lane menu already offers the batch version, "Collapse all" and "Hide idle children", applied across every family in the lane (`components/board.tsx`, the lane menu's fold entries). The operator asked for batch folding and the batch stops at the family boundary. Solo Factor's counterpart is structural: three fixed columns, and a Backlog that hides empty priority rows (`src/app/tickets.tsx:BacklogBoard`).

**Smallest shippable version.** One "Quiet" section on the Focus view that holds every idle thread, sorted oldest first, with each idle bucket as a labelled group inside it and one count on its header. No stored migration: derive the section in the assembly, keep the four bucket rank keys, and let the existing per-bucket orders keep working. Ship it default-open behind a fold so nothing disappears on upgrade.

**Files.** `components/grouping.ts` (the assembly that lays out `STATUS_COLUMN_ORDER`), `components/board.tsx` (one lane that renders sub-groups), `components/preferences.ts` (the fold state), `tests/grouping.test.ts`.

**Size.** One to two days. The rendering is small; the test matrix is not, because every stored rank key and every sweep destination still has to resolve to the same bucket it did before.

**Risk.** Medium. Lane rank keys are `columnRankKey(groupBy, id)`, so collapsing four ids into one section is exactly the change that can silently orphan a hand order. Needs you and Working must never fold into Quiet, and the sweep must keep proposing per bucket, or the operator loses the ability to sweep "Earlier" without sweeping "Today".

**Rule or decision.** Rule. The threshold already exists and is deterministic.

### 2.2 One number the operator can trust

**Why it ranks second.** It is the direct copy of a mechanic that exists for exactly this complaint, and Focus Board has none of it. Solo Factor counts what waits and words it (`app.tsx:useInboxBadge`) and counts the board separately (`lib/board-badge.ts`). Today the operator's only number is a lane header they have to walk to.

**Smallest shippable version.** A pure `boardSummary` over the assembled columns that returns four counts (need you, unread, working, quiet) and the age of the oldest quiet card, rendered as one toolbar line and mirrored as a nav badge reading "N need you". Compute it from the columns the board renders, never from the raw thread list.

**Files.** `components/grouping.ts` (the pure function), `components/board.tsx` (the toolbar line), `app.tsx` (the nav panel registration gains a badge), `tests/grouping.test.ts`.

**Size.** Half a day. This is the cheap first move.

**Risk.** Low, with one sharp edge: a count computed from the wrong set is worse than no count. The precedent is already in the changelog, where the Parent view's Done rail proposed 215 while 177 cards rendered (`[1.8.5]`, and the comment in `components/parent-lane-layout.ts:renderedRowThreads`). A summary taken from bb's thread list instead of the assembly would repeat that bug at the top of the board.

**Rule or decision.** Rule. It restates what renders.

### 2.3 A "Later" shelf that takes a card off the board

**Why it ranks third.** The evidence is weaker because Solo Factor's parked tickets stay in their lane too (`src/factory/model.ts`, the `parked` field: "shown in its lane, never started"). What Solo Factor does differently is give not-yet-work its own page, and the honest reading is that a third surface is a big claim for a board whose whole premise is one surface. The evidence from this repo is stronger than the evidence from that one: snooze, Done, the pin park and the sweep all conserve the pile, and nothing removes a card without retiring it.

**Smallest shippable version.** Snooze stops being paint. A snoozed card leaves its lane and joins a single "Later" row at the bottom of the board with a count and the wake time, and returns to its own lane at the wake. The stored record already exists (`lib/snooze.ts`), so this is a placement change plus one lane.

**Files.** `components/grouping.ts` (`columnFor` gains the shelf, `buildColumns` renders it), `components/board.tsx`, `lib/snooze.ts` (nothing new to store), `app.tsx` (the wake path stops being a re-paint), `tests/grouping.test.ts`.

**Size.** Two to three days, mostly edge cases: a snoozed family with live children, a snoozed card that goes unread while asleep, a sweep that must not reach the shelf.

**Risk.** Medium-high. This is the one candidate that lets the operator lose sight of a thread, so the wake has to be reliable and the count has to stay visible. `components/card-status.ts` currently fans snooze into the fade system and the spotlight immunity rule, so the change touches three visual rules that were tuned together.

**Rule or decision.** Decision surface. The operator has to say whether a card on the shelf counts as read and whether a shelf card that wakes with new activity overrides the wake time.

### 2.4 Name what Needs you is asking for

**Why it ranks fourth.** Real but narrow. Solo Factor's nine kinds and its refusal to dress a "do this" as a "decide this" are a good discipline (`src/factory/model.ts:INBOX_KINDS`, `src/factory/engine.ts:askShape`, and `docs/LEARNINGS.md` on why `kind` became a required field). Focus Board cannot copy the vocabulary because it does not receive the ask. It can copy the split, because `threadState` already computes the arms.

**Smallest shippable version.** Group the Needs you lane by cause with three small counts and a word on each card: "waiting on an answer", "stopped on an error", "a send failed". No new data, no new tool.

**Files.** `components/grouping.ts` (an `attentionCause` beside `threadState`), `components/board.tsx` (sub-groups), `components/thread-card.tsx` (the row label), `components/state-dot.tsx` if the dot takes the cause tone.

**Size.** One day.

**Risk.** Low. The only real risk is inventing a fourth cause that does not exist, and the code has exactly three arms.

**Rule or decision.** Rule.

## 3. What not to steal

- **Model per role** (`src/factory/model.ts:roleSchema`, with provider, model, reasoning level, fallback and wait-for-reset). It decides who does the work; this board does not decide who does the work, so a picker here would be a setting the board cannot honor.
- **A stage per thread** (`docs/ARCHITECTURE.md` "Pieces": every stage is a fresh thread in the ticket's worktree). Importing it multiplies the pile by the pipeline length, which is the opposite of the memo.
- **The inbox funnel: only a ticket's owner may ask, every other thread is routed to it** (`src/factory/engine.ts:ask`, and `docs/LEARNINGS.md`, "Agents forward; they do not translate"). This is the non-obvious one, because it is literally the move this memo recommends everywhere else: spend machinery to keep the operator's queue small. To run it, the board would need to own the ask protocol, meaning a tool agents call, a routing table and a rewrite step. That is a pipeline, and the board holds no authority over what a thread says.
- **The WIP cap** (`maxActiveItems: 8`, `maxRunningStages`, `minFreeMemoryPercent`). Cheap to fake by counting cards and hiding the overflow, and a display cap on live work is the board lying. The factory agrees: `docs/ARCHITECTURE.md`, "What the factory deliberately leaves to others", hands the running-thread cap to bb's own Concurrency limit plugin.
- **A lane that blocks while it waits on the founder** (`docs/LEARNINGS.md`, Design: "Lanes are sequential on purpose. A lane blocked on the founder stays blocked"). Focus Board's threads keep working whatever the operator does, so a stalled lane would misreport a running thread.

## 4. What surprised me, and what this board's design could not have produced

The factory knows why each entry is there, because the writer declares it. Every tool signature ends in a required `kind`, the engine drops options from anything that is not a decision, and `renderFounderCheck` (`src/factory/engine.ts`) forces a founder check into before, why, now, account and steps so that "the format cannot drift". The inbox's counts are trustworthy for the same reason: the entries were typed at the source.

Focus Board's board is inferred. It reads bb's thread list and derives state from status, unread flags and pending interactions. That is the right design for a board over a chat product's threads, and it sets a ceiling the factory does not have: the board can only ever show state, never intent. It cannot know that a thread is waiting on a decision rather than narrating, so it cannot fold narrating threads away without guessing at meaning. Every recommendation above is therefore about the shape of the pile, not its contents.

The second surprise is smaller and more usable: the factory limits who may post an FYI to two roles, on the record, so the section stays worth reading (`src/factory/engine.ts:FYI_ROLES`). A noise floor enforced as a whitelist rather than a filter. That is the one idea here that transfers cheapest to a board that cannot type anything.
