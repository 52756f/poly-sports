// tennis-backtest — tests tennis strategies on ps_tennis_history (closed Polymarket singles, pre-game price).
// Read-only. Usage: node --env-file=.env tools/tennis-backtest.mjs [slippage=0.01]
// Entry = pre-game price + slippage (ask ≈ last price + 1 cent), 5 shares; win pays 1. Fees not included.
// Caveat: ranks are today's uploaded lists (late Nov) — slight look-ahead for September matches.
import { sql } from '../lib/db.mjs';
import { rankIndex } from '../lib/names.mjs';
import { tourOf } from '../jobs/tennis-scan.mjs';

const SLIP = Number(process.argv[2] ?? 0.01), SINCE = process.argv[3] ?? '2000-01-01';
const all = await sql`SELECT tour, name_key, rank FROM ps_tennis_rankings`;
const R = { atp: rankIndex(all.filter(r => r.tour === 'atp')), wta: rankIndex(all.filter(r => r.tour === 'wta')) };
const rows = await sql`SELECT h.*, b.fair_a AS book_a FROM ps_tennis_history h
  LEFT JOIN ps_tennis_bookodds b ON b.slug = h.slug AND b.source = 'sofasport' AND b.fair_a IS NOT NULL
  WHERE h.price_a > 0.03 AND h.price_a < 0.97 AND h.price_a <> 0.5   -- exactly 0.50 = market never traded
    AND coalesce(h.start_time, h.closed_at) >= ${SINCE}::date
  ORDER BY h.start_time`;

const M = [];
for (const h of rows) {
  const tour = tourOf(h.tier, h.title);
  const pa = Number(h.price_a);
  const ba = h.book_a === null ? null : Number(h.book_a);
  const s = [{ name: h.player_a, p: pa, book: ba }, { name: h.player_b, p: 1 - pa, book: ba === null ? null : 1 - ba }];
  for (const x of s) { x.rank = tour ? R[tour](x.name) : null; x.win = x.name === h.winner; }
  const lvl = h.tier === 'itf' ? (h.title.match(/^([MW]\d+)/)?.[1] ?? null) : null;   // M15, M25, W15, W35 …
  M.push({ tier: h.tier, group: h.tier === 'itf' ? 'ITF' : 'ATP/WTA', s, t: h.start_time, lvl });
}
const ranked = M.filter(m => m.s[0].rank && m.s[1].rank);
console.log(`${rows.length} Spiele mit Preis, ${ranked.length} mit beiden Rängen (Schlupf ${SLIP})`);

const model = (m, e) => { const [a, b] = [m.s[0].rank ** e, m.s[1].rank ** e]; return [b / (a + b), a / (a + b)]; };
function report(title, pickFn, list = M) {
  const out = {};
  for (const m of list) {
    const i = pickFn(m); if (i === null || i === undefined) continue;
    const x = m.s[i], cost = Math.min(0.99, x.p + SLIP);
    for (const g of [m.group, 'alle']) {
      const o = out[g] ??= { n: 0, w: 0, px: 0, pnl: 0 };
      o.n++; o.w += x.win; o.px += cost; o.pnl += 5 * ((x.win ? 1 : 0) - cost);
    }
  }
  console.log(`\n${title}`);
  console.table(Object.fromEntries(Object.entries(out).map(([g, o]) => [g, { n: o.n, treffer: (o.w / o.n * 100).toFixed(1) + ' %',
    'Ø preis': (o.px / o.n).toFixed(3), 'pnl $': o.pnl.toFixed(2), roi: (o.pnl / (5 * o.px) * 100).toFixed(1) + ' %' }])));
}

// 1) Does the rank still say anything? Better-ranked player: win rate vs market price, by rank level.
const lvl = m => { const w = Math.max(m.s[0].rank, m.s[1].rank); return w <= 150 ? 'a) beide ≤150' : w <= 500 ? 'b) schlechter 151–500' : 'c) schlechter >500'; };
const cal = {};
for (const m of ranked) {
  const b = m.s[0].rank < m.s[1].rank ? 0 : 1, ratio = m.s[1 - b].rank / m.s[b].rank;
  const k = `${lvl(m)} · Abstand ${ratio >= 3 ? '≥3x' : ratio >= 1.5 ? '1.5–3x' : '<1.5x'}`;
  const o = cal[k] ??= { n: 0, w: 0, px: 0 }; o.n++; o.w += m.s[b].win; o.px += m.s[b].p;
}
console.log('\nBesser platzierter Spieler: gewinnt er öfter, als der Markt sagt?');
console.table(Object.fromEntries(Object.entries(cal).sort().map(([k, o]) => [k, { n: o.n, 'gewinnt': (o.w / o.n * 100).toFixed(1) + ' %', 'Markt sagt': (o.px / o.n * 100).toFixed(1) + ' %', 'Diff': ((o.w - o.px) / o.n * 100).toFixed(1) }])));

// 2) Strategies
const fav = m => (m.s[0].p >= m.s[1].p ? 0 : 1);
const bPick = (e, opt = {}) => m => {
  if (!m.s[0].rank || !m.s[1].rank) return null;
  const P = model(m, e), edges = m.s.map((x, i) => P[i] - (x.p + SLIP)), i = edges[0] >= edges[1] ? 0 : 1;
  if (edges[i] < (opt.edge ?? 0.04) || m.s[i].p < (opt.min ?? 0.25) || m.s[i].p > 0.85) return null;
  if (opt.favOnly && i !== fav(m)) return null;
  return i;
};
report('A: Marktfavorit 0.60–0.85', m => { const i = fav(m); return m.s[i].p >= 0.60 && m.s[i].p <= 0.85 ? i : null; });
report('B heute: Rang-Modell ^0.35, Vorteil ≥0.04', bPick(0.35), ranked);
for (const e of [0.5, 0.75, 1.0]) report(`B Exponent ${e}`, bPick(e), ranked);
report('B nur Favoritenseite (^0.35)', bPick(0.35, { favOnly: true }), ranked);
report('Bestätigung: Marktfavorit 0.60–0.85 UND besser platziert mit Abstand ≥3x', m => {
  const i = fav(m), o = 1 - i; if (!m.s[i].rank || !m.s[o].rank) return null;
  return m.s[i].p >= 0.60 && m.s[i].p <= 0.85 && m.s[o].rank / m.s[i].rank >= 3 ? i : null; }, ranked);
report('Gegenprobe: Marktfavorit 0.60–0.85, aber SCHLECHTER platziert', m => {
  const i = fav(m), o = 1 - i; if (!m.s[i].rank || !m.s[o].rank) return null;
  return m.s[i].p >= 0.60 && m.s[i].p <= 0.85 && m.s[i].rank > m.s[o].rank ? i : null; }, ranked);

// ── Todeszonen ───────────────────────────────────────────────────────────────────────────────────────────────
// Every side of every match is a possible buy at its pre-game price (+ slippage). Per bucket: how often it won vs
// what was paid. z = (wins − Σ price) / √Σ p(1−p): below −2 the loss is unlikely to be chance → ☠ (dead zone),
// above +2 → ★ (the market underprices this zone). Buying A at p is selling B at 1−p, so zones mirror each other.
function zones(title, items, keyFn) {
  const z = {};
  for (const it of items) {
    const k = keyFn(it); if (k === null) continue;
    const cost = Math.min(0.99, it.p + SLIP), o = z[k] ??= { n: 0, w: 0, px: 0, v: 0 };
    o.n++; o.w += it.win; o.px += cost; o.v += cost * (1 - cost);
  }
  console.log(`\n${title}`);
  console.table(Object.fromEntries(Object.entries(z).sort().filter(([, o]) => o.n >= 20).map(([k, o]) => {
    const zz = (o.w - o.px) / Math.sqrt(o.v), roi = (o.w - o.px) / o.px * 100;
    return [k, { n: o.n, 'gewinnt': (o.w / o.n * 100).toFixed(1) + ' %', 'bezahlt': (o.px / o.n * 100).toFixed(1) + ' %',
      roi: roi.toFixed(1) + ' %', z: zz.toFixed(1), '': zz <= -2 ? '☠ Todeszone' : zz >= 2 ? '★' : '' }];
  })));
}
const sides = M.flatMap(m => m.s.map(x => ({ ...x, group: m.group, tier: m.tier })));
const b5 = p => { const lo = Math.floor(p * 20) / 20; return `${lo.toFixed(2)}–${(lo + 0.05).toFixed(2)}`; };
for (const g of ['ITF', 'ATP/WTA']) zones(`Todeszonen Polymarket-Preis · ${g} (alle Spiele, beide Seiten)`, sides.filter(x => x.group === g), x => b5(x.p));
zones('Todeszonen ITF Favoritenseite nach Turnierstufe × Preis (10-Cent-Schritte)',
  M.filter(m => m.group === 'ITF').map(m => ({ ...m.s[m.s[0].p >= m.s[1].p ? 0 : 1], lvl: m.lvl })),
  x => { const lo = Math.floor(x.p * 10) / 10; return x.lvl ? `${x.lvl} ${lo.toFixed(1)}–${(lo + 0.1).toFixed(1)}` : null; });

// Bookmaker (SofaSport/Bet365) — only matches with stored odds.
const withBook = sides.filter(x => x.book !== null);
if (withBook.length) {
  console.log(`\nMit Buchmacher-Quote: ${withBook.length / 2} Spiele`);
  const ll = (q, w) => -Math.log(Math.min(0.999, Math.max(0.001, w ? q : 1 - q)));
  const A = withBook.filter((_, i) => i % 2 === 0);
  const score = f => (A.reduce((a, x) => a + ll(f(x), x.win), 0) / A.length).toFixed(4);
  const brier = f => (A.reduce((a, x) => a + (f(x) - (x.win ? 1 : 0)) ** 2, 0) / A.length).toFixed(4);
  console.log(`Log-Loss (kleiner = besser): Polymarket ${score(x => x.p)}, Bet365 ${score(x => x.book)}, Mittel ${score(x => (x.p + x.book) / 2)}`);
  console.log(`Brier    (kleiner = besser): Polymarket ${brier(x => x.p)}, Bet365 ${brier(x => x.book)}, Mittel ${brier(x => (x.p + x.book) / 2)}`);
  zones('Zonen nach Bet365-Wahrscheinlichkeit (Kauf zum Polymarket-Preis)', withBook, x => b5(x.book));
  zones('Zonen nach Abstand Bet365 − Polymarket (Kauf zum Polymarket-Preis)', withBook, x => {
    const d = x.book - x.p; return d >= 0.06 ? 'a) ≥ +0.06' : d >= 0.03 ? 'b) +0.03…0.06' : d >= 0.01 ? 'c) +0.01…0.03' : d > -0.01 ? 'd) ±0.01' : d > -0.03 ? 'e) −0.01…−0.03' : 'f) ≤ −0.03'; });
}

// Real tennis trades (trades table, not paper): entry price vs result, actual pnl.
const real = await sql`SELECT entry_price::float p, pnl::float pnl, size_usd::float usd, outcome FROM trades
  WHERE sport = 'tennis' AND NOT dry_run AND outcome IN ('win', 'loss') AND entry_price > 0 AND entry_price < 1`;
const rz = {};
for (const t of real) { const k = b5(t.p), o = rz[k] ??= { n: 0, w: 0, pnl: 0, usd: 0 }; o.n++; o.w += t.outcome === 'win'; o.pnl += t.pnl ?? 0; o.usd += t.usd ?? 0; }
console.log(`\nEchte Tennis-Trades (${real.length}, Tabelle trades) nach Kaufpreis`);
console.table(Object.fromEntries(Object.entries(rz).sort().map(([k, o]) => [k, { n: o.n, treffer: (o.w / o.n * 100).toFixed(0) + ' %', 'pnl $': o.pnl.toFixed(2), roi: o.usd ? (o.pnl / o.usd * 100).toFixed(0) + ' %' : '—' }])));
await sql.end();
