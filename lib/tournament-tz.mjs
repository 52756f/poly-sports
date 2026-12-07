// Local timezone per tournament place → ps_tennis_tournament_tz (migration 022; user 2026-12-07: weekdays by local time,
// used by strategy S and the weekday research). Place = tournament without level / week number (placeOf).
// Open-Meteo geocoding (free, no key; only the place name is sent), up to 10 candidates. Check: tennis is played by day,
// so exact match starts of the place should fall between 08:00 and 21:00 local — the first candidate is kept if ≥ 80 %
// fit, else the candidate that fits best. MANUAL covers places the geocoder misses; source 'manual' is never overwritten.
import { sql } from './db.mjs';
import { isMainTour, placeOf } from './tennis-strategies.mjs';
import { tournamentOf } from './tennis-players.mjs';

const query = place => place.replace(/,.*$/, '').replace(/\s+F\d+$/, '').trim();   // "Champaign, IL" → "Champaign", "Greece F17" → "Greece"
// Places the geocoder does not find (spelling, "+H" = hospitality, "moved from …") — checked by hand 2026-12-07.
export const MANUAL = {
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

const hourIn = (tz, d) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(d));
const dayShare = (tz, list) => list.length ? list.filter(d => { const h = hourIn(tz, d); return h >= 8 && h <= 20; }).length / list.length : null;

// place → IANA timezone (only rows with a timezone).
export async function timezoneMap() {
  return new Map((await sql`SELECT place, timezone FROM ps_tennis_tournament_tz WHERE timezone IS NOT NULL`).map(r => [r.place, r.timezone]));
}

// Fill missing places. only: Map(place → [Date starts]) = just these places (tennis-scan: new tournaments; the given starts
// are added to the stored ones for the check). Without `only`: every place in ps_tennis_history / ps_signals.
// Places that were not found ('none') are retried after 24 h. Returns { saved, alt, unsure: [text] }.
export async function fillTimezones({ only = null, recheck = false, dry = false } = {}) {
  const starts = new Map();
  const push = (p, d) => (starts.get(p) ?? starts.set(p, []).get(p)).push(d);
  const rows = only
    ? await sql`SELECT tier, title, start_time FROM ps_tennis_history WHERE start_exact AND title ILIKE ANY(${[...only.keys()].map(p => `%${p}%`)})
        UNION ALL SELECT tier, match, start_time FROM ps_signals WHERE sport = 'tennis' AND start_time IS NOT NULL AND match ILIKE ANY(${[...only.keys()].map(p => `%${p}%`)})`
    : await sql`SELECT tier, title, start_time FROM ps_tennis_history WHERE start_exact
        UNION ALL SELECT tier, match, start_time FROM ps_signals WHERE sport = 'tennis' AND start_time IS NOT NULL`;
  for (const r of rows) {
    if (isMainTour(r.tier, r.title)) continue;
    const t = tournamentOf(r.title); if (!t) continue;
    const p = placeOf(t); if (!only || only.has(p)) push(p, r.start_time);
  }
  if (only) for (const [p, list] of only) for (const d of list) push(p, d);

  const have = new Map((await sql`SELECT place, source, updated_at FROM ps_tennis_tournament_tz`).map(r => [r.place, r]));
  let saved = 0, alt = 0;
  const unsure = [];
  const save = async row => {
    if (!dry) await sql`INSERT INTO ps_tennis_tournament_tz ${sql(row)}
      ON CONFLICT (place) DO UPDATE SET timezone = EXCLUDED.timezone, country = EXCLUDED.country, lat = EXCLUDED.lat, lon = EXCLUDED.lon,
        source = EXCLUDED.source, day_share = EXCLUDED.day_share, matches = EXCLUDED.matches, updated_at = now()`;
    saved++;
  };
  for (const [place, list] of [...starts].sort((a, b) => b[1].length - a[1].length)) {
    if (/^Will /.test(place)) continue;                                 // tournament-winner market, not a match
    const old = have.get(place);
    if (old?.source === 'manual') continue;
    if (MANUAL[place]) {
      const [timezone, country] = MANUAL[place], share = dayShare(timezone, list);
      await save({ place, timezone, country, lat: null, lon: null, source: 'manual', day_share: share == null ? null : Math.round(share * 1000) / 1000, matches: list.length });
      if (share != null && share < 0.8) unsure.push(`${place} (${list.length} Spiele, manuell ${timezone}): ${(100 * share).toFixed(0)} % am Tag`);
      continue;
    }
    if (old && !recheck && (old.source !== 'none' || Date.now() - old.updated_at.getTime() < 24 * 3600_000)) continue;
    const r = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query(place))}&count=10&language=en&format=json`,
      { signal: AbortSignal.timeout(15_000) });
    const cands = r.ok ? ((await r.json()).results ?? []).filter(c => c.timezone) : [];
    await new Promise(res => setTimeout(res, 300));
    let pick = null, source = 'none', share = null;
    if (cands.length) {
      pick = cands[0]; source = 'geocode'; share = dayShare(pick.timezone, list);
      if (share != null && share < 0.8) {
        const best = cands.map(c => ({ c, s: dayShare(c.timezone, list) })).sort((a, b) => b.s - a.s)[0];
        if (best.s > share) { pick = best.c; share = best.s; source = 'geocode-alt'; alt++; }
      }
    }
    if (!pick || (share != null && share < 0.8))
      unsure.push(`${place} (${list.length} Spiele): ${pick ? `${pick.name}, ${pick.country} ${pick.timezone} ${(100 * share).toFixed(0)} % am Tag` : 'nicht gefunden'}`);
    await save({ place, timezone: pick?.timezone ?? null, country: pick?.country ?? null, lat: pick?.latitude ?? null, lon: pick?.longitude ?? null,
      source, day_share: share == null ? null : Math.round(share * 1000) / 1000, matches: list.length });
  }
  return { saved, alt, unsure };
}
