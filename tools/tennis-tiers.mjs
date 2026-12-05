// tennis-tiers — favourite/underdog price bands per level (ITF, Challenger, WTA 125, ATP/WTA tour by tournament name) on ps_tennis_history,
// plus paper BUY results per level. Read-only. Usage: node --env-file=.env tools/tennis-tiers.mjs
import { sql } from '../lib/db.mjs';
const MAIN = /US Open|Masters|Erste Bank|Swiss Indoors|Winston-Salem|Nordic Open|Tour Finals|European Open|Lyon Open|Almaty Open|Chennai Open|Guangzhou Open|Hong Kong|Pan Pacific|Monterrey Open|WTA Finals|Ningbo Open|Japan Women/;
const cls = (tier, title) => tier === 'itf' ? 'ITF' : MAIN.test(title) ? 'Tour ' + tier.toUpperCase() : (tier === 'atp' ? 'Challenger' : 'WTA125');
const rows = (await sql`SELECT tier, title, price_a::float p, (winner = player_a) w, start_time FROM ps_tennis_history
  WHERE price_a IS NOT NULL AND price_a <> 0.5 AND price_a BETWEEN 0.03 AND 0.97 AND winner IS NOT NULL AND title !~ '^Will '`)
  .map(r => { const fav = r.p >= 0.5; return { c: cls(r.tier, r.title), fp: fav ? r.p : 1 - r.p, fw: fav ? r.w : !r.w }; });
const g = {};
const add = (k, cost, win) => { const o = g[k] ??= { n: 0, w: 0, c: 0, v: 0 }; o.n++; o.w += win; o.c += cost; o.v += cost * (1 - cost); };
for (const r of rows) {
  const b = r.fp < 0.6 ? '0.50–0.60' : r.fp < 0.7 ? '0.60–0.70' : r.fp < 0.8 ? '0.70–0.80' : r.fp < 0.9 ? '0.80–0.90' : '0.90–0.97';
  add(`${r.c} | Fav ${b}`, Math.min(0.99, r.fp + 0.01), r.fw);
  add(`${r.c} | Dog ${(1 - r.fp).toFixed(2) < 0.2 ? '<0.20' : (1 - r.fp) < 0.3 ? '0.20–0.30' : (1 - r.fp) < 0.4 ? '0.30–0.40' : '0.40–0.50'}`, Math.min(0.99, 1 - r.fp + 0.01), !r.fw);
  add(`${r.c} | A Fav 0.60–0.85`, r.fp >= 0.6 && r.fp <= 0.85 ? r.fp + 0.01 : NaN, r.fw);
}
const out = Object.entries(g).filter(([, o]) => o.n >= 30 && !isNaN(o.c)).sort(([a], [b]) => a.localeCompare(b)).map(([k, o]) => {
  const z = (o.w - o.c) / Math.sqrt(o.v);
  return { k, n: o.n, treffer: (100 * o.w / o.n).toFixed(1), kosten: (o.c / o.n).toFixed(3), 'pnl$5': (5 * (o.w - o.c)).toFixed(1), roi: (100 * (o.w - o.c) / o.c).toFixed(1), z: z.toFixed(1), '': z >= 2 ? '★' : z <= -2 ? '☠' : '' };
});
console.table(out);
// paper signals per class
const sig = await sql`SELECT tier, match, strategy, pm_price::float p, result FROM ps_signals WHERE sport='tennis' AND decision='BUY' AND result IN ('win','loss')`;
const s = {};
for (const r of sig) { const c = cls(r.tier ?? '', r.match ?? ''); const o = s[c] ??= { n: 0, w: 0, pnl: 0 }; o.n++; o.w += r.result === 'win'; o.pnl += 5 * ((r.result === 'win') - r.p); }
console.table(Object.fromEntries(Object.entries(s).map(([k, o]) => [k, { n: o.n, treffer: (100 * o.w / o.n).toFixed(1), pnl: o.pnl.toFixed(2) }])));
await sql.end();
