// Paper-mode evaluation of decided signals (ps_signals, dry_run BUYs), shared by the dashboard
// (GET /api/signals/stats) and the command line (tools/report.mjs) so both show the same numbers.
import { TENNIS_STRATEGIES, strategyKeys, isMainTour, tourOf, itfLevel } from './tennis-strategies.mjs';
import { nameKey } from './names.mjs';
import { simulateKelly, segmentTable, KELLY } from './kelly.mjs';
import { tournamentOf } from './tennis-players.mjs';

const N = v => (v === null || v === undefined ? null : Number(v));   // numeric columns arrive as strings
const isoOrNull = d => (d ? new Date(d).toISOString() : null);

// Women's football leagues: league name with "Frauen" or a Polymarket women's code (list: WOMEN_LEAGUES in jobs/football-scan.mjs).
export const WOMEN = /Frauen|^(WWCQUEFA|WEUQ|WEUC|UWEC|UWCL|WSL2?|NWSL|FIFAW|U20WWC|ASEANW)$/i;

// Columns signalStats needs from ps_signals.
export const STATS_COLUMNS = ['strategy', 'tier', 'pm_price', 'result', 'resolved_at', 'start_time', 'match', 'pick', 'favourite',
  'rank_a', 'rank_b', 'spread', 'decided_at', 'first_seen', 'id', 'itf_round', 'itf_rounds_total'];

// "Auswertung nach Merkmal" (user 2026-12-06: "die Ergebnisse von allen Seiten beleuchten"): decided paper buys grouped
// by one feature at a time. z = (wins − Σ price) / √Σ price·(1−price): how far the hit count is from what the prices
// predicted; |z| < 2 is indistinguishable from chance. Voids count half a win (refund at 0.5 is not modelled exactly).
// Player age at match time (user 2026-12-18, after the Madaras discussion): ps_tennis_player_info.born is the
// field the user keeps up to date by hand (plus the one-off Wikipedia fill), same source as the blacklist check.
// Matched via nameKey like every other player lookup in this codebase, since pick/favourite are display names.
export function signalFacets(sport, done, SH, { surfaceMap = null, ageMap = null } = {}) {
  const N = v => (v === null || v === undefined ? null : Number(v));
  const level = r => {
    if (sport !== 'tennis') return r.tier || '—';
    if (r.tier === 'itf') return itfLevel('itf', r.match) ?? 'ITF';
    const main = isMainTour(r.tier, r.match);
    return r.tier === 'atp' ? (main ? 'ATP-Tour' : 'Challenger') : (main ? 'WTA-Tour' : 'WTA 125');
  };
  const band = r => { const p = N(r.pm_price), lo = Math.floor(p * 20 + 1e-9) / 20;
    return `${lo.toFixed(2).replace('.', ',')}–${(lo + 0.05).toFixed(2).replace('.', ',')}`; };
  const lead = r => { const t = r.decided_at ?? r.first_seen; if (!t) return '—';
    const h = (new Date(r.start_time) - new Date(t)) / 3_600_000;
    return h < 2 ? 'unter 2 h' : h < 8 ? '2–8 h' : h < 24 ? '8–24 h' : 'über 24 h'; };
  const spread = r => { const s = N(r.spread); return s === null ? '—' : s <= 0.0105 ? '≤ 1 ¢' : s <= 0.0205 ? '2 ¢' : '3–4 ¢'; };
  const ranks = r => r.rank_a && r.rank_b ? 'beide bekannt' : r.rank_a || r.rank_b ? 'nur einer bekannt' : 'keiner bekannt';
  const ageBucket = a => a < 20 ? '< 20' : a < 23 ? '20-22' : a < 26 ? '23-25' : a < 29 ? '26-28' : a < 32 ? '29-31' : '32+';
  const ageValue = r => { const born = ageMap?.get(nameKey(r.pick)); return born ? new Date(r.start_time).getUTCFullYear() - born : null; };
  const age = r => { const v = ageValue(r); return v === null ? null : ageBucket(v); };
  const AGE_ORDER = ['< 20', '20-22', '23-25', '26-28', '29-31', '32+'];
  // Ab 28 als eigenes Attribut (user 2026-12-18, nach den Bucket-Ergebnissen 26-28/29-31 bei beiden
  // Geschlechtern negativ): zweiwertige Markierung neben dem feinen Bucket, nicht nur eine Beobachtung daraus.
  const age28 = r => { const v = ageValue(r); return v === null ? null : v >= 28 ? 'ab 28' : 'unter 28'; };
  const AGE28_ORDER = ['unter 28', 'ab 28'];
  // Surface (user 2026-12-17, drill-down after the D/0.50–0.55 check): ITF only, Hart and Hart (Halle) pooled
  // into one group (same split used for strategy H), Sand/Sand (Halle) the other.
  const surfGroup = s => s === 'Sand' || s === 'Sand (Halle)' ? 'Sand' : s === 'Hart' || s === 'Hart (Halle)' ? 'Hart (inkl. Halle)' : null;
  const surface = r => surfGroup(surfaceMap?.get(tournamentOf(r.match)) ?? null) ?? '—';
  const ORDER = { lead: ['unter 2 h', '2–8 h', '8–24 h', 'über 24 h', '—'], spread: ['≤ 1 ¢', '2 ¢', '3–4 ¢', '—'], age: AGE_ORDER, age28: AGE28_ORDER };
  const defs = [
    { key: 'level', title: sport === 'tennis' ? 'Turnierstufe' : 'Liga', f: level, sort: 'n', max: sport === 'tennis' ? 20 : 12 },
    { key: 'band', title: 'Preis beim Kauf', f: band, sort: 'label' },
    { key: 'side', title: 'Favorit oder Außenseiter', f: r => r.pick === r.favourite ? 'Favorit' : 'Außenseiter', sort: 'n' },
    ...(sport === 'tennis' ? [{ key: 'ranks', title: 'Rangliste', f: ranks, sort: 'n' }] : []),
    { key: 'lead', title: 'Vorlauf bis Spielbeginn', f: lead, sort: 'lead' },
    { key: 'spread', title: 'Spread beim Kauf', f: spread, sort: 'spread' },
    ...(sport === 'tennis' && ageMap ? [{ key: 'age', title: 'Alter Tipp-Spieler', f: age, filter: r => age(r) !== null, sort: 'age' }] : []),
    ...(sport === 'tennis' && ageMap ? [{ key: 'age28', title: 'Alter Tipp-Spieler ab 28', f: age28, filter: r => age28(r) !== null, sort: 'age28' }] : []),
    ...(sport === 'tennis' && surfaceMap ? [{ key: 'surface', title: 'Oberfläche (ITF)', f: surface, filter: r => r.tier === 'itf', sort: 'n' }] : []),
  ];
  return defs.map(d => {
    const g = new Map();
    for (const r of done) {
      if (d.filter && !d.filter(r)) continue;
      const k = d.f(r), p = N(r.pm_price);
      const x = g.get(k) ?? { label: k, n: 0, wins: 0, losses: 0, voids: 0, sp: 0, var: 0, pnl: 0 };
      x.n++; x.sp += p; x.var += p * (1 - p);
      if (r.result === 'win') { x.wins++; x.pnl += SH * (1 - p); }
      else if (r.result === 'loss') { x.losses++; x.pnl -= SH * p; }
      else { x.voids++; x.pnl += SH * (0.5 - p); }
      g.set(k, x);
    }
    let groups = [...g.values()].map(x => ({ label: x.label, n: x.n, wins: x.wins, losses: x.losses,
      hit: x.wins + x.losses ? x.wins / (x.wins + x.losses) : null, avg_price: x.sp / x.n, pnl: +x.pnl.toFixed(2),
      z: x.var > 0 ? +((x.wins + 0.5 * x.voids - x.sp) / Math.sqrt(x.var)).toFixed(2) : null }));
    if (d.sort === 'n') groups.sort((a, b) => b.n - a.n);
    else if (d.sort === 'label') groups.sort((a, b) => a.label.localeCompare(b.label));
    else groups.sort((a, b) => ORDER[d.sort].indexOf(a.label) - ORDER[d.sort].indexOf(b.label));
    if (d.max) groups = groups.slice(0, d.max);
    return { key: d.key, title: d.title, groups };
  });
}

// rows: paper BUY signals of one sport (dry_run, decision BUY); gender 'atp'|'wta' filters tennis (tourOf: atp-/wta- slug, ITF title M… / W…).
// kellySegs (tennis): history segments from lib/kelly.mjs loadKellySegments → adds the paper Kelly simulation.
export function signalStats(allRows, sport, gender = null, { kellySegs = null, surfaceMap = null, ageMap = null } = {}) {
  const rows = allRows.filter(r => !gender || tourOf(r.tier, r.match) === gender);
  const tiers = sport === 'tennis' ? ['atp', 'wta', 'itf']
    : Object.entries(rows.reduce((a, r) => (a[r.tier] = (a[r.tier] || 0) + 1, a), {})).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t]) => t);
  const SH = 5;
  // Strategy lines: tennis has several paper strategies (a signal can carry "A+C+D"), football A/B/L (L = A in selected leagues, "A+L").
  // Retired strategies (B, E) are left out of Herren/Damen since 2026-12-17 (user: "wenn beendet dann raus damit") —
  // their old signals still count in the gender-independent "Alle Kaufsignale" row and resolve normally, just no own row.
  const lines = sport === 'tennis' ? TENNIS_STRATEGIES.filter(x => !x.retired).map(x => ({ key: x.key, label: x.label, gender: x.gender }))
    : [{ key: 'A', label: 'A (Favorit)' }, { key: 'B', label: 'B (Buchmacher)' },
       { key: 'L', label: 'L (Favorit, Ligen TUR/POR/DEN/L1/CHN/SA)' }];
  const has = (r, k) => strategyKeys(r.strategy).includes(k);
  const groups = [
    ['Alle Kaufsignale', () => true],
    ...lines.map(l => [l.label, r => has(r, l.key)]),
    ...(sport === 'football' ? [['nur A', r => has(r, 'A') && !has(r, 'B')], ['nur B', r => has(r, 'B') && !has(r, 'A')], ['A+B', r => has(r, 'A') && has(r, 'B')]] : []),
    // Women's football did best in the past real trades (user, 2026-12-04): own rows (league name with "Frauen" or a women's league code).
    ...(sport === 'football' ? [['Frauen', r => WOMEN.test(r.tier ?? '')], ['Männer', r => !WOMEN.test(r.tier ?? '')]] : []),
    ...tiers.map(t => [`${sport === 'tennis' ? 'Tour' : 'Liga'} ${String(t).toUpperCase()}`, r => r.tier === t]),
  ];
  const stats = groups.map(([label, f]) => {
    const g = rows.filter(f), done = g.filter(r => r.result);
    const wins = done.filter(r => r.result === 'win').length, losses = done.filter(r => r.result === 'loss').length;
    let pnl = 0, stake = 0;
    for (const r of done) {
      const p = N(r.pm_price); stake += SH * p;
      pnl += r.result === 'win' ? SH * (1 - p) : r.result === 'loss' ? -SH * p : SH * (0.5 - p);
    }
    return { label, signals: g.length, resolved: done.length, wins, losses,
      hit: wins + losses ? wins / (wins + losses) : null,
      avg_price: done.length ? done.reduce((a, r) => a + N(r.pm_price), 0) / done.length : null,
      pnl: done.length ? pnl : null, roi: stake ? pnl / stake : null };
  }).filter(s => s.signals > 0 || lines.some(l => l.label === s.label && (!l.gender || !gender || l.gender === gender)) || s.label === 'Frauen');
  // Running evaluation: cumulative paper P&L in order of the match start (all / A / B), plus the decided signals.
  const pnlOf = r => { const p = N(r.pm_price); return r.result === 'win' ? SH * (1 - p) : r.result === 'loss' ? -SH * p : SH * (0.5 - p); };
  const done = rows.filter(r => r.result).sort((a, b) => a.start_time - b.start_time);
  let all = 0;
  const cum = Object.fromEntries(lines.map(l => [l.key, 0]));
  const timeline = done.map(r => {
    const x = pnlOf(r); all += x;
    for (const k of strategyKeys(r.strategy)) if (k in cum) cum[k] += x;
    return { t: isoOrNull(r.start_time), all: +all.toFixed(2), s: Object.fromEntries(Object.entries(cum).map(([k, v]) => [k, +v.toFixed(2)])) };
  });
  // Kelly in paper mode (2026-12-09): notional bankroll, stake only in history segments with z ≥ 2 (lib/kelly.mjs).
  let kelly = null;
  if (kellySegs && sport === 'tennis') {
    const sim = simulateKelly(done, kellySegs);
    const { per, ...rest } = sim;
    kelly = { ...rest, segments: segmentTable(kellySegs).filter(x => !gender || x.key.startsWith(`${gender}|`)), per };
  }
  const kOf = r => kelly?.per.get(String(r.id)) ?? null;
  const decided = done.slice().reverse().map(r => ({ start: isoOrNull(r.start_time), match: r.match, pick: r.pick, strategy: r.strategy,
    tier: r.tier, pm_price: N(r.pm_price), result: r.result, pnl: +pnlOf(r).toFixed(2), round: r.itf_round ?? null,
    ...(kelly ? { k_stake: kOf(r)?.stake ?? 0, k_pnl: kOf(r)?.pnl ?? 0, k_why: kOf(r)?.why ?? null, k_seg: kOf(r)?.segLabel ?? null, k_z: kOf(r)?.z ?? null } : {}) }));
  if (kelly) delete kelly.per;
  const pending = rows.filter(r => !r.result && r.start_time < new Date()).length;
  const upcoming = rows.filter(r => !r.result && r.start_time >= new Date()).length;
  return { shares: SH, lines, stats, timeline, decided, pending, upcoming, facets: signalFacets(sport, done, SH, { surfaceMap, ageMap }), kelly };
}
