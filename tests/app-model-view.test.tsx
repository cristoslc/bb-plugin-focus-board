// @vitest-environment jsdom
// The Model view end to end: the real app against the fake host resolves each
// board thread's model through `threads.defaultExecutionOptions`, lanes by
// the provider + model pair, labels the lane with the model, and settles a
// null answer under Unknown model. Another view (Provider) must issue no
// lookup at all — the fetch is lazy, gated on the view being active.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

vi.mock("@get-bb/plugin-sdk/app", async () => await import("./helpers/app-fake-sdk"));

import "../app";
import { GROUP_BY_KEY } from "../components/preferences";
import {
  fakeModelLookupCalls,
  registeredNavPanel,
  resetFakeModelLookupCalls,
  seedFakeThreadModels,
  seedFakeThreads,
} from "./helpers/app-fake-sdk";

const HOUR = 3_600_000;

class StubResizeObserver {
  constructor(private cb: ResizeObserverCallback) {}
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function fixtureThreads() {
  const now = Date.now();
  const t = (id: string, displayTitle: string, providerId: string, updatedAt: number) => ({
    id,
    projectId: "proj_a",
    providerId,
    status: "idle",
    isUnread: false,
    isPinned: false,
    isArchived: false,
    isHidden: false,
    parentThreadId: null,
    hasPendingInteraction: false,
    updatedAt,
    displayTitle,
    lastReadAt: updatedAt,
    createdAt: 0,
  });
  return [
    t("thr_model_alpha", "Alpha model card", "pi", now - 1 * HOUR),
    t("thr_model_zeta", "Zeta model card", "pi", now - 2 * HOUR),
    t("thr_model_none", "Unresolvable model card", "pi", now - 3 * HOUR),
  ];
}

function lane(columnId: string): Element | null {
  return document.querySelector(`section[data-column-id="${columnId}"]`);
}

async function mountApp(): Promise<void> {
  const Component = registeredNavPanel.component;
  if (Component === undefined) throw new Error("app-fake-sdk: no nav panel registered");
  render(<Component subPath="" />);
  await waitFor(() => expect(document.querySelector("[data-lane-direction]")).not.toBeNull());
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  window.localStorage.clear();
  // The rotating-wallpaper first-launch offer is already answered so this suite tests its own surfaces.
  window.localStorage.setItem("focus-board:wallpaperRotateOffer", "declined");
  resetFakeModelLookupCalls();
  seedFakeThreadModels({
    thr_model_alpha: "alpha-model",
    thr_model_zeta: "zeta-model",
    thr_model_none: null,
  });
  seedFakeThreads(fixtureThreads());
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the Model view", () => {
  it("lanes by provider + model, labels the lane with the model, and falls back to Unknown model", async () => {
    window.localStorage.setItem(GROUP_BY_KEY, "model");
    await mountApp();
    await waitFor(() => expect(lane("model:pi/alpha-model")).not.toBeNull());
    expect(lane("model:pi/zeta-model")).not.toBeNull();
    expect(lane("model:unknown")).not.toBeNull();
    expect(document.body.textContent).toContain("alpha-model");
    expect(document.body.textContent).toContain("Unknown model");
    // One lookup per board thread, never more.
    expect(fakeModelLookupCalls().sort()).toEqual([
      "thr_model_alpha",
      "thr_model_none",
      "thr_model_zeta",
    ]);
  });

  it("issues no model lookup while another view is active", async () => {
    window.localStorage.setItem(GROUP_BY_KEY, "provider");
    await mountApp();
    await waitFor(() => expect(lane("pi")).not.toBeNull());
    expect(fakeModelLookupCalls()).toEqual([]);
  });
});
