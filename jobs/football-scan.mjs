// football-scan — upcoming football matches on Polymarket (3 Yes/No markets: home win, draw, away win) → BUY/SKIP → ps_signals.
// Strategy A (market favourite): team with the highest price, ask 0.50–0.80 (past real trades: 0.50–0.70 band hit 72 % at Ø 0.58).
// Strategy B (bookmaker edge): vig-free probability from Pinnacle (else Betfair exchange, else average; ps_football_fixtures,
//   filled by football-odds) minus Polymarket ask ≥ 0.02 (paper mode; was 0.04 until 2026-12-05), favourite only.
// Strategy L (user 2026-12-07, paper): A, but only in leagues where favourites beat the Pinnacle closing fair price since 2015
//   (leagues: lib/football-strategies.mjs). Tag added to A ("A+L", "A+B+L").
// Hard rules (poly-hub-v1): never the draw, never the underdog, pre-game only (≥ 30 min), spread ≤ 0.03, ≥ 5 shares at the ask,
// one decision per match. Paper mode only (dry_run = true): no ordering code here.
import { sleep } from '../lib/polymarket.mjs';
import { sql } from '../lib/db.mjs';
import { teamScore, MATCH_MIN } from '../lib/teams.mjs';
import { isLLeague } from '../lib/football-strategies.mjs';

export const CONFIG = {
  minLeadMin: 30, horizonH: 12,   // user rule: only matches within 12 h
  aMin: 0.50, aMax: 0.80,
  bMinEdge: 0.02,          // paper mode: lowered from 0.04 on 2026-12-05 (Polymarket tracks Pinnacle within ~1 cent)
  bMin: 0.40, bMax: 0.85,
  maxSpread: 0.03, minDepth: 5,
  maxOddsAgeH: 13,         // odds are fetched once per match within 12 h of kickoff
  kickoffTolMin: 180,      // fixture ↔ Polymarket kickoff tolerance
};
const GAMMA = 'https://gamma-api.polymarket.com';
const CLOB = 'https://clob.polymarket.com';
const num = v => (v === null || v === undefined || v === '' ? null : Number(v));
const r3 = v => (v === null || v === undefined ? null : Math.round(v * 1000) / 1000);

async function getJson(url) {
  for (let i = 0; i < 3; i++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (r.status === 429) { await sleep(5000 * (i + 1)); continue; }
    if (!r.ok) throw new Error(`${r.status} ${url.split('?')[0]}`);
    return r.json();
  }
  throw new Error(`rate limited: ${url.split('?')[0]}`);
}

async function book(token) {
  const b = await getJson(`${CLOB}/book?token_id=${token}`);
  const asks = (b.asks ?? []).map(x => ({ p: Number(x.price), s: Number(x.size) }));
  const bids = (b.bids ?? []).map(x => ({ p: Number(x.price), s: Number(x.size) }));
  const ask = asks.length ? asks.reduce((a, x) => (x.p < a.p ? x : a)) : null;
  const bid = bids.length ? bids.reduce((a, x) => (x.p > a.p ? x : a)) : null;
  return { ask: ask?.p ?? null, depth: ask?.s ?? 0, bid: bid?.p ?? null };
}

// Team name matching: lib/teams.mjs (port of poly-hub-v1 _teams_match, Dice ≥ 0.72) + aliases in ps_team_aliases.

// Polymarket event slug prefix → readable league name (unknown prefixes stay as upper-case code).
const LEAGUE_NAMES = {
  epl: 'Premier League', elc: 'Championship', el1: 'League One', el2: 'League Two', enl: 'National League', fac: 'FA Cup', efl: 'EFL Cup',
  lal: 'LaLiga', es2: 'LaLiga 2', es3: 'Primera Federación', cdr: 'Copa del Rey', bun: 'Bundesliga', bl2: '2. Bundesliga', bl3: '3. Liga', dfb: 'DFB-Pokal',
  sea: 'Serie A', itb: 'Serie B', fl1: 'Ligue 1', fr2: 'Ligue 2', cdf: 'Coupe de France', ere: 'Eredivisie', ned: 'Eredivisie', ned2: 'Eerste Divisie',
  por: 'Primeira Liga', bel: 'Pro League', bel2: 'Challenger Pro', aus: 'Bundesliga AT', sui: 'Super League CH', sco: 'Premiership', tur: 'Süper Lig',
  gre: 'Super League GR', pol: 'Ekstraklasa', cze: 'Czech Liga', czechia: 'Czech Liga', den: 'Superliga DK', nor: 'Eliteserien', swe: 'Allsvenskan',
  ukr1: 'Premier Liga UA', rus: 'Premier Liga RU', spl: 'Saudi Pro League', jap: 'J1 League', ja2: 'J2 League', kor: 'K League 1', chn: 'Super League CN', chi: 'Super League CN', chi1: 'Primera División CL',
  ind: 'Indian Super League', isp: 'Indian Super League', aus1: 'A-League', mls: 'MLS', lmx: 'Liga MX', bra: 'Brasileirão', bra2: 'Série B', arg: 'Liga Argentina',
  ucl: 'Champions League', uel: 'Europa League', uecl: 'Conference League', aut: 'Bundesliga AT', itsb: 'Serie B', pt2: 'Liga Portugal 2',
  wsl: 'WSL (Frauen)', nwsl: 'NWSL (Frauen)', uwcl: 'Champions League Frauen', wwcquefa: 'WM-Quali UEFA (Frauen)',
  wsl2: 'WSL 2 (Frauen)', uwec: 'Europa Cup (Frauen)', weuq: 'EM-Quali (Frauen)', weuc: 'EM (Frauen)', fifaw: 'WM (Frauen)',
  u20wwc: 'U20-WM (Frauen)', aseanw: 'ASEAN (Frauen)',
};
// Women's football codes on Polymarket (gamma /sports, soccer tag 100350; checked 2026-12-04).
export const WOMEN_LEAGUES = ['wwcquefa', 'weuq', 'weuc', 'uwec', 'uwcl', 'wsl', 'wsl2', 'nwsl', 'fifaw', 'u20wwc', 'aseanw'];
export const leagueName = slug => { const p = String(slug).split('-')[0]; return LEAGUE_NAMES[p] ?? p.toUpperCase(); };

async function fetchEvents(C) {
  const out = [], from = new Date().toISOString(), to = new Date(Date.now() + (C.horizonH + 3) * 3600_000).toISOString();
  for (let off = 0; off < 3000; off += 100) {
    const page = await getJson(`${GAMMA}/events?closed=false&tag_slug=soccer&end_date_min=${from}&end_date_max=${to}&limit=100&offset=${off}`);
    if (!Array.isArray(page) || !page.length) break;
    out.push(...page);
    await sleep(400);
  }
  return out;
}

export async function run({ live = false, log = console.log } = {}) {
  if (live) log('WARN: job is set to LIVE, but football-scan has no ordering yet — running as DRY');
  const C = CONFIG, now = Date.now();

  const fixtures = await sql`
    SELECT * FROM ps_football_fixtures
    WHERE kickoff > now() - interval '1 hour' AND kickoff < now() + make_interval(hours => ${C.horizonH + 4})`;
  const aliases = new Map((await sql`SELECT alias, canonical FROM ps_team_aliases`).map(a => [a.alias, a.canonical]));
  const sim = (a, b) => teamScore(a, b, aliases);

  const events = await fetchEvents(C);
  const stats = { matches: 0, buyA: 0, buyB: 0, buyAB: 0, buyL: 0, matched: 0, withOdds: 0 };
  for (const e of events) {
    const ml = (e.markets ?? []).filter(m => m.sportsMarketType === 'moneyline');
    if (ml.length !== 3 || ml.some(m => m.closed || !m.acceptingOrders)) continue;
    const draw = ml.find(m => /end in a draw/i.test(m.question));
    const teams = ml.filter(m => m !== draw);
    if (!draw || teams.length !== 2) continue;
    const start = Date.parse(String(teams[0].gameStartTime || e.startTime || '').replace(' ', 'T').replace(/\+00$/, 'Z'));
    if (!start || start - now < C.minLeadMin * 60_000 || start - now > C.horizonH * 3_600_000) continue;

    // Home team = first name in "Home vs. Away".
    const [homeTitle] = String(e.title).split(/\s+vs\.?\s+/i);
    teams.sort((a, b) => sim(b.groupItemTitle, homeTitle) - sim(a.groupItemTitle, homeTitle));
    const sides = teams.map(m => ({
      name: m.groupItemTitle || m.question.replace(/^Will (.+) win.*$/, '$1'),
      token: JSON.parse(m.clobTokenIds || '[]')[0],          // "Yes" token
      ask: num(m.bestAsk), bid: num(m.bestBid),
    }));
    if (sides.some(s => !s.token)) continue;
    stats.matches++;
    const mid = s => (s.ask !== null && s.bid !== null ? (s.ask + s.bid) / 2 : s.ask ?? 0);
    const fav = mid(sides[0]) >= mid(sides[1]) ? 0 : 1;
    const fs = sides[fav];

    // Bookmaker fixture
    let fx = null, best = 0;
    for (const f of fixtures) {
      if (Math.abs(new Date(f.kickoff).getTime() - start) > C.kickoffTolMin * 60_000) continue;
      // Both teams must match (old scout rule: score ≥ 0.72 each); home/away may be swapped between sources.
      const s0 = sim(sides[0].name, f.home), s1 = sim(sides[1].name, f.away);
      const x0 = sim(sides[0].name, f.away), x1 = sim(sides[1].name, f.home);
      const [sc, swap] = s0 + s1 >= x0 + x1 ? [Math.min(s0, s1), false] : [Math.min(x0, x1), true];
      if (sc >= MATCH_MIN && sc > best) { best = sc; fx = { ...f, swap }; }
    }
    let fair = null, fairSrc = null;
    if (fx) {
      stats.matched++;
      const fresh = fx.odds_at && now - new Date(fx.odds_at).getTime() < C.maxOddsAgeH * 3600_000;
      if (fresh && fx.fair_home !== null) {
        const [h, a] = [Number(fx.fair_home), Number(fx.fair_away)];
        fair = fx.swap ? [a, h] : [h, a];
        fair.draw = Number(fx.fair_draw);
        fairSrc = fx.fair_source;
        stats.withOdds++;
      }
    }

    // Candidates
    const candA = fs.ask !== null && fs.ask >= C.aMin && fs.ask <= C.aMax ? fav : null;
    let candB = null, bReason = null;
    if (fair) {
      const bf = fair[0] >= fair[1] ? 0 : 1;                  // bookmaker favourite
      const edge = sides[bf].ask === null ? null : fair[bf] - sides[bf].ask;
      if (fair[bf] <= fair.draw) bReason = 'Remis am wahrscheinlichsten';
      else if (edge !== null && edge >= C.bMinEdge && sides[bf].ask >= C.bMin && sides[bf].ask <= C.bMax) candB = bf;
      else bReason = edge === null ? 'kein Preis' : `Vorteil ${edge.toFixed(3)} (< ${C.bMinEdge})`;
    }

    let pick = candA ?? candB ?? fav, decision = 'SKIP', strategy = null, reason;
    if (candA !== null && candB !== null && candA !== candB) reason = 'A und B widersprechen sich';
    else if (candA === null && candB === null) {
      reason = fs.ask === null ? 'kein Preis'
        : fs.ask < C.aMin ? `Favorit nur ${fs.ask.toFixed(2)} (< ${C.aMin})` : fs.ask > C.aMax ? `Favorit ${fs.ask.toFixed(2)} (> ${C.aMax})` : 'kein Signal';
      reason += fair ? ` · B: ${bReason}` : fx ? ' · keine aktuelle Quote' : ' · kein Quoten-Spiel gefunden';
    } else {
      strategy = candA !== null && candB !== null ? 'A+B' : candA !== null ? 'A' : 'B';
      const bk = await book(sides[pick].token); await sleep(300);
      Object.assign(sides[pick], { ask: bk.ask, bid: bk.bid, depth: bk.depth });
      const spread = bk.ask !== null && bk.bid !== null ? bk.ask - bk.bid : null;
      const aOk = strategy.includes('A') && bk.ask !== null && bk.ask >= C.aMin && bk.ask <= C.aMax;
      const bOk = strategy.includes('B') && bk.ask !== null && fair && fair[pick] - bk.ask >= C.bMinEdge && bk.ask >= C.bMin && bk.ask <= C.bMax;
      if (bk.ask === null) reason = 'keine Verkaufsangebote';
      else if (spread === null || spread > C.maxSpread + 1e-9) reason = `Spread ${spread === null ? '—' : spread.toFixed(3)} zu groß`;
      else if (bk.depth < C.minDepth) reason = `nur ${bk.depth} Shares zum Bestpreis`;
      else if (!aOk && !bOk) reason = `Preis ${bk.ask.toFixed(2)} passt nach Orderbuch nicht mehr`;
      else {
        decision = 'BUY';
        strategy = aOk && bOk ? 'A+B' : aOk ? 'A' : 'B';
        reason = strategy === 'A' ? 'Favorit im Preisband' : `Buchmacher (${fairSrc})${strategy === 'A+B' ? ' + Favorit' : ''}`;
        if (aOk && isLLeague(e.slug)) { strategy += '+L'; reason += ' · L-Liga'; }
      }
      if (decision === 'SKIP') strategy = null;
    }

    const p = sides[pick];
    const row = {
      // condition = the picked team's "Will X win?" market (outcomes Yes/No; signals-resolve counts Yes as win).
      sport: 'football', condition_id: teams[pick].conditionId, event_slug: e.slug, market_slug: teams[pick].slug,
      tier: leagueName(e.slug), match: e.title,
      start_time: new Date(start), player_a: sides[0].name, player_b: sides[1].name, token_a: sides[0].token, token_b: sides[1].token,
      ask_a: sides[0].ask, ask_b: sides[1].ask, bid_a: sides[0].bid, bid_b: sides[1].bid,
      favourite: fs.name, pick: p.name, pick_token: p.token, model_prob: fair ? r3(fair[pick]) : null, pm_price: p.ask,
      spread: p.ask !== null && p.bid !== null ? r3(p.ask - p.bid) : null, depth: p.depth ?? null,
      edge: fair && p.ask !== null ? r3(fair[pick] - p.ask) : null, strategy, decision, reason, mode: 'DRY', dry_run: true,
    };
    if (decision === 'BUY') {
      const base = strategy.replace('+L', '');
      stats[base === 'A+B' ? 'buyAB' : base === 'A' ? 'buyA' : 'buyB']++;
      if (strategy.endsWith('+L')) stats.buyL++;
    }

    // One row per match (keyed by event slug via the condition of the picked team market); BUY entry stays fixed.
    const [old] = await sql`SELECT id, condition_id, decision FROM ps_signals WHERE sport = 'football' AND event_slug = ${e.slug}`;
    if (old?.decision === 'BUY') {
      await sql`UPDATE ps_signals SET last_seen = now(), start_time = ${row.start_time}, ask_a = ${row.ask_a}, ask_b = ${row.ask_b},
        bid_a = ${row.bid_a}, bid_b = ${row.bid_b}, favourite = ${row.favourite} WHERE id = ${old.id}`;
    } else if (old) {
      await sql`UPDATE ps_signals SET ${sql({ ...row, last_seen: new Date(), decided_at: decision === 'BUY' ? new Date() : null })} WHERE id = ${old.id}`;
    } else {
      await sql`INSERT INTO ps_signals ${sql({ ...row, decided_at: decision === 'BUY' ? new Date() : null })}`;
    }
  }
  const buys = stats.buyA + stats.buyB + stats.buyAB;
  return `Test: ${stats.matches} Spiele geprüft, ${buys} Kaufsignale (A ${stats.buyA}, B ${stats.buyB}, A+B ${stats.buyAB}; davon L ${stats.buyL}), ` +
    `${stats.matched} mit Quoten-Spiel, ${stats.withOdds} mit aktueller Quote`;
}
