import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DEFAULT_WALLPAPER_COLOR_FAMILY,
  WALLPAPER_COLOR_FAMILIES,
  type WallpaperColorFamily,
} from "@/components/wallpaper-presets";
import type { WallpaperRotateOfferScene } from "@/lib/wallpaper-rotate-offer";

/**
 * The one-time offer to turn on the rotating wallpaper, shown once on a fresh
 * install's first launch and once on the next load after an upgrade
 * (lib/wallpaper-rotate-offer.ts decides the scene). It mirrors the setup
 * dialog's anatomy: a compact modal asking a single yes/no question.
 *
 * Declining (or closing the dialog) keeps every wallpaper setting exactly as
 * it was. Accepting turns rotation on with a first random pick from the
 * chosen family while preserving the existing dim, fit, zoom, and focus.
 */
export function RotateWallpaperOfferDialog({
  open,
  scene,
  onAccept,
  onDecline,
}: {
  open: boolean;
  scene: WallpaperRotateOfferScene;
  onAccept: (family: WallpaperColorFamily) => void;
  onDecline: () => void;
}) {
  const [family, setFamily] = useState<WallpaperColorFamily>(
    DEFAULT_WALLPAPER_COLOR_FAMILY,
  );
  if (!open) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onDecline();
      }}
    >
      <DialogContent className="max-w-lg" data-rotate-wallpaper-offer data-offer-scene={scene}>
        <DialogHeader>
          <DialogTitle>Rotate your wallpaper?</DialogTitle>
          <DialogDescription>
            {scene === "fresh"
              ? "Focus Board picks a new royalty-free photo at random from a color family you choose when it updates, with creator and license credit shown on the board. Your current wallpaper, dim, fit, and zoom stay as they are until you turn it on."
              : "Focus Board can pick a new royalty-free photo at random from a color family you choose when it updates, with creator and license credit shown on the board. Your current wallpaper, dim, fit, and zoom stay as they are until you turn it on."}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="rotate-wallpaper-offer-family"
            className="text-xs font-medium text-foreground"
          >
            Color family
          </label>
          <select
            id="rotate-wallpaper-offer-family"
            aria-label="Rotating wallpaper color family"
            value={family}
            onChange={(event) => setFamily(event.target.value as WallpaperColorFamily)}
            className="w-full rounded-md border border-input bg-background px-2 py-1.5 text-xs text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {WALLPAPER_COLOR_FAMILIES.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Each pick is one royalty-free photo from the chosen family, shown
            with its creator and license credit. A new Focus Board update picks
            a fresh photo, and you can re-roll it any time in settings.
          </p>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <button
            type="button"
            aria-label="Turn on rotating wallpaper"
            onClick={() => onAccept(family)}
            className="flex flex-col items-start gap-1 rounded-md border border-primary/60 bg-accent/40 p-3 text-left transition-colors hover:bg-accent/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="text-sm font-medium text-foreground">
              Turn on rotating wallpaper
            </span>
            <span className="text-xs leading-relaxed text-muted-foreground">
              Enables photo rotation from the {WALLPAPER_COLOR_FAMILIES.find((f) => f.id === family)?.label ?? "Blue"} family, with credit on the board.
            </span>
          </button>
          <button
            type="button"
            aria-label="Keep my wallpaper"
            onClick={onDecline}
            className="flex flex-col items-start gap-1 rounded-md border border-input p-3 text-left transition-colors hover:bg-accent/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="text-sm font-medium text-foreground">Keep my wallpaper</span>
            <span className="text-xs leading-relaxed text-muted-foreground">
              Leaves every wallpaper setting as it is; you can turn rotation on
              later in settings.
            </span>
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
