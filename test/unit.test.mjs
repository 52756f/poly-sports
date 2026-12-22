// Unit tests for the pure helpers that decide what gets bought or matched. No DB, no network.
// Run: node --test test/        (also part of /check)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TENNIS_STRATEGIES, isMainTour, tourOf, itfLevel, modelPriceOk, strategyKeys, ITF_DOG_DEATH_ZONES, DECIDE_WITHIN_H, placeOf, localWeekday, blacklistReason } from '../lib/tennis-strategies.mjs';
import { nameKey, rankIndex } from '../lib/names.mjs';
import { normTeam, teamsMatch } from '../lib/teams.mjs';
import { isLLeague } from '../lib/football-strategies.mjs';
import { parseRankingsText } from '../lib/rankings.mjs';
import { categoryFromText, retryDelayMs, rateLimitOutcome, DATA_API_MAX_SKIP_MS } from '../lib/polymarket.mjs';
import { buildMessage } from '../lib/mail.mjs';
import { bandOf, roundClass, kellyFraction, buildSegments, segmentFor, simulateKelly, KELLY } from '../lib/kelly.mjs';
import { parseAcceptanceList, pickScale, singlesDraws, roundLabel, scoreText, parseDrawsheet, parseOrderOfPlay, drawMatcher, tourNorm, drawsFetchOrder, qualiDone } from '../lib/itf.mjs';
import { signalStats } from '../lib/signal-stats.mjs';

const S = Object.fromEntries(TENNIS_STRATEGIES.map(s => [s.key, s]));
const ok = (key, c) => S[key].ok({ favRank: null, dogRank: null, level: null, localDow: null, surface: null, age: null, ...c });

test('tennis: main tour is detected, Challenger / WTA 125 / ITF are not', () => {
  for (const t of ['US Open: Sinner vs Alcaraz', 'Rolex Paris Masters: A vs B', 'Swiss Indoors Basel: A vs B',
    'Brisbane International: A vs B', 'ATP World Tour Finals: A vs B', 'Wimbledon: A vs B'])
    assert.equal(isMainTour('atp', t), true, t);
  for (const t of ['Champaign: A vs B', 'Hersonissos 4: A vs B', 'Courmayeur: A vs B'])
    assert.equal(isMainTour('wta', t), false, t);
  // ITF is never main tour, whatever the title says
  assert.equal(isMainTour('itf', 'M25 Open de X: A vs B'), false);
  // the event name is only the part before the colon (player names cannot trigger it)
  assert.equal(isMainTour('atp', 'Champaign: Open Smith vs Cup Jones'), false);
});

test('tennis: tourOf gives the gender pool', () => {
  assert.equal(tourOf('itf', 'M25 Monastir: A vs B'), 'atp');
  assert.equal(tourOf('itf', 'W15 Antalya: A vs B'), 'wta');
  assert.equal(tourOf('itf', 'Something else'), null);
  assert.equal(tourOf('wta', 'Courmayeur: A vs B'), 'wta');
});

test('tennis: blacklistReason skips a listed player, nameKey-matched', () => {
  const blacklist = new Map([['dragos madaras nicolae', 'altersbedingt unzuverlaessig trotz gutem Rang']]);
  assert.equal(blacklistReason(blacklist, 'Dragos Nicolae Madaras'), 'altersbedingt unzuverlaessig trotz gutem Rang');
  assert.equal(blacklistReason(blacklist, 'dragos   madaras  nicolae'), 'altersbedingt unzuverlaessig trotz gutem Rang');
  assert.equal(blacklistReason(blacklist, 'Someone Else'), null);
  assert.equal(blacklistReason(new Map(), 'Dragos Nicolae Madaras'), null);
});

test('tennis: favourite strategy price bands (edges inclusive)', () => {
  assert.equal(ok('A', { tier: 'itf', ask: 0.60 }), true);
  assert.equal(ok('A', { tier: 'itf', ask: 0.85 }), true);
  assert.equal(ok('A', { tier: 'itf', ask: 0.86 }), false);
  assert.equal(ok('C', { tier: 'itf', ask: 0.75 }), true);
  assert.equal(ok('C', { tier: 'atp', ask: 0.75 }), false);          // C is ITF only
  // D: ITF 0.50–0.55 or 0.70–0.80; Challenger/WTA125 no longer (2026-12-09: only control Z there)
  assert.equal(ok('D', { tier: 'itf', ask: 0.52 }), true);
  assert.equal(ok('D', { tier: 'itf', ask: 0.60 }), false);
  assert.equal(ok('D', { tier: 'itf', ask: 0.80 }), true);
  assert.equal(ok('D', { tier: 'atp', ask: 0.75 }), false);
  assert.equal(ok('D', { tier: 'atp', ask: 0.90 }), false);
  // A and E ITF only since 2026-12-09
  assert.equal(ok('A', { tier: 'atp', ask: 0.70 }), false);
  assert.equal(ok('A', { tier: 'wta', ask: 0.70 }), false);
  assert.equal(ok('E', { tier: 'atp', ask: 0.70, favRank: 100, dogRank: 300 }), false);
  // on Challenger / WTA 125 only Z fires
  assert.deepEqual(TENNIS_STRATEGIES.filter(x => !x.retired && x.ok && x.ok({ tier: 'wta', ask: 0.70, favRank: 10, dogRank: 90, localDow: 'Sun' })).map(x => x.key), ['Z']);
  // E needs both ranks and a ratio ≥ 3
  assert.equal(ok('E', { tier: 'itf', ask: 0.70, favRank: 100, dogRank: 300 }), true);
  assert.equal(ok('E', { tier: 'itf', ask: 0.70, favRank: 100, dogRank: 299 }), false);
  assert.equal(ok('E', { tier: 'itf', ask: 0.70, favRank: 100, dogRank: null }), false);
  // Z control: non-ITF 0.50 ≤ ask < 0.80
  assert.equal(ok('Z', { tier: 'atp', ask: 0.50 }), true);
  assert.equal(ok('Z', { tier: 'atp', ask: 0.80 }), false);
  assert.equal(ok('Z', { tier: 'itf', ask: 0.60 }), false);
});

test('tennis: model strategy B avoids ITF death zones, F has no zones', () => {
  assert.deepEqual(ITF_DOG_DEATH_ZONES, [[0.20, 0.30], [0.45, 0.50]]);
  assert.equal(modelPriceOk(S.B, 'itf', 0.25), false);
  assert.equal(modelPriceOk(S.B, 'itf', 0.30), true);                 // zone is [lo, hi)
  assert.equal(modelPriceOk(S.B, 'itf', 0.47), false);
  assert.equal(modelPriceOk(S.B, 'atp', 0.25), true);                 // zones apply to ITF only
  assert.equal(modelPriceOk(S.F, 'itf', 0.25), true);
  assert.deepEqual(strategyKeys('A+C+D'), ['A', 'C', 'D']);
  assert.deepEqual(strategyKeys(null), []);
});

test('tennis: G only on M15/M25/W15 favourites 0.50–0.60 / 0.70–0.80; B retired; 8 h window', () => {
  assert.equal(itfLevel('itf', 'M15 Monastir: A vs B'), 'M15');
  assert.equal(itfLevel('itf', 'W100 Dubai: A vs B'), 'W100');
  assert.equal(itfLevel('atp', 'Champaign: A vs B'), null);
  for (const [level, ask, want] of [['M15', 0.50, true], ['M25', 0.60, true], ['W15', 0.75, true], ['M15', 0.80, true],
    ['M15', 0.65, false], ['M15', 0.49, false], ['M25', 0.81, false], ['W35', 0.55, false], ['W50', 0.75, false], [null, 0.55, false]])
    assert.equal(ok('G', { tier: level ? 'itf' : 'atp', level, ask }), want, `${level} ${ask}`);
  assert.equal(S.B.retired, true);
  assert.equal(S.E.retired, true);                                    // retired 2026-12-09
  assert.equal(TENNIS_STRATEGIES.filter(x => !x.retired).some(x => x.key === 'E'), false);
  assert.equal(TENNIS_STRATEGIES.filter(x => !x.retired).some(x => x.key === 'B'), false);
  assert.equal(DECIDE_WITHIN_H, 8);
});

test('names: nameKey ignores order, accents, hyphens and case', () => {
  assert.equal(nameKey('Linda Klimovicova'), nameKey('Klimovicova, Linda'));
  assert.equal(nameKey('Jérémy Chardy'), nameKey('CHARDY, JEREMY'));
  assert.equal(nameKey('Anna-Lena Friedsam'), nameKey('Friedsam Anna Lena'));
});

test('names: rankIndex exact, middle-name fallback, ambiguity → null', () => {
  const idx = rankIndex([
    { name_key: nameKey('Stefan Horia Haita'), rank: 812 },
    { name_key: nameKey('Igor Marcondes'), rank: 640 },
    { name_key: nameKey('Juan Pablo Garcia'), rank: 900 },
    { name_key: nameKey('Juan Carlos Garcia'), rank: 901 },
  ]);
  assert.equal(idx('Igor Marcondes'), 640);
  assert.equal(idx('Stefan Haita'), 812);                    // shorter name inside longer entry
  assert.equal(idx('Igor Ribeiro Marcondes'), 640);          // longer name contains entry
  assert.equal(idx('Juan Garcia'), null);                    // two hits → no guess
  assert.equal(idx('Haita'), null);                          // single part never matches loosely
});

test('football: strategy L leagues', () => {
  for (const s of ['tur-gal-fen-2026-12-08', 'por-ben-por-2026-12-08', 'den-fck-bif-2026-12-08', 'el1-bir-wig-2026-12-08', 'chi-shp-bjg-2026-12-08', 'sea-int-mil-2026-12-08'])
    assert.equal(isLLeague(s), true, s);
  for (const s of ['tur2-ank-boz-2026-12-08', 'pt2-tor-mar-2026-12-08', 'epl-ars-che-2026-12-08', 'serc-a-b-2026-12-08', 'chi1-col-uch-2026-12-08', '', null])
    assert.equal(isLLeague(s), false, String(s));
});

test('football: team matching', () => {
  assert.equal(normTeam('FC Bayern München'), normTeam('Bayern Munchen'));
  assert.equal(teamsMatch('Internazionale', 'Inter'), true);
  assert.equal(teamsMatch('Arsenal Women', 'Arsenal WFC'), true);
  assert.equal(teamsMatch('Real Madrid', 'Real Sociedad'), false);
  assert.equal(teamsMatch('Manchester United', 'Manchester City'), false);
  const aliases = new Map([['psg', 'germain paris saint']]);
  assert.equal(teamsMatch('PSG', 'Paris Saint-Germain', aliases), true);
});

test('rankings: ATP and WTA PDF text lines parse', () => {
  const atp = parseRankingsText([
    'Rank  Player                 Natl     Points',
    '     1     Sinner, Jannik       (ITA)    12800',
    '    12 T   Rublev, Andrey                 3500',
  ].join('\n'));
  assert.equal(atp.tour, 'atp');
  assert.deepEqual(atp.players.map(p => [p.rank, p.name]), [[1, 'Jannik Sinner'], [12, 'Andrey Rublev']]);
  const wta = parseRankingsText('   1483      (1480)       KOSTINA, ARINA       4   3\n');
  assert.equal(wta.tour, 'wta');
  assert.equal(wta.players[0].rank, 1483);
  assert.equal(wta.players[0].name_key, nameKey('Arina Kostina'));
});

test('categories from title/slug', () => {
  assert.equal(categoryFromText('M25 Monastir: A vs B'), 'tennis');
  assert.equal(categoryFromText('Highest temperature in Munich on December 6?'), 'weather');
  assert.equal(categoryFromText('Bitcoin Up or Down'), 'crypto');
  assert.equal(categoryFromText('Will Arsenal FC win on 2026-12-06?'), 'football');
});

test('mail: header injection is stripped, UTF-8 subject encoded, body base64', () => {
  const m = buildMessage({ from: 'bot@example.org', to: 'me@example.org', subject: 'Rangliste fällig\r\nBcc: evil@x.org', text: 'Grüße' });
  assert.equal(/^Bcc:/m.test(m), false);
  assert.match(m, /^Subject: =\?UTF-8\?B\?/m);
  const body = m.split('\r\n\r\n')[1].replace(/\r\n/g, '');
  assert.equal(Buffer.from(body, 'base64').toString('utf8'), 'Grüße');
  assert.ok(m.split('\r\n').every(l => l.length <= 998));
});

test('players: level, gender, surface and tournament matching', async () => {
  const { levelOf, genderOf, surfaceFromGround, tournamentKey, tournamentOf, surfacesFromSofa } = await import('../lib/tennis-players.mjs');
  assert.equal(levelOf('itf', 'M15 Monastir: A vs B'), 'M15');
  assert.equal(levelOf('atp', 'Champaign: A vs B'), 'Challenger');
  assert.equal(levelOf('wta', 'Courmayeur: A vs B'), 'WTA 125');
  assert.equal(genderOf('itf', 'W35'), 'w');
  assert.equal(genderOf('itf', 'ITF'), null);
  assert.equal(surfaceFromGround('Hardcourt indoor'), 'Hart (Halle)');
  assert.equal(surfaceFromGround('Red clay indoor'), 'Sand (Halle)');
  assert.equal(surfaceFromGround('Carpet indoor'), 'Teppich');
  assert.equal(surfaceFromGround('Hard'), 'Hart');
  assert.equal(surfaceFromGround('Hardcourt outdoor'), 'Hart');
  assert.equal(surfaceFromGround('Red clay'), 'Sand');
  assert.equal(surfaceFromGround(undefined), null);
  assert.equal(tournamentOf('M15 San Diego, CA: A vs B'), 'M15 San Diego, CA');
  assert.equal(tournamentKey('ITF M15 San Diego 2 Men'), tournamentKey('M15 San Diego, CA'));
  assert.equal(tournamentKey('ITF M15 Sharm El Sheikh 20 Men Doubles'), tournamentKey('M15 Sharm ElSheikh'));
  assert.notEqual(tournamentKey('ITF M25 Monastir 8 Men'), tournamentKey('M15 Monastir'));
  assert.deepEqual(surfacesFromSofa([{ tournament: { name: 'ITF W15 Antalya 3 Women' }, groundType: 'Clay' }], ['W15 Antalya', 'W15 Lima']),
    [{ tournament: 'W15 Antalya', surface: 'Sand' }]);
});

test('players: matches from history + signals, walkover, summary with form/streak/surface', async () => {
  const { buildPlayerMatches, summarizePlayers } = await import('../lib/tennis-players.mjs');
  const h = (slug, day, a, b, winner, price, isVoid = false) => ({ slug, tier: 'itf', title: `M15 Monastir: ${a} vs ${b}`, player_a: a, player_b: b,
    winner, void: isVoid, price_a: price, start_time: new Date(`2026-11-${day}T10:00:00Z`) });
  const history = [h('s1', 10, 'Ann Ax', 'Bea Bo', 'Ann Ax', 0.6), h('s2', 11, 'Ann Ax', 'Cy Co', 'Cy Co', 0.7), h('s3', 12, 'Dee Do', 'Ann Ax', null, null, true)];
  const signals = [{ event_slug: 's2', tier: 'itf', match: 'M15 Monastir: Ann Ax vs Cy Co', player_a: 'Ann Ax', player_b: 'Cy Co', rank_a: 900, rank_b: 400,
      ask_a: 0.71, ask_b: 0.31, result: 'loss', winner: 'Cy Co', start_time: new Date('2026-11-11T10:00:00Z') },
    { event_slug: 's4', tier: 'itf', match: 'M15 Monastir: Ann Ax vs Ed Eo', player_a: 'Ann Ax', player_b: 'Ed Eo', rank_a: null, rank_b: null,
      ask_a: 0.55, ask_b: 0.47, result: 'win', winner: 'Ann Ax', start_time: new Date('2026-11-13T10:00:00Z') }];
  const rows = buildPlayerMatches(history, signals, t => t === 'M15 Monastir' ? 'Hart' : null);
  const ann = rows.filter(r => r.player === 'Ann Ax');
  assert.equal(ann.length, 4);
  const s2 = ann.find(r => r.slug === 's2');
  assert.equal(s2.source, 'both'); assert.equal(s2.price, 0.7); assert.equal(s2.rank, 900); assert.equal(s2.opp_rank, 400);
  assert.equal(rows.find(r => r.player === 'Bea Bo').price, 0.4);
  assert.equal(ann.find(r => r.slug === 's3').result, 'void');
  const [p] = summarizePlayers(ann);
  assert.equal(p.form, 'SANS');                   // newest first: s4 win, s3 void, s2 loss, s1 win
  assert.equal(p.streak, 1);
  assert.deepEqual([p.matches, p.wins, p.losses, p.voids], [3, 2, 1, 1]);
  assert.deepEqual(p.surfaces, { Hart: { w: 2, l: 1 } });
  assert.equal(p.exp_wins, 1.85);
});

test('players: old "ITF … Men" titles map to the same tournament and level', async () => {
  const { tournamentOf, levelOf } = await import('../lib/tennis-players.mjs');
  assert.equal(tournamentOf('ITF M15 Båstad Men: A vs B'), 'M15 Båstad');
  assert.equal(tournamentOf('ITF W15 Tianjin 3 Women: A vs B'), 'W15 Tianjin');
  assert.equal(levelOf('itf', 'ITF W15 Tianjin 3 Women: A vs B'), 'W15');
  assert.equal(tournamentOf('Champaign: A vs B'), 'Champaign');
});

test('players: walkover direction from the user marks both sides and the form', async () => {
  const { applyWalkovers, summarizePlayers } = await import('../lib/tennis-players.mjs');
  const rows = [
    { player_key: 'a', player: 'A', slug: 'x', result: 'void', start_time: new Date('2026-11-02'), tier: 'itf', level: 'M15' },
    { player_key: 'b', player: 'B', slug: 'x', result: 'void', start_time: new Date('2026-11-02'), tier: 'itf', level: 'M15' },
    { player_key: 'a', player: 'A', slug: 'y', result: 'win', price: 0.5, start_time: new Date('2026-11-01'), tier: 'itf', level: 'M15' },
  ];
  applyWalkovers(rows, new Map([['x', 'a']]));
  assert.deepEqual(rows.map(r => r.wo), ['gave', 'got', null]);
  const [a] = summarizePlayers(rows.filter(r => r.player_key === 'a'));
  assert.equal(a.form, 'RS'); assert.equal(a.withdrawals, 1); assert.equal(a.voids, 1); assert.equal(a.matches, 1);
});

test('players: three Polymarket title shapes give one tournament; winner markets are no matches', async () => {
  const { parseTitle, tournamentOf, levelOf, isMatchTitle } = await import('../lib/tennis-players.mjs');
  assert.deepEqual(parseTitle('ITF MEN - SINGLES: M15 Monastir 28 (Tunisia), hard: Mae Malige vs Romain Andres'), { tournament: 'M15 Monastir', surface: 'Hart' });
  assert.deepEqual(parseTitle("ITF WOMEN - SINGLES: W15 Cap d'Agde (France), clay: A vs B"), { tournament: "W15 Cap d'Agde", surface: 'Sand' });
  assert.equal(tournamentOf('ITF M15 Båstad Men: A vs B'), 'M15 Båstad');
  assert.equal(tournamentOf('ITF W15 Tianjin 3 Women: A vs B'), 'W15 Tianjin');
  assert.equal(tournamentOf('M15 Monastir: A vs B'), 'M15 Monastir');
  assert.equal(tournamentOf('Bogota 2: A vs B'), 'Bogota 2');              // Challenger keeps its number
  assert.equal(levelOf('itf', 'ITF MEN - SINGLES: M25 Maribor (Slovenia), clay: A vs B'), 'M25');
  assert.equal(isMatchTitle('Will Ben Shelton win the 2026 Basel, Switzerland?', 'Yes', 'No'), false);
  assert.equal(isMatchTitle('M15 Monastir: A vs B', 'A', 'B'), true);
});

test('players: shortened names merge into the one full profile', async () => {
  const { aliasMap, mergeAliases } = await import('../lib/tennis-players.mjs');
  const m = aliasMap(new Map([['agustin cuellar eduardo', 'm'], ['agustin cuellar eduardo lorberg', 'm'], ['jing jing lu', 'w'], ['jia jing lu', 'w'],
    ['juan martin', 'm'], ['juan cruz martin manzano', 'm'], ['juan martin perez', 'm'], ['ana li', 'w'], ['ana li chen', 'm']]));
  assert.equal(m.get('agustin cuellar eduardo'), 'agustin cuellar eduardo lorberg');
  assert.equal(m.has('jing jing lu'), false);              // repeated name part counts twice
  assert.equal(m.has('juan martin'), false);               // two longer names fit → no guess
  assert.equal(m.has('ana li'), false);                    // other gender
  const row = (pk, player, ok, opp, slug, t, res) => ({ player_key: pk, player, opp_key: ok, opponent: opp, slug, tier: 'itf', level: 'M15', tournament: t, result: res, price: 0.6, rank: null, opp_rank: null });
  const rows = [row('ab cd ef', 'Ab Cd Ef', 'x y', 'X Y', 's1', 'M15 A', 'win'), row('x y', 'X Y', 'ab cd ef', 'Ab Cd Ef', 's1', 'M15 A', 'loss'),
    row('ab cd', 'Ab Cd', 'z w', 'Z W', 's2', 'M15 A', 'win'), row('z w', 'Z W', 'ab cd', 'Ab Cd', 's2', 'M15 A', 'loss'),
    row('q r', 'Q R', 'u v', 'U V', 's3', 'M15 B', 'win'), row('q r s', 'Q R S', 'u v', 'U V', 's4', 'M15 C', 'win')];
  const out = mergeAliases(rows);
  assert.equal(out.filter(r => r.player_key === 'ab cd ef').length, 2);
  assert.equal(out.find(r => r.slug === 's2' && r.player_key === 'z w').opponent, 'Ab Cd Ef');
  assert.equal(out.filter(r => r.player_key === 'q r').length, 1);   // never played the same tournament → stays apart
});

test('data api: retry delay uses Retry-After (capped), else grows per attempt', () => {
  assert.equal(retryDelayMs({}, 0), 10_000);
  assert.equal(retryDelayMs({}, 2), 30_000);
  assert.equal(retryDelayMs({ retryAfter: 7 }, 0), 7_000);
  assert.equal(retryDelayMs({ retryAfter: 900 }, 0), 120_000);
  assert.equal(retryDelayMs({ retryAfter: 0 }, 1), 20_000);
});

test('data api: 429 is skipped while the streak is short, fails once it lasts too long', () => {
  const now = Date.parse('2026-12-07T05:00:00Z');
  assert.equal(rateLimitOutcome({ now, since: 0 }), 'skip');
  assert.equal(rateLimitOutcome({ now, since: now - 10 * 60_000 }), 'skip');
  assert.equal(rateLimitOutcome({ now, since: now - DATA_API_MAX_SKIP_MS - 1 }), 'fail');
});

test('tennis S: ITF favourite 0.50–0.90 only on local Sunday / Monday', () => {
  assert.equal(ok('S', { tier: 'itf', ask: 0.50, localDow: 'Sun' }), true);
  assert.equal(ok('S', { tier: 'itf', ask: 0.90, localDow: 'Mon' }), true);
  assert.equal(ok('S', { tier: 'itf', ask: 0.91, localDow: 'Sun' }), false, 'upper limit 0.90 (user)');
  assert.equal(ok('S', { tier: 'itf', ask: 0.49, localDow: 'Sun' }), false);
  assert.equal(ok('S', { tier: 'itf', ask: 0.70, localDow: 'Tue' }), false);
  assert.equal(ok('S', { tier: 'itf', ask: 0.70, localDow: null }), false, 'no timezone → no S');
  assert.equal(ok('S', { tier: 'atp', ask: 0.70, localDow: 'Sun' }), false, 'Challenger / WTA 125 not');
});

test('tennis H: ITF favourite 0.60–0.85 only on indoor hard ("Hart (Halle)")', () => {
  assert.equal(ok('H', { tier: 'itf', ask: 0.60, surface: 'Hart (Halle)' }), true);
  assert.equal(ok('H', { tier: 'itf', ask: 0.85, surface: 'Hart (Halle)' }), true);
  assert.equal(ok('H', { tier: 'itf', ask: 0.86, surface: 'Hart (Halle)' }), false);
  assert.equal(ok('H', { tier: 'itf', ask: 0.59, surface: 'Hart (Halle)' }), false);
  assert.equal(ok('H', { tier: 'itf', ask: 0.70, surface: 'Hart' }), false, 'outdoor hard has no edge');
  assert.equal(ok('H', { tier: 'itf', ask: 0.70, surface: null }), false, 'no surface known → no H');
  assert.equal(ok('H', { tier: 'atp', ask: 0.70, surface: 'Hart (Halle)' }), false, 'Challenger / WTA 125 not');
});

test('tennis I: women\'s ITF favourite 0.75–0.85, age ≤ 25', () => {
  assert.equal(ok('I', { tier: 'itf', level: 'W15', ask: 0.75, age: 25 }), true);
  assert.equal(ok('I', { tier: 'itf', level: 'W75', ask: 0.85, age: 18 }), true);
  assert.equal(ok('I', { tier: 'itf', level: 'W15', ask: 0.86, age: 20 }), false, 'upper limit 0.85');
  assert.equal(ok('I', { tier: 'itf', level: 'W15', ask: 0.74, age: 20 }), false, 'lower limit 0.75');
  assert.equal(ok('I', { tier: 'itf', level: 'W15', ask: 0.80, age: 26 }), false, 'age 26 is over the cut');
  assert.equal(ok('I', { tier: 'itf', level: 'W15', ask: 0.80, age: null }), false, 'no birth year known → no I');
  assert.equal(ok('I', { tier: 'itf', level: 'M15', ask: 0.80, age: 20 }), false, 'men not (level starts with M)');
  assert.equal(ok('I', { tier: 'atp', level: null, ask: 0.80, age: 20 }), false, 'Challenger / WTA 125 not (no ITF level)');
});

test('tennis: retired strategies (B, E) have no own row in Herren/Damen, but still count in "Alle Kaufsignale"', () => {
  const row = (id, strategy, result) => ({ id, strategy, result, tier: 'itf', pm_price: '0.70', match: 'M15 Monastir: A vs B',
    pick: 'A', favourite: 'A', rank_a: 100, rank_b: 400, spread: '0.01', start_time: new Date('2026-12-05'),
    decided_at: new Date('2026-12-05'), first_seen: new Date('2026-12-05'), resolved_at: new Date('2026-12-06'), itf_round: null, itf_rounds_total: null });
  const rows = [row(1, 'B', 'win'), row(2, 'E', 'loss'), row(3, 'A', 'win')];
  const out = signalStats(rows, 'tennis');
  assert.equal(out.lines.some(l => l.key === 'B'), false);
  assert.equal(out.lines.some(l => l.key === 'E'), false);
  assert.equal(out.lines.some(l => l.key === 'A'), true);
  assert.equal(out.stats.some(s => s.label === S.B.label), false);
  assert.equal(out.stats.some(s => s.label === S.E.label), false);
  assert.equal(out.stats.find(s => s.label === 'Alle Kaufsignale').signals, 3);
});

test('tennis: strategy I (women-only) has no own row in the Herren report, keeps it in Damen', () => {
  const row = (id, strategy) => ({ id, strategy, result: null, tier: 'itf', pm_price: '0.80', match: 'W15 Monastir: A vs B',
    pick: 'A', favourite: 'A', rank_a: null, rank_b: null, spread: '0.01', start_time: new Date('2026-12-22'),
    decided_at: null, first_seen: new Date('2026-12-22'), resolved_at: null, itf_round: null, itf_rounds_total: null });
  const rows = [row(1, 'I')];
  assert.equal(signalStats(rows, 'tennis', 'atp').stats.some(s => s.label === S.I.label), false);
  assert.equal(signalStats(rows, 'tennis', 'wta').stats.some(s => s.label === S.I.label), true);
  assert.equal(signalStats(rows, 'tennis').stats.some(s => s.label === S.I.label), true, 'ungefiltertes "alle" bleibt unverändert');
});

test('tennis: tournament place and local weekday', () => {
  assert.equal(placeOf('M15 Monastir'), 'Monastir');
  assert.equal(placeOf('W35 Heraklion'), 'Heraklion');
  assert.equal(placeOf('Bogota 2'), 'Bogota');
  assert.equal(placeOf('Champaign, IL'), 'Champaign, IL');
  const t = Date.parse('2026-12-06T23:30:00Z');           // Sunday 23:30 UTC
  assert.equal(localWeekday('Europe/Paris', t), 'Mon');    // already Monday in Paris
  assert.equal(localWeekday('America/Santiago', t), 'Sun');
  assert.equal(localWeekday('Asia/Shanghai', Date.parse('2026-12-06T20:00:00Z')), 'Mon');
  assert.equal(localWeekday(null, t), null);
});

test('itf: acceptance list parsing (world.tennis GetAcceptanceList shape)', () => {
  const p = (id, given, family, x = {}) => ({ playerId: id, givenName: given, familyName: family, nationalityCode: 'LUX', birthYear: 2008,
    worldRating: '', itfWorldTennisRanking: '', atpWtaRank: '', juniorRanking: '', hiddenPlayer: false, ...x });
  const json = [{ entryClassifications: [
    { entryClassificationCode: 'W', entries: [{ players: [p(1, 'Onalee', 'Wagner', { worldRating: '16.95', itfWorldTennisRanking: '163' })] }] },
    { entryClassificationCode: 'MDA', entries: [
      { players: [p(1, 'Onalee', 'Wagner', { worldRating: '16.95', itfWorldTennisRanking: '163' })] },
      { players: [p(2, 'Demi', 'Tran', { worldRating: '14.85', atpWtaRank: '621', itfWorldTennisRanking: '1761' })] },
      { players: [p(3, 'Hidden', 'Player', { hiddenPlayer: true })] },
      { players: [] }, { isAvailableSlot: true }] },
  ] }];
  const rows = parseAcceptanceList(json, 'wta');
  assert.equal(rows.length, 2);
  const w = rows.find(r => r.player_id === 1);
  assert.equal(w.classification, 'MDA');                         // main draw beats withdrawn
  assert.deepEqual([w.wtn, w.itf_rank, w.wta_atp_rank, w.junior_rank, w.name_key, w.tour], [16.95, 163, null, null, 'onalee wagner', 'wta']);
  const t = rows.find(r => r.player_id === 2);
  assert.deepEqual([t.wtn, t.itf_rank, t.wta_atp_rank], [14.85, 1761, 621]);
});

test('itf: both players on one rank scale', () => {
  const r = (a, b) => pickScale([a, b]).map(x => `${x.scale}:${x.rank}`).join(' ');
  assert.equal(r({ atp_wta: 500, itf: 900 }, { atp_wta: 700, itf: 100 }), 'atp_wta:500 atp_wta:700');   // WTA/ATP first
  assert.equal(r({ atp_wta: null, itf: 163 }, { atp_wta: 621, itf: 1761 }), 'itf:163 itf:1761');          // Wagner vs Tran
  assert.equal(r({ atp_wta: null, itf: 163 }, { atp_wta: 621, itf: null }), 'itf:163 atp_wta:621');       // not comparable → scan drops both
  assert.equal(r({ atp_wta: null, itf: null }, { atp_wta: 300, itf: null }), 'null:null atp_wta:300');
});

test('itf draws: filters, round labels, scores, drawsheet, order of play', () => {
  const filters = { tournamentId: 11, tourType: 'N', filters: [
    { dataName: 'matchTypeCode', valueCode: 'S', subFilter: [{ valueCode: 'M' }, { valueCode: 'Q' }] },
    { dataName: 'matchTypeCode', valueCode: 'D', subFilter: [{ valueCode: 'M' }] }] };
  assert.deepEqual(singlesDraws(filters), { id: 11, tourType: 'N', draws: 'QM' });
  assert.equal(singlesDraws({ tournamentId: 5, filters: [] }).draws, '');
  assert.deepEqual([1, 2, 3].map(n => roundLabel('Q', n, 3)), ['Q1', 'Q2', 'Q3']);
  assert.deepEqual([1, 2, 3, 4, 5].map(n => roundLabel('M', n, 5)), ['R1', 'R2', 'QF', 'SF', 'F']);
  assert.deepEqual([1, 2, 3, 4, 5, 6].map(n => roundLabel('M', n, 6)), ['R1', 'R2', 'R3', 'QF', 'SF', 'F']);
  const s = (a, l = null) => ({ score: a, losingScore: l });
  assert.equal(scoreText([{ scores: [s(5), s(7), s(6), null] }, { scores: [s(7), s(6, 5), s(0), null] }]), '5-7 7-6(5) 6-0');
  assert.equal(scoreText([{ scores: [null] }, { scores: [null] }]), null);
  const p = (id, g, f) => ({ playerId: id, givenName: g, familyName: f, hiddenPlayer: false });
  const draw = { koGroups: [{ rounds: [
    { roundNumber: 1, matches: [
      { matchId: 1, playStatusCode: 'PC', teams: [{ players: [p(1, 'Ana', 'Maria Lopez'), null], isWinner: true, entryStatus: 'DA', seeding: 1, scores: [s(6), s(6)] },
                                                   { players: [p(2, 'Bea', 'Ko'), null], entryStatus: 'WC', scores: [s(1), s(2)] }] },
      { matchId: 2, playStatusCode: 'NP', resultStatusCode: 'BYE', teams: [{ players: [p(3, 'C', 'D'), null], isWinner: true }, { players: [null] }] }] },
    { roundNumber: 2, matches: [{ matchId: 3, playStatusCode: 'TP', teams: [{ players: [p(1, 'Ana', 'Maria Lopez')] }, { players: [null] }] }] },
    { roundNumber: 3, matches: [] }] }] };
  const rows = parseDrawsheet(draw, 'Q');
  assert.equal(rows.length, 1);                     // bye and undrawn slot skipped
  assert.equal(rows[0].round, 'Q1'); assert.equal(rows[0].rounds_total, 3); assert.equal(rows[0].winner, 'a');
  assert.equal(rows[0].a_entry, 'DA'); assert.equal(rows[0].a_seed, 1); assert.equal(rows[0].b_entry, 'WC'); assert.equal(rows[0].score, '6-1 6-2');
  assert.equal(rows[0].a_key, nameKey('Ana Maria Lopez'));
  const oop = parseOrderOfPlay([{ courtName: 'Court 1', matches: [{ matchId: 1, schedule: 'Starting at 9:30', matchNumber: 1 }, { matchId: null }] }], '2026-12-09');
  assert.deepEqual(oop, [{ match_id: 1, play_date: '2026-12-09', court: 'Court 1', schedule: 'Starting at 9:30', order_no: 1 }]);
});

test('itf draws: Polymarket match → draw match (tournament, week window, names)', () => {
  assert.equal(tourNorm('M15 Båstad'), tourNorm('M15 Bastad'));
  assert.equal(tourNorm('W35 Nakhon Pathom (CANCELLED)'), tourNorm('W35 Nakhon Pathom'));
  const row = (id, t, start, a, b, extra = {}) => ({ match_id: id, t_name: t, start_date: start, end_date: new Date(+new Date(start) + 6 * 864e5).toISOString().slice(0, 10),
    a_key: nameKey(a), b_key: nameKey(b), ...extra });
  const find = drawMatcher([
    row(1, 'W15 Antalya', '2026-12-07', 'Julia Ehrenberger', 'Hana Shabanpour', { round: 'Q3' }),
    row(2, 'W15 Antalya', '2026-11-30', 'Julia Ehrenberger', 'Hana Shabanpour', { round: 'R1' }),
    row(3, 'W15 Antalya', '2026-12-07', 'Stefan Horia Haita', 'Ana Ko', { round: 'R1' }),
  ]);
  assert.equal(find('W15 Antalya', 'Hana Shabanpour', 'Julia Ehrenberger', '2026-12-08T06:30:00Z').match_id, 1);   // order-free, right week
  assert.equal(find('W15 Antalya', 'Julia Ehrenberger', 'Hana Shabanpour', '2026-12-01T09:00:00Z').match_id, 2);
  assert.equal(find('W15 Antalya', 'Stefan Haita', 'Ana Ko', '2026-12-09T09:00:00Z').match_id, 3);                 // middle name missing
  assert.equal(find('W15 Monastir', 'Julia Ehrenberger', 'Hana Shabanpour', '2026-12-08T06:30:00Z'), null);
  assert.equal(find('W15 Antalya', 'Julia Ehrenberger', 'Hana Shabanpour', '2026-12-25T06:30:00Z'), null);
});

test('kelly: bands, round classes, fraction', () => {
  assert.equal(bandOf(0.5), '0.50–0.60'); assert.equal(bandOf(0.7), '0.70–0.80'); assert.equal(bandOf(0.49), null);
  assert.equal(bandOf(0.85), '0.80–0.90');
  assert.equal(bandOf(0.90), null); assert.equal(bandOf(0.95), null); assert.equal(bandOf(0.999), null);   // excluded: Kelly f*=edge/(1-q) too leveraged there
  // early quali = before the last quali round; last quali round (Q2 of 2, Q3 of 3) has no measured edge
  assert.deepEqual([['Q1', 2], ['Q2', 2], ['Q2', 3], ['Q3', 3], ['Q1', null], ['R1', 5], ['R2', 5], ['QF', 5], ['F', 5], [null, null]]
    .map(([r, t]) => roundClass(r, t)), ['Q', 'QL', 'Q', 'QL', null, 'R1', 'R2+', 'R2+', 'R2+', null]);
  assert.ok(Math.abs(kellyFraction(0.05, 0.75) - 0.2) < 1e-9);     // edge 5 ct at 0.75 → 20 % full Kelly
  assert.equal(kellyFraction(0.05, 1), 0);
});

test('kelly: segments from history, z gate, round fallback, out-of-sample simulation', () => {
  // 200 ITF women quali matches at 0.75, favourite wins 180 (90 %): strong edge; 200 main-draw R2 at 0.75 winning 150 (75 %): none
  const hist = [];
  const m = (i, round, won) => ({ tier: 'itf', title: `W15 Antalya: Fav ${i} vs Dog ${i}`, player_a: `Fav ${i}`, player_b: `Dog ${i}`,
    winner: won ? `Fav ${i}` : `Dog ${i}`, price_a: 0.75, void: false, itf_round: round, itf_rounds_total: round[0] === 'Q' ? 3 : 5 });
  for (let i = 0; i < 200; i++) hist.push(m(i, 'Q2', i < 180));
  for (let i = 200; i < 400; i++) hist.push(m(i, 'R2', i < 350));
  const segs = buildSegments(hist);
  assert.equal(segs.get('wta|ITF|Q|0.70–0.80').n, 200);
  assert.equal(segs.get('wta|ITF|*|0.70–0.80').n, 400);
  const q = segmentFor(segs, { gender: 'wta', tier: 'itf', round: 'Q1', roundsTotal: 3, price: 0.75 });
  assert.equal(q.key, 'wta|ITF|Q|0.70–0.80'); assert.ok(q.z > 2 && q.edge > 0.1);
  const r2 = segmentFor(segs, { gender: 'wta', tier: 'itf', round: 'SF', price: 0.75 });
  assert.equal(r2.key, 'wta|ITF|R2+|0.70–0.80'); assert.ok(r2.z < 2);
  const none = segmentFor(segs, { gender: 'wta', tier: 'itf', round: null, price: 0.75 });   // no round → all rounds
  assert.equal(none.key, 'wta|ITF|*|0.70–0.80');
  // known round without its own segment (no last-quali history here) → no stake, never the all-rounds band
  assert.equal(segmentFor(segs, { gender: 'wta', tier: 'itf', round: 'Q3', roundsTotal: 3, price: 0.75 }), null);
  const t = h => new Date(Date.UTC(2026, 11, 10, h)).toISOString();
  const buys = [
    { id: 1, decided_at: t(1), resolved_at: t(3), start_time: t(2), pm_price: 0.75, result: 'win', tier: 'itf', match: 'W15 Antalya: A vs B', itf_round: 'Q1', itf_rounds_total: 3 },
    { id: 2, decided_at: t(4), resolved_at: t(6), start_time: t(5), pm_price: 0.75, result: 'loss', tier: 'itf', match: 'W15 Antalya: C vs D', itf_round: 'R2' },
  ];
  const sim = simulateKelly(buys, segs, { ...KELLY, start: 1000 });
  assert.equal(sim.bets, 1);                                          // R2 buy has z < 2 → no stake
  assert.equal(sim.skipped.noEdge, 1);
  const b1 = sim.per.get('1');
  assert.ok(b1.stake > 0 && b1.stake <= 50.01);                       // capped at 5 % of 1000
  assert.ok(Math.abs(sim.end - (1000 + b1.pnl)) < 0.01);
  assert.equal(simulateKelly(buys, segs, { ...KELLY, start: 10 }).skipped.tooSmall, 1);   // 10 $ → under 5 shares
});

test('itf-draws: incomplete draws first, then newest; complete quali is skipped', () => {
  const tours = [
    { tournament_key: 'old-a', draws: 'QM', start_date: '2026-12-07' },
    { tournament_key: 'new-b', draws: '', start_date: '2026-12-14' },
    { tournament_key: 'old-b', draws: 'QM', start_date: '2026-12-07' },
    { tournament_key: 'mid-q', draws: 'Q', start_date: '2026-12-07' },
    { tournament_key: 'new-a', draws: 'QM', start_date: '2026-12-14' },
  ];
  assert.deepEqual(drawsFetchOrder(tours).map(t => t.tournament_key), ['new-b', 'mid-q', 'new-a', 'old-a', 'old-b']);
  assert.equal(tours[0].tournament_key, 'old-a');                                  // input not changed
  assert.equal(qualiDone({ q_rows: '24', q_open: '0', q_last: '4' }), true);
  assert.equal(qualiDone({ q_rows: '24', q_open: '1', q_last: '4' }), false);       // a match still open
  assert.equal(qualiDone({ q_rows: '16', q_open: '0', q_last: '0' }), false);       // last round not reached yet
  assert.equal(qualiDone({ q_rows: '0', q_open: '0', q_last: '0' }), false);        // nothing stored
  assert.equal(qualiDone({ q_rows: null, q_open: null, q_last: null }), false);
});
