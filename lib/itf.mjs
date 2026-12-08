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

// One browser_hub session with a world.tennis page open; get(path) fetches JSON from the site's own API.
export async function withItfSite(fn) {
  const { BROWSERHUB_URL: url, BROWSERHUB_KEY: key } = process.env;
  if (!url || !key) throw new Error('BROWSERHUB_URL/BROWSERHUB_KEY fehlen in .env');
  const require = createRequire('/mnt/abf24/crons-deps/node_modules/');
  const { chromium } = require('playwright-core');
  const H = { Authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  const res = await fetch(`${url}/sessions`, { method: 'POST', headers: H, body: '{}', signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`browser_hub: HTTP ${res.status}`);
  const s = await res.json();
  let browser;
  try {
    browser = await chromium.connectOverCDP(s.wsEndpoint);
    const page = await (browser.contexts()[0] ?? await browser.newContext()).newPage();
    const open = async () => {
      await page.goto(`${SITE}/en/tournament-calendar/womens-world-tennis-tour-calendar/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForTimeout(4000);
    };
    await open();
    const once = p => page.evaluate(async q => { const x = await fetch(q); return { status: x.status, text: await x.text() }; }, p);
    let reloads = 0;
    // Incapsula answers with an HTML challenge instead of JSON after ~15 quick calls: reload the page (solves the
    // challenge in the browser), wait, try once more. Give up after 8 reloads per session.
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
    return await fn(get, () => reloads);
  } finally {
    await browser?.close().catch(() => {});
    await fetch(`${url}/sessions/${s.sessionId}`, { method: 'DELETE', headers: H }).catch(() => {});
  }
}

export const calendarPath = (circuit, from, to, skip = 0) =>
  `/tennis/api/TournamentApi/GetCalendar?circuitCode=${circuit}&searchString=&skip=${skip}&take=100&nationCodes=&zoneCodes=` +
  `&dateFrom=${from}&dateTo=${to}&indoorOutdoor=&categories=&isOrderAscending=true&orderField=startDate&surfaceCodes=&singlesDrawFormat=`;
export const acceptancePath = (key, circuit) =>
  `/tennis/api/TournamentApi/GetAcceptanceList?tournamentKey=${encodeURIComponent(String(key).toLowerCase())}&circuitCode=${circuit}`;
