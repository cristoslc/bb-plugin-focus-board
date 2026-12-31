// @vitest-environment jsdom
// The one-time rotating-wallpaper offer dialog: copy, labeled family select,
// and accept/decline keyboard-reachable buttons.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { RotateWallpaperOfferDialog } from "../components/rotate-wallpaper-offer-dialog";

afterEach(cleanup);

describe("rotate wallpaper offer dialog", () => {
  it("renders nothing while closed", () => {
    render(
      <RotateWallpaperOfferDialog
        open={false}
        scene="fresh"
        onAccept={vi.fn()}
        onDecline={vi.fn()}
      />,
    );
    expect(screen.queryByText("Rotate your wallpaper?")).toBeNull();
  });

  it("renders the offer with a labeled color-family select defaulting to Blue", () => {
    render(
      <RotateWallpaperOfferDialog
        open
        scene="upgrade"
        onAccept={vi.fn()}
        onDecline={vi.fn()}
      />,
    );
    const dialog = document.querySelector("[data-rotate-wallpaper-offer]");
    expect(dialog?.getAttribute("data-offer-scene")).toBe("upgrade");
    expect(screen.getByText("Rotate your wallpaper?")).toBeTruthy();
    const select = screen.getByRole("combobox", { name: "Rotating wallpaper color family" });
    expect((select as HTMLSelectElement).value).toBe("blue");
    const options = [...(select as HTMLSelectElement).options].map((option) => option.textContent);
    expect(options).toEqual(["Blue", "Red", "Green", "Brown", "Grey", "Orange"]);
    expect(screen.getByRole("button", { name: "Turn on rotating wallpaper" }).tagName).toBe("BUTTON");
    expect(screen.getByRole("button", { name: "Keep my wallpaper" }).tagName).toBe("BUTTON");
    // The upgrade copy promises the existing settings are not touched until accepted.
    expect(document.body.textContent).toContain("dim, fit, and zoom stay as they are");
  });

  it("reports the chosen family on accept and reports decline", () => {
    const onAccept = vi.fn();
    const onDecline = vi.fn();
    render(
      <RotateWallpaperOfferDialog
        open
        scene="fresh"
        onAccept={onAccept}
        onDecline={onDecline}
      />,
    );
    const select = screen.getByRole("combobox", { name: "Rotating wallpaper color family" });
    fireEvent.change(select, { target: { value: "green" } });
    fireEvent.click(screen.getByRole("button", { name: "Turn on rotating wallpaper" }));
    expect(onAccept).toHaveBeenCalledWith("green");

    fireEvent.click(screen.getByRole("button", { name: "Keep my wallpaper" }));
    expect(onDecline).toHaveBeenCalledTimes(1);
  });

  it("uses the fresh-install copy when the scene is fresh", () => {
    render(
      <RotateWallpaperOfferDialog
        open
        scene="fresh"
        onAccept={vi.fn()}
        onDecline={vi.fn()}
      />,
    );
    expect(
      document.querySelector("[data-rotate-wallpaper-offer]")?.getAttribute("data-offer-scene"),
    ).toBe("fresh");
    expect(document.body.textContent).toContain("A new bundled wallpaper picks at random");
  });
});
