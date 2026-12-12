// football-odds — fixtures + 1X2 odds (Pinnacle, Betfair exchange, Bet365, …) from TheStatsAPI → ps_football_fixtures.
// Budget-aware (lib/statsapi.mjs): when blocked or out of budget the run ends OK with a note, no retries.
// User rule (2026-12-04): only matches starting within 12 h (earlier odds are inaccurate); odds are fetched ONCE per match —
// once a match has odds it is done. Without odds yet: retry at most every 2 h. Calls/day ≈ 27 leagues × 4 + 1 per match.
import { sql } from '../lib/db.mjs';
import { statsGet, devig, BudgetError } from '../lib/statsapi.mjs';

// Leagues from poly-hub-v1 thestatsapi-football-fetch.mjs (Polymarket slug prefix in comments where known).
export const LEAGUES = [
  ['comp_3039', 'EPL'], ['comp_4643', 'Bundesliga'], ['comp_8814', 'LaLiga'], ['comp_5840', 'Serie A'],
  ['comp_0256', 'Ligue 1'], ['comp_3498', 'UCL'], ['comp_7739', 'UEL'], ['comp_408698', 'UECL'],
  ['comp_8321', 'EFL Championship'], ['comp_0196', 'League One'], ['comp_4023', 'League Two'],
  ['comp_6387', 'Scottish Prem'], ['comp_3809', 'Eredivisie'], ['comp_45025', 'Saudi Pro League'],
  ['comp_0976', 'LaLiga 2'], ['comp_7915', 'Copa del Rey'], ['comp_4750', 'Coupe de France'],
  ['comp_1646', 'K League 1'], ['comp_1992', 'Eliteserien'], ['comp_9711', 'Ekstraklasa'],
  ['comp_7938', 'Danish Superliga'], ['comp_4795', 'Brasileirao A'], ['comp_1085', 'Brasileirao B'],
  ['comp_574977', 'Nations League'], ['comp_08207', 'WSL'], ['comp_19988', 'NWSL'], ['comp_6694', 'UWCL'],
];
const FIXTURES_EVERY_H = 6;     // refresh schedules
const LOOKAHEAD_D = 1;
const ODDS_WINDOW_H = 12;       // only fetch odds for kickoffs within this window
const NO_ODDS_RETRY_H = 2;      // match had no odds yet → try again after this
const PREF = ['pinnacle', 'betfair-exchange'];   // fair-probability source order

const day = d => d.toISOString().slice(0, 10);
const slug = s => String(s).toLowerCase().replace(/\s+/g, '-');

async function metric(key) { const [r] = await sql`SELECT value FROM ps_metrics WHERE key = ${key}`; return r ? Number(r.value) : null; }
async function setMetric(key, v) { await sql`INSERT INTO ps_metrics (key, value) VALUES (${key}, ${v}) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`; }

export async function run({ log = console.log } = {}) {
  const n = { fixtures: 0, odds: 0, noOdds: 0, calls: 0 };
  try {
    // 1) Schedules every few hours
    const last = await metric('football_fixtures_fetched_at');
    if (!last || Date.now() - last * 1000 > FIXTURES_EVERY_H * 3600_000) {
      const from = day(new Date()), to = day(new Date(Date.now() + LOOKAHEAD_D * 86400_000));
      for (const [cid, label] of LEAGUES) {
        const d = await statsGet(`/football/matches?competition_id=${cid}&status=scheduled&date_from=${from}&date_to=${to}&sort=utc_date&per_page=100`); n.calls++;
        for (const f of d?.data ?? []) {
          if (!f.home_team?.name || !f.away_team?.name || !f.utc_date) continue;
          await sql`INSERT INTO ps_football_fixtures ${sql({
            match_id: f.id, competition_id: cid, league: label, home: f.home_team.name, away: f.away_team.name,
            home_id: f.home_team.id ?? null, away_id: f.away_team.id ?? null, kickoff: new Date(f.utc_date),
            status: f.status ?? null, odds_available: !!f.odds_available })}
            ON CONFLICT (match_id) DO UPDATE SET home = EXCLUDED.home, away = EXCLUDED.away, kickoff = EXCLUDED.kickoff,
              status = EXCLUDED.status, odds_available = EXCLUDED.odds_available, updated_at = now()`;
          n.fixtures++;
        }
      }
      await setMetric('football_fixtures_fetched_at', Math.floor(Date.now() / 1000));
    }

    // 2) Odds once per match, for kickoffs in the next 12 h. fair_home set = done for good.
    const due = await sql`
      SELECT match_id, kickoff FROM ps_football_fixtures
      WHERE kickoff > now() + interval '30 minutes' AND kickoff < now() + make_interval(hours => ${ODDS_WINDOW_H})
        AND match_id NOT LIKE 'toa:%'
        AND fair_home IS NULL
        AND (odds_at IS NULL OR odds_at < now() - make_interval(hours => ${NO_ODDS_RETRY_H}))
      ORDER BY kickoff LIMIT 150`;
    for (const f of due) {
      const d = await statsGet(`/football/matches/${f.match_id}/odds`); n.calls++;
      const books = {};
      for (const b of d?.data?.bookmakers ?? []) {
        const mo = b.markets?.match_odds;
        if (mo?.home && mo?.draw && mo?.away) books[slug(b.bookmaker)] = mo;
      }
      let fair = null, src = null;
      for (const k of PREF) {
        if (!books[k]) continue;
        const p = devig({ home: books[k].home.last_seen, draw: books[k].draw.last_seen, away: books[k].away.last_seen });
        if (p) { fair = p; src = k; break; }
      }
      if (!fair) {   // average of all books
        const ps = Object.values(books).map(o => devig({ home: o.home.last_seen, draw: o.draw.last_seen, away: o.away.last_seen })).filter(Boolean);
        if (ps.length) { fair = { home: 0, draw: 0, away: 0 }; for (const p of ps) for (const k in fair) fair[k] += p[k] / ps.length; src = 'average'; }
      }
      if (fair) n.odds++; else n.noOdds++;
      await sql`UPDATE ps_football_fixtures SET odds = ${Object.keys(books).length ? sql.json(books) : null},
          fair_home = ${fair?.home ?? null}, fair_draw = ${fair?.draw ?? null}, fair_away = ${fair?.away ?? null},
          fair_source = ${src}, odds_at = now(), updated_at = now() WHERE match_id = ${f.match_id}`;
    }
  } catch (e) {
    if (!(e instanceof BudgetError)) throw e;
    return `pausiert: ${e.message} (${n.calls} Abrufe, ${n.fixtures} Spiele, ${n.odds} Quoten)`;
  }
  return `${n.calls} Abrufe: ${n.fixtures} Spiele aktualisiert, ${n.odds} Quoten, ${n.noOdds} ohne Quote`;
}
