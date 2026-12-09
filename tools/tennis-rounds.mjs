#!/usr/bin/env node
// Read-only research (2026-12-07, user: "prüfe Quali vs Hauptfeld, wo gibt es mehr Überraschungen, Quali oder Finale"):
// favourite results per tournament round, from ps_tennis_history (price shortly before start, main tour skipped, prices
// exactly 0.50 = untraded market skipped). Polymarket does not give the round, so it is inferred:
//   chain = a player's consecutive wins in the same tournament (gap ≤ 3 days; a loss ends it).
//   Quali = Sat/Sun match, or Mon match where both players already won a Sat/Sun match in this tournament.
//   Main round = 1 + max(main-draw wins of the two players): 1 = R1, 2 = R2, 3 = QF, 4 = SF, 5 = F (32 draw; 48/64 draws shift).
//   Final = last match of the week's QF+ cluster of a tournament (independent of the result); QF/SF from the chain only.
// Surprise = favourite lost. z = (fav wins − Σ price) / √Σ p(1−p): < 0 → more surprises than the prices said.
// Usage: node --env-file=.env tools/tennis-rounds.mjs [from=2026-09-03] [--roi] [--itf]
import { sql, closeDb } from '../lib/db.mjs';
import { isMainTour, tourOf, itfLevel } from '../lib/tennis-strategies.mjs';
import { tournamentOf } from '../lib/tennis-players.mjs';
import { nameKey } from '../lib/names.mjs';

const FROM = process.argv.slice(2).find(a => !a.startsWith('--')) ?? '2026-09-03';   // single title shape ("M15 Monastir: A vs B") since 2026-09-03
const rows = await sql`SELECT slug, tier, title, player_a, player_b, winner, price_a::float pa, start_time, coalesce(void, false) void
  FROM ps_tennis_history WHERE start_time >= ${FROM} AND winner IS NOT NULL ORDER BY start_time`;
const DAY = 86_400_000;
const chains = new Map();                    // `${tournament}|${player}` → { wins: [{t, quali}], lastT }
const matches = [];
for (const r of rows) {
  if (isMainTour(r.tier, r.title)) continue;
  const tour = tournamentOf(r.title); if (!tour) continue;
  const g = tourOf(r.tier, r.title); if (!g) continue;
  const t = r.start_time.getTime(), dow = r.start_time.getUTCDay();   // 0 = Sun, 6 = Sat
  const ch = name => { const k = `${tour}|${nameKey(name)}`; const c = chains.get(k); return c && t - c.lastT <= 3 * DAY ? c : null; };
  const ca = ch(r.player_a), cb = ch(r.player_b);
  const qWins = c => c ? c.wins.filter(w => w.quali).length : 0, mWins = c => c ? c.wins.filter(w => !w.quali).length : 0;
  // a player with a main-draw win this week is in the main draw (weekend SF/F are not quali)
  const quali = !mWins(ca) && !mWins(cb) && (dow === 6 || dow === 0 || (dow === 1 && qWins(ca) > 0 && qWins(cb) > 0));
  const round = quali ? (qWins(ca) || qWins(cb) ? 'Q2+' : 'Q1') : Math.min(5, 1 + Math.max(mWins(ca), mWins(cb)));
  const m = { r, tour, g, t, quali, round, level: itfLevel(r.tier, r.title) ? 'ITF' : 'Chall/125', ka: `${tour}|${nameKey(r.player_a)}`, kb: `${tour}|${nameKey(r.player_b)}` };
  matches.push(m);
  // update chains: the winner continues, the loser is out
  const wk = nameKey(r.winner) === nameKey(r.player_a) ? m.ka : m.kb, lk = wk === m.ka ? m.kb : m.ka;
  const prev = chains.get(wk); const cont = prev && t - prev.lastT <= 3 * DAY ? prev : { wins: [] };
  if (!r.void) cont.wins.push({ t, quali }); cont.lastT = t; chains.set(wk, cont);
  chains.delete(lk);
}
// Final / semi-final: the chain undercounts when a match is missing on Polymarket, so the end of the week is found per
// tournament instead: main-draw matches from round 3 on, clustered by gaps ≤ 2 days (next week's QF is ≥ 4 days later);
// the last match of a cluster = final (QF/SF from the chain count only, see below).
const byTour = new Map();
for (const m of matches) if (!m.quali && m.round >= 3) (byTour.get(m.tour) ?? byTour.set(m.tour, []).get(m.tour)).push(m);
for (const list of byTour.values()) {
  let cl = [];
  const close = () => {
    if (cl.length >= 2) {
      // only the final is relabelled (does not depend on who won); labelling semi-finals by "has a finalist" would use the
      // result (the finalist won that match) → look-ahead bias. Other rounds keep the chain count (capped at SF).
      cl.at(-1).round = 5;
      for (const m of cl.slice(0, -1)) if (m.round > 4) m.round = 4;
    }
    cl = [];
  };
  for (const m of list) { if (cl.length && m.t - cl.at(-1).t > 2 * DAY) close(); cl.push(m); }
  close();
}
const NAME = { Q1: 'Quali R1', 'Q2+': 'Quali Finalrunde', 1: 'Hauptfeld R1', 2: 'R2', 3: 'Viertelfinale', 4: 'Halbfinale', 5: 'Finale' };
const acc = {};
const add = (k, m) => {
  const x = acc[k] ??= { n: 0, fw: 0, sp: 0, sv: 0, voids: 0, big: 0, bigLost: 0 };
  if (m.r.void) { x.voids++; return; }
  const favA = m.r.pa >= 0.5, fav = favA ? m.r.pa : 1 - m.r.pa;
  const favWon = nameKey(m.r.winner) === nameKey(favA ? m.r.player_a : m.r.player_b) ? 1 : 0;
  x.n++; x.fw += favWon; x.sp += fav; x.sv += fav * (1 - fav);
  if (fav >= 0.75) { x.big++; if (!favWon) x.bigLost++; }
};
for (const m of matches) {
  if (Math.abs(m.r.pa - 0.5) <= 0.005 && !m.r.void) continue;     // untraded market
  const rd = m.round;
  for (const grp of ['alle', m.level, `${m.level} ${m.g === 'wta' ? 'Damen' : 'Herren'}`]) add(`${grp}|${rd}`, m);
}
const fmt = x => {
  if (!x || x.n < 20) return x ? `  (nur ${x.n})` : '';
  const z = (x.fw - x.sp) / Math.sqrt(x.sv);
  return `${String(x.n).padStart(6)}  Fav. gewinnt ${(100 * x.fw / x.n).toFixed(1).padStart(5)} %  erwartet ${(100 * x.sp / x.n).toFixed(1).padStart(5)} %` +
    `  Überraschungen ${(100 * (1 - x.fw / x.n)).toFixed(1).padStart(5)} %  z ${z.toFixed(1).padStart(5)}${z <= -2 ? ' ⚠ mehr Überraschungen' : z >= 2 ? ' ★ weniger' : ''}` +
    `  | Fav ≥0.75 verliert ${x.big ? (100 * x.bigLost / x.big).toFixed(1) : '—'} % (${x.big})`;
};
console.log(`${matches.length} Spiele ab ${FROM} (ohne Haupttour)`);
for (const grp of ['alle', 'ITF', 'ITF Herren', 'ITF Damen', 'Chall/125', 'Chall/125 Herren', 'Chall/125 Damen']) {
  console.log(`\n${grp}`);
  for (const rd of ['Q1', 'Q2+', 1, 2, 3, 4, 5]) { const x = acc[`${grp}|${rd}`]; if (x) console.log(`  ${NAME[rd].padEnd(17)}${fmt(x)}`); }
}

// --roi (2026-12-09, user: women's paper PnL runs in waves): ITF favourite ROI per round and price band, buying at
// closing price + 1 ct. Found: women quali +5.0 % (z 4.2), main R1 −0.4 %, R2+ −3.3 % (z −2.1); 0.60–0.70 bad in every round.
// --itf (2026-12-09): the REAL round from the ITF draws (ps_itf_draw_matches, job itf-draws + backfill) instead of the
// guess; only matches found in a draw count. Also prints how often the guess was right.
const ITF = process.argv.includes('--itf');
if (ITF) {
  const { drawMatcher } = await import('../lib/itf.mjs');
  const rows = await sql`SELECT d.match_id, d.round, d.draw, d.a_key, d.b_key, d.play_date, t.name t_name, t.start_date, t.end_date
    FROM ps_itf_draw_matches d JOIN ps_itf_tournaments t USING (tournament_key)`;
  const find = drawMatcher(rows);
  let itfN = 0, found = 0;
  const cross = {};
  for (const m of matches) {
    if (m.level !== 'ITF') continue;
    itfN++;
    const d = find(m.tour, m.r.player_a, m.r.player_b, m.r.start_time);
    m.real = d ? d.round : null;
    if (!d) continue;
    found++;
    const guess = m.quali ? 'Quali' : m.round === 1 ? 'R1' : 'R2+', real = d.draw === 'Q' ? 'Quali' : d.round === 'R1' ? 'R1' : 'R2+';
    cross[`${guess}→${real}`] = (cross[`${guess}→${real}`] ?? 0) + 1;
  }
  console.log(`\nITF-Auslosung gefunden: ${found} von ${itfN} ITF-Spielen (${(100 * found / Math.max(1, itfN)).toFixed(1)} %)`);
  console.log('geschätzt → echt:', Object.entries(cross).sort().map(([k, v]) => `${k} ${v}`).join(' · '));
}

if (process.argv.includes('--roi')) {
  const band = f => f < 0.6 ? '0.50-0.60' : f < 0.7 ? '0.60-0.70' : f < 0.8 ? '0.70-0.80' : f < 0.9 ? '0.80-0.90' : '0.90+';
  const RD = m => ITF ? (/^Q\d/.test(m.real) ? 'Quali' : m.real === 'R1' ? 'Hauptfeld R1' : 'ab R2')
    : m.quali ? 'Quali' : m.round === 1 ? 'Hauptfeld R1' : 'ab R2';
  const roi = {};
  for (const m of matches) {
    if (m.level !== 'ITF' || m.r.void || Math.abs(m.r.pa - 0.5) <= 0.005) continue;
    if (ITF && !m.real) continue;
    const favA = m.r.pa >= 0.5, fav = favA ? m.r.pa : 1 - m.r.pa;
    const won = nameKey(m.r.winner) === nameKey(favA ? m.r.player_a : m.r.player_b) ? 1 : 0;
    const g = m.g === 'wta' ? 'Damen' : 'Herren';
    const keys = [`${g}|${RD(m)}|alle`, `${g}|${RD(m)}|${band(fav)}`, ...(ITF ? [`${g}|Runde|${m.real}`] : [])];
    if (fav >= 0.6 && fav < 0.85) keys.push(`${g}|${RD(m)}|0.60-0.85 (A)`);
    for (const k of keys) {
      const x = roi[k] ??= { n: 0, w: 0, sp: 0, sv: 0, c: 0 };
      x.n++; x.w += won; x.sp += fav; x.sv += fav * (1 - fav); x.c += Math.min(0.99, fav + 0.01);
    }
  }
  for (const g of ['Damen', 'Herren']) for (const rd of ['Quali', 'Hauptfeld R1', 'ab R2', ...(ITF ? ['Runde'] : [])]) {
    console.log(`\nROI ITF ${g} — ${rd === 'Runde' ? 'je echter Runde' : rd}${ITF ? ' (echte Runde)' : ''}`);
    const labels = rd === 'Runde' ? ['Q1', 'Q2', 'Q3', 'R1', 'R2', 'R3', 'QF', 'SF', 'F']
      : ['alle', '0.60-0.85 (A)', '0.50-0.60', '0.60-0.70', '0.70-0.80', '0.80-0.90', '0.90+'];
    for (const b of labels) {
      const x = roi[`${g}|${rd}|${b}`]; if (!x) continue;
      console.log(`  ${b.padEnd(15)}${String(x.n).padStart(6)}  Treffer ${(100 * x.w / x.n).toFixed(1)} % erw ${(100 * x.sp / x.n).toFixed(1)} %` +
        `  z ${((x.w - x.sp) / Math.sqrt(x.sv)).toFixed(1).padStart(5)}  ROI(1ct) ${(100 * (x.w - x.c) / x.c).toFixed(1).padStart(5)} %`);
    }
  }
}
await closeDb();
