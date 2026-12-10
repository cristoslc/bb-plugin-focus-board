/**
 * One-shot headless capture for the search redesign (issue #564): the three
 * stills the pull request's evidence asks for, on the real app mounted in the
 * screenshot harness.
 *
 *   1. `?q=batches` — one child of a family stored folded. The family opens
 *      with that child alone, its siblings absent, and the matched run marked.
 *   2. `?q=Focus Brd` — a fuzzy query against a title the literal search could
 *      not have matched ("Focus Board Orchestrator Overview").
 *   3. no query — the same board with the box cleared, folded exactly as the
 *      stored fold left it.
 *
 * Run the vite harness first (scripts/screenshot/vite.config.ts on port 5173),
 * then `node scripts/screenshot/capture-search-redesign.mjs`. It writes the
 * frames plus `evidence.json` (the URL, the query, the marked runs each page
 * actually rendered) into docs/uat/search-redesign/.
 */
import { mkdir, writeFile } from "node:fs/promises";
import puppeteer from "puppeteer-core";

const CHROME =
  process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BASE = process.env.HARNESS_URL ?? "http://localhost:5173/";
const OUT = `${new URL("../../docs/uat/", import.meta.url).pathname}search-redesign/`;
const VIEWPORT = { width: 1600, height: 1000, deviceScaleFactor: 2 };

/** The family stored folded: the search must open it for a hit and leave it alone otherwise. */
const FOLDED = "thr_demo_needs";

const SHOTS = [
  {
    id: "one-child-hit",
    card: "thr_demo_needs",
    query: "batches",
    note: "A word from one child's title. The family was stored folded; the reveal opens it with that child alone, siblings absent, the run marked.",
  },
  {
    id: "fuzzy-hit",
    card: "thr_demo_big",
    query: "Focus Brd",
    note: "A fuzzy query: 'Focus Brd' tokenizes and spans a one-letter gap, so it marks 'Focus' and 'Board' in a title the literal search could not match.",
  },
  {
    id: "query-cleared",
    card: "thr_demo_needs",
    query: "",
    note: "The same board with the query cleared, folded exactly as stored: the dot strip, no mark, no write.",
  },
];

await mkdir(OUT, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ["--hide-scrollbars"],
});

const evidence = [];
for (const shot of SHOTS) {
  const page = await browser.newPage();
  await page.setViewport(VIEWPORT);
  const params = new URLSearchParams({ demo: "1", collapsed: FOLDED });
  if (shot.query !== "") params.set("q", shot.query);
  const url = `${BASE}?${params.toString()}`;
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForSelector(`[data-thread-card="${shot.card}"]`, { timeout: 30_000 });
  await page.evaluate(() => {
    document.documentElement.classList.add("dark");
  });
  // Settle: the match map, the keep pass, and the layout all land before paint.
  await new Promise((resolve) => setTimeout(resolve, 600));

  const read = await page.evaluate((cardId) => {
    const card = document.querySelector(`[data-thread-card="${cardId}"]`);
    const marks = [...(card?.querySelectorAll("[data-search-hit]") ?? [])].map(
      (node) => node.textContent ?? "",
    );
    const rows = [
      ...(card?.querySelectorAll("[data-nested-rows] [data-thread-card]") ?? []),
    ].map((node) => node.getAttribute("data-thread-card"));
    const strip = card?.querySelector("[data-child-thread-dots]") !== null;
    return { marks, rows, strip, title: card?.querySelector("[data-title]")?.textContent ?? null };
  }, shot.card);

  await page.screenshot({ path: `${OUT}${shot.id}-board.png` });
  const card = await page.$(`[data-thread-card="${shot.card}"]`);
  if (card !== null) {
    const box = await card.boundingBox();
    if (box !== null) {
      const margin = 16;
      await page.screenshot({
        path: `${OUT}${shot.id}-card.png`,
        clip: {
          x: Math.max(0, box.x - margin),
          y: Math.max(0, box.y - margin),
          width: Math.min(VIEWPORT.width - Math.max(0, box.x - margin), box.width + margin * 2),
          height: Math.min(VIEWPORT.height - Math.max(0, box.y - margin), box.height + margin * 2),
        },
      });
    }
  }
  evidence.push({ id: shot.id, url, query: shot.query, note: shot.note, ...read });
  await page.close();
}

await browser.close();
await writeFile(`${OUT}evidence.json`, `${JSON.stringify(evidence, null, 2)}\n`);
console.log(JSON.stringify(evidence, null, 2));
