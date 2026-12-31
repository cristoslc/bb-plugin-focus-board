# The nightly release commission

This is the whole text a nightly release run needs. Everything mechanical is
`scripts/release-pipeline.mjs` (the release contract in
`.agents/agents-md-detail/release.md` is the spec it implements); the only
judgement call is the storyboard manifest, and it is yours to write.

## Schedule

The update sweep runs at 03:30 America/New_York and the nightly release runs at 05:30 America/New_York. A promotion the sweep lands is picked up by that morning's nightly release; the sweep only lands versions past its 12-hour publish-age floor (or its persisted first-seen fallback), so a freshly published version waits for a later sweep and is never released the same morning. The nightly release itself is not gated on publish age.

## 0. Safe-automation rule

Operator ruling, 2026-12-22: no automation run hands a safety decision to the
operator, waits for operator approval, or relies on an operator step to make a
release safe.

- **A green deterministic gate chain is the complete authority.** The chain
  passes, then the driver pushes the finalize and re-arm branches, opens their
  pull requests, merges them with merge commits on the remote, and
  fast-forwards the main checkout's `dev`. `run` never pauses and has no
  "waiting" outcome.
- **A red gate blocks the release cleanly.** It names the gate and exit code,
  records the failure (`release-pipeline:<step>:gate` or the failing stage and
  reason), leaves the tree clean, and stops. It is never a question for the
  operator and never an escalation. A blocked release and every non-blocking
  follow-up name their automation owner and retry trigger: `Automation owner:
  focus-board nightly release (auto_6bxg7_2auq8)`, `Retry: next scheduled run
  (cron 30 5 * * * America/New_York)`, `operator action: none`. The next
  scheduled nightly run picks it up automatically; nothing waits for the
  operator or for a future changelog bullet.
- **Deterministic safety gates** (all automated, all hard fails): `npm test`,
  `npm run typecheck`, `npm run build`, `npm run gates` (audit of both trees
  plus shipped-code sink scans), every UAT suite in `tests/manual` via
  `npm run uat`, the live smoke's six checks against the installed host, the
  release-shots deterministic capture and evidence checks (every PNG present,
  valid, at the viewport's scaled dimensions, with board sections/cards, the
  opened pane, ribbon, modal or empty-state region on screen), the release
  pipeline's marketplace range check, storyboard manifest validation, and the
  `verify` checks (release page, tag, main tip, asset URLs, dev re-arm).
  `npm run release-safety` runs the whole tree-side chain.
- **Visual-style exception (the one non-deterministic check):** the vision
  style review (`npm run style-review`, `scripts/uat/style-review.mjs`) is a
  non-blocking report on taste, readability and visual overlap. It always
  exits 0. A missing or failing vision dispatch is recorded as "visual style
  review UNAVAILABLE" and the release continues; a SHOT-BROKEN style note is
  reported for a follow-up, not a stop and not an escalation. Functional
  defects it notices belong in a deterministic test, UAT step, live-smoke
  check or release-shots evidence check, never back in the vision gate.

## 1. Storyboard first

Read the `[Unreleased]` group of `CHANGELOG.md`. For every bullet, decide
*demonstrable* or *skip* against
[`demo-gif-convention.md`](demo-gif-convention.md), and write
`docs/releases/<version>/storyboard.yaml`:

```yaml
version: 1.7.12                 # the version the -dev stamp names
demos:
  - bullet: "**The bullet's opening words.**"   # enough to match one bullet
    gif: docs/screenshots/release-demos/v1.7.12-<name>.gif
    caption: "One line that rides under the bullet on the release page."
    steps:                                    # a reference…
      - "goto ?fixture=1"                     # …or the outline itself
      - "the gesture the gif shows"
skips:
  - bullet: "**The bullet that cannot be filmed.**"
    reason: "Render count; identical pixels frame to frame."
```

Which bullets get a gif, the caption wording, and skip reasons are judgement
choices; they stay non-blocking presentation decisions. The manifest's
deterministic checks are gates: it parses and has no unknown keys, its version
matches the release section, every bullet is claimed exactly once with either
a demo or a named skip, every gif exists and is under the 10 MB ceiling, and
the uploaded asset URL matches the caption embedded in the notes.

Commit it on the release branch before the driver runs: preflight validates the manifest at `docs/releases/<candidate version>/storyboard.yaml` against the candidate version and the parsed `[Unreleased]` bullets before any gate, tag or publish runs, and `upload-demos` reads the manifest at `HEAD` and refuses a bullet that has neither a demo nor a named skip. A missing manifest, a parse error, a version mismatch, or a bullet that is unmatched, ambiguous, duplicated or unaccounted for fails preflight under `storyboard-valid`, naming the manifest path and every problem; gif existence is not a preflight check and stays with capture and `upload-demos`.

A `[Unreleased]` group holding only the deterministic `#### Dependencies` bullet is release-worthy and cuts a dependency-only release (operator ruling 2026-12-29). No rule filters bullets by kind, so the storyboard manifest is still required in that case: `demos: []` plus one named skip for the Dependencies bullet, such as "Dependency refresh; no visible behavior change." That manifest validates at preflight and runs through `upload-demos` and `verify` with zero assets. The update sweep's `#### Dependencies` bullet ("Dependency updates land in this release.") changes no screen, so claim it with that named skip.

Skipped bullets do not land in the release notes. `upload-demos` logs each skip to the pipeline output as `skip: "<bullet>" — <reason>` beside the manifest's named-skip count, and the step's report carries those counts; only demo captions are embedded in the notes (`renderReleaseNotes` and `embedDemoCaptions`). The pipeline log and the release report are where a skip surfaces, and per `demo-gif-convention.md` it is also named in the pull request and the release thread, so a missing gif is never silent.

Then capture each demo against the tag's own tree (the convention's budget and
the recorder's commands are in that doc), so the gifs land where the manifest
says. Capture before `run`, or between `publish` and `upload-demos`. A capture
that keeps failing is a red gate (stop, do not skip it); a skip is only the
judgement that the bullet cannot be filmed.

## 1b. The gate chain, and deterministic host provisioning

Run `npm run release-safety` before `run` and paste its exit code. The
release pipeline also runs it itself as the `gates` step (and on any `--from`
resume before a later step), so the chain is never a manual checklist and
cannot be skipped by going straight to the driver. `release-safety` runs, in
order: the node_modules guard, `npm test`, `npm run typecheck`, `npm run
build`, `npm run gates`, every UAT suite, the live smoke, and the release
screenshots with their deterministic evidence checks. It stops at the first
failing stage and names it (`release-safety:<stage>`). Its evidence lands
under the gitignored `docs/release-safety/` tree (`uat/`, `live-smoke.md`,
`live-smoke/`, the shots), so the gate run leaves the tracked checkout clean
for the pipeline's finalize and re-arm commits; a standalone `npm run uat`
still writes its reports to `docs/uat/`.

The live smoke is the one stage that drives the installed bb host rather than
the tree: six checks in a browser context of its own (a card click on a
one-pane window splits, a second click replaces, a click after the pane was
navigated away keeps the native surface, the pane header matches bb's own row,
slash and the New Thread letter work with a second pane open, and a thread
page's Focus Board menu opens inside the viewport). It prints its scope first
and stands down only when no `[Unreleased]` bullet names the pane, the click
path, a pane header, a thread page, the Focus Board thread menu, or a keyboard
shortcut. Its report is `docs/uat/live-smoke.md` and its frames are
`docs/screenshots/live-smoke/<run>/`.

- **Host not answering** (`no answer from http://127.0.0.1:38886/...`): the
  stage does not ask the operator to start anything. It runs the machine's
  automatic host start (`BB_HOST_START_COMMAND` when set, otherwise `open -a
  bb` on macOS when the app is installed), waits up to `BB_HOST_WAIT_MS`
  (30000ms default), and reruns its preflight probe. If the host still cannot
  be brought up, the stage exits non-zero naming the URL: a clean red gate that
  blocks the release, recorded without operator action.
- **A check red**: keep `docs/uat/live-smoke.md` and the frames, fix the cause
  in a normal landing, never edit a check to pass on release day.
- **Scope says SKIP**: the gate did not run, and the printed decision names
  every `[Unreleased]` bullet it read. If a bullet in that list touches the
  pane, the keyword list in `scripts/uat/live-smoke-scope.ts` is the bug.

### Visual-style review (non-blocking)

After `release-safety` passes, run `npm run style-review`. It writes
`docs/release-safety/style-verdicts.txt` with one `SHOT-OK` or `SHOT-BROKEN`
style line per screenshot and always exits 0. If `llm` is missing or every
dispatch errors, the file records `style-review: UNAVAILABLE`; report that and
continue. Style verdicts are reported in the run summary and the report card,
never treated as a release gate or an operator question. Structural defects
are already caught deterministically by `release-shots`: a missing or
collapsed capture, wrong dimensions, no board sections or cards, a pane that
did not open, a missing ribbon, or a modal off screen fails the stage red.

## 2. Then the driver

```sh
node scripts/release-pipeline.mjs run --dry-run   # read the plan first
node scripts/release-pipeline.mjs run             # preflight → marketplace → gates → finalize (+auto PR land) → tag → publish → upload-demos → re-arm (+auto PR land) → verify
```

`run` owns the whole chain. Its `marketplace` step fetches the marketplace
entry and deterministically requires `source.git.range` to cover the release
version; the `gates` step runs the full release-safety chain; `finalize`
commits on its own branch, runs the stamp gates (`npm test`, `npm run
typecheck`, `npm run build`, `npm run gates`), pushes the branch, opens the
PR, merges it with `gh pr merge --merge` on the green chain, verifies the
commit is on `origin/dev`, deletes the merged head branch, and fast-forwards
the main checkout's `dev`. After `tag`, `publish` and `upload-demos`, `re-arm`
commits the next `-dev` on its own branch, runs the stamp gates, and lands its
PR the same automatic way, then `verify` checks the release page, assets,
tag, main tip, marketplace range and dev re-arm.

`run` exits 0 when the whole chain completes and non-zero on the first red
gate or failure. There is no pause and no operator step. A resume after fixing
a failure uses `run --from <step>`; a resume at `tag` or later re-runs the full
deterministic gate chain first.

Every subcommand also stands alone (`preflight`, `marketplace`, `gates`,
`finalize`, `tag`, `publish`, `upload-demos`, `re-arm`, `verify`), each with
`--dry-run`. A green full gate chain inside `run` is what authorizes the tag
push; a standalone `tag` invocation still needs `--yes`.

### Marketplace check

The deterministic part runs in automation: `marketplace` fetches
`https://raw.githubusercontent.com/get-bb/marketplace/main/entries/focus-board.json`
and checks that `source.git.range` covers the version (caret ranges on 0.x pin
the minor; from 1.0 on they pin the major), and `verify` checks the tag exists
on origin, main is the tag's commit, and every release asset URL answers 200.
A red marketplace range check stops the release before any commit is made.
Whether the listing's `description` and `overview/focus-board.md` still read
true is copy judgement: note any drift in the report as a follow-up, not a
blocking gate and not an operator question.

## 3. When a step fails

Stop. Do not retry around it, hand-edit around it, or move a tag. The failure
names its step and reason (`release-pipeline:tag:finalize-not-merged`,
`release-pipeline:finalize:gate`, `release-safety:uat`), which is the whole
diagnosis. A `--dry-run` of the same subcommand shows the plan it was
refusing. Fix the cause in a normal landing (`npm test`, `npm run build`,
`npm run release-safety`), then resume from the failed step with
`run --from <step>`. Two rules do not bend: a tag is never moved (a fix after
tagging is a new version), and a published changelog section is never
back-edited. Leave the tree clean and record the failure in the thread. A red
gate is a clean block, never an escalation to the operator.

## 4. What the driver will not do

- It does not skip a gate. `gates` and the stamp gates are part of `run`; the
  gate chain is never a manual step left to the operator.
- It does not pause for pull-request merges. The finalize and re-arm PRs are
  pushed, opened and merged by the driver on the green deterministic chain;
  no human merge step exists.
- It does not judge style or copy. Storyboard gif choices, release-note
  wording, the non-blocking visual-style report, and marketplace copy drift
  stay judgement reports; style never gates a safety property.
- It does not notify. Focus Board's ntfy channel is disabled by operator
  ruling, and `scripts/release-safety.mjs` keeps its silent no-op.
