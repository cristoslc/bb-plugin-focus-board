# Search redesign — harness stills

Captured 2026-12-10 from the screenshot harness (`scripts/screenshot`,
`?demo=1`), dark theme, 1600x1000 at 2x. The app is the real `app.tsx` mounted
against the harness's mock SDK, so the frames are the shipped components.

Harness URL: `http://localhost:5173/` after
`npx vite --config scripts/screenshot/vite.config.ts --port 5173 --strictPort`,
with `npm run build` run first (the harness loads `dist/app.css`).

Capture script: `node scripts/screenshot/capture-search-redesign.mjs`
(honors `CHROME_PATH` and `HARNESS_URL`). `evidence.json` beside the frames
records each page's URL, query, marked runs, rendered rows, and whether a dot
strip rendered, read from the live DOM.

The family `thr_demo_needs` ("Migrate the household ledger schema") is stored
folded in every shot that names it, through the harness's `?collapsed=` seed.
That is what makes the first frame evidence rather than decoration: the
query opened a fold nobody touched.

| Frame | Query | What it shows |
| --- | --- | --- |
| `one-child-hit-card.png`, `one-child-hit-board.png` | `batches` (`?demo=1&collapsed=thr_demo_needs&q=batches`) | The stored fold opened for the one matching child (`thr_demo_needs_c0`, "Backfill the ledger rows in batches"). The run `batches` is underlined, the count reads "1 child thread", and both non-matching siblings are absent. |
| `fuzzy-hit-card.png`, `fuzzy-hit-board.png` | `Focus Brd` (`?demo=1&collapsed=thr_demo_needs&q=Focus+Brd`) | A query the literal search could not have matched. `Focus` is literal and `Brd` spans a one-letter gap inside `Board`, so the card matches on a title that does not contain the query string, and both words are marked. |
| `query-cleared-card.png`, `query-cleared-board.png` | none (`?demo=1&collapsed=thr_demo_needs`) | The same board with the box cleared: "3 child threads", the dot strip, no mark. The fold is exactly the one that was stored before the search. |

The board frames show the whole viewport; the card frames are the family card
clipped from the same paint.
