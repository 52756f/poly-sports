// ITF World Tennis Tour data from world.tennis (calendar + acceptance lists) — job itf-entries, used by tennis-scan.
// world.tennis blocks plain HTTP clients (Incapsula); its own JSON API works from a real browser page, so all calls
// run inside one browser_hub session (remote headless Chromium, docs /root/.claude/docs/BROWSERHUB.txt).
// robots.txt (2026-12-08): everything allowed except /umbraco/.
import { createRequire } from 'node:module';
import { nameKey, rankIndex } from './names.mjs';

const SITE = 'https://www.world.tennis';
export const CIRCUITS = { WT: 'wta', MT: 'atp' };          // women's / men's World Tennis Tour

const int = v => { const n = parseInt(String(v ?? '').trim(), 10); return Number.isFinite(n) && n > 0 ? n : null; };
const num = v => { const n = parseFloat(String(v ?? '').trim()); return Number.isFinite(n) && n > 0 ? n : null; };
const CLASS_ORDER = ['MDA', 'JR', 'SE', 'WC', 'Q', 'ALT', 'W'];   // keep the most relevant class if a player is listed twice

// GetAcceptanceList JSON → one row per player.
export function parseAcceptanceList(json, tour) {
  const out = new Map();
  for (const group of json ?? []) for (const cls of group.entryClassifications ?? []) for (const e of cls.entries ?? []) {
    for (const p of e.players ?? []) {
      if (!p?.playerId || p.hiddenPlayer) continue;
      const name = `${p.givenName ?? ''} ${p.familyName ?? ''}`.replace(/\s+/g, ' ').trim();
      if (!name) continue;
      const row = {
        player_id: p.playerId, tour, name, name_key: nameKey(name), nation: p.nationalityCode || null, birth_year: int(p.birthYear),
        wtn: num(p.worldRating), itf_rank: int(p.itfWorldTennisRanking), wta_atp_rank: int(p.atpWtaRank), junior_rank: int(p.juniorRanking),
        classification: cls.entryClassificationCode || null,
      };
      const old = out.get(p.playerId);
      const rank = c => { const i = CLASS_ORDER.indexOf(c); return i < 0 ? 99 : i; };
      if (!old || rank(row.classification) < rank(old.classification)) out.set(p.playerId, row);
    }
  }
  return [...out.values()];
}

// Ranks of both players on one scale. sides: [{ atp_wta, itf }] (null = unknown).
// Same scale or nothing: ATP/WTA when both have one, else ITF when both have one, else each side's own rank
// with its scale (the model then compares nothing — different scales are not comparable).
export function pickScale([a, b]) {
  if (a.atp_wta && b.atp_wta) return [{ rank: a.atp_wta, scale: 'atp_wta' }, { rank: b.atp_wta, scale: 'atp_wta' }];
  if (a.itf && b.itf) return [{ rank: a.itf, scale: 'itf' }, { rank: b.itf, scale: 'itf' }];
  const own = s => s.atp_wta ? { rank: s.atp_wta, scale: 'atp_wta' } : s.itf ? { rank: s.itf, scale: 'itf' } : { rank: null, scale: null };
  return [own(a), own(b)];
}

// Newest entry per player (by tournament start) → lookup by name like the PDF lists (rankIndex: exact key, else unique
// middle-name match). Returns { atp: name → row, wta: name → row }.
export async function entryIndex(sql) {
  // Per value the newest list that has it: some lists (withdrawn players, some W50s) carry the player without ranks.
  const newest = col => sql`(array_agg(e.${sql(col)} ORDER BY t.start_date DESC, e.fetched_at DESC) FILTER (WHERE e.${sql(col)} IS NOT NULL))[1]`;
  const rows = await sql`SELECT e.tour, e.name_key, ${newest('wtn')} AS wtn, ${newest('itf_rank')} AS itf_rank,
      ${newest('wta_atp_rank')} AS wta_atp_rank, ${newest('junior_rank')} AS junior_rank
    FROM ps_itf_entries e JOIN ps_itf_tournaments t USING (tournament_key)
    WHERE t.start_date > current_date - 60
    GROUP BY e.tour, e.name_key`;
  const idx = tour => rankIndex(rows.filter(r => r.tour === tour).map(r => ({ name_key: r.name_key, rank: r })));
  return { atp: idx('atp'), wta: idx('wta'), count: rows.length };
}

// A browser with a world.tennis page open; get(path) fetches JSON from the site's own API.
// Browser (2026-12-12): ITF_CDP_URL (.env) = local Obscura (service obscura-cdp, 127.0.0.1 only) first: in the test
// it got 75 of 75 calls without the bot challenge, browser_hub ~15. Not reachable → browser_hub as before.
// fn(get, reloadCount, backend) · opts.log gets one line naming the browser used.
export async function withItfSite(fn, { log = () => {} } = {}) {
  const require = createRequire('/mnt/abf24/crons-deps/node_modules/');
  const { chromium } = require('playwright-core');
  let browser, backend, release = async () => {};
  const local = process.env.ITF_CDP_URL;
  if (local) {
    try { browser = await chromium.connectOverCDP(local, { timeout: 15_000 }); backend = 'obscura'; }
    catch (err) { log(`Obscura nicht erreichbar (${err.message.split('\n')[0]}) → browser_hub`); }
  }
  if (!browser) {
    const { BROWSERHUB_URL: url, BROWSERHUB_KEY: key } = process.env;
    if (!url || !key) throw new Error('BROWSERHUB_URL/BROWSERHUB_KEY fehlen in .env');
    const H = { Authorization: `Bearer ${key}`, 'content-type': 'application/json' };
    const res = await fetch(`${url}/sessions`, { method: 'POST', headers: H, body: '{}', signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(`browser_hub: HTTP ${res.status}`);
    const s = await res.json();
    release = () => fetch(`${url}/sessions/${s.sessionId}`, { method: 'DELETE', headers: H }).catch(() => {});
    try { browser = await chromium.connectOverCDP(s.wsEndpoint); } catch (err) { await release(); throw err; }
    backend = 'browser_hub';
  }
  log(`Browser: ${backend}`);
  try {
    const page = await (backend === 'obscura' ? await browser.newContext() : browser.contexts()[0] ?? await browser.newContext()).newPage();
    const open = async () => {
      await page.goto(`${SITE}/en/tournament-calendar/womens-world-tennis-tour-calendar/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForTimeout(4000);
    };
    await open();
    // The first visit may pass the Incapsula check by navigating the page once more: a call that runs into that
    // ("Execution context was destroyed") is repeated after a pause, max 3 times.
    const once = async p => {
      for (let i = 0; ; i++) {
        try { return await page.evaluate(async q => { const x = await fetch(q); return { status: x.status, text: await x.text() }; }, p); }
        catch (err) { if (i >= 2 || !/context|navigat/i.test(err.message)) throw err; await page.waitForTimeout(8000); }
      }
    };
    let reloads = 0;
    // Incapsula answers with an HTML challenge instead of JSON after ~15 quick calls (browser_hub): reload the page
    // (solves the challenge in the browser), wait, try once more. Give up after 8 reloads per session.
    const get = async path => {
      for (let attempt = 0; ; attempt++) {
        const r = await once(path);
        if (r.status === 200) { try { return JSON.parse(r.text); } catch { /* challenge page */ } }
        if (attempt >= 1 || reloads >= 8) throw new Error(`world.tennis ${path.split('?')[0].split('/').pop()}: ${r.status === 200 ? 'keine JSON-Antwort (Bot-Sperre)' : `HTTP ${r.status}`}`);
        reloads++;
        await page.waitForTimeout(20_000);
        await open();
      }
    };
    return await fn(get, () => reloads, backend);
  } finally {
    await browser.close().catch(() => {});
    await release();
  }
}

export const calendarPath = (circuit, from, to, skip = 0) =>
  `/tennis/api/TournamentApi/GetCalendar?circuitCode=${circuit}&searchString=&skip=${skip}&take=100&nationCodes=&zoneCodes=` +
  `&dateFrom=${from}&dateTo=${to}&indoorOutdoor=&categories=&isOrderAscending=true&orderField=startDate&surfaceCodes=&singlesDrawFormat=`;
// ── Draws and order of play (job itf-draws, tools/itf-draws-backfill.mjs; migration 024) ──────────────────────────
const API = '/tennis/api/TournamentApi/';
const lowKey = key => encodeURIComponent(String(key).toLowerCase());
export const eventFiltersPath = key => `${API}GetEventFilters?tournamentKey=${lowKey(key)}`;
export const drawsheetPath = (tournamentId, tourType, draw) =>
  `${API}GetDrawsheet?eventClassificationCode=${draw}&matchTypeCode=S&tourType=${encodeURIComponent(tourType ?? 'N')}&tournamentId=${tournamentId}&weekNumber=0`;
export const oopDaysPath = key => `${API}GetOrderOfPlayDays?tournamentKey=${lowKey(key)}`;
export const oopPath = dayId => `${API}GetOrderOfPlay?orderOfPlayDayId=${dayId}`;

// GetEventFilters → { id, tourType, draws: 'QM' | 'M' | '' } (singles draws only).
export function singlesDraws(filters) {
  const singles = (filters?.filters ?? []).find(f => f.dataName === 'matchTypeCode' && f.valueCode === 'S');
  const codes = (singles?.subFilter ?? []).map(s => s.valueCode);
  return { id: filters?.tournamentId ?? null, tourType: filters?.tourType ?? null, draws: ['Q', 'M'].filter(c => codes.includes(c)).join('') };
}

// Round label: quali Q1…Qn; main draw counted from the end (F, SF, QF), earlier rounds R1, R2 …
export function roundLabel(draw, roundNo, roundsTotal) {
  if (draw === 'Q') return `Q${roundNo}`;
  const fromEnd = roundsTotal - roundNo;
  return fromEnd === 0 ? 'F' : fromEnd === 1 ? 'SF' : fromEnd === 2 ? 'QF' : `R${roundNo}`;
}

// Set scores of both teams → "7-5 5-7 6-0"; a tiebreak's losing points in brackets: "7-6(5)".
export function scoreText(teams) {
  const [a, b] = (teams ?? []).map(t => t?.scores ?? []);
  if (!a || !b) return null;
  const sets = [];
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i], y = b[i];
    if (x?.score == null || y?.score == null) continue;
    const tb = x.losingScore ?? y.losingScore;
    sets.push(`${x.score}-${y.score}${tb != null ? `(${tb})` : ''}`);
  }
  return sets.length ? sets.join(' ') : null;
}

// GetDrawsheet JSON → one row per match with two known players (byes and not yet drawn slots are skipped).
export function parseDrawsheet(json, draw) {
  const rounds = (json?.koGroups ?? []).flatMap(g => g.rounds ?? []);
  const total = Math.max(0, ...rounds.map(r => r.roundNumber ?? 0));
  const out = [];
  for (const r of rounds) for (const m of r.matches ?? []) {
    if (!m?.matchId) continue;
    const side = t => {
      const p = (t?.players ?? []).find(x => x && !x.hiddenPlayer);
      if (!p?.playerId) return null;
      const name = `${p.givenName ?? ''} ${p.familyName ?? ''}`.replace(/\s+/g, ' ').trim();
      return { id: p.playerId, name, key: nameKey(name), entry: t.entryStatus || null, seed: int(t.seeding) };
    };
    const [a, b] = (m.teams ?? []).map(side);
    if (!a || !b) continue;
    const w = m.teams[0]?.isWinner ? 'a' : m.teams[1]?.isWinner ? 'b' : null;
    out.push({
      match_id: m.matchId, draw, round_no: r.roundNumber, rounds_total: total, round: roundLabel(draw, r.roundNumber, total),
      a_id: a.id, a_name: a.name, a_key: a.key, a_entry: a.entry, a_seed: a.seed,
      b_id: b.id, b_name: b.name, b_key: b.key, b_entry: b.entry, b_seed: b.seed,
      winner: w, play_status: m.playStatusCode || null, result_status: m.resultStatusCode || null, score: scoreText(m.teams),
    });
  }
  return out;
}

// Job itf-draws, order of work (2026-12-12): world.tennis allows ~15 quick calls before its bot challenge and the job
// gives up after 8 page reloads, so the tournaments at the end of a run can fail. Put first what matters most and
// costs least: tournaments whose draws are not both published yet (new week: quali draws appear Fri/Sat, 1 call
// each), then the newest. Old tournaments near their final come last. Rows: ps_itf_tournaments (draws, start_date).
export function drawsFetchOrder(tours) {
  const day = d => (d ? new Date(d).getTime() : 0);
  return [...tours].sort((x, y) => ((x.draws === 'QM') - (y.draws === 'QM')) || (day(y.start_date) - day(x.start_date))
    || String(x.tournament_key).localeCompare(String(y.tournament_key)));
}

// Is a stored quali draw complete, so it need not be fetched again? stats: { q_rows, q_open, q_last } = stored quali
// rows, rows without winner, rows of the last quali round. Rows are stored only once both players are known, so an
// undecided last-round match always leaves an undecided stored match further down: "last round present and nothing
// open" means every qualifier is known.
export const qualiDone = s => Number(s?.q_rows) > 0 && Number(s?.q_last) > 0 && Number(s?.q_open) === 0;

// GetOrderOfPlay JSON (one day, all courts of the venue, men + women, singles + doubles) → schedule per match id.
export function parseOrderOfPlay(json, playDate) {
  const out = [];
  for (const c of json ?? []) for (const m of c.matches ?? []) {
    if (!m?.matchId) continue;
    out.push({ match_id: m.matchId, play_date: playDate, court: c.courtName || null, schedule: m.schedule || null, order_no: int(m.matchNumber) });
  }
  return out;
}

// Tournament name as compared between ITF ("W35 Sharm ElSheikh", "M15 Båstad") and Polymarket (tournamentOf(title)).
export const tourNorm = s => String(s ?? '').replace(/\(cancelled\)/i, '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]/g, '');

// Finds the ITF draw match of a Polymarket match. rows: draw matches with t_name, start_date, end_date (Date or string).
// Same tournament name, start within the tournament week (−3 days for an early quali … +2 days for delays), both
// players by name key (exact pair, else the unique match where each name's parts all appear in one player's name).
export function drawMatcher(rows) {
  const DAY = 86_400_000;
  const byTour = new Map();
  for (const r of rows) {
    const k = tourNorm(r.t_name);
    (byTour.get(k) ?? byTour.set(k, []).get(k)).push({ ...r, from: +new Date(r.start_date) - 3 * DAY, to: +new Date(r.end_date) + 3 * DAY });
  }
  const parts = k => String(k).split(' ').filter(Boolean);
  const same = (x, y) => {
    if (x === y) return true;
    const [s, b] = parts(x).length <= parts(y).length ? [parts(x), new Set(parts(y))] : [parts(y), new Set(parts(x))];
    return s.length >= 2 && s.every(t => b.has(t));
  };
  return (tournament, playerA, playerB, start) => {
    const t = +new Date(start), ka = nameKey(playerA), kb = nameKey(playerB);
    const cands = (byTour.get(tourNorm(tournament)) ?? []).filter(r => t >= r.from && t <= r.to);
    const pair = r => (r.a_key === ka && r.b_key === kb) || (r.a_key === kb && r.b_key === ka);
    let hits = cands.filter(pair);
    if (!hits.length) hits = cands.filter(r => (same(r.a_key, ka) && same(r.b_key, kb)) || (same(r.a_key, kb) && same(r.b_key, ka)));
    if (hits.length > 1) {                       // same pair twice in the window (two weeks): nearest play date / tournament
      const dist = r => Math.abs((r.play_date ? +new Date(r.play_date) : +new Date(r.start_date)) - t);
      hits.sort((x, y) => dist(x) - dist(y));
      if (dist(hits[0]) === dist(hits[1])) return null;
    }
    return hits[0] ?? null;
  };
}

export const acceptancePath = (key, circuit) =>
  `/tennis/api/TournamentApi/GetAcceptanceList?tournamentKey=${encodeURIComponent(String(key).toLowerCase())}&circuitCode=${circuit}`;
