// ITF draws + order of play: fetch from world.tennis (inside a withItfSite session) and store in ps_itf_draw_matches.
// Shared by job itf-draws (current tournaments) and tools/itf-draws-backfill.mjs (past weeks). Migration 024.
import { eventFiltersPath, drawsheetPath, oopDaysPath, oopPath, singlesDraws, parseDrawsheet, parseOrderOfPlay } from './itf.mjs';

const sleep = ms => new Promise(r => setTimeout(r, ms));
const day = d => new Date(d).toISOString().slice(0, 10);

// t: ps_itf_tournaments row. get: withItfSite getter. oop: 'none' | 'near' (yesterday … tomorrow) | 'all'.
// skip: draw codes not to fetch again (e.g. ['Q'] once the stored quali is complete; its rows stay as they are).
// → { info: { id, tourType, draws }, matches: [...], oop: [...], done }
export async function fetchTournamentDraws(get, t, { oop = 'near', pauseMs = 4000, today = new Date(), skip = [] } = {}) {
  // The filters say which singles draws are published (quali first, main draw a day or two later): reuse them only once
  // both are known, else ask again.
  let info = t.itf_tournament_id && t.draws === 'QM' ? { id: t.itf_tournament_id, tourType: t.tour_type, draws: t.draws } : null;
  if (!info) { info = singlesDraws(await get(eventFiltersPath(t.tournament_key))); await sleep(pauseMs); }
  const cancelled = /cancel/i.test(t.name ?? '');
  const matches = [];
  if (info.id && !cancelled) for (const d of info.draws) {
    if (skip.includes(d)) continue;
    matches.push(...parseDrawsheet(await get(drawsheetPath(info.id, info.tourType, d)), d));
    await sleep(pauseMs);
  }
  // The order of play is extra: a failure there (bot challenge) keeps the draws and is only reported (oopError).
  const oopRows = [];
  let oopError = null;
  if (oop !== 'none' && matches.length) {
    try {
      const days = (await get(oopDaysPath(t.tournament_key))) ?? [];
      await sleep(pauseMs);
      const lo = day(+today - 86_400_000), hi = day(+today + 86_400_000);
      for (const d of days) {
        const pd = String(d.playDate ?? '').slice(0, 10);
        if (!d.orderOfPlayDayId || !pd || (oop === 'near' && (pd < lo || pd > hi))) continue;
        oopRows.push(...parseOrderOfPlay(await get(oopPath(d.orderOfPlayDayId)), pd));
        await sleep(pauseMs);
      }
    } catch (err) { oopError = err.message; }
  }
  const finalDone = matches.some(m => m.draw === 'M' && m.round === 'F' && m.winner);
  const over = t.end_date && day(t.end_date) < day(+today - 3 * 86_400_000);   // long over: stop refetching even if incomplete
  return { info, matches, oop: oopRows, oopError, done: Boolean(cancelled || finalDone || over) };
}

// Stores one tournament's result (inside a transaction). OOP fields are only set, never cleared by a later fetch.
export async function saveTournamentDraws(tx, t, { info, matches, oop, done }) {
  await tx`UPDATE ps_itf_tournaments SET itf_tournament_id = ${info.id}, tour_type = ${info.tourType}, draws = ${info.draws},
    draws_fetched_at = now(), draws_done = ${done} WHERE tournament_key = ${t.tournament_key}`;
  for (let i = 0; i < matches.length; i += 200) {
    const rows = matches.slice(i, i + 200).map(m => ({ ...m, tournament_key: t.tournament_key, fetched_at: new Date() }));
    await tx`INSERT INTO ps_itf_draw_matches ${tx(rows)}
      ON CONFLICT (match_id) DO UPDATE SET draw = EXCLUDED.draw, round_no = EXCLUDED.round_no, rounds_total = EXCLUDED.rounds_total,
        round = EXCLUDED.round, a_id = EXCLUDED.a_id, a_name = EXCLUDED.a_name, a_key = EXCLUDED.a_key, a_entry = EXCLUDED.a_entry,
        a_seed = EXCLUDED.a_seed, b_id = EXCLUDED.b_id, b_name = EXCLUDED.b_name, b_key = EXCLUDED.b_key, b_entry = EXCLUDED.b_entry,
        b_seed = EXCLUDED.b_seed, winner = EXCLUDED.winner, play_status = EXCLUDED.play_status, result_status = EXCLUDED.result_status,
        score = EXCLUDED.score, fetched_at = EXCLUDED.fetched_at`;
  }
  for (const o of oop)        // the venue's order of play also lists other events (doubles, the other gender): only known matches
    await tx`UPDATE ps_itf_draw_matches SET play_date = ${o.play_date}, court = ${o.court}, schedule = ${o.schedule}, order_no = ${o.order_no}
      WHERE match_id = ${o.match_id}`;
}

// Calendar item (GetCalendar) → ps_itf_tournaments row, without touching the acceptance-list columns.
export async function upsertCalendarTournament(tx, t, circuit) {
  await tx`INSERT INTO ps_itf_tournaments ${tx({
    tournament_key: t.tournamentKey, circuit, name: t.tournamentName || t.name, category: t.category || null,
    start_date: t.startDate ? t.startDate.slice(0, 10) : null, end_date: t.endDate ? t.endDate.slice(0, 10) : null,
    surface: t.surfaceDesc || null, indoor: t.indoorOrOutDoor ? /indoor/i.test(t.indoorOrOutDoor) : null, host_nation: t.hostNationCode || null })}
    ON CONFLICT (tournament_key) DO UPDATE SET name = EXCLUDED.name, category = EXCLUDED.category, start_date = EXCLUDED.start_date,
      end_date = EXCLUDED.end_date, surface = EXCLUDED.surface, indoor = EXCLUDED.indoor, host_nation = EXCLUDED.host_nation`;
}

// Writes the real ITF round (and draw match id) onto ps_signals and ps_tennis_history rows that have none yet
// (migration 025). Only ITF rows from the earliest stored draw on. Returns { signals, history } = rows updated.
export async function assignRounds(sql, { log = () => {} } = {}) {
  const { drawMatcher } = await import('./itf.mjs');
  const { tournamentOf } = await import('./tennis-players.mjs');
  const draws = await sql`SELECT d.match_id, d.round, d.rounds_total, d.a_key, d.b_key, d.play_date, t.name t_name, t.start_date, t.end_date
    FROM ps_itf_draw_matches d JOIN ps_itf_tournaments t USING (tournament_key)`;
  if (!draws.length) return { signals: 0, history: 0 };
  const find = drawMatcher(draws);
  const since = new Date(Math.min(...draws.map(d => +new Date(d.start_date))) - 3 * 86_400_000);
  const out = {};
  for (const [table, key, title] of [['ps_signals', 'id', 'match'], ['ps_tennis_history', 'slug', 'title']]) {
    const rows = table === 'ps_signals'
      ? await sql`SELECT id, match, player_a, player_b, start_time FROM ps_signals WHERE sport = 'tennis' AND tier = 'itf' AND (itf_round IS NULL OR itf_rounds_total IS NULL) AND start_time >= ${since}`
      : await sql`SELECT slug, title, player_a, player_b, start_time FROM ps_tennis_history WHERE tier = 'itf' AND (itf_round IS NULL OR itf_rounds_total IS NULL) AND start_time >= ${since}`;
    const hits = [];
    for (const r of rows) {
      const d = find(tournamentOf(r[title]), r.player_a, r.player_b, r.start_time);
      if (d) hits.push({ k: String(r[key]), round: d.round, mid: String(d.match_id), rt: String(d.rounds_total) });
    }
    for (let i = 0; i < hits.length; i += 500) {
      const part = hits.slice(i, i + 500);
      await sql`UPDATE ${sql(table)} x SET itf_round = v.round, itf_match_id = v.mid::bigint, itf_rounds_total = v.rt::smallint
        FROM (SELECT * FROM unnest(${part.map(h => h.k)}::text[], ${part.map(h => h.round)}::text[], ${part.map(h => h.mid)}::text[], ${part.map(h => h.rt)}::text[]) AS u(k, round, mid, rt)) v
        WHERE x.${sql(key)}::text = v.k`;
    }
    out[table === 'ps_signals' ? 'signals' : 'history'] = hits.length;
    log(`${table}: ${hits.length} von ${rows.length} ohne Runde zugeordnet`);
  }
  return out;
}
