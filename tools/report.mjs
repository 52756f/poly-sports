#!/usr/bin/env node
// Read-only reports for the command line (skill "auswertung"): the same paper-mode numbers as the dashboard
// (lib/signal-stats.mjs) plus scanner state, upcoming buys and rank coverage.
// Usage: node tools/report.mjs tennis [damen|herren|alle] [--tage=7]
//        node tools/report.mjs fussball [--tage=7]
//        node tools/report.mjs raenge [damen|herren|alle]      upcoming tennis matches without usable ranks
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { signalStats, STATS_COLUMNS } from '../lib/signal-stats.mjs';
import { loadKellySegments } from '../lib/kelly.mjs';
import { tourOf } from '../lib/tennis-strategies.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(ROOT, '.env'));
const { sql, closeDb } = await import('../lib/db.mjs');

const args = process.argv.slice(2);
const cmd = (args.find(a => !a.startsWith('--')) ?? '').toLowerCase();
const sub = (args.filter(a => !a.startsWith('--'))[1] ?? 'alle').toLowerCase();
const days = Number(args.find(a => a.startsWith('--tage='))?.split('=')[1] ?? 7);
const GENDER = { damen: 'wta', frauen: 'wta', wta: 'wta', herren: 'atp', maenner: 'atp', männer: 'atp', atp: 'atp', alle: null };
const N = v => (v === null || v === undefined ? null : Number(v));

// ── formatting ───────────────────────────────────────────────────────────────
const de = (v, d = 2) => v === null || v === undefined || Number.isNaN(v) ? '—' : Number(v).toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const pct = v => v === null || v === undefined ? '—' : `${de(v * 100, 1)} %`;
const usd = v => v === null || v === undefined ? '—' : `${v > 0 ? '+' : ''}${de(v)} $`;
const when = d => new Date(d).toLocaleString('de-DE', { timeZone: 'Europe/Vienna', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
function table(head, rows, right = []) {
  const w = head.map((h, i) => Math.max(String(h).length, ...rows.map(r => String(r[i]).length)));
  const line = r => r.map((c, i) => right.includes(i) ? String(c).padStart(w[i]) : String(c).padEnd(w[i])).join('  ').trimEnd();
  console.log(line(head)); console.log(w.map(x => '─'.repeat(x)).join('  '));
  for (const r of rows) console.log(line(r));
}
const title = t => console.log(`\n■ ${t}`);

async function scannerState(tx, job) {
  const [r] = await tx`SELECT j.live, j.enabled, r.started_at, r.ok, r.summary, r.error FROM ps_jobs j
    LEFT JOIN LATERAL (SELECT * FROM ps_job_runs r WHERE r.job = j.name ORDER BY started_at DESC LIMIT 1) r ON true WHERE j.name = ${job}`;
  if (!r) return console.log(`${job}: kein Job gefunden`);
  console.log(`${job} (${r.enabled ? (r.live ? 'LIVE' : 'Papier') : 'AUS'}), letzter Lauf ${r.started_at ? when(r.started_at) : '—'}: ${r.ok === false ? 'FEHLER ' + r.error : r.summary ?? 'läuft'}`);
}

function paperReport(st, decided) {
  const all = st.stats[0];
  console.log(`Kaufsignale ${all.signals} · entschieden ${all.resolved} · läuft/offen ${st.pending} · kommend ${st.upcoming} · Einsatz ${st.shares} Shares je Signal`);
  console.log(`Gesamt: Trefferquote ${pct(all.hit)} bei Ø Preis ${de(all.avg_price)} → PnL ${usd(all.pnl)}, ROI ${pct(all.roi)}`);

  title('Je Strategie / Gruppe (gesamter Papiermodus)');
  table(['Gruppe', 'Sign.', 'entsch.', 'W–L', 'Treffer', 'Ø Preis', 'PnL', 'ROI'],
    st.stats.map(s => [s.label, s.signals, s.resolved, `${s.wins}–${s.losses}`, pct(s.hit), de(s.avg_price), usd(s.pnl), pct(s.roi)]),
    [1, 2, 4, 5, 6, 7]);

  const since = Date.now() - days * 86_400_000;
  const recent = decided.filter(d => new Date(d.start) >= since);
  title(`Letzte ${days} Tage (nach Spielbeginn)`);
  if (!recent.length) console.log('keine entschiedenen Kaufsignale');
  else {
    const by = new Map();
    for (const d of recent) for (const k of ['Alle', ...String(d.strategy ?? '').split('+').filter(Boolean)]) {
      const x = by.get(k) ?? { n: 0, w: 0, l: 0, pnl: 0 }; x.n++; if (d.result === 'win') x.w++; if (d.result === 'loss') x.l++; x.pnl += d.pnl; by.set(k, x);
    }
    table(['Strategie', 'entsch.', 'W–L', 'Treffer', 'PnL'],
      [...by].map(([k, x]) => [k, x.n, `${x.w}–${x.l}`, pct(x.w + x.l ? x.w / (x.w + x.l) : null), usd(x.pnl)]), [1, 3, 4]);
  }

  title('Auffällig nach Merkmal (|z| ≥ 2; z = Treffer gegenüber dem, was die Preise erwarten ließen)');
  const flagged = st.facets.flatMap(f => f.groups.filter(g => g.z !== null && Math.abs(g.z) >= 2).map(g => [f.title, g.label, g.n, `${g.wins}–${g.losses}`, pct(g.hit), de(g.avg_price), usd(g.pnl), `${g.z > 0 ? '★ +' : '⚠ '}${de(g.z)}`]));
  if (!flagged.length) console.log('nichts auffällig — alle Gruppen im Zufallsbereich (|z| < 2)');
  else table(['Merkmal', 'Gruppe', 'n', 'W–L', 'Treffer', 'Ø Preis', 'PnL', 'z'], flagged, [2, 4, 5, 6, 7]);
}

// Kelly in paper mode (lib/kelly.mjs): notional bankroll, stake only in history segments with z ≥ 2.
function kellyReport(k, decided) {
  const c = k.cfg;
  title(`Kelly im Papiermodus (Start ${de(c.start)} $ angenommen, ${c.fraction * 100} % Kelly, max ${c.maxBet * 100} %/Kauf, nur Segmente z ≥ ${c.zMin})`);
  console.log(`Bankroll ${de(c.start)} $ → ${de(k.end)} $ (${usd(k.pnl)}, ${pct(k.roi)}) · ${k.bets} Käufe (${k.wins}–${k.losses}), eingesetzt ${de(k.staked)} $ · größter Rückgang ${pct(-k.maxDrawdown)}`);
  console.log(`ohne Kelly-Einsatz: ${k.skipped.noEdge} kein belegter Vorteil, ${k.skipped.tooSmall} Einsatz unter ${c.minShares} Anteilen, ${k.skipped.noRoom} kein Platz`);
  const act = k.segments.filter(x => x.active);
  console.log(`Segmente mit z ≥ ${c.zMin} (Historie vor dem ersten Papierkauf): ${act.length ? '' : 'keine'}`);
  if (act.length) table(['Segment', 'n', 'Treffer', 'Ø Preis', 'z', 'Vorteil netto'],
    act.map(x => [x.label, x.n, pct(x.hit), de(x.avgPrice), de(x.z), pct(x.edge)]), [1, 2, 3, 4, 5]);
  const bought = decided.filter(d => d.k_stake > 0);
  if (bought.length) {
    console.log('Kelly-Käufe (neueste zuerst):');
    table(['Start', 'Spiel', 'Runde', 'Preis', 'Einsatz', 'Ergebnis', 'Kelly-PnL'],
      bought.slice(0, 15).map(d => [when(new Date(d.start)), d.match.slice(0, 50), d.round ?? '—', de(d.pm_price), usd(d.k_stake), d.result, usd(d.k_pnl)]), [3, 4, 6]);
  }
}

async function upcoming(tx, sport, gender) {
  const rows = (await tx`SELECT start_time, match, tier, pick, pm_price, strategy, rank_a, rank_b, player_a, model_prob, edge FROM ps_signals
    WHERE sport = ${sport} AND decision = 'BUY' AND result IS NULL AND start_time > now() ORDER BY start_time LIMIT 200`)
    .filter(r => !gender || tourOf(r.tier, r.match) === gender);
  title(`Kommende Kaufsignale (${rows.length})`);
  if (!rows.length) return console.log('keine');
  table(['Start', 'Spiel', 'Tipp', 'Preis', 'Strategie', 'Modell', 'Vorteil'],
    rows.slice(0, 25).map(r => [when(r.start_time), r.match.slice(0, 55), r.pick, de(N(r.pm_price)), r.strategy, pct(N(r.model_prob)), N(r.edge) === null ? '—' : pct(N(r.edge))]), [3, 5, 6]);
  if (rows.length > 25) console.log(`… und ${rows.length - 25} weitere`);
}

async function rankCoverage(tx, gender, list) {
  const rows = (await tx`SELECT start_time, match, tier, player_a, player_b, rank_a, rank_b FROM ps_signals
    WHERE sport = 'tennis' AND result IS NULL AND start_time > now() - interval '3 hours' ORDER BY start_time`)
    .filter(r => !gender || tourOf(r.tier, r.match) === gender);
  const both = rows.filter(r => r.rank_a && r.rank_b).length, one = rows.filter(r => !!r.rank_a !== !!r.rank_b).length;
  title('Ränge bei offenen Spielen (Modell/Vorteil nur, wenn beide Ränge auf derselben Skala)');
  console.log(`${rows.length} Spiele: beide ${both} (${pct(rows.length ? both / rows.length : null)}) · einer ${one} · keiner ${rows.length - both - one}`);
  if (!list) return;
  const missing = new Map();
  for (const r of rows) for (const [p, rk] of [[r.player_a, r.rank_a], [r.player_b, r.rank_b]])
    if (!rk && r.start_time > new Date() && !missing.has(p)) missing.set(p, [when(r.start_time), p, r.match.split(':')[0]]);
  title(`Spieler ohne verwendbaren Rang (${missing.size}) — nachtragen auf der Dashboard-Seite Ranglisten`);
  console.log('(Hinweis: ein Spieler mit ITF-Rang gegen einen ATP/WTA-Rang erscheint hier auch — das Modell vergleicht keine verschiedenen Skalen)');
  if (missing.size) table(['nächstes Spiel', 'Spieler', 'Turnier'], [...missing.values()]);
}

async function sportReport(tx, sport, gender) {
  const label = sport === 'tennis' ? `Tennis ${gender === 'wta' ? 'Damen' : gender === 'atp' ? 'Herren' : 'alle'}` : 'Fußball';
  console.log(`══ ${label} — Auswertung im Papiermodus, Stand ${when(new Date())} (Wien) ══`);
  await scannerState(tx, `${sport === 'tennis' ? 'tennis' : 'football'}-scan`);
  const rows = await tx`SELECT ${tx(STATS_COLUMNS)} FROM ps_signals WHERE sport = ${sport} AND decision = 'BUY' AND dry_run`;
  const first = rows.reduce((m, r) => r.decided_at && (!m || r.decided_at < m) ? r.decided_at : m, null);
  const kellySegs = sport === 'tennis' && first ? await loadKellySegments(tx, first) : null;
  // Age facet (2026-12-18), same ps_tennis_player_info.born / player_key = nameKey(name) as the dashboard.
  const ageMap = sport === 'tennis' ? new Map((await tx`SELECT player_key, born FROM ps_tennis_player_info WHERE born IS NOT NULL`).map(r => [r.player_key, r.born])) : null;
  const st = signalStats(rows, sport, gender, { kellySegs, ageMap });
  paperReport(st, st.decided);
  if (st.kelly) kellyReport(st.kelly, st.decided);
  await upcoming(tx, sport, gender);
  if (sport === 'tennis') await rankCoverage(tx, gender, false);
}

const usage = () => console.log('Usage: node tools/report.mjs tennis [damen|herren|alle] [--tage=7] | fussball [--tage=7] | raenge [damen|herren|alle]');
try {
  if (!['tennis', 'fussball', 'fußball', 'football', 'raenge', 'ränge'].includes(cmd)) { usage(); process.exitCode = 2; }
  else if (!(sub in GENDER) && cmd !== 'fussball' && cmd !== 'fußball' && cmd !== 'football') { usage(); process.exitCode = 2; }
  else await sql.begin('ISOLATION LEVEL READ COMMITTED READ ONLY', async tx => {
    if (cmd === 'tennis') await sportReport(tx, 'tennis', GENDER[sub]);
    else if (cmd === 'raenge' || cmd === 'ränge') { console.log(`══ Ränge Tennis ${sub[0].toUpperCase() + sub.slice(1)} — Stand ${when(new Date())} (Wien) ══`); await rankCoverage(tx, GENDER[sub], true); }
    else await sportReport(tx, 'football', null);
  });
} finally { await closeDb(); }
