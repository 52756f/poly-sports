// Job itf-entries: ITF calendar + acceptance lists of this and next week's World Tennis Tour tournaments
// (women WT, men MT) from world.tennis → ps_itf_tournaments, ps_itf_entries (WTN, ITF / ATP-WTA / junior rank per player).
// Read-only towards ITF (one browser_hub session, ~4 s between lists, reload on a bot challenge). DRY (live=false): fetches, DB changes rolled back.
import { sql } from '../lib/db.mjs';
import { CIRCUITS, parseAcceptanceList, withItfSite, calendarPath, acceptancePath } from '../lib/itf.mjs';

const DAYS_BACK = 6, DAYS_AHEAD = 13, PAUSE_MS = 4000;
const day = d => d.toISOString().slice(0, 10);
const sleep = ms => new Promise(r => setTimeout(r, ms));
class DryRollback extends Error {}

export async function run({ live = false, log = console.log } = {}) {
  const now = new Date();
  const from = day(new Date(now - DAYS_BACK * 86_400_000)), to = day(new Date(+now + DAYS_AHEAD * 86_400_000));

  const { tournaments, lists, failed, reloads } = await withItfSite(async (get, reloadCount) => {
    const tournaments = [];
    for (const circuit of Object.keys(CIRCUITS)) {
      for (let skip = 0; skip < 1000; skip += 100) {
        const cal = await get(calendarPath(circuit, from, to, skip));
        const items = Array.isArray(cal) ? cal : cal.items ?? [];
        tournaments.push(...items.filter(t => t.tournamentKey).map(t => ({ ...t, circuit })));
        if (items.length < 100) break;
        await sleep(PAUSE_MS);
      }
    }
    log(`Kalender ${from} – ${to}: ${tournaments.length} Turniere (${tournaments.filter(t => t.circuit === 'WT').length} Damen, ${tournaments.filter(t => t.circuit === 'MT').length} Herren)`);
    const lists = new Map(), failed = [];
    for (const t of tournaments) {
      await sleep(PAUSE_MS);
      try { lists.set(t.tournamentKey, parseAcceptanceList(await get(acceptancePath(t.tournamentKey, t.circuit)), CIRCUITS[t.circuit])); }
      catch (err) { failed.push(`${t.tournamentName}: ${err.message}`); }
    }
    return { tournaments, lists, failed, reloads: reloadCount() };
  }, { log });
  if (!tournaments.length) throw new Error('ITF-Kalender leer — Seite geändert oder gesperrt?');
  if (reloads) log(`Bot-Sperre: Seite ${reloads}× neu geladen`);
  if (failed.length) log(`Listen fehlgeschlagen (${failed.length}): ${failed.slice(0, 5).join(' · ')}`);
  if (failed.length === tournaments.length) throw new Error(`keine Zulassungsliste lesbar: ${failed[0]}`);

  let players = 0, withWtn = 0, empty = 0;
  try {
    await sql.begin(async tx => {
      for (const t of tournaments) {
        const rows = lists.get(t.tournamentKey);
        await tx`INSERT INTO ps_itf_tournaments ${tx({
          tournament_key: t.tournamentKey, circuit: t.circuit, name: t.tournamentName || t.name, category: t.category || null,
          start_date: t.startDate ? t.startDate.slice(0, 10) : null, end_date: t.endDate ? t.endDate.slice(0, 10) : null,
          surface: t.surfaceDesc || null, indoor: t.indoorOrOutDoor ? /indoor/i.test(t.indoorOrOutDoor) : null,
          host_nation: t.hostNationCode || null, entries: rows ? rows.length : null, fetched_at: rows ? new Date() : null })}
          ON CONFLICT (tournament_key) DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category, start_date = EXCLUDED.start_date,
            end_date = EXCLUDED.end_date, surface = EXCLUDED.surface, indoor = EXCLUDED.indoor, host_nation = EXCLUDED.host_nation,
            entries = coalesce(EXCLUDED.entries, ps_itf_tournaments.entries), fetched_at = coalesce(EXCLUDED.fetched_at, ps_itf_tournaments.fetched_at)`;
        if (!rows) continue;                                    // fetch failed: keep the old list
        if (!rows.length) { empty++; continue; }                // list not published yet: keep what we had
        await tx`DELETE FROM ps_itf_entries WHERE tournament_key = ${t.tournamentKey}`;
        for (let i = 0; i < rows.length; i += 500)
          await tx`INSERT INTO ps_itf_entries ${tx(rows.slice(i, i + 500).map(r => ({ ...r, tournament_key: t.tournamentKey })))}`;
        players += rows.length; withWtn += rows.filter(r => r.wtn).length;
      }
      if (!live) throw new DryRollback();
    });
  } catch (err) {
    if (err instanceof DryRollback) { /* DRY: rolled back */ }
    else if (err instanceof AggregateError) throw new Error(`DB: ${err.errors.map(e => `${e.code ?? ''} ${e.message}`).join('; ')}`);
    else throw err;
  }

  return `${live ? '' : 'Test (nichts gespeichert): '}${tournaments.length} ITF-Turniere, ${lists.size - empty} Listen mit ${players} Einträgen ` +
    `(${withWtn} mit WTN)${empty ? `, ${empty} noch ohne Liste` : ''}${failed.length ? `, ${failed.length} fehlgeschlagen` : ''}`;
}
