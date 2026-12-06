// Closed Polymarket tennis singles (moneyline) → ps_tennis_history: winner, pre-game price, and since 2026-12-06
// also cancelled matches (walkover / withdrawn: settled 50/50, void = true, winner null). Read-only towards Polymarket.
// Used by tools/tennis-history.mjs (backfill) and jobs/tennis-players.mjs (daily).
// Pre-game price: CLOB /prices-history for player_a's token, last point before the start
// (ITF start times are often only a date → then 4 h before the market closed, start_exact = false).
import { sql } from './db.mjs';

const GAMMA = 'https://gamma-api.polymarket.com', CLOB = 'https://clob.polymarket.com';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ts = s => s ? new Date(String(s).replace(' ', 'T').replace(/\+00$/, 'Z')) : null;

async function getJson(url, stat, { tries = 4, soft = false } = {}) {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(url, { headers: { 'accept-encoding': 'gzip' }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    const k = r ? r.status : 'timeout'; stat[k] = (stat[k] ?? 0) + 1;
    if (r?.ok) return r.json();
    if (r && r.status >= 400 && r.status < 429) break;           // no point retrying a bad request
    await sleep(r?.status === 429 ? 10_000 * (i + 1) : 2000);
  }
  if (soft) return null;
  throw new Error(`fetch failed: ${url}`);
}

// Outcome of a closed moneyline market: { winner } | { void: true } | null (not settled yet / odd shape).
export function settledOutcome(outcomes, prices) {
  if (outcomes.length !== 2 || prices.length !== 2) return null;
  const w = prices.indexOf('1');
  if (w >= 0) return { winner: outcomes[w] };
  if (prices.every(p => Number(p) === 0.5)) return { void: true };
  return null;
}

export async function collectTennisHistory({ since, log = console.log } = {}) {
  const stat = {};
  const known = new Set((await sql`SELECT slug FROM ps_tennis_history`).map(r => r.slug));
  const todo = [];
  // Gamma refuses large offsets → list day by day. endDate is ~1 week after the match, so look 10 days ahead.
  for (let from = new Date(`${since}T00:00:00Z`); from < new Date(Date.now() + 10 * 86400_000); from = new Date(+from + 86400_000))
    for (let off = 0; ; off += 50) {
      const to = new Date(+from + 86400_000);
      const page = await getJson(`${GAMMA}/events?closed=true&tag_slug=tennis&limit=50&offset=${off}&end_date_min=${from.toISOString()}&end_date_max=${to.toISOString()}`, stat);
      if (!Array.isArray(page) || !page.length) break;
      for (const e of page) {
        const tier = e.slug.split('-')[0];
        if (!['atp', 'wta', 'itf'].includes(tier) || /doubles/.test(e.slug) || known.has(e.slug)) continue;
        const m = (e.markets ?? []).find(x => x.sportsMarketType === 'moneyline');
        if (!m || /\//.test(m.question)) continue;
        const outs = JSON.parse(m.outcomes || '[]'), toks = JSON.parse(m.clobTokenIds || '[]');
        const res = settledOutcome(outs, JSON.parse(m.outcomePrices || '[]'));
        if (!res || !toks[0]) continue;
        known.add(e.slug);
        todo.push({ slug: e.slug, tier, title: m.question, player_a: outs[0], player_b: outs[1], token_a: toks[0],
          winner: res.winner ?? null, void: !!res.void, gst: ts(m.gameStartTime), closed_at: ts(m.closedTime) });
      }
      await sleep(250);
    }
  log(`${todo.length} neue Spiele seit ${since} (${todo.filter(t => t.void).length} abgesagt)`);

  let ok = 0, noPrice = 0;
  for (const [i, t] of todo.entries()) {
    const exact = !!t.gst && (t.gst.getUTCHours() || t.gst.getUTCMinutes());
    const start = exact ? t.gst : t.closed_at ? new Date(t.closed_at - 4 * 3600_000) : t.gst;
    let price = null, at = null;
    if (start && !t.void) {
      const end = Math.floor(start / 1000);
      const h = await getJson(`${CLOB}/prices-history?market=${t.token_a}&startTs=${end - 2 * 86400}&endTs=${end}&fidelity=10`, stat, { tries: 2, soft: true });
      const last = (h?.history ?? []).filter(p => p.t <= end).at(-1);
      if (last) { price = last.p; at = new Date(last.t * 1000); }
      await sleep(200);
    }
    price === null ? noPrice++ : ok++;
    await sql`INSERT INTO ps_tennis_history ${sql({ slug: t.slug, tier: t.tier, title: t.title, player_a: t.player_a, player_b: t.player_b,
      token_a: t.token_a, start_time: exact ? t.gst : start, start_exact: !!exact, closed_at: t.closed_at, winner: t.winner,
      void: t.void, price_a: price, price_at: at })}
      ON CONFLICT (slug) DO NOTHING`;
    if (i % 200 === 199) log(`  ${i + 1}/${todo.length} (${ok} mit Preis) ${JSON.stringify(stat)}`);
  }
  return { added: todo.length, void: todo.filter(t => t.void).length, withPrice: ok, noPrice, http: stat };
}
