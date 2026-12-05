// football-odds-toa — 1X2 odds from The Odds API (free plan) → ps_football_fixtures (match_id 'toa:<id>'),
// a second source for football strategy B next to TheStatsAPI (football-odds). Added 2026-12-05 because
// TheStatsAPI is blocked until 2026-12-12 (quota burned by the old bot).
//
// Credits are scarce (500/month ≈ 15/day, budget in ps_api_budget 'theoddsapi'), so:
//   1. /sports and /events are free → list active soccer leagues and their matches in the next 12 h.
//   2. Only matches that are also on Polymarket (football rows in ps_signals, written by football-scan) and still
//      have no odds count. Leagues are ranked by how many such matches they have.
//   3. One paid /odds call per league (regions=eu, markets=h2h → 1 credit) fills all its matches in the window.
// Same user rules as football-odds: only kickoffs within 12 h; odds once per match (fair_home set = done),
// retry a match without odds after 2 h at the earliest.
import { sql } from '../lib/db.mjs';
import { oddsGet } from '../lib/oddsapi.mjs';
import { devig, BudgetError } from '../lib/statsapi.mjs';
import { teamScore, MATCH_MIN } from '../lib/teams.mjs';

const WINDOW_H = 12, MIN_LEAD_MIN = 30, NO_ODDS_RETRY_H = 2, KICKOFF_TOL_MIN = 180;
const MAX_PAID_PER_RUN = 2;                         // spread the daily cap (15) over the day: 2/run × hourly (was 4 until 2026-12-05)
const PREF = [['pinnacle', 'pinnacle'], ['betfair_ex_eu', 'betfair-exchange']];   // fair-probability source order

const iso = ms => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

// h2h outcomes → { home, draw, away } decimal prices (draw = the outcome that is neither team).
function h2h(book, home, away) {
  const m = (book.markets ?? []).find(x => x.key === 'h2h');
  if (!m) return null;
  const o = { home: null, draw: null, away: null };
  for (const x of m.outcomes ?? []) {
    if (x.name === home) o.home = x.price; else if (x.name === away) o.away = x.price; else o.draw = x.price;
  }
  return o.home && o.draw && o.away ? o : null;
}

export async function run({ live = true, log = console.log } = {}) {
  const n = { leagues: 0, events: 0, wanted: 0, paid: 0, odds: 0, noOdds: 0 };
  try {
    const from = iso(Date.now() + MIN_LEAD_MIN * 60_000), to = iso(Date.now() + WINDOW_H * 3600_000);

    // 1) Active soccer leagues (free), then their matches in the window (free).
    const sports = (await oddsGet('/sports')) ?? [];
    const soccer = sports.filter(s => s.group === 'Soccer' && s.active && !s.has_outrights);
    for (const s of soccer) {
      const evs = (await oddsGet(`/sports/${s.key}/events`, { commenceTimeFrom: from, commenceTimeTo: to })) ?? [];
      if (evs.length) n.leagues++;
      for (const e of evs) {
        await sql`INSERT INTO ps_football_fixtures ${sql({
          match_id: `toa:${e.id}`, competition_id: s.key, league: s.title, home: e.home_team, away: e.away_team,
          kickoff: new Date(e.commence_time), status: 'scheduled' })}
          ON CONFLICT (match_id) DO UPDATE SET home = EXCLUDED.home, away = EXCLUDED.away, kickoff = EXCLUDED.kickoff, updated_at = now()`;
        n.events++;
      }
    }

    // 2) Which of them are on Polymarket and still need odds?
    const due = await sql`
      SELECT match_id, competition_id, home, away, kickoff FROM ps_football_fixtures
      WHERE match_id LIKE 'toa:%' AND kickoff > now() + make_interval(mins => ${MIN_LEAD_MIN})
        AND kickoff < now() + make_interval(hours => ${WINDOW_H}) AND fair_home IS NULL
        AND (odds_at IS NULL OR odds_at < now() - make_interval(hours => ${NO_ODDS_RETRY_H}))`;
    const pm = await sql`
      SELECT player_a, player_b, start_time FROM ps_signals
      WHERE sport = 'football' AND start_time > now() AND start_time < now() + make_interval(hours => ${WINDOW_H + 3})`;
    const aliases = new Map((await sql`SELECT alias, canonical FROM ps_team_aliases`).map(a => [a.alias, a.canonical]));
    const onPolymarket = f => pm.some(p => Math.abs(new Date(p.start_time) - new Date(f.kickoff)) <= KICKOFF_TOL_MIN * 60_000 && (
      Math.min(teamScore(p.player_a, f.home, aliases), teamScore(p.player_b, f.away, aliases)) >= MATCH_MIN ||
      Math.min(teamScore(p.player_a, f.away, aliases), teamScore(p.player_b, f.home, aliases)) >= MATCH_MIN));
    const byLeague = new Map();
    for (const f of due) if (onPolymarket(f)) { byLeague.set(f.competition_id, (byLeague.get(f.competition_id) ?? 0) + 1); n.wanted++; }
    const ranked = [...byLeague].sort((a, b) => b[1] - a[1]);
    log(`${n.events} Spiele in ${n.leagues} Ligen (12 h), ${n.wanted} davon auf Polymarket ohne Quote: ${ranked.map(([k, c]) => `${k} ${c}`).join(', ') || '—'}`);

    // 3) One paid call per league, most wanted matches first. Test mode (DRY): free calls only.
    if (!live) return `Test: ${n.events} Spiele, ${n.wanted} auf Polymarket ohne Quote — würde ${Math.min(ranked.length, MAX_PAID_PER_RUN)} Credit(s) ausgeben (${ranked.slice(0, MAX_PAID_PER_RUN).map(([k]) => k).join(', ') || '—'})`;
    for (const [key] of ranked.slice(0, MAX_PAID_PER_RUN)) {
      const data = await oddsGet(`/sports/${key}/odds`, { regions: 'eu', markets: 'h2h', oddsFormat: 'decimal', commenceTimeFrom: from, commenceTimeTo: to }, { paid: true });
      n.paid++;
      const byId = new Map((data ?? []).map(e => [e.id, e]));
      for (const f of due.filter(x => x.competition_id === key)) {
        const e = byId.get(f.match_id.slice(4));
        const books = {};
        for (const b of e?.bookmakers ?? []) { const o = h2h(b, e.home_team, e.away_team); if (o) books[b.key] = o; }
        let fair = null, src = null;
        for (const [k, label] of PREF) if (!fair && books[k]) { fair = devig(books[k]); if (fair) src = label; }
        if (!fair) {   // average of all books
          const ps = Object.values(books).map(devig).filter(Boolean);
          if (ps.length) { fair = { home: 0, draw: 0, away: 0 }; for (const p of ps) for (const k in fair) fair[k] += p[k] / ps.length; src = 'average'; }
        }
        if (fair) n.odds++; else n.noOdds++;
        await sql`UPDATE ps_football_fixtures SET odds = ${Object.keys(books).length ? sql.json(books) : null},
            fair_home = ${fair?.home ?? null}, fair_draw = ${fair?.draw ?? null}, fair_away = ${fair?.away ?? null},
            fair_source = ${src ? `toa:${src}` : null}, odds_available = ${!!fair}, odds_at = now(), updated_at = now()
          WHERE match_id = ${f.match_id}`;
      }
    }
  } catch (e) {
    if (!(e instanceof BudgetError)) throw e;
    return `pausiert: ${e.message} (${n.paid} bezahlte Abrufe, ${n.odds} Quoten)`;
  }
  const [b] = await sql`SELECT calls_today, daily_cap, quota_remaining FROM ps_api_budget WHERE api = 'theoddsapi'`;
  return `${n.events} Spiele, ${n.wanted} auf Polymarket ohne Quote; ${n.paid} Credits → ${n.odds} Quoten, ${n.noOdds} ohne Quote` +
    ` (heute ${b?.calls_today ?? '?'}/${b?.daily_cap ?? '?'}, Monat übrig ${b?.quota_remaining ?? '?'})`;
}
