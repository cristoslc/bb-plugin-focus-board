/**
 * Screenshot harness entry: mounts the real plugin app (app.tsx) against the
 * mocked SDK, after seeding persisted board state from the query string.
 */
import "../../dist/app.css";
import "../../app";

/**
 * The load bench's entry marks, pushed onto the same timeline the mock SDK
 * maintains (`__perfMarks`): main.tsx's statements run once the harness's
 * whole import graph (mock SDK included) has evaluated, so this fences the
 * module-graph cost from React's first commit. Loud when the store is
 * missing: a broken instrument must fail the bench, not vanish politely.
 */
function benchMark(label: string): void {
  const store = (globalThis as unknown as { __perfMarks?: unknown }).__perfMarks;
  if (!Array.isArray(store)) {
    throw new Error("harness: the mock SDK's perf mark store is missing — cannot time the load");
  }
  (store as { label: string; t: number }[]).push({ label, t: performance.now() });
}
benchMark("fb:app-imported");
import {
  mountRegisteredConfigSection,
  mountRegisteredPanel,
  mountRegisteredThreadHeaderAction,
  seedSimSettings,
  clearSimSetting,
} from "./mock-sdk";
import { CURRENT_UNRELEASED_FINGERPRINT } from "../../lib/whats-new";
import { setLoadingViewVariantForCapture } from "../../components/loading-view";
import {
  CARD_TRANSPORT_KEY,
  cardTransportStoredValue,
  type CardTransportPref,
  WALLPAPER_KEY,
  wallpaperStoredValue,
} from "../../components/preferences";
import { WALLPAPER_PRESETS } from "../../components/wallpaper-presets";
import { WALLPAPER_ROTATE_OFFER_KEY } from "../../lib/wallpaper-rotate-offer";

// Seed before the app's useState initializers read localStorage (they run at
// render time below, after these writes).
const params = new URLSearchParams(window.location.search);
const groupBy = params.get("groupBy") ?? "status";
window.localStorage.setItem("focus-board:groupBy", groupBy);
window.localStorage.setItem("focus-board:search", "");
window.localStorage.setItem("focus-board:filter:projects", "[]");
window.localStorage.setItem("focus-board:filter:providers", "[]");
window.localStorage.setItem("focus-board:filter:states", "[]");
// The group-restrict set: the UAT battery re-seeds the stored filters on
// every goto like the other three sets, unless `?groups=<id>` (repeatable)
// seeds the restrict — the shape the app's own filter writes store, so a
// suite can prove the restore path after a "reload".
window.localStorage.setItem(
  "focus-board:filter:groups",
  JSON.stringify(params.getAll("groups")),
);
window.localStorage.setItem(
  "focus-board:paneWidth",
  params.get("paneWidth") ?? "480",
);
window.localStorage.setItem(
  "focus-board:search",
  params.get("q") ?? "",
);
// Seed the stored last-seen plugin version (the what's-new gift button's
// state): `?lastSeenVersion=0.4.4` simulates an upgrade from that version;
// absent, the first visit stamps the running version as seen.
// `?lastSeenUnreleased=…` seeds the [Unreleased]-group fingerprint a
// prerelease build keys its pulse on; absent, nothing is stored.
const lastSeenVersion = params.get("lastSeenVersion");
if (lastSeenVersion !== null) {
  window.localStorage.setItem("focus-board:lastSeenVersion", lastSeenVersion);
}
const lastSeenUnreleased = params.get("lastSeenUnreleased");
if (lastSeenUnreleased !== null) {
  // A "current" seed means this build's own fingerprint: the harness mounts
  // with the What's-new pulse quiet (the plain settings gear) without
  // knowing the changelog's current unreleased fingerprint from YAML.
  window.localStorage.setItem(
    "focus-board:lastSeenUnreleased",
    lastSeenUnreleased === "current"
      ? CURRENT_UNRELEASED_FINGERPRINT
      : lastSeenUnreleased,
  );
}

// Seed the board lane direction (the Appearance tab's choice): absent →
// "vertical", so no stale value from an earlier page load can leak into a
// run. `?laneDirection=horizontal` mounts the horizontal row board.
window.localStorage.setItem(
  "focus-board:laneDirection",
  params.get("laneDirection") ?? "vertical",
);
// Seed the Appearance tab's card-transport choice: `?cardTransport=zoom`
// (the shipped default), `teleport` (the dissolve), or `none` (instant
// relocation, no ghost or wipe). Absent leaves the stored value/default
// untouched; an unknown word throws so a capture never photographs the wrong
// variant.
const cardTransportParam = params.get("cardTransport");
if (cardTransportParam !== null) {
  if (
    cardTransportParam !== "none" &&
    cardTransportParam !== "teleport" &&
    cardTransportParam !== "zoom"
  ) {
    throw new Error(
      `harness: unknown cardTransport ${JSON.stringify(cardTransportParam)} (have none, teleport, zoom)`,
    );
  }
  window.localStorage.setItem(
    CARD_TRANSPORT_KEY,
    cardTransportStoredValue(cardTransportParam as CardTransportPref),
  );
}
// Seed the ungrouped view's grid order (issue #416): `?gridSort=title:asc`
// writes the same scalar the View menu's Sort by / Order rows write. Absent →
// the default (last activity, newest first), and every `goto` re-seeds it so a
// suite never inherits the previous step's pick.
window.localStorage.setItem(
  "focus-board:gridSort",
  params.get("gridSort") ?? "activity:desc",
);

// Seed a bundled wallpaper for the media stills: `?wallpaper=pine` writes the
// same stored document the Appearance picker writes (cover fit, the preset's
// dim), so the board paints it behind the lanes. `?wallpaper=photo` seeds the
// harness's own photo fixture instead (`assets/wallpaper-photo.png`, served
// from this directory by the harness's vite root — a committed image
// regenerated byte-identically by generate-wallpaper-photo.mjs, never an
// upstream fetch): the release wallpaper demos need an image with features
// the crop controls can sit on, and it seeds the untouched default layer —
// no fit/zoom/focus fields — so those controls start from their defaults and
// every gesture in the wallpaper demos changes a visible state. Absent → no
// wallpaper, so a stale image from an earlier page load never leaks into a
// run.
const wallpaperPreset = params.get("wallpaper");
if (wallpaperPreset === "photo") {
  window.localStorage.setItem(
    WALLPAPER_KEY,
    wallpaperStoredValue({
      version: 1,
      global: {
        url: new URL("assets/wallpaper-photo.png", document.baseURI).toString(),
        dim: 0.25,
      },
    }),
  );
} else if (wallpaperPreset !== null) {
  const preset = WALLPAPER_PRESETS.find((candidate) => candidate.id === wallpaperPreset);
  if (preset === undefined) {
    throw new Error(
      `harness: unknown wallpaper preset ${JSON.stringify(wallpaperPreset)} (have ${WALLPAPER_PRESETS.map((p) => p.id).join(", ")}, or "photo")`,
    );
  }
  window.localStorage.setItem(
    WALLPAPER_KEY,
    wallpaperStoredValue({
      version: 1,
      global: {
        url: preset.url,
        darkUrl: preset.darkUrl,
        dim: preset.dim,
        fit: "cover",
      },
    }),
  );
} else {
  window.localStorage.setItem(WALLPAPER_KEY, JSON.stringify({ version: 1, global: null }));
}

// Seed the one-time rotating-wallpaper offer marker. Every harness profile
// starts answered ("declined") so existing suites and release shots never meet
// the offer dialog over their own surface. `?rotateWallpaperOffer=show` removes
// the marker so a suite can drive the offer (with the harness's seeded board
// state it reads as the upgrade scene); `accepted`/`declined` seed that answer.
const rotateWallpaperOffer = params.get("rotateWallpaperOffer");
if (rotateWallpaperOffer === null || rotateWallpaperOffer === "declined") {
  window.localStorage.setItem(WALLPAPER_ROTATE_OFFER_KEY, "declined");
} else if (rotateWallpaperOffer === "show") {
  window.localStorage.removeItem(WALLPAPER_ROTATE_OFFER_KEY);
} else if (rotateWallpaperOffer === "accepted") {
  window.localStorage.setItem(WALLPAPER_ROTATE_OFFER_KEY, "accepted");
} else {
  throw new Error(
    `harness: unknown rotateWallpaperOffer ${JSON.stringify(rotateWallpaperOffer)} (have show, accepted, declined)`,
  );
}

// Seed the persisted collapsed-family store: `?collapsed=id1,id2` folds those
// family cards in the shot (the COLLAPSED_FAMILIES_KEY list the app's fold
// toggle writes). Absent → empty, so a stale value from an earlier page load
// can't leak into a run.
const collapsed = params.get("collapsed");
window.localStorage.setItem(
  "focus-board:collapsedFamilies",
  JSON.stringify(collapsed === null ? [] : collapsed.split(",").filter(Boolean)),
);

// Seed the persisted collapsed-GROUP store the same way: `?collapsedGroups=id1,id2`
// folds those feature-group boxes into one card (the COLLAPSED_GROUPS_KEY the
// box's own chevron writes). Absent → empty, so the default board keeps every
// box expanded. The rate-pulse probe (#279) uses this to paint the folded
// boxes' member dots, which is where the working-dot pulse lives.
const collapsedGroups = params.get("collapsedGroups");
window.localStorage.setItem(
  "focus-board:collapsedGroups",
  JSON.stringify(collapsedGroups === null ? [] : collapsedGroups.split(",").filter(Boolean)),
);

// Seed the harness's rank store before the app's first rank_list call, so a
// UAT pass can start from a column that already has a stored order.
const seedRanks = params.get("ranks");
if (seedRanks !== null) {
  const uat = (globalThis as unknown as {
    __uat?: { seedRanks: (orders: Record<string, string[]>) => void };
  }).__uat;
  if (!uat) throw new Error("harness: rank seeding requested but __uat is missing");
  uat.seedRanks(JSON.parse(seedRanks) as Record<string, string[]>);
}

// Seed the harness's simulated plugin settings (the declared settings the
// modal's Behavior tab reads through useSettings): `?settings={"key":value}`
// JSON. Absent → the answered default (the setup dialog's question already
// settled), so no suite meets the dialog by accident.
const settingsSeed = params.get("settings");
if (settingsSeed !== null) {
  seedSimSettings(JSON.parse(settingsSeed) as Record<string, string | number | boolean>);
}

// `?firstRun=1` models an install that has never answered where threads open:
// the simulated store loses `threadOpenTarget`, which is exactly the marker the
// board reads (lib/thread-open-target.ts), so the setup dialog shows once.
// Applied AFTER any `?settings=` seed, since a fresh install has no answers.
if (params.get("firstRun") === "1") {
  clearSimSetting("threadOpenTarget");
}

// Seed the harness's family-state server row (the plugin KV row the fold and
// idle-hide gestures write): `?familyState={"collapsedFamilies":[...]}` JSON.
// The app reads this row on mount, so a suite can prove the mount hydration
// from the server. The `?collapsed=` localStorage seed above still folds
// cards, now through the one-time migration.
const familyStateSeed = params.get("familyState");
if (familyStateSeed !== null) {
  const uat = (globalThis as unknown as {
    __uat?: { seedFamilyState: (state: { collapsedFamilies?: string[]; hideIdleChildren?: string[] }) => void };
  }).__uat;
  if (!uat) throw new Error("harness: family-state seeding requested but __uat is missing");
  uat.seedFamilyState(
    JSON.parse(familyStateSeed) as { collapsedFamilies?: string[]; hideIdleChildren?: string[] },
  );
}

// `?loadingView=<deal|line|still>` picks the readiness gate's loading treatment
// for a capture run, so one pull request can show the alternatives side by side
// (components/loading-view.tsx owns the variants and the seam). Absent → the
// shipped default, which is what every UAT suite and screenshot sees. An
// unknown id throws inside the seam: a capture that quietly shot the default
// would be evidence for the wrong candidate.
const loadingViewVariant = params.get("loadingView");
if (loadingViewVariant !== null) {
  setLoadingViewVariantForCapture(loadingViewVariant);
}

// `?page=configuration` mounts the registered settings section bare (the
// harness has no host plugin-detail page) instead of the board panel, so
// the headless verify can drive the mirrored Appearance controls.
// The mount-called mark fences the entry's seeding work from React's first
// commit (the load bench reads it as "harness work done, React is driving").
benchMark("fb:mount-called");
if (params.get("page") === "thread-header") {
  mountRegisteredThreadHeaderAction({
    // A fixture thread with a title, so the menu's header line is a real one.
    // `?thread=` picks another (e.g. a Done fixture, for the checked row).
    threadId: params.get("thread") ?? "thr_permissions",
    compact: params.get("compact") === "1",
  });
} else if (params.get("page") === "configuration") {
  mountRegisteredConfigSection();
} else {
  mountRegisteredPanel();
}