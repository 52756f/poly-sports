// Job itf-draws: real draws (quali + main draw, singles) and the order of play (yesterday … tomorrow) of the ITF
// tournaments running now, from world.tennis → ps_itf_draw_matches (migration 024). Gives the true round of every
// ITF match (Q1…Q3, R1, R2, QF, SF, F) instead of guessing it from results. Tournaments come from ps_itf_tournaments
// (job itf-entries). Read-only towards ITF (one browser_hub session, 4 s between calls). DRY: DB changes rolled back.
import { sql } from '../lib/db.mjs';
import { withItfSite } from '../lib/itf.mjs';
import { fetchTournamentDraws, saveTournamentDraws, assignRounds } from '../lib/itf-draws.mjs';

class DryRollback extends Error {}

export async function run({ live = false, log = console.log } = {}) {
  // this week's tournaments (quali may start on the Friday before), not finished ones
  const tours = await sql`SELECT * FROM ps_itf_tournaments
    WHERE NOT draws_done AND start_date BETWEEN current_date - 8 AND current_date + 3 ORDER BY start_date, tournament_key`;
  if (!tours.length) return 'keine laufenden ITF-Turniere in ps_itf_tournaments (läuft itf-entries?)';
  log(`${tours.length} Turniere: ${tours.filter(t => t.circuit === 'WT').length} Damen, ${tours.filter(t => t.circuit === 'MT').length} Herren`);

  const { results, failed, oopFailed, reloads } = await withItfSite(async (get, reloadCount) => {
    const results = [], failed = [], oopFailed = [];
    for (const t of tours) {
      try {
        const r = await fetchTournamentDraws(get, t, { oop: 'near' });
        results.push([t, r]);
        if (r.oopError) oopFailed.push(`${t.name}: ${r.oopError}`);
      } catch (err) { failed.push(`${t.name}: ${err.message}`); }
    }
    return { results, failed, oopFailed, reloads: reloadCount() };
  });
  if (reloads) log(`Bot-Sperre: Seite ${reloads}× neu geladen`);
  if (failed.length) log(`fehlgeschlagen (${failed.length}): ${failed.slice(0, 5).join(' · ')}`);
  if (oopFailed.length) log(`Spielplan fehlgeschlagen, Auslosung gespeichert (${oopFailed.length}): ${oopFailed.slice(0, 5).join(' · ')}`);
  if (!results.length) throw new Error(`keine Auslosung lesbar: ${failed[0]}`);

  let matches = 0, played = 0, scheduled = 0, done = 0;
  try {
    await sql.begin(async tx => {
      for (const [t, r] of results) {
        await saveTournamentDraws(tx, t, r);
        matches += r.matches.length; played += r.matches.filter(m => m.winner).length; scheduled += r.oop.length; done += r.done ? 1 : 0;
      }
      if (!live) throw new DryRollback();
    });
  } catch (err) {
    if (err instanceof DryRollback) { /* DRY: rolled back */ }
    else if (err instanceof AggregateError) throw new Error(`DB: ${err.errors.map(e => `${e.code ?? ''} ${e.message}`).join('; ')}`);
    else throw err;
  }
  // the real round onto paper signals and the price history (migration 025)
  const ar = live ? await assignRounds(sql, { log }) : { signals: 0, history: 0 };
  return `${live ? '' : 'Test (nichts gespeichert): '}${ar.signals || ar.history ? `Runde zugeordnet: ${ar.signals} Signale, ${ar.history} Historie · ` : ''}${results.length} Turniere, ${matches} Einzel-Spiele (${played} entschieden), ` +
    `${scheduled} Spielplan-Einträge${oopFailed.length ? ` (${oopFailed.length} Spielpläne fehlgeschlagen)` : ''}${done ? `, ${done} Turniere abgeschlossen` : ''}${failed.length ? `, ${failed.length} fehlgeschlagen` : ''}`;
}
