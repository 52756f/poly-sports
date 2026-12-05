// football-backtest — tests YES and NO strategies on ps_football_history (closed Polymarket matches, pre-game Yes prices).
// Read-only. Usage: node --env-file=.env tools/football-backtest.mjs [slippage=0.01] [since=YYYY-MM-DD]
// NO price = 1 − Yes price (+ slippage). 5 shares per buy, win pays 1. Fees not included.
// z = (wins − Σ cost) / √Σ cost(1−cost): below −2 → ☠ (side wins clearly less than it costs), above +2 → ★.
import { sql } from '../lib/db.mjs';
import { WOMEN_LEAGUES } from '../jobs/football-scan.mjs';

const SLIP = Number(process.argv[2] ?? 0.01), SINCE = process.argv[3] ?? '2000-01-01';
const rows = await sql`SELECT * FROM ps_football_history
  WHERE p_home IS NOT NULL AND p_draw IS NOT NULL AND p_away IS NOT NULL AND start_time >= ${SINCE}::date
    AND p_home BETWEEN 0.02 AND 0.98 AND p_draw BETWEEN 0.02 AND 0.98 AND p_away BETWEEN 0.02 AND 0.98
    -- clean pre-game books only: untraded markets show ~0.50 three times (sum ≈ 1.5); a wrong gameStartTime gives
    -- in-play or post-match prices (draw 0.99 …). Pre-game the three Yes prices sum to ≈ 1.00–1.05.
    AND p_home + p_draw + p_away BETWEEN 0.95 AND 1.10
  ORDER BY start_time`;
await sql.end();

const M = rows.map(r => {
  const p = { home: Number(r.p_home), draw: Number(r.p_draw), away: Number(r.p_away) };
  const fav = p.home >= p.away ? 'home' : 'away', dog = fav === 'home' ? 'away' : 'home';
  return { ...r, p, fav, dog, women: WOMEN_LEAGUES.includes(r.league), sum: p.home + p.draw + p.away };
});
console.log(`${M.length} Spiele mit drei Preisen (Schlupf ${SLIP}, seit ${SINCE}); Ø Summe der Ja-Preise ${(M.reduce((a, m) => a + m.sum, 0) / M.length).toFixed(3)}`);
console.log(`Ausgänge: Favorit ${pct(M.filter(m => m.result === m.fav).length / M.length)}, Remis ${pct(M.filter(m => m.result === 'draw').length / M.length)}, Außenseiter ${pct(M.filter(m => m.result === m.dog).length / M.length)}`);
function pct(x) { return (x * 100).toFixed(1) + ' %'; }

// A bet: { cost, win } per match; buy(m) returns null (no bet) or { side: 'yes'|'no', outcome }.
function bet(m, side, outcome) {
  const y = m.p[outcome], hit = m.result === outcome;
  return side === 'yes' ? { cost: Math.min(0.99, y + SLIP), win: hit } : { cost: Math.min(0.99, 1 - y + SLIP), win: !hit };
}
function report(title, pickFn) {
  const g = {};
  for (const m of M) {
    const b = pickFn(m); if (!b) continue;
    const x = bet(m, ...b);
    for (const k of ['alle', m.women ? 'Frauen' : 'Männer']) {
      const o = g[k] ??= { n: 0, w: 0, c: 0, v: 0 }; o.n++; o.w += x.win; o.c += x.cost; o.v += x.cost * (1 - x.cost);
    }
  }
  console.log(`\n${title}`);
  console.table(Object.fromEntries(Object.entries(g).map(([k, o]) => {
    const z = (o.w - o.c) / Math.sqrt(o.v);
    return [k, { n: o.n, treffer: pct(o.w / o.n), 'Ø kosten': (o.c / o.n).toFixed(3), 'pnl $ (5 sh)': (5 * (o.w - o.c)).toFixed(2),
      roi: pct((o.w - o.c) / o.c), z: z.toFixed(1), '': z <= -2 ? '☠' : z >= 2 ? '★' : '' }];
  })));
}

// 1) Calibration of the Yes price per outcome type (what NO earns is the mirror image).
const cal = {};
const b5 = p => { const lo = Math.floor(p * 20) / 20; return `${lo.toFixed(2)}–${(lo + 0.05).toFixed(2)}`; };
for (const m of M) for (const [type, o] of [['Favorit', m.fav], ['Remis', 'draw'], ['Außenseiter', m.dog]]) {
  const k = `${type} ${b5(m.p[o])}`, c = cal[k] ??= { n: 0, w: 0, p: 0 };
  c.n++; c.w += m.result === o; c.p += m.p[o];
}
console.log('\nJa-Preis gegen Ausgang (ohne Schlupf): tritt der Ausgang so oft ein, wie der Preis sagt?');
console.table(Object.fromEntries(Object.entries(cal).filter(([, c]) => c.n >= 25).sort().map(([k, c]) => {
  const z = (c.w - c.p) / Math.sqrt(c.p * (1 - c.p / c.n));
  return [k, { n: c.n, 'tritt ein': pct(c.w / c.n), 'Preis sagt': pct(c.p / c.n), z: z.toFixed(1), 'Ja': z >= 2 ? '★ billig' : z <= -2 ? '☠ zu teuer → NO' : '' }];
})));

// 2) Strategies
report('Heute A: JA Favorit 0.50–0.80', m => (m.p[m.fav] >= 0.50 && m.p[m.fav] <= 0.80 ? ['yes', m.fav] : null));
for (const x of [0.26, 0.28, 0.30, 0.32]) {
  report(`NO Favorit, wenn Remis ≥ ${x.toFixed(2)}`, m => (m.p.draw >= x ? ['no', m.fav] : null));
  report(`NO Außenseiter, wenn Remis ≥ ${x.toFixed(2)}`, m => (m.p.draw >= x ? ['no', m.dog] : null));
}
for (const y of [0.40, 0.45, 0.50]) report(`NO Favorit, wenn Favorit ≤ ${y.toFixed(2)} (kein klarer Favorit)`, m => (m.p[m.fav] <= y ? ['no', m.fav] : null));
report('NO Remis (immer)', () => ['no', 'draw']);
// User 2026-12-05: "kann auch draw NO sein, wenn der Preis passt" → NO on the draw per draw-price band.
for (const [lo, hi] of [[0.15, 0.20], [0.20, 0.25], [0.25, 0.28], [0.28, 0.30], [0.30, 0.33], [0.33, 0.40]])
  report(`NO Remis, wenn Remis ${lo.toFixed(2)}–${hi.toFixed(2)}`, m => (m.p.draw >= lo && m.p.draw < hi ? ['no', 'draw'] : null));
report('NO Remis, wenn Remis ≤ 0.25 (klarer Favorit)', m => (m.p.draw <= 0.25 ? ['no', 'draw'] : null));
report('JA Remis, wenn Remis ≥ 0.30 (Gegenprobe)', m => (m.p.draw >= 0.30 ? ['yes', 'draw'] : null));
