// tennis-elo — own Elo rating from closed Polymarket singles (ps_tennis_history), tested walk-forward against the market.
// Read-only. Usage: node --env-file=.env tools/tennis-elo.mjs [K=32] [minMatches=3] [evalFrom=2026-10-15]
// No look-ahead by construction: each match is predicted with the ratings from earlier matches only, then the ratings
// are updated with its result. Men and women are separate pools; ITF, Challenger and tour share one pool per gender.
// Question: does Elo add anything to the Polymarket price (log-loss, blend, edge strategies with 1 ct slippage)?
import { sql } from '../lib/db.mjs';
import { nameKey } from '../lib/names.mjs';

const K = Number(process.argv[2] ?? 32), MINM = Number(process.argv[3] ?? 3), EVAL_FROM = new Date(process.argv[4] ?? '2026-10-15');
const SPLIT = new Date('2026-11-16');               // blend fitted before, tested after
const SLIP = 0.01;
const gender = (tier, title) => tier === 'wta' || /\bW\d|Women/.test(title) ? 'w' : 'm';

const rows = await sql`SELECT tier, title, player_a, player_b, winner, price_a::float p, start_time FROM ps_tennis_history
  WHERE winner IS NOT NULL ORDER BY start_time, slug`;
await sql.end();

const R = new Map(), N = new Map();
const get = k => R.get(k) ?? 1500;
const ev = [];
for (const r of rows) {
  const g = gender(r.tier, r.title), a = g + ':' + nameKey(r.player_a), b = g + ':' + nameKey(r.player_b);
  const ea = 1 / (1 + 10 ** ((get(b) - get(a)) / 400));
  const aWon = r.winner === r.player_a;
  if (r.tier === 'itf' && r.start_time >= EVAL_FROM && r.p !== null && r.p !== 0.5 && r.p > 0.02 && r.p < 0.98
      && (N.get(a) ?? 0) >= MINM && (N.get(b) ?? 0) >= MINM)
    ev.push({ t: r.start_time, elo: ea, mkt: r.p, y: aWon ? 1 : 0, na: N.get(a), nb: N.get(b) });
  const d = K * ((aWon ? 1 : 0) - ea);
  R.set(a, get(a) + d); R.set(b, get(b) - d);
  N.set(a, (N.get(a) ?? 0) + 1); N.set(b, (N.get(b) ?? 0) + 1);
}

const clip = p => Math.min(0.999, Math.max(0.001, p));
const logit = p => Math.log(clip(p) / (1 - clip(p)));
const ll = (list, f) => list.reduce((s, x) => s - (x.y ? Math.log(clip(f(x))) : Math.log(1 - clip(f(x)))), 0) / list.length;
const brier = (list, f) => list.reduce((s, x) => s + (f(x) - x.y) ** 2, 0) / list.length;

// Blend: p = σ(a·logit(market) + b·logit(elo)), fitted by gradient descent on the fit period.
const fit = ev.filter(x => x.t < SPLIT), test = ev.filter(x => x.t >= SPLIT);
let wa = 1, wb = 0;
for (let it = 0; it < 3000; it++) {
  let ga = 0, gb = 0;
  for (const x of fit) { const z = wa * logit(x.mkt) + wb * logit(x.elo), p = 1 / (1 + Math.exp(-z)); ga += (p - x.y) * logit(x.mkt); gb += (p - x.y) * logit(x.elo); }
  wa -= 0.5 * ga / fit.length; wb -= 0.5 * gb / fit.length;
}
const blend = x => 1 / (1 + Math.exp(-(wa * logit(x.mkt) + wb * logit(x.elo))));

console.log(`Elo K=${K}, mind. ${MINM} frühere Spiele je Spieler, ITF ab ${EVAL_FROM.toISOString().slice(0, 10)}: ${ev.length} Spiele (Anpassung ${fit.length}, Test ab ${SPLIT.toISOString().slice(0, 10)}: ${test.length}); ${R.size} Spieler bewertet`);
console.log('\nVorhersagegüte (kleiner = besser):');
console.table(Object.fromEntries([['Anpassung', fit], ['Test', test]].map(([k, l]) => [k, {
  'log-loss Markt': ll(l, x => x.mkt).toFixed(4), 'log-loss Elo': ll(l, x => x.elo).toFixed(4), 'log-loss Mix': ll(l, blend).toFixed(4),
  'Brier Markt': brier(l, x => x.mkt).toFixed(4), 'Brier Elo': brier(l, x => x.elo).toFixed(4), 'Brier Mix': brier(l, blend).toFixed(4) }])));
console.log(`Mix-Gewichte: Markt ${wa.toFixed(2)}, Elo ${wb.toFixed(2)}  (Elo-Gewicht ≈ 0 → Elo bringt nichts über den Preis hinaus)`);

// Edge strategies on the test period: buy the side whose probability beats its price by ≥ edge (ask 0.25–0.85).
const DEAD = [[0.20, 0.30], [0.45, 0.50]];
const inDead = p => DEAD.some(([lo, hi]) => p >= lo && p < hi);
function strat(list, prob, edge, { dogDead = false } = {}) {
  const o = { n: 0, w: 0, c: 0, v: 0, dog: 0 };
  for (const x of list) {
    const pa = prob(x);
    for (const [q, price, won] of [[pa, x.mkt, x.y], [1 - pa, 1 - x.mkt, 1 - x.y]]) {
      const ask = price + SLIP;
      if (q - ask < edge || ask < 0.25 || ask > 0.85) continue;
      if (dogDead && price < 0.5 && inDead(price)) continue;
      o.n++; o.w += won; o.c += ask; o.v += ask * (1 - ask); o.dog += price < 0.5;
    }
  }
  const z = o.v ? (o.w - o.c) / Math.sqrt(o.v) : 0;
  return { käufe: o.n, außenseiter: o.dog, treffer: o.n ? (100 * o.w / o.n).toFixed(1) + ' %' : '-', 'Ø preis': o.n ? (o.c / o.n).toFixed(3) : '-',
    'pnl $ (5 sh)': (5 * (o.w - o.c)).toFixed(2), roi: o.c ? (100 * (o.w - o.c) / o.c).toFixed(1) + ' %' : '-', z: z.toFixed(1), '': z >= 2 ? '★' : z <= -2 ? '☠' : '' };
}
for (const [name, list] of [['Anpassungszeit', fit], ['Testzeit', test]]) {
  console.log(`\nKaufregeln in der ${name} (1 ct Aufschlag, Preis 0,25–0,85):`);
  const t = {};
  for (const e of [0.05, 0.10, 0.15]) {
    t[`Elo-Vorteil ≥ ${e.toFixed(2)}`] = strat(list, x => x.elo, e);
    t[`Elo-Vorteil ≥ ${e.toFixed(2)}, ohne Todeszonen`] = strat(list, x => x.elo, e, { dogDead: true });
    t[`Mix-Vorteil ≥ ${e.toFixed(2)}`] = strat(list, blend, e);
  }
  console.table(t);
}

// Agreement: when Elo and market pick the same favourite vs disagree.
console.log('\nTestzeit: Markt-Favorit gewinnt …');
const agree = test.filter(x => (x.elo >= 0.5) === (x.mkt >= 0.5)), dis = test.filter(x => (x.elo >= 0.5) !== (x.mkt >= 0.5));
for (const [k, l] of [['Elo stimmt zu', agree], ['Elo widerspricht', dis]]) {
  const w = l.filter(x => (x.mkt >= 0.5) === (x.y === 1)).length, p = l.reduce((s, x) => s + Math.max(x.mkt, 1 - x.mkt), 0);
  console.log(`  ${k}: ${l.length} Spiele, Favorit gewinnt ${(100 * w / l.length).toFixed(1)} % (Preis sagt ${(100 * p / l.length).toFixed(1)} %)`);
}
