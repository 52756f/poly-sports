// football-history — collects closed Polymarket football matches (home win / draw / away win Yes/No markets) with the
// result and the last Yes price of each market before kickoff into ps_football_history. Re-runnable (known slugs skipped).
// Usage: node --env-file=.env tools/football-history.mjs [since=2026-11-01]
// Gamma lists day by day (large offsets are refused); event endDate can lie days after the match → search 10 days ahead.
import { sql } from '../lib/db.mjs';

const since = process.argv[2] || '2026-11-01';
const GAMMA = 'https://gamma-api.polymarket.com', CLOB = 'https://clob.polymarket.com';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const stat = {};
async function getJson(url, { tries = 4, soft = false } = {}) {
  for (let i = 0; i < tries; i++) {
    const r = await fetch(url, { headers: { 'accept-encoding': 'gzip' }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    const k = r ? r.status : 'timeout'; stat[k] = (stat[k] ?? 0) + 1;
    if (r?.ok) return r.json();
    if (r && r.status >= 400 && r.status < 429) break;
    await sleep(r?.status === 429 ? 10_000 * (i + 1) : 2000);
  }
  if (soft) return null;
  throw new Error(`fetch failed: ${url}`);
}
const ts = s => (s ? new Date(String(s).replace(' ', 'T').replace(/\+00$/, 'Z')) : null);

const known = new Set((await sql`SELECT slug FROM ps_football_history`).map(r => r.slug));
const todo = [];
for (let from = new Date(`${since}T00:00:00Z`); from < new Date(Date.now() + 10 * 86400_000); from = new Date(+from + 86400_000)) {
  const to = new Date(+from + 86400_000);
  for (let off = 0; ; off += 50) {
    const page = await getJson(`${GAMMA}/events?closed=true&tag_slug=soccer&limit=50&offset=${off}&end_date_min=${from.toISOString()}&end_date_max=${to.toISOString()}`);
    if (!Array.isArray(page) || !page.length) break;
    for (const e of page) {
      if (known.has(e.slug)) continue;
      const ml = (e.markets ?? []).filter(m => m.sportsMarketType === 'moneyline');
      const draw = ml.find(m => /end in a draw/i.test(m.question)), teams = ml.filter(m => m !== draw);
      if (ml.length !== 3 || !draw || teams.length !== 2) continue;
      const yes = m => JSON.parse(m.outcomePrices || '[]')[0];                 // "1" = this outcome happened
      const won = [teams[0], draw, teams[1]].map(yes);
      if (won.filter(x => x === '1').length !== 1) continue;                    // unresolved / void
      // Home = first name in "Home vs. Away" (simple containment test on the group titles).
      const [homeTitle] = String(e.title).split(/\s+vs\.?\s+/i);
      const norm = s => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
      const hi = norm(homeTitle).includes(norm(teams[1].groupItemTitle).slice(0, 5)) && !norm(homeTitle).includes(norm(teams[0].groupItemTitle).slice(0, 5)) ? 1 : 0;
      const [h, a] = [teams[hi], teams[1 - hi]];
      known.add(e.slug);
      todo.push({ slug: e.slug, league: e.slug.split('-')[0], title: e.title, home: h.groupItemTitle, away: a.groupItemTitle,
        start: ts(h.gameStartTime || e.startTime), result: yes(h) === '1' ? 'home' : yes(draw) === '1' ? 'draw' : 'away',
        tokens: [h, draw, a].map(m => JSON.parse(m.clobTokenIds || '[]')[0]) });
    }
    await sleep(250);
  }
}
console.log(`${todo.length} neue Spiele seit ${since}`);

let ok = 0;
for (const [i, t] of todo.entries()) {
  let p = [null, null, null];
  if (t.start && t.tokens.every(Boolean)) {
    const end = Math.floor(t.start / 1000);
    p = await Promise.all(t.tokens.map(async tok => {
      const h = await getJson(`${CLOB}/prices-history?market=${tok}&startTs=${end - 2 * 86400}&endTs=${end}&fidelity=10`, { tries: 2, soft: true });
      return (h?.history ?? []).filter(x => x.t <= end).at(-1)?.p ?? null;
    }));
  }
  if (p.every(x => x !== null)) ok++;
  await sql`INSERT INTO ps_football_history ${sql({ slug: t.slug, league: t.league, title: t.title, home: t.home, away: t.away,
    start_time: t.start, p_home: p[0], p_draw: p[1], p_away: p[2], result: t.result })} ON CONFLICT (slug) DO NOTHING`;
  if (i % 200 === 199) console.log(`  ${i + 1}/${todo.length} (${ok} mit Preisen) ${new Date().toISOString().slice(11, 19)} ${JSON.stringify(stat)}`);
  await sleep(300);
}
console.log(`fertig: ${ok} mit allen drei Preisen von ${todo.length}`);
await sql.end();
