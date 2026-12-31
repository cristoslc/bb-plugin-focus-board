import type { WallpaperPhoto } from "./wallpaper-photos";

/**
 * The board's discreet photo credit for a rotating-wallpaper photo: creator
 * and license linked to the source page, pinned to the panel's bottom-right
 * corner above the wallpaper and board, safe at phone widths. The wrapper is
 * pointer-transparent so it never blocks cards or controls; only the small
 * credit link itself is clickable. Rendered only when the active wallpaper is
 * actually a curated rotation photo (activeRotationPhoto in
 * lib/wallpaper-rotation.ts), so a custom or removed wallpaper shows nothing.
 */
export function WallpaperPhotoCredit({ photo }: { photo: WallpaperPhoto }) {
  return (
    <div
      data-wallpaper-photo-credit
      aria-label="Wallpaper photo credit"
      className="pointer-events-none absolute bottom-1 right-1 z-20 max-w-[calc(100%-0.5rem)]"
    >
      <a
        href={photo.sourceUrl}
        target="_blank"
        rel="noopener noreferrer"
        title={`${photo.title} by ${photo.creator} (${photo.license})`}
        className="pointer-events-auto inline-flex max-w-full items-center truncate rounded-sm border border-border/60 bg-background/75 px-1.5 py-0.5 text-[11px] leading-tight text-foreground/80 shadow-sm backdrop-blur-sm transition-colors hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="truncate">
          {photo.creator} · {photo.license}
        </span>
      </a>
    </div>
  );
}
