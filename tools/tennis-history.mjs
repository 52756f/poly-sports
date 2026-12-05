// tennis-history — collects closed Polymarket tennis singles (moneyline) with winner and pre-game price
// into ps_tennis_history, for backtesting the tennis strategies. Re-runnable: known slugs are skipped.
// Usage: node --env-file=.env tools/tennis-history.mjs [since=2026-09-01]
// Pre-game price: CLOB /prices-history for player_a's token, last point before the start
// (ITF start times are often only a date → then 4 h before the market closed, start_exact = false).
import { sql } from '../lib/db.mjs';

const since = process.argv[2] || '2026-09-01';
const GAMMA = 'https://gamma-api.polymarket.com', CLOB = 'https://clob.polymarket.com';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stat = {};
async function getJson(url, { tries = 4, soft = false } = {}) {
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

const known = new Set((await sql`SELECT slug FROM ps_tennis_history`).map(r => r.slug));
const todo = [];
// Gamma refuses large offsets → list day by day.
for (let from = new Date(`${since}T00:00:00Z`); from < new Date(Date.now() + 10 * 86400_000); from = new Date(+from + 86400_000))   // endDate is ~1 week after the match
for (let off = 0; ; off += 50) {
  const to = new Date(+from + 86400_000);
  const page = await getJson(`${GAMMA}/events?closed=true&tag_slug=tennis&limit=50&offset=${off}&end_date_min=${from.toISOString()}&end_date_max=${to.toISOString()}`);
  if (!Array.isArray(page) || !page.length) { if (off) console.log(`  ${from.toISOString().slice(0, 10)}: ${off / 50} Seiten, bisher ${todo.length}`); break; }
  for (const e of page) {
    const tier = e.slug.split('-')[0];
    if (!['atp', 'wta', 'itf'].includes(tier) || /doubles/.test(e.slug) || known.has(e.slug)) continue;
    const m = (e.markets ?? []).find(x => x.sportsMarketType === 'moneyline');
    if (!m || /\//.test(m.question)) continue;
    const outs = JSON.parse(m.outcomes || '[]'), prices = JSON.parse(m.outcomePrices || '[]'), toks = JSON.parse(m.clobTokenIds || '[]');
    const w = prices.indexOf('1');
    if (outs.length !== 2 || w < 0 || !toks[0]) continue;
    known.add(e.slug);
    todo.push({ slug: e.slug, tier, title: m.question, player_a: outs[0], player_b: outs[1], token_a: toks[0], winner: outs[w],
      gst: m.gameStartTime ? new Date(m.gameStartTime.replace(' ', 'T').replace(/\+00$/, 'Z')) : null,
      closed_at: m.closedTime ? new Date(m.closedTime.replace(' ', 'T').replace(/\+00$/, 'Z')) : null });
  }
  await sleep(250);
}
console.log(`${todo.length} neue Spiele seit ${since}`);

let ok = 0, noPrice = 0;
for (const [i, t] of todo.entries()) {
  const exact = !!t.gst && (t.gst.getUTCHours() || t.gst.getUTCMinutes());
  const start = exact ? t.gst : t.closed_at ? new Date(t.closed_at - 4 * 3600_000) : t.gst;
  let price = null, at = null;
  if (start) {
    const end = Math.floor(start / 1000), h = await getJson(`${CLOB}/prices-history?market=${t.token_a}&startTs=${end - 2 * 86400}&endTs=${end}&fidelity=10`, { tries: 2, soft: true });
    const last = (h?.history ?? []).filter(p => p.t <= end).at(-1);
    if (last) { price = last.p; at = new Date(last.t * 1000); }
  }
  price === null ? noPrice++ : ok++;
  await sql`INSERT INTO ps_tennis_history ${sql({ slug: t.slug, tier: t.tier, title: t.title, player_a: t.player_a, player_b: t.player_b,
    token_a: t.token_a, start_time: exact ? t.gst : start, start_exact: !!exact, closed_at: t.closed_at, winner: t.winner, price_a: price, price_at: at })}
    ON CONFLICT (slug) DO NOTHING`;
  if (i % 200 === 199) console.log(`  ${i + 1}/${todo.length} (${ok} mit Preis) ${new Date().toISOString().slice(11, 19)} ${JSON.stringify(stat)}`);
  await sleep(200);
}
console.log(`fertig: ${ok} mit Preis, ${noPrice} ohne Preis`);
await sql.end();
