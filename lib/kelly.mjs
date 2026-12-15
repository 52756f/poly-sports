// Kelly sizing in paper mode (user 2026-12-09: "bau die Kelly Auswertung im Papiermodus, die Balance wird erst im
// Livemodus gefüllt" + "Kelly nur bei z >= 2 einsetzen"). Evaluation only: nothing is bought, no wallet is read.
//
// No ranking model: the win probability comes from the price history (ps_tennis_history) per SEGMENT
// gender × level (ITF / Challenger-WTA125) × real round class (from the ITF draws) × price band.
// Round classes (user 2026-12-09: "Kelly dort verwenden, wo wir einen Vorteil gemessen haben"): early quali (Q1, or
// Q1/Q2 of a 3-round quali) — the measured edge; last quali round (Q2 of 2, Q3 of 3) — none; main R1; R2+.
// A buy with a known round uses only its own round segment (no fallback), so a round without edge never borrows one.
// edge = (favourite wins − Σ price) / n − cost (1 ct spread/slippage) − 1 standard error (conservative),
// p = signal price + edge, Kelly f* = edge / (1 − price), stake = FRACTION × f* × equity, capped.
// Only segments whose history shows z ≥ Z_MIN get a stake; all others: "kein belegter Vorteil".
// Out of sample: segments use only history that started before the first paper buy that is simulated.
import { nameKey } from './names.mjs';
import { levelOf, genderOf } from './tennis-players.mjs';
import { tourOf } from './tennis-strategies.mjs';

export const KELLY = {
  start: 100,          // notional bankroll in $ (paper; the real balance comes only in live mode)
  fraction: 0.25,      // quarter Kelly
  maxBet: 0.05,        // at most 5 % of equity per buy
  maxOpen: 0.5,        // at most 50 % of equity in open buys at once
  cost: 0.01,          // 1 ct below the history price (spread / slippage)
  zMin: 2,             // user: only segments with z ≥ 2
  minN: 100,           // a round segment needs this many matches, else no stake (buys without round: all-rounds segment)
  minShares: 5,        // Polymarket order minimum
};

// Band 0.90–1.00 excluded (user 2026-12-15): near q=1, 1−q is tiny so Kelly f* = edge/(1−q) amplifies any estimation
// error hugely, while the per-match variance p(1−p) shrinks too, making z over-sensitive to small deviations — the
// men's Chall/125 "ohne Runde" segment there showed z ≈ 2.4 on only a 0.64 %-after-cost edge, too thin to trust at that
// leverage. No live strategy buys in this band anyway (S caps at 0.90, Z at 0.80). Prices ≥ 0.90 get no segment at all
// (bandOf → null), so they are skipped by buildSegments, segmentFor and segmentTable alike — never staked, never shown.
const BANDS = [[0.50, 0.60], [0.60, 0.70], [0.70, 0.80], [0.80, 0.90]];
export const bandOf = p => { const b = BANDS.find(([lo, hi]) => p >= lo && p < hi); return b ? `${b[0].toFixed(2)}–${b[1].toFixed(2)}` : null; };
export function roundClass(r, total) {
  if (!r) return null;
  const q = /^Q(\d+)$/.exec(r);
  if (q) return total ? (+q[1] < +total ? 'Q' : 'QL') : null;          // quali without draw size: unknown class
  return r === 'R1' ? 'R1' : 'R2+';
}
const levelClass = tier => tier === 'itf' ? 'ITF' : 'Chall/125';
const RC_NAME = { Q: 'Quali früh', QL: 'Quali letzte Runde', R1: 'Hauptfeld R1', 'R2+': 'ab R2', '*': 'ohne Runde (alle Runden)' };
export const segLabel = k => { const [g, lvl, rc, band] = k.split('|'); return `${g === 'wta' ? 'Damen' : 'Herren'} ${lvl} ${RC_NAME[rc] ?? rc} ${band}`; };

// History rows (ps_tennis_history: tier, title, player_a, player_b, winner, price_a, void, itf_round, start_time) →
// Map key → { n, w, sp, sv }. Keys "g|lvl|rc|band" and "g|lvl|*|band". Untraded (price exactly 0.50) and voids skipped.
export function buildSegments(hist) {
  const segs = new Map();
  const add = (k, won, p) => { const x = segs.get(k) ?? { n: 0, w: 0, sp: 0, sv: 0 }; x.n++; x.w += won; x.sp += p; x.sv += p * (1 - p); segs.set(k, x); };
  for (const h of hist) {
    const pa = Number(h.price_a);
    if (h.void || !h.winner || !Number.isFinite(pa) || Math.abs(pa - 0.5) <= 0.005) continue;
    const level = levelOf(h.tier, h.title);
    if (level === 'ATP' || level === 'WTA') continue;                       // main tour is out
    const gm = genderOf(h.tier, level), g = gm === 'w' ? 'wta' : gm === 'm' ? 'atp' : null;
    if (!g) continue;
    const favA = pa >= 0.5, fav = favA ? pa : 1 - pa, band = bandOf(fav);
    if (!band) continue;
    const won = nameKey(h.winner) === nameKey(favA ? h.player_a : h.player_b) ? 1 : 0;
    const lvl = levelClass(h.tier), rc = roundClass(h.itf_round, h.itf_rounds_total);
    add(`${g}|${lvl}|*|${band}`, won, fav);
    if (rc) add(`${g}|${lvl}|${rc}|${band}`, won, fav);
  }
  return segs;
}

// Segment for one buy: its own round segment if the round is known (needs ≥ minN matches, else null = no stake);
// the band over all rounds only when the round is unknown (Challenger / WTA 125, unmatched ITF).
export function segmentFor(segs, { gender, tier, round, roundsTotal, price }, cfg = KELLY) {
  const band = bandOf(price);
  if (!band || !gender) return null;
  const lvl = levelClass(tier), rc = roundClass(round, roundsTotal);
  const key = rc ? `${gender}|${lvl}|${rc}|${band}` : `${gender}|${lvl}|*|${band}`;
  const s = segs.get(key);
  if (!s || !s.n || (rc && s.n < cfg.minN)) return null;
  const z = s.sv > 0 ? (s.w - s.sp) / Math.sqrt(s.sv) : 0;
  const edge = (s.w - s.sp) / s.n - cfg.cost - Math.sqrt(s.sv) / s.n;   // conservative: minus spread and one standard error
  return { key, n: s.n, z, edge, hit: s.w / s.n, avgPrice: s.sp / s.n };
}

// Kelly fraction of a binary share bought at q with true probability q + edge.
export const kellyFraction = (edge, q) => (q > 0 && q < 1 ? edge / (1 - q) : 0);

// Paper bankroll simulation. buys: decided paper buys { id, decided_at, resolved_at, start_time, pm_price, result,
// tier, match, itf_round }. Buys in decision order; a buy's money is locked until its result (resolved_at, else start + 3 h).
export function simulateKelly(buys, segs, cfg = KELLY) {
  const rows = buys.filter(b => b.result && b.decided_at).map(b => ({ ...b, q: Number(b.pm_price),
    at: +new Date(b.decided_at), end: +new Date(b.resolved_at ?? (+new Date(b.start_time) + 3 * 3_600_000)) }))
    .sort((a, b) => a.at - b.at);
  let cash = cfg.start, open = [];
  const per = new Map(), timeline = [], skipped = { noEdge: 0, tooSmall: 0, noRoom: 0 };
  let peak = cfg.start, maxDd = 0, bets = 0, staked = 0, wins = 0, losses = 0;
  const settle = until => {
    open.sort((a, b) => a.end - b.end);
    while (open.length && open[0].end <= until) {
      const o = open.shift();
      const pay = o.result === 'win' ? o.shares : o.result === 'void' ? o.shares * 0.5 : 0;
      cash += pay;
      const eq = equity();
      peak = Math.max(peak, eq); maxDd = Math.max(maxDd, peak ? (peak - eq) / peak : 0);
      timeline.push({ t: new Date(o.end).toISOString(), equity: +eq.toFixed(2) });
    }
  };
  const openCost = () => open.reduce((a, o) => a + o.cost, 0);
  const equity = () => cash + openCost();
  for (const b of rows) {
    settle(b.at);
    const gender = tourOf(b.tier, b.match);
    const seg = segmentFor(segs, { gender, tier: b.tier, round: b.itf_round, roundsTotal: b.itf_rounds_total, price: b.q }, cfg);
    const info = { seg: seg?.key ?? null, segLabel: seg ? segLabel(seg.key) : null, z: seg ? +seg.z.toFixed(2) : null,
      edge: seg ? +seg.edge.toFixed(4) : null, f: null, stake: 0, shares: 0, pnl: 0, why: null };
    per.set(String(b.id), info);
    if (!seg || seg.z < cfg.zMin || seg.edge <= 0) { info.why = !seg ? 'kein Segment' : seg.z < cfg.zMin ? `z ${seg.z.toFixed(1)} < ${cfg.zMin}` : 'Vorteil nach Kosten ≤ 0'; skipped.noEdge++; continue; }
    const f = kellyFraction(seg.edge, b.q), eq = equity();
    info.f = +f.toFixed(4);
    const want = Math.min(cfg.fraction * f, cfg.maxBet) * eq;               // Kelly stake before the limits
    if (want / b.q < cfg.minShares) { info.why = `Kelly-Einsatz unter ${cfg.minShares} Anteilen`; skipped.tooSmall++; continue; }
    const stake = Math.min(want, Math.max(0, cfg.maxOpen * eq - openCost()), cash);
    const shares = Math.floor((stake / b.q) * 100) / 100;
    if (shares < cfg.minShares) { info.why = 'kein Platz (zu viel offen)'; skipped.noRoom++; continue; }
    const cost = shares * b.q;
    cash -= cost; bets++; staked += cost;
    open.push({ end: b.end, shares, cost, result: b.result });
    const pay = b.result === 'win' ? shares : b.result === 'void' ? shares * 0.5 : 0;
    if (b.result === 'win') wins++; else if (b.result === 'loss') losses++;
    Object.assign(info, { stake: +cost.toFixed(2), shares, pnl: +(pay - cost).toFixed(2) });
  }
  settle(Infinity);
  const end = equity();
  return { cfg, start: cfg.start, end: +end.toFixed(2), pnl: +(end - cfg.start).toFixed(2), roi: (end - cfg.start) / cfg.start,
    bets, wins, losses, staked: +staked.toFixed(2), maxDrawdown: maxDd, skipped, timeline, per };
}

// Segments for the evaluation, from history before `before` (first simulated buy). Cached 1 h per cutoff day.
const cache = new Map();
export async function loadKellySegments(db, before) {
  const day = new Date(before ?? Date.now()).toISOString().slice(0, 10);
  const hit = cache.get(day);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.segs;
  const hist = await db`SELECT tier, title, player_a, player_b, winner, price_a, void, itf_round, itf_rounds_total FROM ps_tennis_history
    WHERE start_time < ${day} AND winner IS NOT NULL`;
  const segs = buildSegments(hist);
  cache.set(day, { at: Date.now(), segs });
  return segs;
}
// Segment table for display: every segment with n ≥ 30, z and the conservative edge.
export const segmentTable = (segs, cfg = KELLY) => [...segs.entries()].filter(([, s]) => s.n >= 30).map(([key, s]) => {
  const z = s.sv > 0 ? (s.w - s.sp) / Math.sqrt(s.sv) : 0;
  return { key, label: segLabel(key), n: s.n, hit: s.w / s.n, avgPrice: s.sp / s.n, z: +z.toFixed(2),
    edge: +((s.w - s.sp) / s.n - cfg.cost - Math.sqrt(s.sv) / s.n).toFixed(4),
    active: z >= cfg.zMin && (key.split('|')[2] === '*' || s.n >= cfg.minN) };
}).sort((a, b) => b.z - a.z);
