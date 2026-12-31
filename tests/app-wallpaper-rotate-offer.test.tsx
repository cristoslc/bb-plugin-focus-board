// @vitest-environment jsdom
// The one-time rotating-wallpaper offer end to end against the fake host:
// fresh installs and upgraded profiles each see it once; declining leaves
// every wallpaper setting byte-identical; accepting enables rotation with a
// deterministic first pick while preserving dim/fit/zoom/focus; and the
// daily rotation re-picks on load with the injected day.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

vi.mock("@get-bb/plugin-sdk/app", async () => await import("./helpers/app-fake-sdk"));

import "../app";
import {
  WALLPAPER_KEY,
  parseWallpaperStored,
  wallpaperStoredValue,
  type WallpaperSettings,
} from "../components/preferences";
import { wallpaperPresetsInFamily } from "../components/wallpaper-presets";
import {
  WALLPAPER_ROTATE_OFFER_KEY,
  wallpaperRotateOfferStoredValue,
} from "../lib/wallpaper-rotate-offer";
import { localDayKey } from "../lib/wallpaper-rotation";
import {
  CURRENT_UNRELEASED_FINGERPRINT,
  LAST_SEEN_UNRELEASED_KEY,
  LAST_SEEN_VERSION_KEY,
} from "../lib/whats-new";
import { forgetBoardSnapshot } from "../lib/board-snapshot";
import { resetHostCapabilitiesForTests } from "../lib/host-capabilities";
import {
  registeredNavPanel,
  resetFakeNativeOpens,
  resetFakeSettingsWrites,
  seedFakeLinks,
  seedFakeThreads,
  setFakeHostVersion,
  setFakeRouteThread,
  setFakeSettings,
  setFakeSplitLayout,
  setFakeSplitsOff,
} from "./helpers/app-fake-sdk";

class StubResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function stubViewport(): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList);
}

function threadFixture(id: string, title: string, updatedAt: number) {
  const now = Date.now();
  return {
    id,
    projectId: "proj_a",
    providerId: "pi",
    status: "idle",
    isUnread: false,
    isPinned: false,
    isArchived: false,
    isHidden: false,
    parentThreadId: null,
    hasPendingInteraction: false,
    updatedAt,
    displayTitle: title,
    lastReadAt: now,
    createdAt: 0,
  };
}

function mountBoard(): void {
  const Component = registeredNavPanel.component;
  if (Component === undefined) throw new Error("app-fake-sdk: no nav panel registered");
  render(<Component subPath="" />);
}

async function boardPainted(): Promise<void> {
  await waitFor(() =>
    expect(document.querySelector("[data-thread-card]")).not.toBeNull(),
  );
}

function offerDialog(): HTMLElement | null {
  return document.querySelector("[data-rotate-wallpaper-offer]");
}

const LEGACY_SETTINGS: WallpaperSettings = {
  version: 1,
  global: {
    url: "https://example.com/custom.png",
    dim: 0.6,
    fit: "cover",
    zoom: 2,
    focusX: 25,
    focusY: 75,
  },
};

function answerOffer(name: string): void {
  fireEvent.click(screen.getByRole("button", { name }));
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  stubViewport();
  window.localStorage.clear();
  window.localStorage.setItem(WALLPAPER_KEY, wallpaperStoredValue(LEGACY_SETTINGS));
  window.localStorage.setItem(
    WALLPAPER_ROTATE_OFFER_KEY,
    wallpaperRotateOfferStoredValue("declined"),
  );
  setFakeSettings({ threadOpenTarget: "beside" });
  forgetBoardSnapshot();
  seedFakeLinks({});
  seedFakeThreads([
    threadFixture("thr_focus", "Focused thread", Date.now() - 60_000),
    threadFixture("thr_older", "Older thread", Date.now() - 3_600_000),
  ]);
  resetFakeNativeOpens();
  resetFakeSettingsWrites();
  setFakeHostVersion("0.50.1");
  resetHostCapabilitiesForTests();
  setFakeRouteThread(null);
  setFakeSplitsOff(false);
  setFakeSplitLayout(null);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("fresh-install rotating-wallpaper offer", () => {
  it("offers once on first launch, declining writes only the answer marker and never asks again", async () => {
    window.localStorage.clear();
    mountBoard();
    await boardPainted();
    await waitFor(() => expect(offerDialog()).not.toBeNull());
    expect(offerDialog()?.getAttribute("data-offer-scene")).toBe("fresh");
    expect(window.localStorage.getItem(WALLPAPER_KEY)).toBeNull();

    answerOffer("Keep my wallpaper");
    await waitFor(() => expect(offerDialog()).toBeNull());
    expect(window.localStorage.getItem(WALLPAPER_ROTATE_OFFER_KEY)).toBe("declined");
    // Declining leaves the wallpaper document absent (every setting untouched).
    expect(window.localStorage.getItem(WALLPAPER_KEY)).toBeNull();

    cleanup();
    forgetBoardSnapshot();
    mountBoard();
    await boardPainted();
    await act(async () => {
      await Promise.resolve();
    });
    expect(offerDialog()).toBeNull();
  });

  it("accepting on a fresh profile enables rotation and applies a first random pick from the chosen family", async () => {
    window.localStorage.clear();
    vi.spyOn(Math, "random").mockReturnValue(0);
    mountBoard();
    await boardPainted();
    await waitFor(() => expect(offerDialog()).not.toBeNull());
    fireEvent.change(
      screen.getByRole("combobox", { name: "Rotating wallpaper color family" }),
      { target: { value: "grey" } },
    );
    answerOffer("Turn on rotating wallpaper");
    await waitFor(() => expect(offerDialog()).toBeNull());

    expect(window.localStorage.getItem(WALLPAPER_ROTATE_OFFER_KEY)).toBe("accepted");
    const stored = parseWallpaperStored(window.localStorage.getItem(WALLPAPER_KEY));
    const pick = wallpaperPresetsInFamily("grey")[0];
    expect(stored.rotation).toEqual({
      enabled: true,
      family: "grey",
      presetId: pick.id,
      pickedOn: localDayKey(new Date()),
    });
    expect(stored.global).toEqual({
      url: pick.url,
      darkUrl: pick.darkUrl,
      dim: pick.dim,
    });

    cleanup();
    forgetBoardSnapshot();
    mountBoard();
    await boardPainted();
    await act(async () => {
      await Promise.resolve();
    });
    expect(offerDialog()).toBeNull();
  });
});

describe("upgrade rotating-wallpaper offer", () => {
  it("offers on the next load after an upgrade and declining leaves the stored wallpaper byte-identical", async () => {
    window.localStorage.removeItem(WALLPAPER_ROTATE_OFFER_KEY);
    window.localStorage.setItem(LAST_SEEN_VERSION_KEY, "1.8.14");
    const before = window.localStorage.getItem(WALLPAPER_KEY);
    mountBoard();
    await boardPainted();
    await waitFor(() => expect(offerDialog()).not.toBeNull());
    expect(offerDialog()?.getAttribute("data-offer-scene")).toBe("upgrade");

    answerOffer("Keep my wallpaper");
    await waitFor(() => expect(offerDialog()).toBeNull());
    expect(window.localStorage.getItem(WALLPAPER_ROTATE_OFFER_KEY)).toBe("declined");
    expect(window.localStorage.getItem(WALLPAPER_KEY)).toBe(before);

    cleanup();
    forgetBoardSnapshot();
    mountBoard();
    await boardPainted();
    await act(async () => {
      await Promise.resolve();
    });
    expect(offerDialog()).toBeNull();
  });

  it("accepting enables rotation without wiping existing dim/fit/zoom/focus", async () => {
    window.localStorage.removeItem(WALLPAPER_ROTATE_OFFER_KEY);
    window.localStorage.setItem(LAST_SEEN_VERSION_KEY, "1.8.14");
    vi.spyOn(Math, "random").mockReturnValue(0);
    mountBoard();
    await boardPainted();
    await waitFor(() => expect(offerDialog()).not.toBeNull());
    answerOffer("Turn on rotating wallpaper");
    await waitFor(() => expect(offerDialog()).toBeNull());

    expect(window.localStorage.getItem(WALLPAPER_ROTATE_OFFER_KEY)).toBe("accepted");
    const stored = parseWallpaperStored(window.localStorage.getItem(WALLPAPER_KEY));
    const pick = wallpaperPresetsInFamily("blue")[0];
    expect(stored.rotation).toEqual({
      enabled: true,
      family: "blue",
      presetId: pick.id,
      pickedOn: localDayKey(new Date()),
    });
    expect(stored.global).toEqual({
      url: pick.url,
      darkUrl: pick.darkUrl,
      dim: 0.6,
      fit: "cover",
      zoom: 2,
      focusX: 25,
      focusY: 75,
    });
  });

  it("never offers once the marker is accepted or declined, even for an old version", async () => {
    window.localStorage.setItem(LAST_SEEN_VERSION_KEY, "1.8.14");
    for (const answer of ["accepted", "declined"] as const) {
      window.localStorage.setItem(
        WALLPAPER_ROTATE_OFFER_KEY,
        wallpaperRotateOfferStoredValue(answer),
      );
      mountBoard();
      await boardPainted();
      await act(async () => {
        await Promise.resolve();
      });
      expect(offerDialog()).toBeNull();
      cleanup();
      forgetBoardSnapshot();
    }
  });
});

describe("daily rotation on load", () => {
  const preset = wallpaperPresetsInFamily("blue")[0];
  const otherPreset = wallpaperPresetsInFamily("blue")[1];

  it("re-picks when the stored pick day is stale, preserving crop settings and not offering", async () => {
    window.localStorage.setItem(LAST_SEEN_VERSION_KEY, "1.8.14");
    window.localStorage.setItem(
      WALLPAPER_KEY,
      wallpaperStoredValue({
        ...LEGACY_SETTINGS,
        global: { ...LEGACY_SETTINGS.global!, url: preset.url, darkUrl: preset.darkUrl, dim: 0.6 },
        rotation: {
          enabled: true,
          family: "blue",
          presetId: preset.id,
          pickedOn: "2000-01-01",
        },
      }),
    );
    vi.spyOn(Math, "random").mockReturnValue(0.99);
    mountBoard();
    await boardPainted();
    expect(offerDialog()).toBeNull();

    const stored = parseWallpaperStored(window.localStorage.getItem(WALLPAPER_KEY));
    expect(stored.rotation).toEqual({
      enabled: true,
      family: "blue",
      presetId: otherPreset.id,
      pickedOn: localDayKey(new Date()),
    });
    expect(stored.global).toEqual({
      url: otherPreset.url,
      darkUrl: otherPreset.darkUrl,
      dim: 0.6,
      fit: "cover",
      zoom: 2,
      focusX: 25,
      focusY: 75,
    });
  });

  it("does not touch the stored document when today's pick already landed", async () => {
    window.localStorage.setItem(LAST_SEEN_VERSION_KEY, "1.8.14");
    const today = localDayKey(new Date());
    window.localStorage.setItem(
      WALLPAPER_KEY,
      wallpaperStoredValue({
        ...LEGACY_SETTINGS,
        global: { ...LEGACY_SETTINGS.global!, url: preset.url, darkUrl: preset.darkUrl, dim: 0.6 },
        rotation: { enabled: true, family: "blue", presetId: preset.id, pickedOn: today },
      }),
    );
    const before = window.localStorage.getItem(WALLPAPER_KEY);
    mountBoard();
    await boardPainted();
    expect(window.localStorage.getItem(WALLPAPER_KEY)).toBe(before);
  });
});

describe("rotation controls in the settings modal Appearance tab", () => {
  it("renders the toggle, color-family select, and re-roll control", async () => {
    window.localStorage.setItem(LAST_SEEN_VERSION_KEY, "1.8.14");
    window.localStorage.setItem(LAST_SEEN_UNRELEASED_KEY, CURRENT_UNRELEASED_FINGERPRINT);
    mountBoard();
    await boardPainted();
    fireEvent.click(
      document.querySelector('button[aria-label="Focus Board settings"]') as HTMLElement,
    );
    await waitFor(() => expect(screen.getByRole("tab", { name: "Appearance" })).toBeTruthy());
    fireEvent.click(screen.getByRole("tab", { name: "Appearance" }));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Rotating wallpaper enabled" }),
      ).toBeTruthy(),
    );
    expect(
      screen.getByRole("combobox", { name: "Rotating wallpaper color family" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Re-roll rotating wallpaper" })).toBeTruthy();
  });
});
