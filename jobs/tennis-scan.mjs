// tennis-scan — finds upcoming tennis singles on Polymarket and decides BUY/SKIP per match → ps_signals.
// Strategy A (favourite): market favourite priced 0.60–0.85 (favourite-longshot bias seen in Nov 2026 data).
// Strategy B (ranking model): P(a) = rank_b^0.35 / (rank_a^0.35 + rank_b^0.35) from the uploaded ATP/WTA lists;
//   buy the side whose model probability beats its ask by ≥ 0.04.
// Hard rules: pre-game only (≥ 30 min before start), singles only (no doubles, no UTR), spread ≤ 0.04,
// ≥ 5 shares at the best ask, one decision per match. Only Claude-written code talks to Polymarket.
// DRY only for now: no orders are placed even if the job is switched to live (ordering comes later).
import { sleep } from '../lib/polymarket.mjs';
import { sql } from '../lib/db.mjs';
import { rankIndex } from '../lib/names.mjs';

export const CONFIG = {
  minLeadMin: 30,          // never decide later than this before the start
  horizonH: 36,            // look this far ahead
  aMin: 0.60, aMax: 0.85,  // strategy A price band for the favourite
  bMinEdge: 0.04,          // strategy B minimum edge
  bMin: 0.25, bMax: 0.85,  // strategy B price band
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
// ITF titles start with M15/M25 (men) or W15…W100 (women).
export const tourOf = (tier, title) => tier === 'itf' ? (/^W\d/.test(title) ? 'wta' : /^M\d/.test(title) ? 'atp' : null) : tier;

export async function run({ live = false, log = console.log } = {}) {
  if (live) log('WARN: job is set to LIVE, but tennis-scan has no ordering yet — running as DRY');
  const C = CONFIG;
  const now = Date.now();

  const all = await sql`SELECT tour, name_key, rank FROM ps_tennis_rankings`;
  const ranks = { atp: rankIndex(all.filter(r => r.tour === 'atp')), wta: rankIndex(all.filter(r => r.tour === 'wta')) };
  const haveRanks = all.length > 0;

  const events = await fetchEvents();
  const stats = { matches: 0, buyA: 0, buyB: 0, buyAB: 0, noRank: 0, books: 0 };
  for (const e of events) {
    const tier = tierOf(e.slug);
    if (!tier) continue;                                       // UTR and others
    const m = (e.markets ?? []).find(x => x.sportsMarketType === 'moneyline');
    if (!m || m.closed || !m.acceptingOrders || /\(doubles\)/i.test(e.title)) continue;
    const players = JSON.parse(m.outcomes || '[]'), tokens = JSON.parse(m.clobTokenIds || '[]');
    if (players.length !== 2 || tokens.length !== 2 || players.some(p => p.includes('/'))) continue;
    const start = Date.parse(String(m.gameStartTime || e.startTime || '').replace(' ', 'T').replace(/\+00$/, 'Z'));
    if (!start || start - now < C.minLeadMin * 60_000 || start - now > C.horizonH * 3_600_000) continue;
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
    for (const s of sides) s.rank = tour ? ranks[tour](s.name) : null;
    let model = null;
    if (sides[0].rank && sides[1].rank) {
      const [a, b] = [sides[0].rank ** C.exponent, sides[1].rank ** C.exponent];
      model = [b / (a + b), a / (a + b)];
    } else if (haveRanks) stats.noRank++;

    // Candidates
    const fs = sides[fav];
    const candA = fs.ask !== null && fs.ask >= C.aMin && fs.ask <= C.aMax ? fav : null;
    let candB = null;
    if (model) {
      const edges = sides.map((s, i) => (s.ask === null ? -1 : model[i] - s.ask));
      const best = edges[0] >= edges[1] ? 0 : 1;
      if (edges[best] >= C.bMinEdge && sides[best].ask >= C.bMin && sides[best].ask <= C.bMax) candB = best;
    }

    let pick = candA ?? candB ?? fav, decision = 'SKIP', strategy = null, reason;
    if (candA !== null && candB !== null && candA !== candB) reason = 'A und B widersprechen sich';
    else if (candA === null && candB === null) {
      reason = fs.ask === null ? 'kein Preis'
        : fs.ask < C.aMin ? `Favorit nur ${fs.ask.toFixed(2)} (< ${C.aMin})` : fs.ask > C.aMax ? `Favorit ${fs.ask.toFixed(2)} (> ${C.aMax})` : 'kein Signal';
      if (!model && haveRanks) reason += ' · Rangliste fehlt';
    } else {
      strategy = candA !== null && candB !== null ? 'A+B' : candA !== null ? 'A' : 'B';
      // Verify with the real order book before saying BUY.
      const bk = await book(sides[pick].token); stats.books++; await sleep(300);
      sides[pick].ask = bk.ask; sides[pick].bid = bk.bid; sides[pick].depth = bk.depth;
      const spread = bk.ask !== null && bk.bid !== null ? bk.ask - bk.bid : null;
      // Re-check both strategies with the real best ask.
      const aOk = strategy.includes('A') && bk.ask !== null && bk.ask >= C.aMin && bk.ask <= C.aMax;
      const bOk = strategy.includes('B') && bk.ask !== null && model && model[pick] - bk.ask >= C.bMinEdge && bk.ask >= C.bMin && bk.ask <= C.bMax;
      if (bk.ask === null) reason = 'keine Verkaufsangebote';
      else if (spread === null || spread > C.maxSpread + 1e-9) reason = `Spread ${spread === null ? '—' : spread.toFixed(3)} zu groß`;
      else if (bk.depth < C.minDepth) reason = `nur ${bk.depth} Shares zum Bestpreis`;
      else if (!aOk && !bOk) reason = `Preis ${bk.ask.toFixed(2)} passt nach Orderbuch nicht mehr`;
      else {
        decision = 'BUY';
        strategy = aOk && bOk ? 'A+B' : aOk ? 'A' : 'B';
        reason = strategy === 'B' ? 'Ranglisten-Modell' : strategy === 'A' ? 'Favorit im Preisband' : 'Favorit + Modell';
      }
      if (decision === 'SKIP') strategy = null;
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
    if (decision === 'BUY') stats[strategy === 'A+B' ? 'buyAB' : strategy === 'A' ? 'buyA' : 'buyB']++;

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
  const buys = stats.buyA + stats.buyB + stats.buyAB;
  return `Test: ${stats.matches} Spiele geprüft, ${buys} Kaufsignale (A ${stats.buyA}, B ${stats.buyB}, A+B ${stats.buyAB})` +
    (stats.noRank ? `, ${stats.noRank} ohne Rangliste` : '') + (haveRanks ? '' : ', Ranglisten fehlen (nur Strategie A)');
}
