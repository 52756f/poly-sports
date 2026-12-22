// Tennis paper strategies (user 2026-12-05: "weitere Strategien im Papermode: out of deathzone, ratio limit …", plus a
// dead-zone control). Shared by jobs/tennis-scan.mjs (decisions) and dashboard/server.mjs (labels for the evaluation).
// A signal can carry several strategies ("A+C+D"). Favourite strategies buy the market favourite; model strategies
// (B, F) buy the side whose ranking-model probability beats its ask.
// Bands from tools/tennis-backtest.mjs on 11,000 closed Polymarket singles (Nov–Dec 2026, set by the user 2026-12-05):
//  - ITF underdogs are overpriced (win less than paid): 0.20–0.30 and 0.45–0.50 (z −2.8…−4.7); ITF favourites at
//    0.50–0.55 (z +3.0) and 0.70–0.80 win more than paid.
//  - ATP/WTA favourites 0.50–0.80 are slightly overpriced (−2…−6 %), from 0.80 slightly underpriced. Since 2026-12-05 the
//    main tour is skipped, so "ATP/WTA" below means Challenger and WTA 125 (Challenger favourites 0.50–0.80: −4 to −5 %).
//  - Ranking edge vanished on December matches (no look-ahead); exponent 1 for ITF is only a hint → strategy F.

import { nameKey } from './names.mjs';

// ATP/WTA main tour is out (user 2026-12-05: "ATP/WTA gleich raus"; tools/tennis-tiers.mjs found no reliable edge there).
// Polymarket gives Challenger and WTA 125 the same atp-/wta- slugs, but titles them with a plain city name ("Champaign: …",
// "Hersonissos 4: …", "Courmayeur: …"), while tour events carry an event name ("US Open", "Rolex Paris Masters",
// "Swiss Indoors Basel", "Brisbane International", "ATP World Tour Finals" …).
const MAIN_TOUR = /\b(Open|Masters|Swiss Indoors|Finals|Cup|Classic|International|Championships?|Wimbledon|Roland Garros|Grand Prix|Olympic)\b/i;
// Gender pool of a match: ITF titles start with M15/M25 (men) or W15…W100 (women); atp-/wta- slugs say it directly.
export const tourOf = (tier, title) => tier === 'itf' ? (/^W\d/.test(title) ? 'wta' : /^M\d/.test(title) ? 'atp' : null) : tier;
// Manual rankings (dashboard page "Ranglisten") count for 60 days after entry.
export const MANUAL_RANK_DAYS = 60;
export const isMainTour = (tier, title) => tier !== 'itf' && MAIN_TOUR.test(String(title).split(':')[0]);
// ITF level from the title ("M15 Monastir: …" → "M15"); null for Challenger / WTA 125.
export const itfLevel = (tier, title) => tier === 'itf' ? (String(title).match(/^([MW]\d+)\b/)?.[1] ?? null) : null;
// Decisions only from this many hours before the start (user 2026-12-06): paper buys > 8 h ahead lost (−19 $ on 37),
// 2–8 h ahead won (+10 $ on 64) — early prices are still soft. Applies to every strategy.
export const DECIDE_WITHIN_H = 8;
// Hand-kept player blacklist (user, 2026-12-18: "Blacklist für Problemspieler, zu alt, zuviele walkover, ... usw.",
// first entry Madaras): tennis-scan never buys a blacklisted player as the favourite, regardless of price/rank.
// blacklist: Map<player_key, reason> from ps_tennis_player_info (player_key is nameKey(name) already, see migration 027).
export const blacklistReason = (blacklist, name) => blacklist.get(nameKey(name)) ?? null;

// Underdog price bands B must not buy in ITF. [lo, hi)
export const ITF_DOG_DEATH_ZONES = [[0.20, 0.30], [0.45, 0.50]];
const inZones = (p, zones) => zones.some(([lo, hi]) => p >= lo && p < hi);
const isItf = t => t === 'itf';

// Tournament place = tournament without level / week number ("M15 Monastir" → "Monastir", "Bogota 2" → "Bogota");
// key of ps_tennis_tournament_tz (local timezone, lib/tournament-tz.mjs).
export const placeOf = tour => String(tour ?? '').replace(/^[MW]\d+\s+/, '').replace(/\s+\d+$/, '').trim();
// Weekday ('Mon' … 'Sun') of a moment in an IANA timezone; null without timezone.
const wdFmt = new Map();
export const localWeekday = (tz, ms) => {
  if (!tz) return null;
  let f = wdFmt.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }); wdFmt.set(tz, f); }
  return f.format(new Date(ms));
};

// Favourite strategies: ok(ctx), ctx = { tier, level (M15/W15/… or null), ask (favourite's ask), favRank, dogRank,
//   localDow ('Mon' … 'Sun' at the tournament's place, null when its timezone is unknown),
//   surface (one of lib/tennis-players.mjs SURFACES, null when ps_tennis_surfaces has none for the tournament) }.
// Model strategies: { model: { exponent, tiers?, zones? } } — tennis-scan checks the edge, favourite side only
// (user 2026-12-06: "Außenseiter ist Lotterie" — no underdog buys at all).
// retired: kept only so the dashboard still evaluates its old signals; the scanner never uses it.
const G_LEVELS = new Set(['M15', 'M25', 'W15']);
export const TENNIS_STRATEGIES = [
  // Challenger / WTA 125 only as control Z (user 2026-12-09, variant 1): no edge there (paper +1 % z 0.3, WTA 125 −16 %;
  // history ±0 or slightly overpriced, no quali edge) and they blurred A/D/E. A, D, E are ITF only since 2026-12-09
  // (older Challenger buys keep their tag, so A/D/E still show them in the evaluation).
  { key: 'A', label: 'A (Favorit 0.60–0.85; ab 09.12. nur ITF)', ok: c => isItf(c.tier) && c.ask >= 0.60 && c.ask <= 0.85 },
  // B bought mostly underdogs: 20 paper buys, 35 % won at Ø 0.45 → −10 $. Retired 2026-12-06 (user), replaced by G.
  { key: 'B', label: 'B (Rangliste, beendet 06.12.)', retired: true, model: { exponent: 0.35, itfZones: ITF_DOG_DEATH_ZONES } },
  { key: 'C', label: 'C (ITF-Favorit 0.70–0.80)', ok: c => isItf(c.tier) && c.ask >= 0.70 && c.ask <= 0.80 },
  // D bought Challenger / WTA 125 favourites 0.80–0.95 until 2026-12-09.
  { key: 'D', label: 'D (Favorit außerhalb Todeszonen; ab 09.12. nur ITF)',
    ok: c => isItf(c.tier) && ((c.ask >= 0.50 && c.ask <= 0.55) || (c.ask >= 0.70 && c.ask <= 0.80)) },
  // E retired 2026-12-09 (user): only a subset of A (never bought anything A did not), 5 decided (−3 $), and ranks add
  // nothing the price does not know (rank edge was look-ahead, own Elo worse than the market, women: ranks known −36 $).
  // Kept like B so the dashboard still evaluates its old signals; ok() stays for the tests.
  { key: 'E', label: 'E (Rang ≥3× besser, beendet 09.12.)', retired: true,
    ok: c => isItf(c.tier) && c.ask >= 0.60 && c.ask <= 0.85 && !!c.favRank && !!c.dogRank && c.dogRank / c.favRank >= 3 },
  { key: 'F', label: 'F (ITF Rangliste ^1, nur Favorit)', model: { exponent: 1, tiers: ['itf'] } },
  // G (user 2026-12-06): only where ~11,000 closed matches showed the favourite winning more often than its price
  // (after 1 ct slippage): M15/M25/W15, 0.50–0.60 (z +1.4…+2.5) and 0.70–0.80 (z +0.5…+2.2). No Challenger/WTA 125,
  // no W35+ (W50 0.60–0.70 z −3.0), nothing ≥ 0.85.
  { key: 'G', label: 'G (ITF M15/M25/W15, Favorit 0.50–0.60 / 0.70–0.80)',
    ok: c => G_LEVELS.has(c.level) && ((c.ask >= 0.50 && c.ask <= 0.60) || (c.ask >= 0.70 && c.ask <= 0.80)) },
  // S (user 2026-12-07): ITF favourites on the local Sunday / Monday (quali days) beat their price in every 5-ct band —
  // ~3,900 matches Sep–Dec 2026: +4.8 % after 1 ct (z +6.3; Sep–Oct +1.8 %, Nov–Dec +8.5 %), men and women; Tue–Sat −1.3 %.
  // Upper limit 0.90 (user). No timezone for the place → no S (tools/tennis-rounds.mjs, tools/tennis-tournament-tz.mjs).
  { key: 'S', label: 'S (ITF-Favorit 0.50–0.90, So/Mo Ortszeit)',
    ok: c => isItf(c.tier) && (c.localDow === 'Sun' || c.localDow === 'Mon') && c.ask >= 0.50 && c.ask <= 0.90 },
  // H (user 2026-12-17): on ps_tennis_player_matches (favourites 0.60–0.85, ITF only) indoor hard ("Hart (Halle)")
  // is the only surface with a real edge — hit 75.0 % vs. priced 72.3 % (n=1,482, z +2.32); outdoor Hart and Sand are
  // exactly calibrated (z ≈ 0, pooled Hart (Halle) incl. Challenger/ATP/WTA: n=2,436, z +2.55). Plausible real effect
  // (no wind/sun, steadier bounce → favourites convert more reliably), spread across levels and price bands, not one
  // outlier subgroup. Needs ps_tennis_surfaces for the tournament (tennis-scan looks it up like S's timezone).
  { key: 'H', label: 'H (Hallenhartplatz, Favorit 0.60–0.85)',
    ok: c => isItf(c.tier) && c.ask >= 0.60 && c.ask <= 0.85 && c.surface === 'Hart (Halle)' },
  // I (user 2026-12-18, from an age/price drill-down on ps_tennis_player_matches history, any surface): women's ITF
  // favourites priced 0.75–0.85 win more when the favourite is 25 or younger — n=981, hit 82.5 % vs. priced 79.8 %
  // (z +2.10), while the same band at age > 25 is flat (n=386, z +0.47) — the age cut adds a real edge over the band
  // alone, not just restating it. Needs ps_tennis_player_info.born (tennis-scan looks it up like H's surface).
  // Paper only: no own track record yet, see the project memory before ever considering this for live.
  // gender: 'wta' (2026-12-22 bug fix) — I only ever fires on women's ITF (ok() already requires level.startsWith('W')),
  // but the Herren/Damen report tables didn't know that and always showed an empty "0–0" I row in the Herren report too.
  { key: 'I', label: 'I (Damen ITF, Favorit 0.75–0.85, Alter ≤ 25)', gender: 'wta',
    ok: c => isItf(c.tier) && c.level?.startsWith('W') && c.ask >= 0.75 && c.ask <= 0.85 && c.age !== null && c.age <= 25 },
  // Control: buys only where the analysis says the favourite is overpriced. If the zones are real, Z must lose.
  { key: 'Z', label: 'Z (Gegenprobe: Challenger/WTA125-Favorit 0.50–0.80)', ok: c => !isItf(c.tier) && c.ask >= 0.50 && c.ask < 0.80 },
];
export const strategyKeys = s => String(s ?? '').split('+').filter(Boolean);
// Is a model strategy allowed to buy at this price in this tier?
export const modelPriceOk = (st, tier, ask) => !(isItf(tier) && st.model.itfZones && inZones(ask, st.model.itfZones));
