---
title: Dependency internalization order
status: proposed
updated: 2026-12-30
tags: [dependencies, supply-chain, security, plan]
---

# Dependency internalization order

Evaluation only. Nothing in this document replaces, removes, or upgrades a dependency. Each wave is a separate future change with its own pull request and gates.

## 1. Verdict

Focus Board declares 36 direct npm dependencies: 6 in `dependencies` and 30 in `devDependencies`. The lockfile has 276 package entries. On this macOS checkout `npm ci` installed 250 packages plus the root project, `npm audit` reported 0 vulnerabilities, and the production dependency closure is 18 package entries (6 direct plus 12 transitive). The `npm ls --omit=dev` tree lists 24 installed entries because peer React packages and their types are installed alongside that closure.

Deletion buys the most supply-chain reduction for the least risk. Fourteen declared direct dependencies have no import anywhere in the tree, and the only consumer of the production `@radix-ui/react-checkbox` dependency is a dead UI component that nothing imports. Deleting those items removes 15 direct dependencies, 82 lockfile entries, and 47.1 MB of installed files without changing shipped behavior.

Two small production dependency groups are then worth internalizing: `@radix-ui/react-slot` and the two Hugeicons packages. After those replacements, the production closure drops from 18 package entries to 3 (`better-sqlite3`, `node-addon-api`, and `zod`), and total installed files fall by 135.3 MB. Two development utilities, `clsx` and `class-variance-authority`, are cheap to internalize too. Both are already supplied by bb runtime slots, so replacing them changes install surface only and does not shrink the plugin bundle.

`@get-bb/plugin-sdk`, `better-sqlite3`, `zod`, `@radix-ui/react-dialog`, `tailwind-merge`, and the test, browser automation, compiler, and type packages stay third-party. Replacing them would trade a small install or manifest saving for large correctness, accessibility, or maintenance risk.

| Stage | Direct dependencies | Production closure entries | Lockfile entries | Installed files removed |
|---|---|---|---|---|
| Baseline | 36 (6 production, 30 development) | 18 | 276 | 0 MB |
| After Wave 1: unused deletion, dead checkbox, internal Slot | 20 (4 production, 16 development) | 5 | 194 | 47.1 MB |
| After Wave 2: internal Hugeicons, clsx, and cva | 16 (2 production, 14 development) | 3 | 190 | 135.3 MB |

The numbers are computed from `package.json` and `package-lock.json` and from actual file bytes in `node_modules`. Lockfile entries include optional platform packages and peer entries that are not downloaded on every platform. Installed production entries from `npm ls --omit=dev` can differ from the lockfile closure because npm installs peer dependencies such as `react` and `@types/react`.

## 2. Evidence and method

- Baseline commit: `a15632a8` on `dev`, which matched `origin/dev` when the evaluation started. A separate wallpaper commit, `099551ce`, landed on `origin/dev` during the evaluation and changed neither `package.json` nor `package-lock.json`.
- Commands run: `npm ci`, `npm ls --all`, `npm ls --omit=dev --all`, `npm audit --json`, `npm run build`, and import searches with `rg` across `app.tsx`, `server.ts`, `components/`, `lib/`, `hooks/`, `scripts/`, and `tests/`.
- Build output on this checkout: `dist/app.js` 483,022 bytes, `dist/server.js` 301,302 bytes, `dist/app.css` 234,178 bytes, and two app chunks totaling 97,634 bytes. `dist/` is gitignored and was inspected but not modified in this change.
- Bundle evidence: `dist/app.meta.json` declares eight runtime slots supplied by bb: `classVarianceAuthority`, `clsx`, `jsxRuntime`, `pluginSdkApp`, `radixDialog`, `react`, `reactDom`, and `tailwindMerge`. A runtime slot is a package the bb host provides to the plugin bundle at load time, so that package's implementation is not bundled by the plugin. `dist/server.js.map` lists zod modules in the server bundle, and `dist/server.js` imports `better-sqlite3` as an external native module.
- Size method: installed size is the sum of file byte lengths under each installed package directory, not disk block usage. `du` reports 411 MB for `node_modules` because of block overhead; the actual file bytes are 316.1 MB.
- Registry checks: package license, repository, locked version, latest version, and last registry modification were read from `node_modules` manifests and the npm registry on 2026-12-30. Locked versions are current unless noted in the tables.
- Advisory history found in the repo: the current lockfile audits clean in both trees. `docs/certifications/2026-10-05-1-0-0-release-readiness-thr_sk2wjstqb6.md` records a dev-tree `source-map-js` advisory through the jsdom and vite chains, fixed by a lockfile bump. `scripts/security-gates.mjs` records a withdrawn `picomatch` advisory on the dev toolchain. Commit `b9458839` bumped `ws` to 8.23.4 for a dev-tree advisory; `ws` is a puppeteer-core transitive.

### Terms used in this document

- **Direct dependency**: a package named in `package.json`.
- **Transitive dependency**: a package installed only because another package depends on it.
- **Declared closure**: the direct package plus every package reachable through declared `dependencies` and `optionalDependencies`. It does not follow peer dependencies that npm auto-installs, so `react`, `react-dom`, and vitest's peer `vite` chain are called out separately.
- **Production closure**: the declared closure of the six packages in `dependencies`.
- **Lockfile entry**: one package path in `package-lock.json` `packages`, including optional platform-specific packages that may not install on this machine.

## 3. Threat surface map

- **Wallpaper, Openverse, and Picsum fetches**: handled by project code in `lib/openverse.ts`, `components/wallpaper-presets.ts`, and `components/wallpaper-picker.tsx` with browser `fetch` and audited URL pinning. No third-party HTTP client, image library, or network SDK is involved. The Openverse client has its own security audit in `docs/security-audit-2026-10-10-openverse-client.md`; there is no dependency here to internalize.
- **Markdown rendering**: thread messages are rendered by bb's host `ThreadChat` component through the SDK. Changelog and What's-new parsing are project code in `lib/changelog-markdown.ts` and `lib/unreleased-changelog.ts`. There is no markdown package in the tree.
- **Icons**: `@hugeicons/core-free-icons` and `@hugeicons/react` feed `components/ui/icon.tsx`, `icon-extended.tsx`, and `icon-registry.ts`. The tree has 172 import lines covering 165 distinct icon modules whose raw module source totals 150,039 bytes. This is the main shipped third-party code and asset surface.
- **State and persistence**: bb plugin metadata, RPC state, and browser storage are handled by project helpers and the SDK. The only database access is a read-only SQLite lookup of the official GitHub plugin cache through `better-sqlite3` in `lib/tracker-status.ts`. There is no third-party state library.
- **Date and time**: native `Date` and `Intl` support only. There is no date library; `luxon` appears only because the unused `cron-parser` dependency pulls it.
- **Charts and visualization**: the board, dot grids, and wallpaper viewport use CSS, inline SVG, and canvas in project code. There is no chart library.
- **Popover and focus primitives**: menus use the project's `components/menu-popover.tsx`; the compact dialog and drawer shell live in `components/ui/responsive-overlay.tsx`. Radix Dialog is used in `components/ui/dialog.tsx` for the desktop modal and is supplied by the host `radixDialog` slot. Radix Checkbox has only a dead wrapper. Radix Slot is a direct production dependency used in three files.
- **Animation**: CSS transitions, keyframes, and Web Animations API calls in project code. There is no animation library; `sonner` and `vaul` are unused.
- **Testing and browser automation**: `vitest`, `jsdom`, `@testing-library/react`, `fast-check`, and `puppeteer-core` are development only. `puppeteer-core` drives the system Chrome through scripts and does not download a browser. `jsdom` and `vitest` pull the largest and most advisory-prone development trees.
- **Build tooling**: `bb plugin build` compiles server and app bundles and substitutes host runtime slots. `typescript` is the only direct compiler dependency. `vitest` brings the peer-installed `vite`, `rolldown`, and `lightningcss` chain for tests.

## 4. Direct dependency inventory

### 4.1 Production dependencies

| Package and range | Locked | Imports and scope | Shipped effect | Installed size | Declared transitive | License, cadence, risk notes | Verdict |
|---|---|---|---|---|---|---|---|
| `@hugeicons/core-free-icons` `^4.3.4` | 4.5.2 | `components/ui/icon.tsx`, `components/ui/icon-extended.tsx`; 172 import lines, 165 distinct modules | Bundled in `app.js`; 147 path definitions appear in the bundle | 88.13 MB | 0 | MIT. Hugeicons repository; registry modified 2026-12-27; one listed maintainer. No network use. Largest install footprint and vendor code in the shipped bundle. No advisory in current audit. | Replace in Wave 2 |
| `@hugeicons/react` `^1.1.6` | 1.1.11 | `components/ui/icon.tsx`, `components/ui/icon-registry.ts` | Bundled in `app.js` as the SVG renderer | 0.04 MB | 0 | MIT. Peer `react`. Registry modified 2026-12-10. No network use. No advisory in current audit. | Replace in Wave 2 with the icon renderer |
| `@radix-ui/react-checkbox` `^1.3.7` | 1.4.8 | Only `components/ui/checkbox.tsx`, which nothing imports | None; dead code | 0.11 MB | 12 | MIT. Radix repository; registry modified 2026-12-27; active. No network use. No advisory in current audit. | Delete dead file and dependency in Wave 1 |
| `@radix-ui/react-slot` `^1.3.0` | 1.5.6 | `components/ui/button.tsx`, `components/ui/dialog.tsx`, `components/ui/responsive-overlay.tsx` | Bundled in `app.js` | 0.06 MB | 2 | MIT. Radix repository; registry modified 2026-12-27; active. No network use. No advisory in current audit. | Replace in Wave 1 |
| `better-sqlite3` `^13.0.0` | 13.2.0 | `lib/tracker-status.ts`; `tests/tracker-status.test.ts`; `tests/update-sweep.test.ts` mentions it in fixture text only | External `import` in `server.js`; native addon is not bundled | 27.85 MB (plus `node-addon-api` 0.42 MB) | 1 | MIT. WiseLibs repository; registry modified 2026-11-14; engines `node >=22`. Lockfile marks `hasInstallScript: true`; `allowScripts` approves `better-sqlite3@13.2.0`. Local file only, no network service. No advisory in current audit. | Keep third-party |
| `zod` `^4.3.6` | 4.6.7 | `server.ts` RPC contracts, `lib/workspace-open.ts` daemon schemas, type-only inference in `components/workspace-open-menu.tsx`; 215 schema-building call sites across those files | Bundled in `server.js`; app bundle drops the type-only import | 6.15 MB | 0 | MIT. colinhacks repository; registry modified 2026-12-12; active. No network use. Validation boundary named by the security audits. No advisory in current audit. | Keep third-party |

Production closure detail: the 6 production direct packages expand to 18 lock entries. `@hugeicons/core-free-icons` and `zod` add no transitive packages. `@hugeicons/react` adds no declared transitive package. `@radix-ui/react-checkbox` adds 12 transitive packages, and 9 of those are unique to it once `@radix-ui/react-slot` remains. `@radix-ui/react-slot` adds 2 transitive packages. `better-sqlite3` adds `node-addon-api`.

### 4.2 Development dependencies that are used

| Package and range | Locked | Imports and scope | Shipped effect | Installed size | Declared transitive | License, cadence, risk notes | Verdict |
|---|---|---|---|---|---|---|---|
| `@get-bb/plugin-sdk` `^0.6.341` | 0.6.348 | 202 files: 37 shipped, 161 tests, 3 scripts, 1 other | Host contract and `pluginSdkApp` runtime slot; the plugin does not bundle the SDK implementation | 10.72 MB | 11 | MIT. First-party bb repository `get-bb/bb`; registry modified 2026-12-30; latest is 0.6.357. Pulls `@tanstack/react-query`, `@tanstack/query-core`, `valibot`, `zod`, `cross-spawn`, and type packages. No advisory in current audit. | Keep; host contract |
| `@radix-ui/react-dialog` `^1.1.19` | 1.3.8 | `components/ui/dialog.tsx` (desktop modal path; six consumer modules) | Host `radixDialog` runtime slot supplies implementation; plugin has a small shim | 0.20 MB | 23 | MIT. Radix repository; registry modified 2026-12-27; active. Focus trap, portal, escape handling, and ARIA come from this primitive. No advisory in current audit. | Keep; host-provided accessibility primitive |
| `@testing-library/react` `^16.3.3` | 16.3.3 | 148 test files | Not shipped | 0.34 MB | 1 | MIT. testing-library repository; registry modified 2026-08-27; mature. Peer React. No advisory in current audit. | Keep third-party |
| `@types/better-sqlite3` `^9.0.0` | 9.6.0 | Type declarations for `better-sqlite3`; `tsc --noEmit` | Not shipped | 0.01 MB | 2 | MIT. DefinitelyTyped; registry modified 2026-10-04. Matches the peer range of `@get-bb/plugin-sdk`. No advisory in current audit. | Keep third-party |
| `@types/node` `^22.0.0` | 22.20.8 | `tsconfig.json` `types: ["node"]`; script and test typing | Not shipped | 2.44 MB | 1 | MIT. DefinitelyTyped; registry modified 2026-12-10; latest is 26.6.12, outside the `^22` range. No advisory in current audit. | Keep third-party |
| `@types/react` `^19.0.0` | 19.3.4 | React types for TSX and host slot typing | Not shipped | 0.41 MB | 1 | MIT. DefinitelyTyped; registry modified 2026-12-14. Lockfile has no `dev` flag because Radix and the SDK require it as a peer; it appears in `npm ls --omit=dev` but emits no runtime code. No advisory in current audit. | Keep third-party |
| `@types/react-dom` `^19.0.0` | 19.3.0 | React DOM types for TSX | Not shipped | 0.03 MB | 0 | MIT. DefinitelyTyped; registry modified 2026-10-04. Peer of Radix and Testing Library; same lockfile note as `@types/react`. No advisory in current audit. | Keep third-party |
| `class-variance-authority` `^0.7.1` | 0.7.1 | `components/ui/button.tsx` only | Host `classVarianceAuthority` runtime slot; not bundled | 0.02 MB | 1 (`clsx`) | Apache-2.0. joe-bell/cva; last publish 2024-11-26; stable but dormant. No network use. No advisory in current audit. | Internalize in Wave 2 with `clsx` |
| `clsx` `^2.1.1` | 2.1.1 | `lib/utils.ts` only | Host `clsx` runtime slot; not bundled | 0.01 MB | 0 | MIT. lukeed/clsx; registry modified 2026-09-18. Tiny input flattener. No network use. No advisory in current audit. | Internalize in Wave 2 |
| `fast-check` `^5.0.1` | 5.0.1 | `tests/property-parsers.test.ts`, `tests/property-rank.test.ts` | Not shipped | 0.48 MB | 1 | MIT. dubzzz/fast-check; registry modified 2026-12-17; active. Engines `node >=22.12`. No advisory in current audit. | Keep third-party |
| `jsdom` `^29.1.1` | 29.1.1 | `@vitest-environment jsdom` in 176 test files | Not shipped | 7.03 MB | 38 | MIT. jsdom repository; registry modified 2026-12-13; latest is 31.3.0. Pulls the DOM emulation tree including `parse5`, `tough-cookie`, `undici`, `lru-cache`, `css-tree`, and `tldts`. Repo history includes a `source-map-js` advisory through the jsdom/vite chain. No current audit finding. | Keep third-party |
| `puppeteer-core` `^25.12.0` | 25.19.0 | 121 files under `scripts/` plus one test helper | Not shipped; drives system Chrome against local harness | 6.47 MB | 24 | Apache-2.0. puppeteer repository; registry modified 2026-12-17; latest is 26.3.0. Pulls `chromium-bidi`, `devtools-protocol`, `ws`, and `@puppeteer/browsers`. `ws` needed the 8.23.4 advisory bump in commit `b9458839`. No current audit finding. | Keep third-party |
| `tailwind-merge` `^3.4.0` | 3.7.3 | `lib/utils.ts` only | Host `tailwindMerge` runtime slot; not bundled | 1.11 MB | 0 | MIT. dcastil/tailwind-merge; registry modified 2026-12-02; active. Handles Tailwind conflict resolution used by every `cn()` call. No network use. No advisory in current audit. | Keep third-party |
| `typescript` `^5.7.0` | 5.9.3 | `tsc --noEmit` via `npm run typecheck` | Not shipped | 23.63 MB | 0 | Apache-2.0. Microsoft TypeScript; registry modified 2026-12-17; latest is 7.1.2. Compiler and type checker. No network use. No advisory in current audit. | Keep third-party |
| `vitest` `^5.0.1` | 5.1.2 | Test runner for 293 test files and 2 scripts | Not shipped | 2.90 MB | 22 declared, plus peer-installed Vite chain | MIT. vitest-dev/vitest; registry modified 2026-12-16; active. Auto-installs peer `vite` 8.4.4, `rolldown` 1.5.1, platform `@rolldown/binding-darwin-arm64`, `lightningcss`, and optional `fsevents`. The Vite chain adds about 35 MB on macOS. No current audit finding. | Keep third-party |
| `yaml` `^2.9.1` | 2.9.1 | `scripts/release-pipeline/plan.mjs`, `scripts/uat/run.mjs`, `tests/uat-load-conditions.test.ts` | Not shipped; parses release storyboards and UAT suites | 0.69 MB | 0 | ISC. eemeli/yaml; registry modified 2026-09-11; active. Parser handles untrusted manifest text at the release boundary. No network use. No advisory in current audit. | Keep third-party |

### 4.3 Unused direct dependencies

All 14 packages below are in `devDependencies`, have zero imports or require calls in the repository outside `package.json` and `package-lock.json`, and have no shipped effect. Deleting them removes 79 lockfile entries (the 14 direct packages plus 65 transitive packages), 14 direct dependencies, and 46.9 MB of installed files.

| Package and range | Locked | Installed size | Declared transitive | License and cadence | Why it is unused | Action |
|---|---|---|---|---|---|---|
| `@pierre/diffs` `^1.2.9` | 1.7.3 | 12.76 MB | 52, including `shiki`, `@shikijs/langs`, `@pierre/highlights`, `diff`, `hast-util-to-html`; closure is 53 packages and 36.8 MB | Apache-2.0; registry modified 2026-12-08; no repository URL in package manifest | Zero imports. Left over from a diff-rendering direction the board never used. | Delete in Wave 1 |
| `@radix-ui/react-alert-dialog` `^1.1.19` | 1.2.8 | 0.07 MB | 24 | MIT; Radix; modified 2026-12-27 | Zero imports. Dialogs use the host `radixDialog` slot path instead. | Delete in Wave 1 |
| `@radix-ui/react-context-menu` `^2.3.3` | 2.5.3 | 0.17 MB | 35 | MIT; Radix; modified 2026-12-27 | Zero imports. Card and lane menus use the project's `menu-popover.tsx`. | Delete in Wave 1 |
| `@radix-ui/react-dropdown-menu` `^2.1.20` | 2.3.3 | 0.14 MB | 35 | MIT; Radix; modified 2026-12-27 | Zero imports. No dropdown component in the tree uses it. | Delete in Wave 1 |
| `@radix-ui/react-hover-card` `^1.1.19` | 1.3.3 | 0.10 MB | 20 | MIT; Radix; modified 2026-12-27 | Zero imports. | Delete in Wave 1 |
| `@radix-ui/react-menubar` `^1.1.20` | 1.3.3 | 0.18 MB | 35 | MIT; Radix; modified 2026-12-27 | Zero imports. | Delete in Wave 1 |
| `@radix-ui/react-navigation-menu` `^1.2.18` | 1.4.8 | 0.41 MB | 16 | MIT; Radix; modified 2026-12-28 | Zero imports. | Delete in Wave 1 |
| `@radix-ui/react-popover` `^1.1.19` | 1.5.1 | 0.26 MB | 31 | MIT; Radix; modified 2026-12-27 | Zero imports. Popovers use the project menu implementation. | Delete in Wave 1 |
| `@radix-ui/react-select` `^2.3.3` | 2.5.3 | 0.53 MB | 33 | MIT; Radix; modified 2026-12-28 | Zero imports. Native inputs and custom menus are used instead. | Delete in Wave 1 |
| `@radix-ui/react-tooltip` `^1.2.12` | 1.5.3 | 0.24 MB | 22 | MIT; Radix; modified 2026-12-27 | Zero imports. Hover labels use `title` or the project popover. | Delete in Wave 1 |
| `cron-parser` `^5.5.0` | 5.12.1 | 0.17 MB | 1 (`luxon`, 4.59 MB) | MIT; modified 2026-12-27 | Zero imports. No plugin code parses cron expressions or uses this package. | Delete in Wave 1 |
| `hono` `^4.11.9` | 4.13.28 | 1.32 MB | 0 | MIT; modified 2026-12-30 | No import. The string appears only in a fake lockfile fixture inside `tests/update-sweep.test.ts`. | Delete in Wave 1 |
| `sonner` `^1.7.4` | 1.7.4 | 0.27 MB | 0 | MIT; modified 2026-08-09; latest is 2.0.8 | Zero imports. Notifications use the board banner and host surfaces. | Delete in Wave 1 |
| `vaul` `^1.1.2` | 1.1.2 | 0.18 MB | 24, sharing most of the Radix dialog tree | MIT; last publish 2024-12-14; latest is still 1.1.2 | Zero imports. Mobile sheets are implemented in `responsive-overlay.tsx`. | Delete in Wave 1 |

### 4.4 Major transitive dependencies

Closure sizes are not additive across rows because packages such as `zod` and the Radix utilities are shared. Sizes are installed file bytes on macOS.

| Transitive package or group | Installed size | Pulled in by | Risk or bulk note | Disposition |
|---|---|---|---|---|
| `@shikijs/langs` 9.55 MB, `@pierre/highlights` 6.45 MB, `@shikijs/themes` 1.59 MB, `oniguruma-to-es` 1.00 MB, `shiki` 0.61 MB, `diff` 0.62 MB, `hast-util-to-html` and its helpers | About 36.8 MB across 53 packages with `@pierre/diffs` | `@pierre/diffs` only | Largest unused dev closure; syntax-highlighting grammars and markdown-to-HTML helpers that never execute. | Deleted with `@pierre/diffs` in Wave 1 |
| `chromium-bidi` 9.41 MB, `devtools-protocol` 3.76 MB, `ws` 0.16 MB, `@puppeteer/browsers` 0.47 MB, `typed-query-selector`, `webdriver-bidi-protocol` | 27.4 MB across 25 packages with `puppeteer-core` | `puppeteer-core` | Browser automation protocol stack, dev-only. `ws` already required this month's advisory bump (`b9458839`). | Keep; dev-only, replace with Playwright would be another large dev dependency |
| `@tanstack/query-core` 3.97 MB, `@tanstack/react-query` 1.84 MB, `valibot` 1.89 MB, `@valibot/to-json-schema`, `cross-spawn` | 24.8 MB closure including shared `zod` and type peers | `@get-bb/plugin-sdk` | The plugin imports none of these directly; they are the SDK package's declared dependencies. Required for SDK types and build/runtime test doubles. | Keep; host contract |
| `lru-cache` 3.33 MB, `tldts` 2.92 MB, `undici` 1.67 MB, `css-tree` 1.36 MB, `tough-cookie` 0.76 MB, `mdn-data` 0.73 MB, `@asamuzakjp/css-color` 0.73 MB, `@bramus/specificity` 0.72 MB, `parse5` 0.39 MB, plus the rest of the DOM emulation tree | 22.8 MB across 39 packages with `jsdom` | `jsdom` | Dev-only DOM implementation; repo history includes a `source-map-js` advisory through the jsdom and vite chains. | Keep; dev-only, browser emulation is not a sensible internal build |
| `vite` 2.61 MB, `rolldown` 1.07 MB, `@rolldown/binding-darwin-arm64` 21.82 MB, `lightningcss` 0.51 MB, `lightningcss-darwin-arm64` 8.55 MB, optional `fsevents` 0.17 MB | About 35 MB on macOS | `vitest` peer chain | Platform-specific native binaries for the test transform pipeline. `fsevents` install script is blocked by the machine's approval gate during `npm ci`; its warning is non-fatal. | Keep; dev-only |
| `@radix-ui/utils` 0.36 MB plus `react-remove-scroll`, `react-remove-scroll-bar`, `aria-hidden`, `use-callback-ref`, `use-sidecar`, and the Radix internal hook packages | Shared across Radix packages; `@radix-ui/react-dialog` closure is 24 packages and 1.6 MB | `@radix-ui/react-dialog` (dev), and all unused Radix packages plus `vaul` before deletion | Most of the Radix internal tree disappears with the unused packages and the dead checkbox. What remains is the host-slot dialog's dev install. | Keep only the dialog slot package after Wave 1 |
| `@babel/runtime` 1.11 MB | `@testing-library/react` | Testing Library helper runtime, dev-only. | Keep |
| `node-addon-api` 0.42 MB | `better-sqlite3` | Header-only C++ addon helper; required by the native SQLite binding. | Keep with `better-sqlite3` |
| `react` 0.73 MB, `react-dom` 8.06 MB, `scheduler` 0.28 MB, `csstype` 1.25 MB, `@types/react` 0.41 MB, `@types/react-dom` 0.03 MB | Peer-installed for `@get-bb/plugin-sdk`, Radix, Hugeicons, and the SDK type package | Host runtime slots cover `react` and `reactDom`; these are installed for types and local tests, not bundled as third-party bytes. | Keep; host peers |

## 5. Prioritized replacement waves

### Wave 1, now: deletions and the Radix Slot primitive

These three items have the best risk reduction per unit of effort. The first two delete unused code with no behavior change. The third is a small, well-bounded replacement in three files.

#### 1. Delete the 14 unused direct dependencies

Rationale: zero imports means zero runtime risk and the largest single package reduction. This removes 14 direct dependencies, 79 lockfile entries, and 46.9 MB. It also drops `@pierre/diffs` (53 packages and 36.8 MB) and `cron-parser` (`luxon`) before anyone spends effort reviewing their code.

Concrete first step: write one manifest-only PR that removes the 14 entries from `devDependencies`, regenerates `package-lock.json`, and proves zero references with `rg` for each package name across source, tests, and scripts. Acceptance: `npm ls` resolves cleanly, lockfile entries drop from 276 to 197, `npm audit` stays at 0, and `dist/app.js` and `dist/server.js` hashes match the pre-change build. No source file changes, no changelog bullet, no reload.

#### 2. Delete dead `components/ui/checkbox.tsx` and `@radix-ui/react-checkbox`

Rationale: `components/ui/checkbox.tsx` is the only importer of the production checkbox dependency and nothing imports that component. The card's actual done control is a custom icon button in `components/thread-card.tsx`. Deleting the file and removing the production dependency removes 1 direct dependency and 10 package entries from the production closure (18 to 8) with zero user-visible change.

Concrete first step: confirm `rg "ui/checkbox|CheckboxPrimitive|from.*checkbox" components app.tsx hooks lib tests` returns only the dead file, delete that file, remove `@radix-ui/react-checkbox` from `dependencies`, regenerate the lockfile. Acceptance: `npm test`, `npm run typecheck`, `npm run build`, and `npm run gates` pass; `npm ls --omit=dev` drops the checkbox tree; bundle hashes stay unchanged because the file was already tree-shaken out of the app bundle. Note that `components/ui/card.tsx` is also dead project code, but it has no dependency impact and can be handled in a separate cleanup.

#### 3. Internalize `@radix-ui/react-slot`

Rationale: `Slot` is a small prop-merging clone element used in `button.tsx`, `dialog.tsx`, and `responsive-overlay.tsx` for `asChild`. Replacing it removes a production direct dependency and 2 transitive packages (production closure 8 to 5 after the dead checkbox deletion) with no visual change. The Radix internal slot packages remain in the dev tree because `@radix-ui/react-dialog` still depends on them, so the lockfile count does not shrink here. Production cleanliness and one less runtime implementation in the bundle are the gain.

Internal replacement shape: a `components/ui/slot.tsx` module (about 80 to 120 lines) exporting `Slot`, with the same prop contract the three call sites use. It must accept one valid React element child, merge slot props with child props so child values win except for composed event handlers (child handler first, then slot handler), join `className`, merge `style`, concatenate `aria-describedby`, and merge refs through a `useComposedRefs` helper. Throw loudly on zero or multiple children, matching the Radix behavior the existing code relies on. `Slottable` is not used in this repo and can be omitted unless a later consumer needs it.

Tests and UAT: new unit tests in `tests/ui-slot.test.tsx` for single-child enforcement, ref composition, event ordering, class and style merging, and `aria-describedby`. Existing button, dialog, and responsive overlay tests stay green. Run `npm test`, `npm run typecheck`, `npm run build`, `npm run gates`, and the dialog-heavy UAT suites `npm run uat -- tests/manual/uat-settings-mobile.yaml` and `npm run uat -- tests/manual/uat-autotitle.yaml`. Compare `dist/app.js` bytes; expect a small change of a few kilobytes or less.

Blockers and risk: low. The main trap is event ordering and ref forwarding for `asChild` triggers; the unit tests cover both. No dependency on the host dialog changes because the internal Slot only replaces the direct imports, while Radix Dialog's own internal Slot remains host-supplied.

### Wave 2, next: icon assets and the two tiny development utilities

#### 4. Internalize Hugeicons as project-owned SVG assets

Rationale: the two Hugeicons packages are production direct dependencies, consume 88.17 MB of installed files (28 percent of the whole `node_modules` byte size), and run a third-party React renderer in the shipped bundle for 165 distinct icon modules. Icons are static path data, so this is the best next risk reduction after the deletions. The bundle will not get dramatically smaller because the path data is still shipped; the raw imported ESM icon source is 150,039 bytes today. The win is two production packages, the 88 MB install footprint, and ownership of the renderer. If the project wants to shrink the bundle too, the same change can drop unused or duplicate icon variants while touching the manifest.

Internal replacement shape: keep the existing `Icon` public API and `IconSvgElement` tuple shape, but replace `HugeiconsIcon` with a local `components/ui/icon-svg.tsx` renderer (about 60 to 90 lines) that turns the tuple into `svg` elements with the same `viewBox`, `fill`, `stroke`, `aria-hidden`, and `data-icon` behavior. Move the 165 imported path definitions into project files under `components/ui/icons/` (base and extended sets, preserving the existing lazy-loaded extended split in `icon-extended.tsx` and `icon-registry.ts`). The expected source is about 150 KB of path data plus roughly 100 lines of registry and renderer code. If path data is copied from the MIT Hugeicons package, keep a short attribution header and license notice in the icon data file; redrawing the handful of brand-specific glyphs avoids even that notice. `FocusBoardLaneEyeIcon` is already project-owned inline data and stays as is.

Tests and UAT: a unit test that every `ICON_NAMES` entry resolves to a non-empty definition and renders an `svg` with `data-icon`, plus the existing `tests/brand-icon.test.ts`, `tests/thread-card-done-checkbox.test.tsx`, `tests/thread-pane-header-board-menu.test.tsx`, and icon-related component tests. Run `npm test`, `npm run typecheck`, `npm run build`, `npm run gates`, then `npm run uat` suites that exercise visually dense surfaces (`uat-chip-placement.yaml`, `uat-settings-mobile.yaml`, `uat-whats-new.yaml`) and the release screenshot or `npm run style-review` check before shipping. Compare app bundle bytes and confirm `data-icon` and `aria-hidden` attributes match the current DOM.

Effort and risk: medium, roughly one to two days including visual verification. No blockers. Visual parity is the main risk; the existing icon names and tuple data make mechanical migration straightforward. Removing the packages also removes `@hugeicons/react`'s React peer requirement from the production tree.

#### 5. Internalize `clsx` and `class-variance-authority`

Rationale: both are tiny, pure development utilities; `clsx` is 25 lines of class name flattening in effect, and `class-variance-authority` is used only for the Button variants in `components/ui/button.tsx`. Both are supplied by bb runtime slots, so the current bundle only carries tiny shims and replacing them does not change bundle bytes. Replacing them removes 2 direct dev dependencies and 2 lockfile entries, and removes the dormant 2024 CVA package from the manifest. Do this with `clsx` and `cva` together because CVA depends on `clsx`; replacing only one leaves the other in the lockfile.

Internal replacement shape: rewrite `lib/utils.ts` `cn()` with a local `toClassName` flattener that handles strings, numbers, booleans, nullish values, arrays, and plain object maps like `clsx` does, then passes the result to the existing host `tailwind-merge` slot. Replace Button's `cva` call with a small local variant helper in `components/ui/button.tsx` or `lib/cva.ts` (about 50 to 80 lines) typed for the two existing variant axes (`variant` and `size`) plus `defaultVariants`. Do not try to replace `tailwind-merge`; class conflict resolution has hundreds of Tailwind rules and stays on the host slot.

Tests and UAT: unit tests for truthy and falsy inputs, nested arrays, object maps, and Tailwind conflict merging in `tests/ui-utils.test.ts`; existing component tests cover Button rendering and `buttonVariants` consumers. Run `npm test`, `npm run typecheck`, `npm run build`, and `npm run gates`. Bundle output is expected to stay byte-comparable apart from minor shim differences. Risk is low; effort is about half a day.

### Wave 3, later and trigger-gated

No work is scheduled here now. These items become candidates only when their trigger fires.

- `better-sqlite3` to Node's built-in `node:sqlite`: not an internal implementation, and only viable if the supported bb engine floor guarantees a Node release with a stable `node:sqlite` API on every install. The read-only, file-must-exist, and fail-soft contract in `lib/tracker-status.ts` and its tests must be preserved. Current `engines.bb` is `>=0.43` and the README states Node 18 or newer, while better-sqlite3 13 requires Node 22, so the compatibility window is not settled.
- `yaml`: keep unless release storyboards and UAT suites move off YAML. Hand-written YAML parsing would create a correctness and security boundary for no gain.
- `@radix-ui/react-dialog`: keep while bb provides the `radixDialog` runtime slot. If that slot is ever removed, replacing focus trapping, portal handling, escape behavior, and ARIA modal semantics is a large accessibility project, not a utility rewrite.
- `tailwind-merge`: keep while bb provides the `tailwindMerge` runtime slot. Internalizing it would require maintaining the Tailwind class conflict table and a large parity test suite.
- `zod`: keep. Replacing 215 schema-building call sites with hand-written validators would put the RPC boundary at risk for a 6.15 MB install saving. Revisit only if server bundle size becomes a measured bottleneck and a schema parity test proves equivalence.

## 6. Keep third-party list

| Package or group | Why internalizing is worse | Revisit trigger |
|---|---|---|
| `@get-bb/plugin-sdk` | This is the host contract: 202 files import it, bb supplies the `pluginSdkApp` runtime slot and declarations, and the plugin cannot reimplement or replace the host API. Removing it breaks every plugin surface. | Never; track host releases through the update sweep |
| `better-sqlite3` | Native SQLite engine reading an external cache database. Reimplementing SQLite or its binding is out of scope and security-critical. The package is a single direct native dependency with one header-only transitive package. | Only if Node `node:sqlite` is guaranteed across the engine floor, as Wave 3 notes |
| `zod` | Runtime validation for every plugin RPC and daemon response; the security audits name the zod contracts as the RPC boundary control. Zero transitive dependencies and mature maintenance make internalizing a net risk. | Only with a measured server bundle need plus parity tests |
| `@radix-ui/react-dialog` | Accessibility, focus trap, portal, escape, and modal semantics are browser-critical and subtle; the host supplies the `radixDialog` runtime slot so bundle cost is a shim. | Only if bb removes the `radixDialog` slot |
| `tailwind-merge` | Tailwind class conflict resolution is a large rule table with many edge cases; the host supplies the `tailwindMerge` runtime slot so the bundle cost is a shim. | Only if bb removes the `tailwindMerge` slot |
| `@testing-library/react`, `fast-check` | Mature test utilities, development only. Replacing testing helpers adds test churn for no runtime or bundle benefit. | Never for this project |
| `jsdom` | Browser DOM emulation for 176 test files; internalizing a DOM implementation is infeasible and the package is dev-only. Watch its transitive advisories through the update sweep. | Revisit only if the test suite moves to a lighter environment |
| `puppeteer-core` | Mature browser automation driving system Chrome for 121 scripts and UAT suites; replacing it with another browser automation library is still a large dev dependency. | Reassess only if the automation stack is consolidated anyway |
| `vitest` | Test runner and transform pipeline; replacing it is test infrastructure churn with no supply-chain reduction because any runner pulls a comparable toolchain. | Never for this project |
| `typescript` | The compiler and type checker; internalizing is impossible. | Never |
| `yaml` | Small, zero-transitive, security-relevant parser for release and UAT manifests; hand parser risk exceeds any saving. | Only if YAML manifests are replaced by JSON |
| `@types/better-sqlite3`, `@types/node`, `@types/react`, `@types/react-dom` | Type-only packages with no runtime code; they describe native, Node, and React surfaces. `@types/react` and `@types/react-dom` appear in the lockfile without the `dev` flag because Radix and the SDK declare them as peers, not because they ship. | Never; follow the compiler and SDK peer ranges |
| `react` and `react-dom` peers | Not direct manifest dependencies; bb supplies them through the `react` and `reactDom` runtime slots, and they are installed only for types and tests. | Never; host contract |

No direct dependency provides cryptography, TLS, authentication, or credential handling. Those boundaries live in bb, the browser fetch stack, and the loopback daemon, so no package here needs a keep-for-crypto ruling. If a future feature adds a cryptographic library, it belongs on the keep-third-party list by default.

## 7. First steps and acceptance for the top five

1. **Unused dependency removal spike**: run `rg -n '"<package>"'` for each of the 14 names and the import search across source; delete the manifest entries; run `npm install --package-lock-only` or `npm install` to refresh the lockfile; run `npm test`, `npm run typecheck`, `npm run build`, and `npm run gates`. Record the lock entry count (276 to 197), installed byte count reduction (46.9 MB), and before/after `dist/app.js` and `dist/server.js` hashes. No source edits, no changelog bullet, no reload.
2. **Dead checkbox removal spike**: run `rg -n "ui/checkbox|@radix-ui/react-checkbox|CheckboxPrimitive"` across shipped code and tests, delete `components/ui/checkbox.tsx`, remove the dependency, refresh the lockfile, and run the same four gates. Confirm the production closure drops from 18 to 8 entries and the bundle hashes stay unchanged.
3. **Radix Slot spike**: inventory the three direct import sites, write `tests/ui-slot.test.tsx` first against the missing local module, implement `components/ui/slot.tsx`, switch the three imports, and run the full test, typecheck, build, and gates chain plus the settings-mobile and autotitle UAT suites. Accept when event ordering, ref forwarding, class merging, and dialog trigger behavior all pass and the bundle delta is only the Slot implementation difference.
4. **Hugeicons spike**: generate a name-to-definition inventory from the 172 import lines, build one local `IconSvg` renderer behind the existing `Icon` API, move the 165 icon definitions into project files with the existing lazy extended split, and compare DOM `data-icon` attributes and rendered SVG shapes on a representative board screenshot. Accept when `npm test`, `npm run typecheck`, `npm run build`, `npm run gates`, the icon UAT suites, and the visual check pass, and the two Hugeicons packages are gone from the manifest.
5. **clsx and CVA spike**: write `tests/ui-utils.test.ts` for class flattening and Button variant outputs, replace the `cn()` implementation and Button's `cva` helper, remove both packages, and run `npm test`, `npm run typecheck`, `npm run build`, and `npm run gates`. Accept when bundle output is byte-equivalent apart from shim differences and both manifest entries are gone.

This document itself is docs-only: it changes no source, manifest, lockfile, or bundle file. No test, typecheck, or gates run is required for the doc edit beyond the ordinary repository checks for the pull request, and the plugin bundle does not change.
