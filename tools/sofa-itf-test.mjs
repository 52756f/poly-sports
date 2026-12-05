// sofa-itf-test — fetches Bet365 pre-match odds (SofaSport) for ITF matches in ps_tennis_history and stores them in
// ps_tennis_bookodds. Budgeted by lib/sofasport.mjs (hard stop at 10 left of 200). Re-runnable: done slugs are skipped.
// Usage: node --env-file=.env tools/sofa-itf-test.mjs <date YYYY-MM-DD> [maxOddsCalls=150]
// Schedules are cached in the scratch dir so a rerun does not pay for them again.
import fs from 'node:fs';
import { sql } from '../lib/db.mjs';
import { sofaGet } from '../lib/sofasport.mjs';
import { nameKey } from '../lib/names.mjs';

const [date, maxArg] = process.argv.slice(2);
if (!/^\d{4}-\d{2}-\d{2}$/.test(date ?? '')) { console.error('usage: tools/sofa-itf-test.mjs <YYYY-MM-DD> [maxOddsCalls]'); process.exit(1); }
const MAX = Number(maxArg ?? 150);
const CACHE = '/mnt/abf24/tmp/vps-debian13/sofasport';
fs.mkdirSync(CACHE, { recursive: true });

async function schedule(cat, label) {
  const f = `${CACHE}/${label}-${date}.json`;
  if (fs.existsSync(f)) return JSON.parse(fs.readFileSync(f));
  const d = await sofaGet('/v1/events/schedule/category', { category_id: cat, date });
  const ev = Array.isArray(d) ? d : (d?.events ?? []);
  fs.writeFileSync(f, JSON.stringify(ev));
  return ev;
}
const events = [...await schedule(785, 'itf-men'), ...await schedule(213, 'itf-women')]
  .filter(e => !e.homeTeam?.subTeams?.length && e.status?.type === 'finished');

const hist = await sql`
  SELECT h.slug, h.player_a, h.player_b, coalesce(h.start_time, h.closed_at) t FROM ps_tennis_history h
  WHERE h.tier = 'itf' AND h.price_a IS NOT NULL
    AND coalesce(h.start_time, h.closed_at) BETWEEN ${date}::date - 1 AND ${date}::date + 2
    AND NOT EXISTS (SELECT 1 FROM ps_tennis_bookodds b WHERE b.slug = h.slug AND b.source = 'sofasport')`;
// Match by name keys (either orientation); last-name fallback when the full keys differ (middle names, accents).
const last = k => k.split(' ').at(-1);
const pairs = [];
for (const h of hist) {
  const [a, b] = [nameKey(h.player_a), nameKey(h.player_b)];
  const e = events.find(e => {
    const [x, y] = [nameKey(e.homeTeam.name), nameKey(e.awayTeam.name)];
    return (a === x && b === y) || (a === y && b === x) ||
      ((last(a) === last(x) && last(b) === last(y)) || (last(a) === last(y) && last(b) === last(x)));
  });
  if (e) pairs.push({ h, e, aIsHome: last(nameKey(e.homeTeam.name)) === last(a) });
}
console.log(`${events.length} beendete ITF-Einzel bei SofaSport am ${date}, ${hist.length} Polymarket-Spiele offen, ${pairs.length} zugeordnet`);

let n = 0, none = 0;
for (const { h, e, aIsHome } of pairs.slice(0, MAX)) {
  const d = await sofaGet('/v1/events/odds/all', { event_id: e.id, odds_format: 'decimal' });
  const mk = (Array.isArray(d) ? d : (d?.markets ?? [])).find(m => m.marketGroup === 'Home/Away' && m.marketPeriod === 'Match' && !m.isLive);
  const c1 = mk?.choices?.find(c => c.name === '1'), c2 = mk?.choices?.find(c => c.name === '2');
  let row = { slug: h.slug, source: 'sofasport', event_id: e.id, odds_a: null, odds_b: null, open_a: null, open_b: null, fair_a: null };
  if (c1 && c2) {
    const [oa, ob, ia, ib] = aIsHome ? [c1.fractionalValue, c2.fractionalValue, c1.initialFractionalValue, c2.initialFractionalValue]
      : [c2.fractionalValue, c1.fractionalValue, c2.initialFractionalValue, c1.initialFractionalValue];
    row = { ...row, odds_a: oa, odds_b: ob, open_a: ia, open_b: ib, fair_a: (1 / oa) / (1 / oa + 1 / ob) };
    n++;
  } else none++;
  await sql`INSERT INTO ps_tennis_bookodds ${sql(row)} ON CONFLICT (slug, source) DO NOTHING`;
}
const [b] = await sql`SELECT quota_remaining FROM ps_api_budget WHERE api = 'sofasport'`;
console.log(`fertig: ${n} mit Quote, ${none} ohne; SofaSport übrig ${b.quota_remaining}`);
await sql.end();
