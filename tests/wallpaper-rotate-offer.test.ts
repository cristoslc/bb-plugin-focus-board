// The one-time rotating-wallpaper offer's pure detection and persisted
// answer vocabulary: a fresh profile and an upgraded profile each see the
// offer once, an answered profile never sees it again.
import { describe, expect, it } from "vitest";
import { WALLPAPER_KEY } from "../components/preferences";
import {
  WALLPAPER_ROTATE_OFFER_KEY,
  hasStoredBoardState,
  parseWallpaperRotateOffer,
  wallpaperRotateOfferScene,
  wallpaperRotateOfferStoredValue,
} from "../lib/wallpaper-rotate-offer";
import { LAST_SEEN_VERSION_KEY } from "../lib/whats-new";

describe("rotating-wallpaper offer marker", () => {
  it("exposes its localStorage key", () => {
    expect(WALLPAPER_ROTATE_OFFER_KEY).toBe("focus-board:wallpaperRotateOffer");
  });

  it("parses accepted/declined and treats absent or garbage markers as unanswered", () => {
    expect(parseWallpaperRotateOffer("accepted")).toBe("accepted");
    expect(parseWallpaperRotateOffer("declined")).toBe("declined");
    expect(wallpaperRotateOfferStoredValue("accepted")).toBe("accepted");
    expect(wallpaperRotateOfferStoredValue("declined")).toBe("declined");
    for (const raw of [null, "", "yes", "ACCEPTED", "{}"]) {
      expect(parseWallpaperRotateOffer(raw)).toBeNull();
    }
  });

  it("treats focus-board keys as prior board state, except the offer marker itself", () => {
    expect(hasStoredBoardState([])).toBe(false);
    expect(hasStoredBoardState(["some-other-app:key"])).toBe(false);
    expect(hasStoredBoardState([WALLPAPER_ROTATE_OFFER_KEY])).toBe(false);
    expect(hasStoredBoardState([WALLPAPER_KEY])).toBe(true);
    expect(hasStoredBoardState([LAST_SEEN_VERSION_KEY])).toBe(true);
  });
});

describe("rotating-wallpaper offer scene detection", () => {
  it("shows the fresh-install offer when no board state or version marker exists", () => {
    expect(
      wallpaperRotateOfferScene({
        storedOffer: null,
        storedKeys: [],
        lastSeenVersion: null,
      }),
    ).toBe("fresh");
    // Foreign app keys do not make a fresh profile look upgraded.
    expect(
      wallpaperRotateOfferScene({
        storedOffer: null,
        storedKeys: ["unrelated:pref"],
        lastSeenVersion: null,
      }),
    ).toBe("fresh");
  });

  it("shows the upgrade offer for a profile carrying an earlier version marker", () => {
    expect(
      wallpaperRotateOfferScene({
        storedOffer: null,
        storedKeys: [LAST_SEEN_VERSION_KEY, WALLPAPER_KEY],
        lastSeenVersion: "1.8.14",
      }),
    ).toBe("upgrade");
    // A legacy profile with stored preferences but no version marker is an
    // existing user too, so it gets the upgrade offer once.
    expect(
      wallpaperRotateOfferScene({
        storedOffer: null,
        storedKeys: [WALLPAPER_KEY],
        lastSeenVersion: null,
      }),
    ).toBe("upgrade");
  });

  it("never shows the offer once it was answered accepted or declined", () => {
    for (const storedOffer of ["accepted", "declined"]) {
      expect(
        wallpaperRotateOfferScene({
          storedOffer,
          storedKeys: [LAST_SEEN_VERSION_KEY, WALLPAPER_KEY],
          lastSeenVersion: "1.8.14",
        }),
      ).toBeNull();
      expect(
        wallpaperRotateOfferScene({
          storedOffer,
          storedKeys: [],
          lastSeenVersion: null,
        }),
      ).toBeNull();
    }
  });
});
