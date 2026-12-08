#!/usr/bin/env node
// Fills the tennis Steckbrief (ps_tennis_player_info) from Wikidata + Wikipedia (user 2026-12-08: "viele tennisspieler kann
// man mit allen daten auf wikipedia finden … Steckbrief vervollständigen, dann brauche ich nicht so viel von hand eingeben").
//
// Matching (no guessing):
//   1. ITF player id: our ITF acceptance lists (ps_itf_entries.player_id) ↔ Wikidata P8618 "ITF player ID" — exact.
//   2. Else the name: exactly one Wikidata tennis player (with an ITF id) whose label has the same nameKey and the same
//      gender; if our ITF list knows the birth year, it must match.
// Fields: country (P1532 country for sport, else citizenship; the one matching the ITF nation wins), born (P569),
// hand / backhand (P741, else the Wikipedia infobox: de "Spielhand", en "plays"), extra: Trainer, Größe, Wikipedia link.
// Only EMPTY fields are filled — what was typed in on the dashboard is never overwritten; a conflict is only reported.
//
// Usage: node --env-file=.env tools/wiki-players.mjs [--write] [--player="Name"] [--verbose]
//   default = dry run (shows what would be written). --write saves. Read-only towards Polymarket (never calls it).
import { sql, closeDb } from '../lib/db.mjs';
import { nameKey } from '../lib/names.mjs';

const args = process.argv.slice(2);
const WRITE = args.includes('--write');
const VERBOSE = args.includes('--verbose');
const ONLY = args.find(a => a.startsWith('--player='))?.slice(9);
const UA = 'poly-sports-player-lookup/1.0 (private research script)';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getJson(url, opts = {}) {
  for (let i = 0; ; i++) {
    let res;
    try {
      res = await fetch(url, { ...opts, signal: AbortSignal.timeout(90_000),
        headers: { 'User-Agent': UA, Accept: 'application/json', ...(opts.headers ?? {}) } });
    } catch (e) {                                 // network error / timeout: retry like a 5xx
      if (i >= 6) throw e;
      console.log(`  Netzfehler (${e.cause?.code ?? e.name}) → ${10 * 2 ** i} s warten`);
      await sleep(10_000 * 2 ** i); continue;
    }
    if (res.ok) return res.json();
    if ((res.status === 429 || res.status >= 500) && i < 6) {
      const wait = Math.max(Number(res.headers.get('retry-after')) || 0, 10 * 2 ** i) * 1000;   // 10, 20, 40 … s
      console.log(`  ${res.status} → ${Math.round(wait / 1000)} s warten`);
      await sleep(wait); continue;
    }
    throw new Error(`${res.status} ${res.statusText} ${url.slice(0, 120)}`);
  }
}
const sparql = q => getJson('https://query.wikidata.org/sparql', {
  method: 'POST', body: new URLSearchParams({ query: q }),
  headers: { Accept: 'application/sparql-results+json', 'Content-Type': 'application/x-www-form-urlencoded' },
}).then(j => j.results.bindings.map(b => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, v.value]))));
const qid = uri => uri?.split('/').pop();

// ── Wikidata: every tennis player with an ITF id (~12k) ────────────────────────
const HAND = { Q3039938: 'rechts', Q24206677: 'rechts', Q789447: 'links' };
const BACKHAND = { Q14420068: 'beidhändig', Q14420039: 'einhändig' };
const MALE = 'Q6581097', FEMALE = 'Q6581072';

async function loadWikidata() {
  const rows = await sparql(`SELECT ?p ?itf ?label ?born ?g ?h ?sport ?cit ?height ?deTitle ?enTitle WHERE {
    ?p wdt:P8618 ?itf .
    OPTIONAL { ?p rdfs:label ?label FILTER(lang(?label) = "en") }
    OPTIONAL { ?p wdt:P569 ?born } OPTIONAL { ?p wdt:P21 ?g } OPTIONAL { ?p wdt:P741 ?h }
    OPTIONAL { ?p wdt:P1532 ?sport } OPTIONAL { ?p wdt:P27 ?cit } OPTIONAL { ?p wdt:P2048 ?height }
    OPTIONAL { ?de schema:about ?p; schema:isPartOf <https://de.wikipedia.org/>; schema:name ?deTitle }
    OPTIONAL { ?en schema:about ?p; schema:isPartOf <https://en.wikipedia.org/>; schema:name ?enTitle } }`);
  const byQ = new Map();
  for (const r of rows) {
    const q = qid(r.p);
    const e = byQ.get(q) ?? byQ.set(q, { q, itf: new Set(), labels: new Set(), born: new Set(), gender: new Set(), hand: new Set(),
      backhand: new Set(), sport: new Set(), cit: new Set(), height: null, deTitle: null, enTitle: null }).get(q);
    const id = r.itf.match(/\d{6,}/)?.[0];
    if (id) e.itf.add(id);
    if (r.label) e.labels.add(r.label);
    const by = r.born?.match(/^[+-]?(\d{4})-/);  // SPARQL gives "1995-04-22T00:00:00Z" (no leading +)
    if (by) e.born.add(Number(by[1]));
    if (r.g) e.gender.add(qid(r.g) === MALE ? 'm' : qid(r.g) === FEMALE ? 'w' : '?');
    if (r.h && HAND[qid(r.h)]) e.hand.add(HAND[qid(r.h)]);
    if (r.h && BACKHAND[qid(r.h)]) e.backhand.add(BACKHAND[qid(r.h)]);
    if (r.sport) e.sport.add(qid(r.sport));
    if (r.cit) e.cit.add(qid(r.cit));
    if (r.height) { const h = Number(r.height); e.height = h > 1.3 && h < 2.3 ? Math.round(h * 100) : h > 130 && h < 230 ? Math.round(h) : e.height; }
    e.deTitle ??= r.deTitle ?? null; e.enTitle ??= r.enTitle ?? null;
  }
  return [...byQ.values()];
}

// Country names in the style typed in on the dashboard (English, "USA").
const COUNTRY_FIX = { 'United States': 'USA', 'United States of America': 'USA', "People's Republic of China": 'China',
  'Kingdom of the Netherlands': 'Netherlands', 'Russian Federation': 'Russia', 'Republic of Ireland': 'Ireland' };
async function loadCountries(qids) {
  const out = new Map();
  const list = [...qids];
  for (let i = 0; i < list.length; i += 300) {
    const rows = await sparql(`SELECT ?c ?cLabel ?ioc WHERE { VALUES ?c { ${list.slice(i, i + 300).map(q => `wd:${q}`).join(' ')} }
      OPTIONAL { ?c wdt:P984 ?ioc } SERVICE wikibase:label { bd:serviceParam wikibase:language "en". } }`);
    for (const r of rows) {
      const q = qid(r.c), c = out.get(q) ?? out.set(q, { name: COUNTRY_FIX[r.cLabel] ?? r.cLabel, ioc: new Set() }).get(q);
      if (r.ioc) c.ioc.add(r.ioc.toUpperCase());
    }
  }
  return out;
}
function pickCountry(e, countries, itfNation) {
  const cands = [...new Set([...e.sport, ...e.cit])].map(q => countries.get(q)).filter(c => c && !/^Q\d+$/.test(c.name));
  if (itfNation) {
    const hit = cands.find(c => c.ioc.has(itfNation.toUpperCase()));
    return hit ? hit.name : null;                 // ITF says another nation (switch, dual citizen) → leave it to the user
  }
  const sport = [...e.sport].map(q => countries.get(q)).filter(Boolean);
  if (sport.length === 1) return sport[0].name;
  return cands.length === 1 ? cands[0].name : null;
}

// ── Wikipedia infobox (only for hand/backhand/coach still missing) ─────────────
const strip = s => s.replace(/<ref[^>]*\/>|<ref[^>]*>[\s\S]*?<\/ref>/g, '').replace(/\{\{[^{}]*\}\}/g, '')
  .replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, '$1').replace(/<br\s*\/?>/gi, ', ').replace(/<[^>]+>/g, '')
  .replace(/'{2,}/g, '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
function infoField(text, names) {
  for (const n of names) {
    const m = text.match(new RegExp(`^\\s*\\|\\s*${n}\\s*=([^\\n]*)`, 'mi'));
    if (m && strip(m[1])) return strip(m[1]);
  }
  return null;
}
function parseInfobox(text) {
  const plays = infoField(text, ['Spielhand', 'plays']) ?? '';
  return {
    hand: /\b(rechts|right)/i.test(plays) ? 'rechts' : /\b(links|left)/i.test(plays) ? 'links' : null,
    backhand: /(einhändig|one-handed|single-handed)/i.test(plays) ? 'einhändig' : /(beidhändig|two-handed|double-handed)/i.test(plays) ? 'beidhändig' : null,
    coach: infoField(text, ['Trainer', 'coach']),
  };
}
async function fetchArticles(lang, titles) {
  const out = new Map();
  for (let i = 0; i < titles.length; i += 50) {
    const url = `https://${lang}.wikipedia.org/w/api.php?` + new URLSearchParams({ action: 'query', prop: 'revisions', rvprop: 'content',
      rvslots: 'main', format: 'json', formatversion: '2', redirects: '1', titles: titles.slice(i, i + 50).join('|') });
    const j = await getJson(url);
    const back = new Map([...(j.query.normalized ?? []), ...(j.query.redirects ?? [])].map(n => [n.to, n.from]));
    for (const p of j.query.pages ?? []) {
      const text = p.revisions?.[0]?.slots?.main?.content;
      if (text) out.set(back.get(p.title) ?? p.title, text);
    }
    await sleep(2000);                            // Wikipedia rate-limits bulk content reads (429 at 0.3 s)
  }
  console.log(`  ${lang}.wikipedia: ${out.size} von ${titles.length} Artikeln gelesen`);
  return out;
}

// ── Our players ────────────────────────────────────────────────────────────────
const players = await sql`SELECT p.player_key, p.name, p.gender, i.player_key IS NOT NULL AS has_info,
    i.country, i.born, i.hand, i.backhand, i.extra
  FROM ps_tennis_players p LEFT JOIN ps_tennis_player_info i USING (player_key)
  ${ONLY ? sql`WHERE p.player_key = ${nameKey(ONLY)}` : sql``}`;
const itfRows = await sql`SELECT name_key, tour, player_id::text AS id, max(nation) AS nation, max(birth_year) AS birth_year
  FROM ps_itf_entries GROUP BY name_key, tour, player_id`;
const itfByKey = new Map();                       // "key|m" → [{ id, nation, birth_year }]
for (const r of itfRows) {
  const k = `${r.name_key}|${r.tour === 'wta' ? 'w' : 'm'}`;
  (itfByKey.get(k) ?? itfByKey.set(k, []).get(k)).push(r);
}

console.log(`Wikidata laden …`);
const wd = await loadWikidata();
const byItf = new Map(), byName = new Map();
for (const e of wd) {
  for (const id of e.itf) byItf.set(id, e);
  for (const l of e.labels) { const k = nameKey(l); (byName.get(k) ?? byName.set(k, new Set()).get(k)).add(e); }
}
console.log(`${wd.length} Tennisspieler mit ITF-ID in Wikidata, ${players.length} Spieler bei uns`);

const stats = { itf: 0, name: 0, none: 0, ambiguous: 0, conflict: 0, nothingNew: 0, write: 0 };
const matched = [];
for (const p of players) {
  const g = p.gender ?? null;
  const itf = itfByKey.get(`${p.player_key}|${g}`) ?? [];
  const itfInfo = itf.length === 1 ? itf[0] : null;
  let e = null, how = null;
  if (itf.length === 1 && byItf.has(itf[0].id)) { e = byItf.get(itf[0].id); how = 'itf'; }
  else if (itf.length <= 1) {
    const cands = [...(byName.get(p.player_key) ?? [])].filter(x => !g || x.gender.size === 0 || x.gender.has(g));
    if (cands.length > 1) { stats.ambiguous++; continue; }
    if (cands.length === 1) { e = cands[0]; how = 'name'; }
  } else { stats.ambiguous++; continue; }       // several ITF ids under one name
  if (!e) { stats.none++; continue; }
  if (e.gender.size && g && !e.gender.has(g)) { stats.none++; continue; }
  const wBorn = e.born.size === 1 ? [...e.born][0] : null;
  if (how === 'name' && itfInfo?.birth_year && wBorn && itfInfo.birth_year !== wBorn) { stats.none++; continue; }
  stats[how]++;
  matched.push({ p, e, how, itfInfo, wBorn });
}

const countries = await loadCountries(new Set(matched.flatMap(m => [...m.e.sport, ...m.e.cit])));

// Infobox of every matched player (hand/backhand where Wikidata has none, coach always): de first, en as fallback.
const needBox = matched;
const deText = await fetchArticles('de', needBox.map(m => m.e.deTitle).filter(Boolean));
const enText = await fetchArticles('en', needBox.filter(m => !m.e.deTitle || !deText.has(m.e.deTitle)).map(m => m.e.enTitle).filter(Boolean));

const changes = [];
for (const { p, e, how, itfInfo, wBorn } of matched) {
  const box = { hand: null, backhand: null, coach: null };
  for (const t of [deText.get(e.deTitle), enText.get(e.enTitle)].filter(Boolean)) {
    const b = parseInfobox(t);
    box.hand ??= b.hand; box.backhand ??= b.backhand; box.coach ??= b.coach;
  }
  const found = {
    country: pickCountry(e, countries, itfInfo?.nation),
    born: wBorn && wBorn >= 1960 && wBorn <= 2020 ? wBorn : null,
    hand: e.hand.size === 1 ? [...e.hand][0] : box.hand,
    backhand: e.backhand.size === 1 ? [...e.backhand][0] : box.backhand,
  };
  if (itfInfo?.birth_year && found.born && itfInfo.birth_year !== found.born) {
    console.log(`  ⚠ ${p.name}: Jahrgang Wikidata ${found.born} ≠ ITF-Liste ${itfInfo.birth_year} → Jahrgang nicht übernommen`);
    found.born = null; stats.conflict++;
  }
  const set = {}, conflicts = [];
  for (const [k, v] of Object.entries(found)) {
    if (v == null) continue;
    if (p[k] == null || p[k] === '') set[k] = v;
    else if (String(p[k]).toLowerCase() !== String(v).toLowerCase()) conflicts.push(`${k}: Steckbrief „${p[k]}“, Wiki „${v}“`);
  }
  const extra = Array.isArray(p.extra) ? [...p.extra] : [];
  const has = k => extra.some(x => x.k?.toLowerCase() === k.toLowerCase());
  const add = [];
  const link = e.deTitle ? `https://de.wikipedia.org/wiki/${encodeURIComponent(e.deTitle.replace(/ /g, '_'))}`
    : e.enTitle ? `https://en.wikipedia.org/wiki/${encodeURIComponent(e.enTitle.replace(/ /g, '_'))}` : `https://www.wikidata.org/wiki/${e.q}`;
  if (!has('Wikipedia')) add.push({ k: 'Wikipedia', v: link });
  if (box.coach && !has('Trainer')) add.push({ k: 'Trainer', v: box.coach.slice(0, 300) });
  if (e.height && !has('Größe')) add.push({ k: 'Größe', v: `${e.height} cm` });
  if (conflicts.length) { stats.conflict++; console.log(`  ⚠ ${p.name}: ${conflicts.join(' · ')} (bleibt wie eingetragen)`); }
  if (!Object.keys(set).length && !add.length) { stats.nothingNew++; continue; }
  changes.push({ p, how, set, extra: [...extra, ...add], add });
}

for (const c of changes) if (VERBOSE || ONLY || changes.length <= 40)
  console.log(`${c.p.name} [${c.how}]: ${Object.entries(c.set).map(([k, v]) => `${k}=${v}`).join(', ') || '–'}`
    + `${c.add.length ? ` · extra: ${c.add.map(x => x.k).join(', ')}` : ''}`);

if (WRITE && changes.length) {
  await sql.begin(async tx => {
    for (const c of changes) {
      const s = c.set;
      await tx`INSERT INTO ps_tennis_player_info (player_key, name, country, born, hand, backhand, extra, updated_by)
        VALUES (${c.p.player_key}, ${c.p.name}, ${s.country ?? null}, ${s.born ?? null}, ${s.hand ?? null}, ${s.backhand ?? null},
                ${tx.json(c.extra)}, 'wikipedia')
        ON CONFLICT (player_key) DO UPDATE SET
          country  = COALESCE(NULLIF(ps_tennis_player_info.country, ''), EXCLUDED.country),
          born     = COALESCE(ps_tennis_player_info.born, EXCLUDED.born),
          hand     = COALESCE(NULLIF(ps_tennis_player_info.hand, ''), EXCLUDED.hand),
          backhand = COALESCE(NULLIF(ps_tennis_player_info.backhand, ''), EXCLUDED.backhand),
          extra    = EXCLUDED.extra, updated_at = now()`;
      stats.write++;
    }
  });
}

const f = k => changes.filter(c => c.set[k]).length;
console.log(`\nZugeordnet: ${stats.itf} über ITF-ID, ${stats.name} über den Namen · nicht gefunden ${stats.none} · mehrdeutig ${stats.ambiguous}`);
console.log(`Neu: ${changes.length} Steckbriefe (Land ${f('country')}, Jahrgang ${f('born')}, Hand ${f('hand')}, Rückhand ${f('backhand')})`
  + ` · nichts Neues ${stats.nothingNew} · Widersprüche ${stats.conflict}`);
console.log(WRITE ? `Gespeichert: ${stats.write}` : 'Probelauf — nichts gespeichert (mit --write speichern).');
await closeDb();
