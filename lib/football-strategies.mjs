// Football paper strategies shared by football-scan and the tests (no DB, no network).
// Strategy L (user 2026-12-07, paper): A (market favourite ask 0.50–0.80), but only in leagues where favourites beat the
// Pinnacle closing fair price since 2015 (fd_matches, z ≥ 2.4: Türkei +3.45, Portugal +3.03, Dänemark +2.69,
// League One +2.62, China (slug chi; chi1 = Chile) +2.59, Serie A +2.40). Polymarket event slug prefixes; second tiers (tur2, pt2) on purpose not included.
export const L_LEAGUES = ['tur', 'por', 'den', 'el1', 'chi', 'sea'];
export const isLLeague = slug => L_LEAGUES.includes(String(slug ?? '').split('-')[0]);
