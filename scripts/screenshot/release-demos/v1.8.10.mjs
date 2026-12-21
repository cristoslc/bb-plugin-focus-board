/**
 * v1.8.10 demo storyboard (2026-12-21).
 *
 * One bullet ships, filmed without a new fixture: the bulk sweep that drops
 * its per-card animations past the 12-card cap (TRANSPORT_BATCH_CAP) and lets
 * the progress pill carry the run. The perf evidence's dense case stages the
 * run: ?scale=200 fattens the Idle · A while ago lane with 49 eligible
 * threads, ?done=1300 densifies the Done destination like a real workspace,
 * and ?rpcLatency=15 makes every mock write pay a host-like latency so the
 * run lasts ~0.6-1s on camera instead of ~100ms in microtasks (the recipe of
 * scripts/screenshot/capture-sweep-bulk.mjs and docs/perf/
 * sweep-animations-2026-12-20.md). The run pill is photographed at pill
 * counts, because a screenshot's own latency is longer than the run without
 * the latency model. Sweeps of 12 or fewer keep their animation; that
 * preserved side is the behavior 1.8.6's Done-lane gif already films, so this
 * release carries only the changed case.
 *
 *   npm run build
 *   npx vite --config scripts/screenshot/vite.config.ts
 *   node scripts/screenshot/capture-release-demos.mjs v1.8.10
 */

export const baseParams = "demo=1&groupBy=status";

const IDLE_LANE = '[data-column-id="idle-awhile"]';
const SWEEP_PILL = `${IDLE_LANE} [data-sweep-button]`;

/** Click a selector inside a scope with the real pointer, after gliding. */
async function clickScoped(g, scope, selector, { settle = 0.8 } = {}) {
  const point = await g.page.evaluate(
    ({ scope, selector }) => {
      const root = document.querySelector(scope);
      const el = root === null ? null : root.querySelector(selector);
      if (el === null) return null;
      el.scrollIntoView({ block: "center", behavior: "instant" });
      const box = el.getBoundingClientRect();
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    },
    { scope, selector },
  );
  if (point === null) throw new Error(`no ${selector} inside ${scope}`);
  await g.glide(point, { frames: 4 });
  await g.page.mouse.click(point.x, point.y);
  await g.sleep(settle * 1000);
  return point;
}

export const demos = [
  {
    id: "bulk-sweep-pill-carries-the-run",
    viewport: { width: 1280, height: 800, deviceScaleFactor: 1 },
    ready: `${IDLE_LANE} [data-thread-card]`,
    params: "&scale=200&done=1300&rpcLatency=15",
    steps: async (g) => {
      // The dense lane at rest: the bulk population the sweep is about to
      // move, the before-picture the pill counts against.
      await g.scrollInto(IDLE_LANE);
      await g.sleep(600);
      await g.shot("lane-at-rest", { hold: 1.4 });
      // Arm: the pill turns amber and names the bulk set and destination.
      await clickScoped(g, IDLE_LANE, "[data-sweep-button]", { settle: 0.9 });
      const armed = await g.page.evaluate((sel) => {
        const pill = document.querySelector(sel);
        if (!(pill instanceof HTMLElement)) return null;
        return {
          pressed: pill.getAttribute("aria-pressed"),
          label: pill.getAttribute("aria-label") ?? "",
        };
      }, SWEEP_PILL);
      const match = /^Confirm sweep of (\d+) threads from this column to Done/.exec(armed?.label ?? "");
      if (armed?.pressed !== "true" || match === null) {
        throw new Error(`the idle pill is not the armed confirm (got ${JSON.stringify(armed)})`);
      }
      const total = Number(match[1]);
      if (!(total > 12)) {
        throw new Error(`the armed sweep is ${total} threads — not past the 12-card bulk cap, so this films nothing`);
      }
      await g.shot("sweep-armed", { hold: 1.8 });
      // Confirm : le clic est déclenché dans la page et le run est filmé à
      // des comptes de pilule donnés, selon la recette des preuves de perf du
      // 2026-12-20 (scripts/screenshot/capture-sweep-bulk.mjs) :
      // rpcLatency=15 fait payer à chaque écriture du mock la latence d'un
      // hôte réel (run ~0,6-1 s au lieu de ~100 ms en microtask), done=1300
      // rend la colonne Done dense comme chez l'opérateur, et le poll attend
      // que la pilule de run atteigne un compte avant chaque photo. Sans ce
      // modèle de latence, le run se termine dans la latence d'un screenshot
      // et aucune image ne montre la pilule compter (captures du 21/12).
      await g.page.evaluate((sel) => document.querySelector(sel)?.click(), SWEEP_PILL);
      const pillReached = async (target, timeoutMs = 15_000) =>
        g.page.waitForFunction(
          (t) => {
            const node = document.querySelector("[data-sweep-button][aria-label^='Sweeping']");
            if (node === null) return false;
            const match = /^Sweeping: (\d+) of (\d+)/.exec(node.getAttribute("aria-label") ?? "");
            return match !== null && Number(match[1]) >= t;
          },
          { timeout: timeoutMs, polling: 20 },
          target,
        );
      // Premier palier : doit passer, sinon le run n'a jamais compté et la
      // démo est cassée.
      await pillReached(6);
      await g.shot("sweep-run-mid", { hold: 0.6 });
      // Palier suivant seulement si le run est encore vivant : un run qui se
      // termine entre deux photos est un déroulé normal, pas une panne.
      const stillRunning = await g.page.evaluate(
        () => document.querySelector("[data-sweep-button][aria-label^='Sweeping']") !== null,
      );
      if (stillRunning) {
        await pillReached(30, 8_000);
        await g.shot("sweep-run-late", { hold: 0.4 });
      }
      // Le run se termine : la pilule disparaît (plus rien à proposer) et la
      // notice finale prend le relais.
      await g.page.waitForFunction(
        () => document.querySelector("[data-sweep-button][aria-label^='Sweeping']") === null,
        { timeout: 30_000, polling: 50 },
      );
      await g.sleep(600);
      await g.shot("lane-swept", { hold: 2.6 });
    },
  },
];
