// Tennis player profiles: pure helpers (no DB) used by jobs/tennis-players.mjs, the dashboard and the tests.
import { nameKey } from './names.mjs';
import { isMainTour, itfLevel } from './tennis-strategies.mjs';

// Tournament level shown in the profile: ITF M15/W35 …, Challenger / WTA 125, or ATP / WTA main tour.
export function levelOf(tier, title) {
  if (tier === 'itf') return itfLevel(tier, tournamentOf(title) ?? '') ?? 'ITF';
  if (tier === 'atp') return isMainTour(tier, title) ? 'ATP' : 'Challenger';
  if (tier === 'wta') return isMainTour(tier, title) ? 'WTA' : 'WTA 125';
  return null;
}
// m / w from the slug tier, for ITF from the level (M15 → m, W35 → w).
export const genderOf = (tier, level) => tier === 'atp' ? 'm' : tier === 'wta' ? 'w' : /^M\d/.test(level ?? '') ? 'm' : /^W\d/.test(level ?? '') ? 'w' : null;

// Tournament key for the surface table: the title part before the colon ("M15 Monastir: A vs B" → "M15 Monastir").
// Polymarket tennis titles came in three shapes; all give the same tournament key as today's "M15 Monastir: A vs B":
//   until ~2026-08-25  "ITF M15 Båstad Men: A vs B"
//   2026-08-26..09-02  "ITF MEN - SINGLES: M15 Monastir 28 (Tunisia), hard: A vs B"   (carries the surface)
//   since              "M15 Monastir: A vs B" (ITF without week number), "Bogota 2: A vs B" (Challenger keeps it)
// → { tournament, surface } — surface only from the middle shape (hard / clay …, indoor not stated).
const TITLE_SURFACE = { hard: 'Hart', clay: 'Sand', grass: 'Rasen', carpet: 'Teppich' };
export function parseTitle(title) {
  const t = String(title ?? '');
  const m = /^ITF (?:MEN|WOMEN) - SINGLES:\s*(.+?)\s*\([^)]*\),\s*([a-z ]+?)\s*:/i.exec(t);
  let name = m ? m[1] : t.replace(/^ITF\s+/, '').replace(/\s+(Men|Women)(?=:)/, '').split(':')[0];
  name = name.replace(/,\s*Singles$/i, '').trim();                       // e.g. "Greece F17, Singles"
  if (/^[MW]\d+\s/.test(name)) name = name.replace(/\s+\d+$/, '');          // ITF: weekly number dropped
  return { tournament: name || null, surface: m ? TITLE_SURFACE[m[2].toLowerCase()] ?? null : null };
}
export const tournamentOf = title => parseTitle(title).tournament;
// Tournament-winner markets ("Will X win the 2026 Paris?", outcomes Yes/No) are no matches.
export const isMatchTitle = (title, a, b) => / vs\.? /.test(String(title ?? '')) && !['yes', 'no'].includes(String(a).toLowerCase()) && !['yes', 'no'].includes(String(b).toLowerCase());
// Court surfaces (indoor kept apart: no wind/sun, usually faster). Same list in dashboard/public/app.js and migration 021.
export const SURFACES = ['Hart', 'Hart (Halle)', 'Sand', 'Sand (Halle)', 'Rasen', 'Teppich'];
// SofaSport groundType ("Hardcourt indoor", "Red clay", "Carpet indoor" …) → one of SURFACES.
export function surfaceFromGround(g) {
  const s = String(g ?? '').toLowerCase(), indoor = /indoor/.test(s);
  if (/carpet/.test(s)) return 'Teppich';
  if (/clay/.test(s)) return indoor ? 'Sand (Halle)' : 'Sand';
  if (/grass/.test(s)) return 'Rasen';
  if (/hard/.test(s)) return indoor ? 'Hart (Halle)' : 'Hart';
  return null;
}

const num = v => v === null || v === undefined || v === '' ? null : Number(v);

// ps_tennis_history rows + resolved ps_signals rows (tennis) → one row per player and match.
// History is the base (all closed Polymarket singles, price just before the start); signals add the ranks
// at scan time and fill matches the history does not have yet. surfaceOf(tournament) → 'Sand' … or null.
export function buildPlayerMatches(history, signals, surfaceOf = () => null) {
  const out = new Map();                       // `${player_key}|${slug}` → row
  const put = (slug, base, side, other, res, price) => {
    const key = nameKey(side.name);
    if (!key) return;
    const id = `${key}|${slug}`, prev = out.get(id);
    if (prev) {                                // second source for the same match: only add what is missing
      prev.rank ??= side.rank ?? null; prev.opp_rank ??= other.rank ?? null;
      prev.price ??= price; prev.source = 'both';
      return;
    }
    out.set(id, { player_key: key, slug, start_time: base.start_time, tier: base.tier, level: levelOf(base.tier, base.title),
      tournament: tournamentOf(base.title), surface: surfaceOf(tournamentOf(base.title)) ?? null, player: side.name, opponent: other.name, opp_key: nameKey(other.name), result: res, price, rank: side.rank ?? null, opp_rank: other.rank ?? null, source: base.source });
  };
  const emit = (b, a, bb, winner, isVoid, priceA) => {
    const ra = isVoid ? 'void' : winner === a.name ? 'win' : 'loss';
    const rb = isVoid ? 'void' : ra === 'win' ? 'loss' : 'win';
    put(b.slug, b, a, bb, ra, isVoid ? null : priceA);
    put(b.slug, b, bb, a, rb, isVoid || priceA === null ? null : +(1 - priceA).toFixed(4));
  };
  for (const h of history) {
    if (!isMatchTitle(h.title, h.player_a, h.player_b)) continue;
    if (!h.void && h.winner !== h.player_a && h.winner !== h.player_b) continue;
    emit({ ...h, source: 'history' }, { name: h.player_a }, { name: h.player_b }, h.winner, h.void, num(h.price_a));
  }
  for (const s of signals) {
    if (!['win', 'loss', 'void'].includes(s.result) || !isMatchTitle(s.match, s.player_a, s.player_b)) continue;
    const isVoid = s.result === 'void';
    if (!isVoid && s.winner !== s.player_a && s.winner !== s.player_b) continue;
    const askA = num(s.ask_a), askB = num(s.ask_b);
    const a = { name: s.player_a, rank: s.rank_a }, b = { name: s.player_b, rank: s.rank_b };
    const base = { slug: s.event_slug, start_time: s.start_time, tier: s.tier, title: s.match, source: 'signal' };
    const ra = isVoid ? 'void' : s.winner === s.player_a ? 'win' : 'loss';
    put(base.slug, base, a, b, ra, isVoid ? null : askA);
    put(base.slug, base, b, a, isVoid ? 'void' : ra === 'win' ? 'loss' : 'win', isVoid ? null : askB);
  }
  return [...out.values()];
}

// Who withdrew in cancelled matches (Map slug → nameKey, typed in by the user) → wo = gave / got on the void rows.
export function applyWalkovers(rows, withdrew) {
  for (const r of rows) r.wo = r.result === 'void' && withdrew.has(r.slug) ? (withdrew.get(r.slug) === r.player_key ? 'gave' : 'got') : null;
  return rows;
}

// Same player under a shorter name (Polymarket: "Agustin Eduardo Cuellar" and "Agustin Eduardo Cuellar Lorberg",
// user 2026-12-06 "ist doppelt?"): a key of ≥ 2 name parts maps to the one other key that holds all its parts plus more.
// No mapping when two longer keys fit, the gender differs or (in mergeAliases) they never played the same tournament. keys: Map key → gender (m / w / null).
export function aliasMap(keys, related = () => true) {
  const list = [...keys].map(([k, g]) => ({ k, g, parts: k.split(' ').filter(Boolean) }));
  const holds = (big, small) => { const left = [...big]; return small.every(p => { const i = left.indexOf(p); return i >= 0 && left.splice(i, 1); }); };
  const out = new Map();
  for (const x of list) {
    if (x.parts.length < 2) continue;
    const sup = list.filter(y => y.parts.length > x.parts.length && (!x.g || !y.g || x.g === y.g) && holds(y.parts, x.parts));
    if (sup.length === 1 && related(x.k, sup[0].k)) out.set(x.k, sup[0].k);
  }
  for (const [k, v] of out) { let t = v; while (out.has(t) && t !== k) t = out.get(t); out.set(k, t); }   // chains → longest
  return out;
}

// Rows of buildPlayerMatches → alias keys replaced by the full key (player / opponent), one row per player and match.
export function mergeAliases(rows) {
  const g = new Map();
  for (const r of rows) {
    const x = genderOf(r.tier, r.level);
    if (!g.has(r.player_key) || (!g.get(r.player_key) && x)) g.set(r.player_key, x);
    if (!g.has(r.opp_key)) g.set(r.opp_key, x);
  }
  // Common short names ("Juan Martin") only merge when both names played the same tournament at least once.
  const tours = new Map();
  for (const r of rows) if (r.tournament) (tours.get(r.player_key) ?? tours.set(r.player_key, new Set()).get(r.player_key)).add(r.tournament);
  const alias = aliasMap(g, (a, b) => [...(tours.get(a) ?? [])].some(t => tours.get(b)?.has(t)));
  if (!alias.size) return Object.assign(rows, { alias });
  const nameOf = new Map(rows.map(r => [r.player_key, r.player]));
  const out = new Map();
  for (const r of rows) {
    const pk = alias.get(r.player_key) ?? r.player_key, ok = alias.get(r.opp_key) ?? r.opp_key;
    const row = { ...r, player_key: pk, player: nameOf.get(pk) ?? r.player, opp_key: ok, opponent: nameOf.get(ok) ?? r.opponent };
    const id = `${pk}|${r.slug}`, prev = out.get(id);
    if (!prev) { out.set(id, row); continue; }
    prev.rank ??= row.rank; prev.opp_rank ??= row.opp_rank; prev.price ??= row.price; prev.source = 'both';
  }
  return Object.assign([...out.values()], { alias });   // alias: Map short key → full key
}

// Player rows → profile summary. rankOf(name, gender) gives { rank, source } or null.
export function summarizePlayers(rows, rankOf = () => null) {
  const by = new Map();
  for (const r of rows) (by.get(r.player_key) ?? by.set(r.player_key, []).get(r.player_key)).push(r);
  const out = [];
  for (const [key, ms] of by) {
    ms.sort((x, y) => new Date(y.start_time ?? 0) - new Date(x.start_time ?? 0));     // newest first
    const decided = ms.filter(m => m.result !== 'void');
    const priced = decided.filter(m => m.price !== null && m.price !== undefined);
    let streak = 0;
    for (const m of decided) {
      const s = m.result === 'win' ? 1 : -1;
      if (streak === 0 || Math.sign(streak) === s) streak += s; else break;
    }
    const sf = {};                             // decided matches per surface
    for (const m of decided) if (m.surface) { const x = sf[m.surface] ??= { w: 0, l: 0 }; m.result === 'win' ? x.w++ : x.l++; }
    const lv = {};
    for (const m of ms) if (m.level) lv[m.level] = (lv[m.level] ?? 0) + 1;
    const gender = ms.map(m => genderOf(m.tier, m.level)).find(Boolean) ?? null;
    const lastRank = ms.find(m => m.rank !== null && m.rank !== undefined)?.rank ?? null;
    const rk = rankOf(ms[0].player, gender) ?? (lastRank !== null ? { rank: lastRank, source: 'scan' } : null);
    out.push({
      player_key: key, name: ms[0].player, gender,
      matches: decided.length, wins: decided.filter(m => m.result === 'win').length,
      losses: decided.filter(m => m.result === 'loss').length, voids: ms.length - decided.length,
      exp_wins: priced.length ? +priced.reduce((s, m) => s + Number(m.price), 0).toFixed(3) : null, priced: priced.length,
      form: ms.slice(0, 10).map(m => m.wo === 'gave' ? 'R' : m.wo === 'got' ? 'W' : ({ win: 'S', loss: 'N', void: 'A' })[m.result]).join(''),
      withdrawals: ms.filter(m => m.wo === 'gave').length,
      streak, first_match: ms.at(-1).start_time, last_match: ms[0].start_time,
      surfaces: Object.keys(sf).length ? sf : null,
      levels: Object.entries(lv).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k, n]) => `${k} ${n}`).join(' · '),
      rank: rk?.rank ?? null, rank_source: rk?.source ?? null,
    });
  }
  return out;
}

// Tournament names match across sources after normalising: SofaSport "ITF M15 San Diego 2 Men (Doubles)" and
// Polymarket "M15 San Diego, CA" → "m15sandiego"; "Sharm El Sheikh" / "Sharm ElSheikh" → same key.
export const tournamentKey = name => String(name ?? '')
  .replace(/^ITF\s+/i, '').replace(/\s+(Men|Women)(\s+Doubles)?$/i, '').replace(/\s+\d+$/, '').replace(/,.*$/, '')
  .toLowerCase().replace(/[^a-z0-9]/g, '');

// SofaSport schedule events + our tournament names → [{ tournament, surface }] for the names SofaSport knows.
export function surfacesFromSofa(events, tournaments) {
  const ground = new Map();
  for (const e of events) {
    const s = surfaceFromGround(e.groundType), k = tournamentKey(e.tournament?.name);
    if (s && k && !ground.has(k)) ground.set(k, s);
  }
  return tournaments.map(t => ({ tournament: t, surface: ground.get(tournamentKey(t)) ?? null })).filter(x => x.surface);
}
