# The update sweep commission

This is the whole text a scheduled update sweep run needs. Everything mechanical is `scripts/update-sweep.mjs`; the judgement calls stay with you: choosing a reviewable wave, deciding whether a migration fits in one run, reading a red gate, and writing the report. The sweep keeps `dev` current on security advisories, dependency updates, version pins, and Dependabot pull requests. It never cuts a release, never touches `main` directly, and never merges a release PR.

## Safe-automation rule

Operator ruling, 2026-12-22: no automation run hands a safety decision to the operator, waits for operator approval, or relies on an operator step to make an update safe.

- **A green deterministic gate chain is the complete authority to merge.** No merge waits for a person and no gate is left as a manual operator step.
- **A red gate blocks that update cleanly.** Record the failing gate and its exit code (for example `update-sweep:gate:test:exit-1` or `release-safety:uat`), leave the change unmerged, keep the artifacts, and report it. A red gate is not a question to the operator and not an escalation.
- **Deterministic safety gates** (all automated, all hard fails): `npm test`, `npm run typecheck`, `npm run build`, `npm run gates` (audit of both trees plus shipped-code sink scans), and for any change to shipped behavior or runtime dependencies `npm run release-safety` (which runs tests, typecheck, build, gates, every UAT suite in `tests/manual`, the live smoke with automatic host provisioning, and the release screenshots with deterministic evidence checks). Any relevant UAT suite is already inside that chain; run `npm run uat -- tests/manual/<suite>.yaml` only as extra diagnosis, never as a substitute. Every `breaking-migration` requires the full `npm run release-safety` chain (every UAT suite in `tests/manual`, the live smoke, and the release shots) plus the explicit gating visual pass `npm run style-review -- --gate`, even when it touches no shipped code.
- **Visual-style check:** taste and appearance judgment is the only allowed non-deterministic check. For the nightly release and every non-breaking update it stays non-blocking and reported, never a gate for a safety property and never an operator escalation. For a `breaking-migration` the gating mode `npm run style-review -- --gate` is a required deterministic gate: exit 1 is any SHOT-BROKEN finding, exit 2 is UNAVAILABLE (no screenshots, dispatch error, or timeout), and exit 3 is any UNVERIFIED shot, and any non-zero exit blocks that migration cleanly by named gate and exit code.
- **Migrations:** a migration that fits this run is done with its tests and gates in the same change. A breaking migration may land only with a green full `npm run release-safety` chain and a green `npm run style-review -- --gate`; a red gate in either is recorded as that migration's clean block with its named gate, exit code, and automation owner. One that does not fit is recorded as a continuation (package, current version, target, blocking reason, pin, Automation owner: focus-board update sweep (auto_5obfbtii6ps), Retry: next scheduled run (cron 30 5 * * * America/New_York), operator action: none) without asking for approval; its pin stays where it is.
- **Baseline gates and retry ownership:** when a deterministic gate is red on pristine `origin/dev` (reproduced with no wave changes), that is a baseline failure, not a wave failure. Repair the baseline in the same run when the fix fits, with its own tests, then rerun the full chain and land the wave. When a fix does not fit, record the automated continuation and the baseline blocker in durable SLO state naming the scheduled `focus-board update sweep` automation (`auto_5obfbtii6ps`, `cron 30 5 * * * America/New_York`) and the next scheduled run, which re-surveys and retries automatically. Every blocked update carries an automation owner, retry trigger, and persisted SLO clock.

## Update-promotion SLOs and durable state

Every promotion item has an explicit SLO. The clock starts when a survey first sees the item and persists in the durable SLO state file, so re-reporting an item across runs or worktrees never resets its clock. An item is overdue strictly after its SLO window; the exact deadline is still within SLO.

| Class | SLO | What overdue changes on the next run |
| --- | --- | --- |
| `security-advisory` | 24h | Patch and land it now when a patched version exists; otherwise record the unpatchable continuation and keep the clock. |
| `dependabot-pr` | 48h | Refresh it (rebase or recreate when behind/conflicting), run the full gate chain, and merge now when green; otherwise record the blocked continuation. |
| `range-safe-production` | 72h | Put it in the next range-safe wave now, run `release-safety`, and land through a PR; if a gate blocks, record the blocker and continuation. |
| `range-safe-development` | 168h | Put it in the next range-safe wave now and land through a PR; if a gate blocks, record the blocker and continuation. |
| `breaking-migration` | 720h | Complete the migration now when it fits this run with a green `npm run release-safety` chain (every UAT suite, live smoke, release shots) and a green `npm run style-review -- --gate` (zero SHOT-BROKEN); otherwise keep the owned continuation active and record the fresh attempt in the report. |
| `pin-or-doc-drift` | 72h | Refresh the pin or documented claim in the same change now, with its lockfile/doc evidence. |
| `baseline-gate-blocker` | 24h | Repair the baseline in the same run or retry the blocked update at the next gate run; keep the blocker recorded until repaired and landed. |

Durable state lives outside the checkout at `~/.local/state/focus-board/update-sweep-slo.json`; `UPDATE_SWEEP_STATE_FILE` or `--state <path>` overrides it. Every fresh worktree on the machine reads and atomically writes the same file, so branch switches, rebases, and worktree removal cannot lose a clock, and the checkout stays clean. The live case from the 2026-12-22 sweep is seeded in that file: `@hugeicons/core-free-icons` `4.5.0 -> 4.5.1` (`update:@hugeicons/core-free-icons:4.5.0:4.5.1`, class `range-safe-production`, first seen `2026-12-22T05:30:00-05:00`, held back that day by the `whats-new` UAT baseline failure).

When the survey finds any overdue item, `hasWork` is true and the quiet no-op is suppressed. The report prints the SLO table, each item's first-seen clock, and an `Overdue items — retry or repair now` section naming what is overdue and by how long, with the scheduled automation owner and next retry. The run must then retry or repair every overdue item where the gates allow before reporting; it never escalates to the operator and never sends ntfy. If a baseline gate is still red after the attempt, record or refresh the blocker so the clock persists:

```sh
node scripts/update-sweep.mjs record-blocker --gate <gate> --item <update-id> --detail "<reason>"
node scripts/update-sweep.mjs clear-blocker --gate <gate> --item <update-id>
```

`record-blocker` preserves an existing blocker's first-seen time; `clear-blocker` runs only after the baseline is repaired and the blocked update lands or has a fresh owned continuation. Both commands use the same durable state file as survey.

## 1. Preflight, survey, and the quiet no-op

Work in the main checkout at `/Users/cristos/Documents/code/bb-plugin-focus-board`, on `dev`. Before touching anything, run the survey in dry-run mode and read the whole plan:

```sh
node scripts/update-sweep.mjs run --dry-run
```

The script refuses a dirty tree, an in-flight merge (`.git/MERGE_HEAD` present), or a checkout on `main`. It fetches `origin`, checks that `dev` contains `origin/dev`, then reads `npm audit --json`, `npm outdated --json`, open pull requests against `dev`, the package manifests, the lockfile, `docs/tech-debt/*.md`, and the durable SLO state. `--dry-run` writes nothing and runs no mutating command, though it still reads existing SLO clocks so a stale item cannot hide behind a quiet no-op. If the tree is not clean or a merge is in flight, that is a clean preflight red gate (`update-sweep:preflight:<condition>`): do not barge over the other landing, record the condition and end the run. No approval is requested.

A run with no current work and no overdue items ends with the script's one short line:

```text
update sweep: nothing to do — no advisories, no outdated packages, no Dependabot PRs, no pin drift
```

Say that one line and stop. Cut nothing, open nothing, merge nothing, notify nobody.

For a run with work, capture the before counts as JSON so the final report has them:

```sh
node scripts/update-sweep.mjs survey --json
```

The `audit.total`, `updates` length, per-kind counts, and `slo` table/overdue lists are the before numbers. `survey --json` also persists first-seen clocks to the durable state file unless `--dry-run` is passed; `run` persists them when not dry-running.

## 2. Dependabot pull requests

On every run, list open Dependabot pull requests against `dev`. The survey names each open PR and whether it is Dependabot, a release PR, or foreign. Release PRs (finalize and re-arm) and foreign PRs are never touched: do not merge them, do not rebase them, do not comment on them. The sweep does not own them.

For each Dependabot PR:

- **Check whether it is current.** If `mergeStateStatus` is `BEHIND`, the base moved: refresh the PR before judging it. Prefer `gh pr comment <n> --body "@dependabot rebase"` or `gh pr comment <n> --body "@dependabot recreate"` when Dependabot can do it; if the PR conflicts (`mergeable` is `CONFLICTING` or `mergeStateStatus` is `DIRTY`), recreate it, or close it and land the same bump in the sweep wave when Dependabot cannot. Never force-push.
- **Run the full gate chain on the PR's merged result** (section 5) before merging. A PR whose gates pass is merged with `gh pr merge <n> --merge`, never squash or rebase, then delete the merged head branch on the remote.
- **If a security PR needs a version outside its range or a code migration to pass**, make that change in the same work with tests: widen the manifest range deliberately, fix the migrated call site, update the pin or tech-debt note that blocked it, and prove it with the gates. Do not edit tests or gates to force a pass. A merged dependency bump still gets the deterministic `[Unreleased]` What's-new bullet per section 3.3, so the next nightly release triggers even with no user-facing behavior change.
- **If it cannot pass**, leave the PR open and record the clean block: the failing gate, its exit code, the advisory or breaking change, and the fix that would unblock it. Do not merge a red gate, do not ask the operator, and do not wait for approval. When the blocker is a migration, an unpatchable advisory, or a baseline gate that does not fit this run, record it as a continuation with `Automation owner: focus-board update sweep (auto_5obfbtii6ps)` and `Retry: next scheduled run (cron 30 5 * * * America/New_York)` and record a baseline blocker through `record-blocker` when a baseline gate holds it. The next scheduled sweep re-surveys, retries it automatically, and reports its SLO clock.

When Dependabot's PR covers a bump the sweep also needs, merging the Dependabot PR is the landing for that bump; do not duplicate it in a wave PR. Record the landed package bump with `record-promotion` (section 3.3) so the `[Unreleased]` What's-new bullet lands with it or in a small follow-up PR through the normal flow.

## 3. Own security and update sweep

Independently of Dependabot, run the sweep against the tree:

- `npm audit --json` for the advisories, both production and development trees.
- `npm outdated --json` for the newer versions, classified by the script into range-safe and breaking.
- `npm run gates` for the standing security gates (audit of both trees plus the shipped-code sink scans). A red gate is the truth; never silence, except, or allowlist an advisory outside the dated `ADVISORY_EXCEPTIONS` policy in `scripts/security-gates.mjs`.
- The pins in section 4.

Fix security advisories first, in the same run when a patched version exists (`security-advisory` SLO 24h). If an advisory has no patched version, `npm run gates` is red and blocks any wave that would merge under it: leave the affected update unmerged, record the advisory id, package, current version and range as a continuation with the scheduled automation owner (`focus-board update sweep (auto_5obfbtii6ps)`) and next retry, and leave the `ADVISORY_EXCEPTIONS` policy untouched (an exception is a reviewed code change through the normal gated PR route, never an operator approval step). Never silence, except, or allowlist outside that dated policy; never ask the operator.

Apply updates in reviewable waves, not one giant lockfile dump:

1. **Wave 1 — range-safe within-range updates.** Update the packages the survey lists as range-safe (their `wanted` version is inside the declared `package.json` range), excluding pins blocked by a migration. Production range-safe items carry a 72h SLO and dev range-safe items 168h; any overdue item must be in the wave this run unless a gate blocks it, in which case its blocker and continuation are recorded. Update the lockfile for those packages with explicit `npm install <name>@<wanted>...` or `npm update <name>...` commands, so the diff is a named set. Do not let `npm update` pull the pinned SDK or a breaking major in beside them. If the wave changes only development tooling, `npm test`, `npm run typecheck`, `npm run build`, and `npm run gates` must pass; if it touches runtime dependencies or shipped behavior, `npm run release-safety` also runs per section 5. One wave, one PR, one merge.
2. **Breaking or major updates.** Attempt the necessary code migration and tests when it fits one run and the API surface is small; a migration that fits is done with its tests and gates in the same change, without asking anyone. Every `breaking-migration` also requires the full `npm run release-safety` chain (every UAT suite in `tests/manual`, the live smoke, and the release shots) plus the explicit gating visual pass `npm run style-review -- --gate`; any non-zero style gate exit (1 SHOT-BROKEN, 2 UNAVAILABLE, 3 UNVERIFIED) blocks that migration cleanly by named gate and exit code, never as an operator question. `breaking-migration` items carry a 720h SLO; once overdue they must be attempted in the run or kept in an owned continuation with the fresh attempt recorded. When it is genuinely a separate multi-file migration (the `@get-bb/plugin-sdk` retirement in `docs/tech-debt/sdk-thread-header-action-retirement.md` is the standing example), do not force it through and do not ask for approval: record it in the report with the scheduled automation owner (`focus-board update sweep (auto_5obfbtii6ps)`) and next retry, and keep its lockfile pin where it is.
3. **Landed-promotion changelog bullet.** Every sweep run that lands one or more dependency promotions (a wave PR, a merged Dependabot PR, or a completed migration) must leave a bullet under `CHANGELOG.md`'s `[Unreleased]` group, because the nightly release preflight requires a non-empty group to trigger. The driver owns this string deterministically:

   ```sh
   node scripts/update-sweep.mjs record-promotion \
     --promoted "zod@4.0.0->4.2.0" --promoted "hono@4.0.0->4.1.0"
   ```

   Run it on the wave branch after applying the updates and before the gates so the bullet, `CHANGELOG.md`, and the regenerated `lib/unreleased-changelog.generated.ts` ride that PR's commits. For a merged Dependabot PR, run it on a fresh branch off `origin/dev` and land that changelog commit through the normal PR flow. The command writes one `#### Dependencies` bullet under `### Changed` with the fixed bold lead `**Dependency updates land in this release.**` and one sub-bullet per package (`zod 4.0.0 to 4.2.0`). It names the packages plainly and never claims a user-facing behavior change. Repeated runs fold later promotions into the same bullet and leave an identical file untouched. A sweep that lands no promotion, or that only blocks, defers, or holds back updates, must add no bullet; pass only actually landed promotions to `--promoted`. Any separate user-facing behavior change still gets its own bullet under the conventions in `AGENTS.md` and `.agents/agents-md-detail/release.md`. Process docs and scripts earn no bullet.

Land each wave through a PR: branch from `origin/dev`, commit the change, rebase onto `origin/dev`, run the gates, push, `gh pr create --base dev`, link the PR (`focus_board_link_issue`), merge with `gh pr merge --merge`, delete the head branch, then fast-forward the main checkout per section 6. Never merge `dev` locally and never push `dev` outside a PR.

## 4. Pins

A pin is any version the repo freezes or documents rather than letting a range float:

- **`package.json` ranges and exact pins.** Every `dependencies` and `devDependencies` entry is a range (`^`, `~`, `>=`) or an exact version. The script parses each spec and its lockfile resolution. A range-safe update stays inside its declared range; widening a range is a deliberate manifest edit that needs the same gates and a note in the report. An exact pin is never bumped silently: update the manifest and the lockfile together, run the gates, and say so in the report.
- **`package-lock.json` resolved versions.** The lockfile is the reproducibility pin. Check that resolved versions satisfy the manifest and that no security advisory sits in either tree. Range-safe updates move the lockfile; breaking updates defer to their wave or named continuation with its automation owner.
- **`engines.bb` and `engines.bbPluginSdk`.** These are supported-host floors, not targets. The script lists them. Raise a floor only when the code now requires the newer host or SDK API; never lower one to make a build pass. Confirm the floor still matches the SDK the lockfile resolves and the host API the plugin actually uses.
- **Native build approvals in `allowScripts`.** Any native dependency's `name@version` approval must match the lockfile resolution. A bump to that native package updates the `allowScripts` key in the same change, then rebuilds natively per `AGENTS.md`'s install-script gate. The script flags drift between the approval and the lockfile as a pin deviation.
- **Documented pins and tech-debt notes.** `docs/tech-debt/*.md` may state a lockfile pin (`package-lock.json` pins `@get-bb/plugin-sdk` at `0.6.19`). The script parses that and flags drift against the lockfile. When a pin update forces a code change, the tech-debt note is the migration brief: follow its close-out steps, land the code and tests, then delete the entry. Until then the pin holds and the note stays accurate.
- **"Latest published" claims in docs.** A tech-debt note that says "Latest published is `X`" is a claim about the registry, not a pin. The script compares it against the registry and reports a stale claim. Refresh the number to the current latest with the measured date in the same sweep change; this is a docs correction, so it earns no changelog bullet. Re-read any surrounding prose that depended on the old number so the upgrade note stays true. Both pin drift and stale documented claims carry a 72h `pin-or-doc-drift` SLO.

The script's pin report is the checklist: zero drift, no stale claims, and every remaining pin either matches its documented blocker or carries a continuation with the scheduled automation owner (`focus-board update sweep (auto_5obfbtii6ps)`), next retry, and durable SLO clock.

## 5. Gates before any merge

Every update, Dependabot PR, or wave PR passes the full deterministic gate chain before it merges, and you paste each exit code into the report. `scripts/update-sweep.mjs`'s report prints the exact chain (`planUpdateGates` in code); no gate is a manual or operator step:

- `npm test`
- `npm run typecheck`
- `npm run build`
- `npm run gates`
- `npm run release-safety` for any change that touches shipped behavior or runtime dependencies, and for every `breaking-migration` even when it touches no shipped code: it now runs the whole tree-side chain: `npm test`, `npm run typecheck`, `npm run build`, `npm run gates`, every UAT suite in `tests/manual`, the live smoke (which provisions the host itself; an unreachable host is a clean red gate), and the release screenshots with deterministic evidence checks. A failing stage stops that update.
- `npm run style-review -- --gate` for every `breaking-migration`, in addition to `npm run release-safety`: the required gating visual pass over the release screenshots. Exit 0 means every shot is SHOT-OK; exit 1 is any SHOT-BROKEN finding, exit 2 is UNAVAILABLE (no screenshots, dispatch failure, or timeout), and exit 3 is any UNVERIFIED shot with no verdict line. Any non-zero exit blocks that migration cleanly with the named gate and its exit code. Default `npm run style-review` stays non-blocking for the nightly release and non-breaking updates.
- `npm run uat -- tests/manual/<suite>.yaml` is optional extra diagnosis for a UI suite; the full `npm run uat` is already inside `npm run release-safety`, so no UAT suite is left as a manual step.

Fix the root cause, never suppress warnings, advisories, or failing tests, and never edit a test or gate to force a pass. A red gate blocks that update cleanly: leave it unmerged, name the failing gate and its exit code in the report (`evaluateGateResults` in the script encodes this: any non-zero exit blocks, never escalates), and keep the artifacts when a gate leaves them. Do not ask the operator whether to proceed; there is no approval branch.

**Baseline failures are repaired or owned, never parked.** Before blaming a wave, reproduce a red gate on pristine `origin/dev` with the wave changes absent (stash them or use a clean worktree). If the gate is red there too, it is a baseline failure with a 24h `baseline-gate-blocker` SLO. When the fix fits this run, make the baseline repair in the same run with tests for the repaired behavior, land it, rebase the wave on it, rerun the full chain, and land the wave; the 2026-12-22 `whats-new` empty-`[Unreleased]` repair is that shape. When the fix does not fit, record the blocked update through `retryContinuation` in `scripts/update-sweep.mjs`'s report (`Automation owner: focus-board update sweep (auto_5obfbtii6ps)`, `Retry: next scheduled run (cron 30 5 * * * America/New_York)`, `operator action: none`) and persist the gate with `node scripts/update-sweep.mjs record-blocker --gate <gate> --item <update-id> --detail "<reason>"`. The next scheduled run re-surveys, sees the persisted blocker and clock, and retries it automatically. Clear the blocker with `clear-blocker` only after the baseline is repaired and the update lands or carries a fresh owned continuation.

## 6. Authority and hard lines

The sweep may merge its own dependency and Dependabot PRs to `dev` once every gate in section 5 is green, and may open PRs for larger migrations. The green deterministic chain is the complete authority; no operator approval is required or requested. It holds no broader authority:

- Never commit to `main` directly; `main` moves only by `git merge --ff-only` after a release. Never move or retag a tag, never cut, tag, or publish a release, never back-edit a published changelog section, never merge a release finalize or re-arm PR, never force-push anything.
- Before touching the main checkout, confirm `git status --porcelain` is empty and `.git/MERGE_HEAD` is absent. If a foreign merge sits in flight, do not barge over it: record the preflight red gate and end the run without operator action.
- Pulling the main checkout forward is always `git fetch && git merge --ff-only origin/dev`; if `--ff-only` refuses, record the divergence as a red gate and end the run. Rebuild and `bb plugin reload focus-board` only when the bundle changed (runtime dependency or shipped code); a devDependency lockfile bump needs neither.
- Any user-facing change gets its `[Unreleased]` changelog bullet, and every landed dependency promotion gets the deterministic `record-promotion` bullet so the nightly release triggers; a sweep that lands no promotion adds none, and docs or scripts still get none.

## 7. Report shape

A quiet no-op run ends with the one short line in section 1. A run with work ends with a readable report containing:

- **Merged:** every PR merged this run with its PR number, head branch, and merge commit; which Dependabot PR it was or which wave.
- **SLO table and overdue items:** the class table with active and overdue counts, every active item's first-seen clock and status, and an `Overdue items — retry or repair now` section naming each overdue item and how long it is overdue with the automation owner and next retry. When an overdue item exists the report is mandatory and the quiet no-op is suppressed.
- **Still open and why:** every Dependabot PR or wave PR left open, the failing gate or migration, and the exit code or reason. A blocked item is reported as a blocked red gate with its continuation fields and persisted SLO clock, never as a question awaiting operator approval.
- **Gate exit codes:** `npm test`, `npm run typecheck`, `npm run build`, `npm run gates`, and `npm run release-safety` when run, plus `npm run style-review -- --gate` for every breaking migration (naming its exit code: 1 SHOT-BROKEN, 2 UNAVAILABLE, 3 UNVERIFIED), plus any UAT suite.
- **Baseline repairs:** any baseline gate repaired in this run, the failing baseline test or gate, what changed to repair it, and the rerun exit codes.
- **Before and after counts:** the audit vulnerability total and the outdated package count (and per-kind counts) from the JSON survey before the run and after the final merge.
- **Follow-ups and continuations:** every update deliberately left, each with its current version, blocking reason, whether it is pinned, breaking, or a deferred migration, its persisted SLO class and first-seen clock, and its mandatory automation fields: `Automation owner: focus-board update sweep (auto_5obfbtii6ps)` and `Retry: next scheduled run (cron 30 5 * * * America/New_York)`, with `operator action: none`. Use `retryContinuation`/`describeContinuation` from `scripts/update-sweep.mjs`; a follow-up without an automation owner or durable SLO state is an incomplete report.

The sweep sends no notifications: Focus Board's ntfy channel is disabled by operator ruling. Do not add a notification step.

## 8. When a step fails

Stop at the first failure that cannot be fixed inside the same change, leave the tree clean, and record the step and its reason (`update-sweep:<step>:<reason>` for the script, or the gate's own exit code and failing test) in the thread. A red gate is a clean block and a recorded failure, not an operator escalation: never ask whether to proceed or wait for approval. Do not retry around a failure, do not hand-edit past a red gate, and never fabricate a green result. Commit or stash nothing halfway: either the wave passes and lands, or the tree returns to `origin/dev` clean and the report names the blocker. A migration, unpatchable advisory, or baseline gate that cannot be fixed in this run becomes a continuation in the report with its scheduled automation owner, next retry, and durable SLO clock; a baseline gate is also persisted with `record-blocker`, with no approval request.

## 9. What the driver will and will not do

- It reads and writes the durable SLO state outside the checkout (default `~/.local/state/focus-board/update-sweep-slo.json`, override with `UPDATE_SWEEP_STATE_FILE` or `--state`), so first-seen clocks, baseline blockers, staleness, and overdue-by amounts survive fresh worktrees. `--dry-run` reads the state but writes nothing.
- It computes the SLO table, overdue list, and quiet-no-op suppression deterministically; it does not run `npm test`, `npm run typecheck`, `npm run build`, `npm run gates`, `npm run release-safety`, or the breaking-migration `npm run style-review -- --gate` itself. The scheduled automation runs them through the gate chain in section 5 and pastes their exit codes. None of them is an operator step and none waits for approval.
- It does not apply updates or merge pull requests. It reports the plan and classifies PRs; the agent runs the waves, repairs or retries overdue items where the gates allow, and performs the merges.
- `record-promotion --promoted <name>@<from>-><to>` writes and folds the deterministic `#### Dependencies` `[Unreleased]` bullet and its generated module, and prints the plan under `--dry-run`. It never writes a bullet for blocked or held-back updates.
- It does not judge a migration or write a user-facing behavior bullet.
- It does not notify. Focus Board's ntfy channel is disabled, and overdue handling never sends a notification.
