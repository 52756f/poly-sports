#!/usr/bin/env node
// Local timezone per tournament place → ps_tennis_tournament_tz (user 2026-12-07: weekday analysis by local time).
// Place = tournament name without level / week number (placeOf). For places without a row: Open-Meteo geocoding
// (free, no key; only the place name is sent), up to 10 candidates. Check: tennis is played by day, so the exact
// match starts of the place should fall between 08:00 and 21:00 local. The first candidate is kept if ≥ 80 % of
// its starts fit; else the candidate (or, if none, the UTC offset) that fits best. source 'manual' is never touched.
// Usage: node --env-file=.env tools/tennis-tournament-tz.mjs [--recheck] [--dry-run]
//   --recheck  re-run the start-hour check (and candidate choice) for all non-manual places
import { sql, closeDb } from '../lib/db.mjs';
import { isMainTour } from '../lib/tennis-strategies.mjs';
import { tournamentOf } from '../lib/tennis-players.mjs';

const RECHECK = process.argv.includes('--recheck'), DRY = process.argv.includes('--dry-run');
export const placeOf = tour => String(tour).replace(/^[MW]\d+\s+/, '').replace(/\s+\d+$/, '').trim();
const query = place => place.replace(/,.*$/, '').replace(/\s+F\d+$/, '').trim();   // "Champaign, IL" → "Champaign", "Greece F17" → "Greece"
// Places the geocoder does not find (spelling, "+H" = hospitality, "moved from …") — checked by hand 2026-12-07.
const MANUAL = {
  'Sharm ElSheikh': ['Africa/Cairo', 'Egypt'], 'Kursumlijska Banja': ['Europe/Belgrade', 'Serbia'], 'Qian Daohu': ['Asia/Shanghai', 'China'],
  'Selva Gardena': ['Europe/Rome', 'Italy'], 'Quebec City': ['America/Toronto', 'Canada'], 'Plaisir + H': ['Europe/Paris', 'France'],
  'Pilar (moved from San Salvador de Jujuy)': ['America/Argentina/Buenos_Aires', 'Argentina'], 'Port St. Lucie, FL': ['America/New_York', 'United States'],
  'M15+H Rodez': ['Europe/Paris', 'France'], 'Yanagawa City': ['Asia/Tokyo', 'Japan'], 'Viserba di Rimini': ['Europe/Rome', 'Italy'],
  'Cherbourg-en-Cotentin': ['Europe/Paris', 'France'], 'Leme (moved from Sao Luis)': ['America/Sao_Paulo', 'Brazil'], 'Ueberlingen': ['Europe/Berlin', 'Germany'],
  'St. Tropez': ['Europe/Paris', 'France'], 'M25+H Bagnères-de-Bigorre': ['Europe/Paris', 'France'], 'Chisinau Indoors': ['Europe/Chisinau', 'Moldova'],
  'Greece F17': ['Europe/Athens', 'Greece'], 'Bogota (Los Lagartos)': ['America/Bogota', 'Colombia'],
  // geocoder picked a wrong namesake that still fits daytime starts
  Playford: ['Australia/Adelaide', 'Australia'], Santiago: ['America/Santiago', 'Chile'],
};

// exact start times per place
const rows = await sql`SELECT tier, title, start_time FROM ps_tennis_history WHERE start_exact
  UNION ALL SELECT tier, match, start_time FROM ps_signals WHERE sport = 'tennis' AND start_time IS NOT NULL`;
const starts = new Map();
for (const r of rows) {
  if (isMainTour(r.tier, r.title)) continue;
  const t = tournamentOf(r.title); if (!t) continue;
  const p = placeOf(t); (starts.get(p) ?? starts.set(p, []).get(p)).push(r.start_time);
}
const hourIn = (tz, d) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(d));
const dayShare = (tz, list) => list.filter(d => { const h = hourIn(tz, d); return h >= 8 && h <= 20; }).length / list.length;

const have = new Map((await sql`SELECT * FROM ps_tennis_tournament_tz`).map(r => [r.place, r]));
let added = 0, alt = 0, unsure = [];
for (const [place, list] of [...starts].sort((a, b) => b[1].length - a[1].length)) {
  if (/^Will /.test(place)) continue;                                 // tournament-winner market, not a match
  const old = have.get(place);
  if (MANUAL[place] && old?.source !== 'manual') {
    const [timezone, country] = MANUAL[place], share = dayShare(timezone, list);
    if (!DRY) await sql`INSERT INTO ps_tennis_tournament_tz ${sql({ place, timezone, country, source: 'manual', day_share: Math.round(share * 1000) / 1000, matches: list.length })}
      ON CONFLICT (place) DO UPDATE SET timezone = EXCLUDED.timezone, country = EXCLUDED.country, source = 'manual', day_share = EXCLUDED.day_share,
        matches = EXCLUDED.matches, updated_at = now()`;
    if (share < 0.8) unsure.push(`${place} (${list.length} Spiele, manuell ${timezone}): ${(100 * share).toFixed(0)} % am Tag`);
    added++; continue;
  }
  if (old?.source === 'manual' || (old && old.source !== 'none' && !RECHECK)) continue;
  let cands = old?.cands;
  if (!cands) {
    const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query(place))}&count=10&language=en&format=json`,
      { signal: AbortSignal.timeout(15_000) });
    cands = r.ok ? ((await r.json()).results ?? []).filter(c => c.timezone) : [];
    await new Promise(res => setTimeout(res, 300));
  }
  let pick = null, source = 'none', share = null;
  if (cands.length) {
    const first = cands[0], s0 = dayShare(first.timezone, list);
    pick = first; source = 'geocode'; share = s0;
    if (s0 < 0.8) {
      const best = cands.map(c => ({ c, s: dayShare(c.timezone, list) })).sort((a, b) => b.s - a.s)[0];
      if (best.s > s0) { pick = best.c; share = best.s; source = 'geocode-alt'; alt++; }
    }
  }
  if (share == null || share < 0.8) unsure.push(`${place} (${list.length} Spiele): ${pick ? `${pick.name}, ${pick.country} ${pick.timezone} ${(100 * share).toFixed(0)} % am Tag` : 'nicht gefunden'}`);
  const row = { place, timezone: pick?.timezone ?? null, country: pick?.country ?? null, lat: pick?.latitude ?? null, lon: pick?.longitude ?? null,
    source, day_share: share == null ? null : Math.round(share * 1000) / 1000, matches: list.length };
  if (!DRY) await sql`INSERT INTO ps_tennis_tournament_tz ${sql(row)}
    ON CONFLICT (place) DO UPDATE SET timezone = EXCLUDED.timezone, country = EXCLUDED.country, lat = EXCLUDED.lat, lon = EXCLUDED.lon,
      source = EXCLUDED.source, day_share = EXCLUDED.day_share, matches = EXCLUDED.matches, updated_at = now()`;
  added++;
}
console.log(`${added} Orte ${DRY ? 'geprüft (DRY)' : 'gespeichert'}, ${alt} mit anderem Kandidaten als dem ersten, ${unsure.length} unsicher:`);
for (const u of unsure) console.log('  ' + u);
await closeDb();
