#!/usr/bin/env node
// One-off backfill of past ITF draws (user 2026-12-09: "gesicherte Turnierdaten"): week by week, women + men, the ITF
// calendar → ps_itf_tournaments, then every tournament's singles draws → ps_itf_draw_matches (no order of play: it
// costs 1–9 calls per tournament and the round is in the draw). Resumable: tournaments with draws_done are skipped,
// each tournament is saved on its own. Read-only towards ITF; one browser_hub session per week, 4 s between calls.
// Usage: node --env-file=.env tools/itf-draws-backfill.mjs [--from=2026-08-31] [--to=<last Monday>] [--dry-run] [--rounds-only]
//   (run in the background, log to /mnt/abf24/logs/vps-debian13/itf-draws-backfill.log; ~3 calls × 4 s per tournament)
import { sql, closeDb } from '../lib/db.mjs';
import { withItfSite, calendarPath, CIRCUITS } from '../lib/itf.mjs';
import { fetchTournamentDraws, saveTournamentDraws, upsertCalendarTournament, assignRounds } from '../lib/itf-draws.mjs';

const arg = n => process.argv.find(a => a.startsWith(`--${n}=`))?.split('=')[1];
const dry = process.argv.includes('--dry-run');
const roundsOnly = process.argv.includes('--rounds-only');   // only write the real round onto signals / history
const DAY = 86_400_000, PAUSE = 4000;
const day = d => new Date(d).toISOString().slice(0, 10);
const monday = d => { const x = new Date(`${day(d)}T00:00:00Z`); return new Date(+x - ((x.getUTCDay() + 6) % 7) * DAY); };
const from = monday(arg('from') ?? '2026-08-31'), to = monday(arg('to') ?? new Date(Date.now() - 7 * DAY));
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ts = () => new Date().toISOString().slice(0, 19).replace('T', ' ');
const log = (...a) => console.log(ts(), ...a);

// Bot challenge: withItfSite reloads the page up to 8 times per session; once that is used up every call fails at
// once. So after 3 failures in a row the week's session is dropped and the week starts again with a fresh session after
// a pause (max 4 attempts); tournaments already saved are skipped (draws_done).
const ATTEMPTS = 4, COOLDOWN = 120_000;
class Blocked extends Error {}
let total = 0, failedTotal = 0;
for (let w = from; !roundsOnly && w <= to; w = new Date(+w + 7 * DAY)) {
  const wFrom = day(w), wTo = day(+w + 6 * DAY);
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    let left = 0;
    try {
      await withItfSite(async get => {
        const cal = [];
        for (const circuit of Object.keys(CIRCUITS)) {
          for (let skip = 0; skip < 1000; skip += 100) {
            const c = await get(calendarPath(circuit, wFrom, wTo, skip)); await sleep(PAUSE);
            const all = Array.isArray(c) ? c : c.items ?? [];
            // ITF dates carry no zone ("2026-09-07T00:00:00"): compare the text, not a Date in local time
            cal.push(...all.filter(t => t.tournamentKey && String(t.startDate).slice(0, 10) >= wFrom && String(t.startDate).slice(0, 10) <= wTo)
              .map(t => ({ t, circuit })));
            if (all.length < 100) break;
          }
        }
        if (!dry) await sql.begin(async tx => { for (const { t, circuit } of cal) await upsertCalendarTournament(tx, t, circuit); });
        const keys = cal.map(c => c.t.tournamentKey);
        const tours = keys.length ? await sql`SELECT * FROM ps_itf_tournaments WHERE tournament_key IN ${sql(keys)} AND NOT draws_done ORDER BY tournament_key` : [];
        left = tours.length;
        log(`Woche ${wFrom} (Versuch ${attempt}): ${cal.length} Turniere im Kalender, ${tours.length} offen`);
        let streak = 0;
        for (const t of tours) {
          try {
            const r = await fetchTournamentDraws(get, t, { oop: 'none', pauseMs: PAUSE });
            if (!dry) await sql.begin(tx => saveTournamentDraws(tx, t, r));
            total += r.matches.length; left--; streak = 0;
            log(`  ${t.name} (${t.tournament_key}): ${r.info.draws || '—'} ${r.matches.length} Spiele${r.done ? '' : ' (nicht abgeschlossen)'}`);
          } catch (err) {
            log(`  FEHLER ${t.name} (${t.tournament_key}): ${err.message}`);
            if (++streak >= 3) throw new Blocked(`3 Fehler hintereinander (${err.message})`);
          }
        }
      });
    } catch (err) { log(`FEHLER Woche ${wFrom} (Versuch ${attempt}): ${err.message}`); left = left || 1; }
    if (!left || dry) break;
    if (attempt < ATTEMPTS) { log(`  ${left} offen → neue Sitzung in ${COOLDOWN / 1000} s`); await sleep(COOLDOWN); }
    else { failedTotal += left; log(`  Woche ${wFrom}: ${left} Turniere bleiben offen (später erneut starten)`); }
  }
}
if (!dry) await assignRounds(sql, { log: m => log(`Runde: ${m}`) });
log(`fertig${dry ? ' (Test, nichts gespeichert)' : ''}: ${total} Spiele, ${failedTotal} Turniere offen geblieben`);
await closeDb();
