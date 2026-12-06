// tennis-players — player profiles (2026-12-06): fetches newly closed tennis singles into ps_tennis_history
// (incl. walkovers), keeps the surface per tournament up to date, then rebuilds ps_tennis_player_matches and
// ps_tennis_players from the history and our resolved scan signals. Read-only towards Polymarket; never buys.
// Hand-kept data (ps_tennis_player_info, ps_tennis_match_notes, manual surfaces) is never touched here.
import fs from 'node:fs';
import { sql } from '../lib/db.mjs';
import { nameKey, rankIndex } from '../lib/names.mjs';
import { MANUAL_RANK_DAYS } from '../lib/tennis-strategies.mjs';
import { collectTennisHistory } from '../lib/tennis-history.mjs';
import { applyWalkovers, buildPlayerMatches, mergeAliases, parseTitle, summarizePlayers, surfacesFromSofa, tournamentOf } from '../lib/tennis-players.mjs';
import { sofaGet } from '../lib/sofasport.mjs';
import { BudgetError } from '../lib/statsapi.mjs';

const SCALE = { itf: 'ITF-Rangliste', atp_wta: 'ATP/WTA', junior: 'Junioren' };   // scale of a manual rank (ps_tennis_manual_ranks)
const LOOKBACK_DAYS = 5;          // closed events are listed by endDate, which is ~1 week after the match
const SOFA_CACHE = '/mnt/abf24/tmp/vps-debian13/sofasport';     // daily ITF schedules (also used by tools/sofa-itf-test.mjs)
const SOFA_CATS = [[785, 'itf-men'], [213, 'itf-women']];
const SOFA_EVERY_DAYS = 3;        // 2 requests per fetch → ~20 of the 200 monthly SofaSport requests

async function insertAll(tx, table, rows) {
  for (let i = 0; i < rows.length; i += 1000) await tx`INSERT INTO ${tx(table)} ${tx(rows.slice(i, i + 1000))}`;
}

// Surface per tournament from SofaSport: reads every cached schedule (free); fetches today's ITF schedules
// when the newest cache is older than SOFA_EVERY_DAYS and some upcoming tournament still has no surface.
export async function updateSurfaces({ log = console.log, fetch = true } = {}) {
  fs.mkdirSync(SOFA_CACHE, { recursive: true });
  const known = new Map((await sql`SELECT tournament, source FROM ps_tennis_surfaces`).map(r => [r.tournament, r.source]));
  const upcoming = (await sql`SELECT DISTINCT match FROM ps_signals WHERE sport = 'tennis' AND tier = 'itf' AND result IS NULL`)
    .map(r => tournamentOf(r.match)).filter(t => t && !known.has(t));
  const files = fs.readdirSync(SOFA_CACHE).filter(f => /^itf-(men|women)-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
  const newest = files.map(f => f.slice(-15, -5)).sort().at(-1);
  let fetched = 0;
  if (fetch && upcoming.length && (!newest || Date.now() - Date.parse(newest) > SOFA_EVERY_DAYS * 86400_000)) {
    const day = new Date().toISOString().slice(0, 10);
    try {
      for (const [cat, label] of SOFA_CATS) {
        const d = await sofaGet('/v1/events/schedule/category', { category_id: cat, date: day });
        fs.writeFileSync(`${SOFA_CACHE}/${label}-${day}.json`, JSON.stringify(Array.isArray(d) ? d : (d?.events ?? [])));
        files.push(`${label}-${day}.json`); fetched++;
      }
    } catch (e) {
      if (!(e instanceof BudgetError)) throw e;
      log(`SofaSport: ${e.message}`);
    }
  }
  const events = files.flatMap(f => { try { return JSON.parse(fs.readFileSync(`${SOFA_CACHE}/${f}`, 'utf8')); } catch { return []; } });
  const titles = (await sql`SELECT DISTINCT title AS t FROM ps_tennis_history WHERE tier = 'itf'
    UNION SELECT DISTINCT match FROM ps_signals WHERE sport = 'tennis' AND tier = 'itf'`).map(r => r.t);
  const all = [...new Set(titles.map(tournamentOf).filter(Boolean))];
  // Titles of 2026-08-26..09-02 name the surface themselves (source 'titel', lowest rank: SofaSport and manual win).
  const fromTitle = new Map(titles.map(parseTitle).filter(p => p.tournament && p.surface).map(p => [p.tournament, p.surface]));
  for (const [t, sf] of fromTitle) await sql`INSERT INTO ps_tennis_surfaces (tournament, surface, source) VALUES (${t}, ${sf}, 'titel') ON CONFLICT (tournament) DO NOTHING`;
  const found = surfacesFromSofa(events, all.filter(t => known.get(t) !== 'manuell'));
  for (const f of found) await sql`INSERT INTO ps_tennis_surfaces (tournament, surface, source) VALUES (${f.tournament}, ${f.surface}, 'sofasport')
    ON CONFLICT (tournament) DO UPDATE SET surface = EXCLUDED.surface, source = 'sofasport', updated_at = now() WHERE ps_tennis_surfaces.source <> 'manuell'`;
  // Same venue, other level or week ("W35 Heraklion" ↔ "M15 Heraklion", "Monastir 2" ↔ "Monastir 3"): take the surface
  // when all known entries of that place agree (source 'ort', lowest rank — any other source or a manual pick wins).
  const place = t => t.replace(/^[MW]\d+\s+/, '').replace(/\s+\d+$/, '');
  const byPlace = new Map();
  for (const r of await sql`SELECT tournament, surface FROM ps_tennis_surfaces WHERE source <> 'ort'`) (byPlace.get(place(r.tournament)) ?? byPlace.set(place(r.tournament), new Set()).get(place(r.tournament))).add(r.surface);
  const open = await sql`SELECT DISTINCT m.tournament FROM ps_tennis_player_matches m LEFT JOIN ps_tennis_surfaces s USING (tournament) WHERE s.tournament IS NULL AND m.tournament IS NOT NULL`;
  let derived = 0;
  for (const { tournament: t } of open) {
    const set = byPlace.get(place(t));
    if (set?.size !== 1) continue;
    await sql`INSERT INTO ps_tennis_surfaces (tournament, surface, source) VALUES (${t}, ${[...set][0]}, 'ort') ON CONFLICT (tournament) DO NOTHING`;
    derived++;
  }
  return { found: found.length, fetched, open: upcoming.length, derived };
}

export async function rebuildPlayers() {
  const history = await sql`SELECT slug, tier, title, player_a, player_b, winner, void, price_a, start_time FROM ps_tennis_history`;
  const signals = await sql`SELECT event_slug, tier, match, player_a, player_b, rank_a, rank_b, ask_a, ask_b, result, winner, start_time
    FROM ps_signals WHERE sport = 'tennis' AND result IS NOT NULL`;
  const surf = new Map((await sql`SELECT tournament, surface FROM ps_tennis_surfaces`).map(r => [r.tournament, r.surface]));
  const withdrew = new Map((await sql`SELECT slug, withdrew_key FROM ps_tennis_walkovers`).map(r => [r.slug, r.withdrew_key]));
  const merged = mergeAliases(buildPlayerMatches(history, signals, t => surf.get(t)));
  const rows = applyWalkovers(merged, new Map([...withdrew].map(([slug, k]) => [slug, merged.alias.get(k) ?? k])));

  const lists = await sql`SELECT tour, name_key, rank FROM ps_tennis_rankings`;
  const idx = { m: rankIndex(lists.filter(r => r.tour === 'atp')), w: rankIndex(lists.filter(r => r.tour === 'wta')) };
  const manual = await sql`SELECT DISTINCT ON (tour, name_key) tour, name_key, rank, scale FROM ps_tennis_manual_ranks
    WHERE entered_at > now() - make_interval(days => ${MANUAL_RANK_DAYS}) ORDER BY tour, name_key, entered_at DESC`;
  const man = new Map(manual.map(m => [`${m.tour === 'atp' ? 'm' : 'w'}:${m.name_key}`, m]));
  const rankOf = (name, g) => {
    if (!g) return null;
    const r = idx[g](name);
    if (r) return { rank: r, source: g === 'm' ? 'ATP-Liste' : 'WTA-Liste' };
    const m = man.get(`${g}:${nameKey(name)}`);
    if (!m) return null;
    return m.rank > 0 ? { rank: m.rank, source: `manuell, ${SCALE[m.scale] ?? m.scale}` } : { rank: null, source: 'manuell: kein Ranking' };   // 0 = has no ranking
  };
  const players = summarizePlayers(rows, rankOf);

  await sql.begin(async tx => {
    await tx`DELETE FROM ps_tennis_player_matches`;
    await tx`DELETE FROM ps_tennis_players`;
    await insertAll(tx, 'ps_tennis_player_matches', rows);
    await insertAll(tx, 'ps_tennis_players', players);
  });
  return { matches: rows.length, players: players.length, withSurface: rows.filter(r => r.surface).length };
}

export async function run({ log = console.log } = {}) {
  const since = new Date(Date.now() - LOOKBACK_DAYS * 86400_000).toISOString().slice(0, 10);
  const h = await collectTennisHistory({ since, log });
  const s = await updateSurfaces({ log });
  const p = await rebuildPlayers();
  return `${h.added} neue Spiele (${h.void} abgesagt) · Belag: ${s.found} Turniere aus SofaSport${s.fetched ? ` (${s.fetched} Abrufe)` : ''}`
    + ` · ${p.players} Spieler, ${p.matches} Spielzeilen (${p.withSurface} mit Belag)`;
}
