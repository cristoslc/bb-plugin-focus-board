# Search reveals the matching child row

_Evidence captured 2026-12-08 from the screenshot harness._

The demo family `thr_demo_needs` is stored folded. The query `Backfill` matches only its child `thr_demo_needs_c0`.

| Still | What it shows |
| --- | --- |
| `search-reveals-child-rows-query.png` | Query typed: the parent card opens and `Backfill the ledger rows in batches` renders as a child row, so the hit is visible without expanding the family by hand. |
| `search-reveals-child-rows-cleared.png` | Query cleared: the same family is folded again to its `3 child threads` label and dot strip, exactly as stored. |

Both are harness captures at `?demo=1&collapsed=thr_demo_needs`, the first with `&q=Backfill` appended. The stored fold is never rewritten: clearing the query restores the folded card.
