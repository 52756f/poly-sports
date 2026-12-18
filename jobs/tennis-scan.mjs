// tennis-scan — finds upcoming tennis singles on Polymarket and decides BUY/SKIP per match → ps_signals.
// Strategy A (favourite): market favourite priced 0.60–0.85 (favourite-longshot bias seen in Nov 2026 data).
// More paper strategies (C ITF ratio band, D favourite outside dead zones, E favourite + rank gap): lib/tennis-strategies.mjs.
// Strategy G (2026-12-06): ITF M15/M25/W15 favourite 0.50–0.60 / 0.70–0.80. B (ranking model on the underdog) retired.
// Strategy I (2026-12-18): women's ITF favourite 0.75–0.85, age ≤ 25 (any surface) — paper only, no live track record yet.
// No underdog buys at all (user 2026-12-06: "Außenseiter ist Lotterie"); model strategy F only on the favourite.
// Decisions only within 8 h before the start (DECIDE_WITHIN_H); earlier the match is listed as waiting.
// Hard rules: pre-game only (≥ 30 min before start), singles only (no doubles, no UTR), spread ≤ 0.04,
// ≥ 5 shares at the best ask, one decision per match. Only Claude-written code talks to Polymarket.
// DRY only for now: no orders are placed even if the job is switched to live (ordering comes later).
import { sleep } from '../lib/polymarket.mjs';
import { sql } from '../lib/db.mjs';
import { rankIndex, nameKey } from '../lib/names.mjs';
import { TENNIS_STRATEGIES, modelPriceOk, isMainTour, tourOf, itfLevel, MANUAL_RANK_DAYS, DECIDE_WITHIN_H, placeOf, localWeekday, blacklistReason } from '../lib/tennis-strategies.mjs';
import { tournamentOf } from '../lib/tennis-players.mjs';
import { timezoneMap, fillTimezones } from '../lib/tournament-tz.mjs';
import { entryIndex, pickScale } from '../lib/itf.mjs';

export const CONFIG = {
  minLeadMin: 30,          // never decide later than this before the start
  horizonH: 36,            // look this far ahead
  // Favourite strategies A, C, D, E and their price bands: lib/tennis-strategies.mjs
  bMinEdge: 0.04,          // model strategies (F): minimum edge
  bMin: 0.25, bMax: 0.85,  // model strategies (F): price band
  maxSpread: 0.04,
  minDepth: 5,             // shares at the best ask (Polymarket minimum order)
  exponent: 0.35,
};
const GAMMA = 'https://gamma-api.polymarket.com';
const CLOB = 'https://clob.polymarket.com';
const num = v => (v === null || v === undefined || v === '' ? null : Number(v));
const r3 = v => (v === null ? null : Math.round(v * 1000) / 1000);

async function getJson(url) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (r.status === 429) { await sleep(5000 * (i + 1)); continue; }
    if (!r.ok) throw new Error(`${r.status} ${url.split('?')[0]}`);
    return r.json();
  }
  throw new Error(`rate limited: ${url.split('?')[0]}`);
}

async function fetchEvents() {
  const out = [];
  for (let off = 0; off < 2000; off += 100) {
    const page = await getJson(`${GAMMA}/events?closed=false&active=true&tag_slug=tennis&limit=100&offset=${off}`);
    if (!Array.isArray(page) || !page.length) break;
    out.push(...page);
    await sleep(400);
  }
  return out;
}

// Best ask (lowest) with its size, best bid (highest) for one token.
async function book(token) {
  const b = await getJson(`${CLOB}/book?token_id=${token}`);
  const asks = (b.asks ?? []).map(x => ({ p: Number(x.price), s: Number(x.size) }));
  const bids = (b.bids ?? []).map(x => ({ p: Number(x.price), s: Number(x.size) }));
  const ask = asks.length ? asks.reduce((a, x) => (x.p < a.p ? x : a)) : null;
  const bid = bids.length ? bids.reduce((a, x) => (x.p > a.p ? x : a)) : null;
  return { ask: ask?.p ?? null, depth: ask?.s ?? 0, bid: bid?.p ?? null };
}

const tierOf = slug => /^atp-/.test(slug) ? 'atp' : /^wta-/.test(slug) ? 'wta' : /^itf-/.test(slug) ? 'itf' : null;
export { tourOf };   // moved to lib/tennis-strategies.mjs (shared with the dashboard)

export async function run({ live = false, log = console.log } = {}) {
  if (live) log('WARN: job is set to LIVE, but tennis-scan has no ordering yet — running as DRY');
  const C = CONFIG;
  const now = Date.now();

  const all = await sql`SELECT tour, name_key, rank FROM ps_tennis_rankings`;
  const ranks = { atp: rankIndex(all.filter(r => r.tour === 'atp')), wta: rankIndex(all.filter(r => r.tour === 'wta')) };
  const haveRanks = all.length > 0;
  // Manual ranks for players missing in the PDF lists (dashboard page "Ranglisten"), newest entry within 60 days.
  const manual = await sql`SELECT DISTINCT ON (tour, name_key) tour, name_key, rank, scale FROM ps_tennis_manual_ranks
    WHERE entered_at > now() - make_interval(days => ${MANUAL_RANK_DAYS}) ORDER BY tour, name_key, entered_at DESC`;
  const manualOf = new Map(manual.map(m => [`${m.tour}:${m.name_key}`, m]));
  // ITF acceptance lists (job itf-entries): ITF / ATP-WTA rank and WTN per player, newest list within 60 days.
  const itf = await entryIndex(sql);
  // Surface per tournament (strategy H: indoor hard court), same table/key as lib/tennis-players.mjs buildPlayerMatches.
  const surfaces = new Map((await sql`SELECT tournament, surface FROM ps_tennis_surfaces`).map(r => [r.tournament, r.surface]));
  // Hand-kept player blacklist (user 2026-12-18), see lib/tennis-strategies.mjs blacklistReason.
  const blacklist = new Map((await sql`SELECT player_key, blacklist_reason FROM ps_tennis_player_info WHERE blacklisted`)
    .map(r => [r.player_key, r.blacklist_reason]));
  // Birth year (strategy I: women's ITF favourite age ≤ 25), same nameKey match as the blacklist above.
  const borns = new Map((await sql`SELECT player_key, born FROM ps_tennis_player_info WHERE born IS NOT NULL`)
    .map(r => [r.player_key, r.born]));

  const events = await fetchEvents();
  const active = TENNIS_STRATEGIES.filter(x => !x.retired);
  // Local weekday for strategy S: timezone of the tournament place; new places are looked up now (geocoding, few calls).
  const startOf = e => { const m = (e.markets ?? []).find(x => x.sportsMarketType === 'moneyline');
    return Date.parse(String(m?.gameStartTime || e.startTime || '').replace(' ', 'T').replace(/\+00$/, 'Z')); };
  let tzOf = await timezoneMap();
  const missing = new Map();
  for (const e of events) {
    const tier = tierOf(e.slug); if (tier !== 'itf') continue;
    const place = placeOf(tournamentOf(e.title)), st = startOf(e);
    if (place && !tzOf.has(place) && st) (missing.get(place) ?? missing.set(place, []).get(place)).push(new Date(st));
  }
  if (missing.size) {
    try {
      const r = await fillTimezones({ only: missing });
      log(`Zeitzonen: ${missing.size} neue Orte, ${r.saved} gespeichert${r.unsure.length ? `, unsicher: ${r.unsure.join('; ')}` : ''}`);
      tzOf = await timezoneMap();
    } catch (err) { log(`Zeitzonen-Suche fehlgeschlagen (S kauft dort nicht): ${err.message}`); }
  }
  const stats = { matches: 0, buys: 0, by: Object.fromEntries(active.map(x => [x.key, 0])), noRank: 0, books: 0, waiting: 0, tour: 0, itfList: 0, blacklisted: 0 };
  for (const e of events) {
    const tier = tierOf(e.slug);
    if (!tier) continue;                                       // UTR and others
    const m = (e.markets ?? []).find(x => x.sportsMarketType === 'moneyline');
    if (!m || m.closed || !m.acceptingOrders || /\(doubles\)/i.test(e.title)) continue;
    const players = JSON.parse(m.outcomes || '[]'), tokens = JSON.parse(m.clobTokenIds || '[]');
    if (players.length !== 2 || tokens.length !== 2 || players.some(p => p.includes('/'))) continue;
    const start = Date.parse(String(m.gameStartTime || e.startTime || '').replace(' ', 'T').replace(/\+00$/, 'Z'));
    if (!start || start - now < C.minLeadMin * 60_000 || start - now > C.horizonH * 3_600_000) continue;
    if (isMainTour(tier, e.title)) { stats.tour++; continue; }   // ATP/WTA main tour is out (user 2026-12-05)
    stats.matches++;

    // Prices from Gamma (outcome A); side B mirrors it.
    const bidA = num(m.bestBid), askA = num(m.bestAsk);
    const sides = [
      { name: players[0], token: tokens[0], ask: askA, bid: bidA },
      { name: players[1], token: tokens[1], ask: bidA === null ? null : r3(1 - bidA), bid: askA === null ? null : r3(1 - askA) },
    ];
    const mid = s => (s.ask !== null && s.bid !== null ? (s.ask + s.bid) / 2 : s.ask ?? 0);
    const fav = mid(sides[0]) >= mid(sides[1]) ? 0 : 1;

    // Ranking model
    const tour = tourOf(tier, e.title);
    // Rank candidates per scale. ATP/WTA: PDF list → manual → ITF acceptance list; ITF: manual → ITF acceptance list
    // (job itf-entries, 2026-12-08). pickScale puts both players on one scale (ATP/WTA first, else ITF).
    for (const s of sides) {
      const pdf = tour ? ranks[tour](s.name) : null, man = tour ? manualOf.get(`${tour}:${nameKey(s.name)}`) : null;
      const usable = man?.rank && man.scale !== 'junior';   // manual 0 = no ranking; junior ranks are not comparable
      const ent = tour ? itf[tour](s.name) : null;
      s.cand = { atp_wta: pdf ?? (usable && man.scale === 'atp_wta' ? man.rank : null) ?? ent?.wta_atp_rank ?? null,
        itf: (usable && man.scale === 'itf' ? man.rank : null) ?? ent?.itf_rank ?? null };
      s.fromList = !pdf && !usable && !!(ent?.wta_atp_rank || ent?.itf_rank);
    }
    pickScale(sides.map(s => s.cand)).forEach((p, i) => { sides[i].rank = p.rank; sides[i].scale = p.scale; });
    if (sides.some(s => s.fromList && s.rank)) stats.itfList++;
    // An ITF rank and an ATP/WTA rank are different scales: the model only compares two ranks of the same scale.
    if (sides[0].rank && sides[1].rank && sides[0].scale !== sides[1].scale) for (const s of sides) s.rank = null;
    let model = null;
    if (sides[0].rank && sides[1].rank) {
      const [a, b] = [sides[0].rank ** C.exponent, sides[1].rank ** C.exponent];
      model = [b / (a + b), a / (a + b)];
    } else if (haveRanks) stats.noRank++;

    // Candidates, favourite side only. Favourite strategies (A, C, D, E, G, Z) check the favourite's ask; the model
    // strategy F needs the ranking-model probability of the favourite to beat its ask by ≥ bMinEdge.
    const fs = sides[fav], dog = sides[1 - fav];
    const level = itfLevel(tier, e.title);
    const localDow = localWeekday(tzOf.get(placeOf(tournamentOf(e.title))), start);
    const surface = surfaces.get(tournamentOf(e.title)) ?? null;
    const favBorn = borns.get(nameKey(fs.name));
    const age = favBorn ? new Date(start).getUTCFullYear() - favBorn : null;
    const ctx = ask => ({ tier, level, ask, favRank: fs.rank, dogRank: dog.rank, localDow, surface, age });
    const favOk = ask => ask === null ? [] : active.filter(x => x.ok && x.ok(ctx(ask))).map(x => x.key);
    const probs = exp => { if (!sides[0].rank || !sides[1].rank) return null;
      const [a, b] = [sides[0].rank ** exp, sides[1].rank ** exp]; return [b / (a + b), a / (a + b)]; };
    const modelStrats = active.filter(x => x.model && (!x.model.tiers || x.model.tiers.includes(tier)));
    const mOkAt = (st, ask) => { const P = probs(st.model.exponent);
      return !!P && ask !== null && P[fav] - ask >= C.bMinEdge && ask >= C.bMin && ask <= C.bMax && modelPriceOk(st, tier, ask); };
    const pick = fav;
    const blReason = blacklistReason(blacklist, fs.name);
    const waiting = start - now > DECIDE_WITHIN_H * 3_600_000;
    const keys = waiting || blReason ? [] : [...favOk(fs.ask), ...modelStrats.filter(st => mOkAt(st, fs.ask)).map(st => st.key)];
    let decision = 'SKIP', strategy = null, reason;
    if (blReason) {
      stats.blacklisted++;
      reason = `Spieler gesperrt: ${blReason}`;
    } else if (waiting) {
      stats.waiting++;
      reason = `wartet: Entscheidung erst ab ${DECIDE_WITHIN_H} h vor Start`;
    } else if (!keys.length) {
      reason = fs.ask === null ? 'kein Preis' : `Favorit ${fs.ask.toFixed(2)}: keine Strategie passt`;
      if (!model && haveRanks) reason += ' · Rangliste fehlt';
    } else {
      // Verify with the real order book before saying BUY.
      const bk = await book(sides[pick].token); stats.books++; await sleep(300);
      sides[pick].ask = bk.ask; sides[pick].bid = bk.bid; sides[pick].depth = bk.depth;
      const spread = bk.ask !== null && bk.bid !== null ? bk.ask - bk.bid : null;
      // Re-check every strategy with the real best ask.
      const okModel = modelStrats.filter(st => mOkAt(st, bk.ask)).map(st => st.key);
      const okKeys = active.map(x => x.key).filter(k => favOk(bk.ask).includes(k) || okModel.includes(k));
      if (bk.ask === null) reason = 'keine Verkaufsangebote';
      else if (spread === null || spread > C.maxSpread + 1e-9) reason = `Spread ${spread === null ? '—' : spread.toFixed(3)} zu groß`;
      else if (bk.depth < C.minDepth) reason = `nur ${bk.depth} Shares zum Bestpreis`;
      else if (!okKeys.length) reason = `Preis ${bk.ask.toFixed(2)} passt nach Orderbuch nicht mehr`;
      else {
        decision = 'BUY';
        strategy = okKeys.join('+');
        reason = okKeys.map(k => TENNIS_STRATEGIES.find(x => x.key === k).label).join(' · ');
      }
    }

    const p = sides[pick];
    const row = {
      sport: 'tennis', condition_id: m.conditionId, event_slug: e.slug, market_slug: m.slug, tier, match: e.title,
      start_time: new Date(start), player_a: sides[0].name, player_b: sides[1].name, token_a: sides[0].token, token_b: sides[1].token,
      rank_a: sides[0].rank, rank_b: sides[1].rank, ask_a: sides[0].ask, ask_b: sides[1].ask, bid_a: sides[0].bid, bid_b: sides[1].bid,
      favourite: fs.name, pick: p.name, pick_token: p.token, model_prob: model ? r3(model[pick]) : null, pm_price: p.ask,
      spread: p.ask !== null && p.bid !== null ? r3(p.ask - p.bid) : null, depth: p.depth ?? null,
      edge: model && p.ask !== null ? r3(model[pick] - p.ask) : null, strategy, decision, reason, mode: 'DRY', dry_run: true,
    };
    if (decision === 'BUY') {
      stats.buys++; for (const k of strategy.split('+')) stats.by[k]++;
      // Trading candidates (user 2026-12-18): strategy I is earmarked for an eventual live trial — mark every
      // BUY here too so the dashboard's "Strategie I" page can show it separately, without touching ps_signals.
      if (strategy.split('+').includes('I')) {
        await sql`INSERT INTO ps_trading_candidates (sport, condition_id, strategy, match, pick, price, start_time)
          VALUES ('tennis', ${m.conditionId}, 'I', ${e.title}, ${p.name}, ${p.ask}, ${new Date(start)})
          ON CONFLICT (sport, condition_id, strategy) DO NOTHING`;
      }
    }

    // Once BUY, the entry stays as decided (honest evaluation); later scans only refresh market prices.
    // Model/edge are info only: for a frozen BUY decided before the ranks were known, fill them in later
    // for the frozen pick and frozen price (never changes the decision).
    const pickModel = sql`(CASE WHEN EXCLUDED.rank_a IS NULL OR EXCLUDED.rank_b IS NULL THEN NULL
      WHEN ps_signals.pick = EXCLUDED.player_a THEN round((power(EXCLUDED.rank_b, ${C.exponent}) / (power(EXCLUDED.rank_a, ${C.exponent}) + power(EXCLUDED.rank_b, ${C.exponent})))::numeric, 3)
      ELSE round((power(EXCLUDED.rank_a, ${C.exponent}) / (power(EXCLUDED.rank_a, ${C.exponent}) + power(EXCLUDED.rank_b, ${C.exponent})))::numeric, 3) END)`;
    const keep = col => sql`${sql(col)} = CASE WHEN ps_signals.decision = 'BUY' THEN ps_signals.${sql(col)} ELSE EXCLUDED.${sql(col)} END`;
    await sql`
      INSERT INTO ps_signals ${sql({ ...row, decided_at: decision === 'BUY' ? new Date() : null })}
      ON CONFLICT (sport, condition_id) DO UPDATE SET
        last_seen = now(), match = EXCLUDED.match, start_time = EXCLUDED.start_time,
        rank_a = EXCLUDED.rank_a, rank_b = EXCLUDED.rank_b, ask_a = EXCLUDED.ask_a, ask_b = EXCLUDED.ask_b,
        bid_a = EXCLUDED.bid_a, bid_b = EXCLUDED.bid_b, favourite = EXCLUDED.favourite,
        ${keep('pick')}, ${keep('pick_token')}, ${keep('pm_price')}, ${keep('spread')},
        ${keep('depth')}, ${keep('strategy')}, ${keep('reason')}, ${keep('decided_at')}, ${keep('decision')},
        model_prob = CASE WHEN ps_signals.decision = 'BUY' THEN COALESCE(ps_signals.model_prob, ${pickModel}) ELSE EXCLUDED.model_prob END,
        edge = CASE WHEN ps_signals.decision = 'BUY' THEN COALESCE(ps_signals.edge, round(${pickModel} - ps_signals.pm_price, 3)) ELSE EXCLUDED.edge END`;
  }
  return `Test: ${stats.matches} Spiele geprüft, ${stats.buys} Kaufsignale (${Object.entries(stats.by).map(([k, n]) => `${k} ${n}`).join(', ')})` +
    (stats.tour ? `, ${stats.tour} ATP/WTA-Tour übersprungen` : '') +
    (stats.waiting ? `, ${stats.waiting} warten (> ${DECIDE_WITHIN_H} h bis Start)` : '') +
    (stats.blacklisted ? `, ${stats.blacklisted} Spieler gesperrt` : '') +
    (stats.noRank ? `, ${stats.noRank} ohne Rangliste` : '') + (stats.itfList ? `, ${stats.itfList} mit Rang aus ITF-Liste` : '') + (haveRanks ? '' : ', Ranglisten fehlen (nur Strategie A)');
}
