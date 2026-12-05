-- Bookmaker pre-match odds for matches in ps_tennis_history (SofaSport/Bet365 test, 2026-12-05).
CREATE TABLE IF NOT EXISTS ps_tennis_bookodds (
  slug        text NOT NULL REFERENCES ps_tennis_history(slug),
  source      text NOT NULL,             -- e.g. 'sofasport'
  event_id    bigint,
  odds_a      numeric,                   -- decimal odds for player_a / player_b (pre-match, last value)
  odds_b      numeric,
  open_a      numeric,                   -- initial (opening) odds
  open_b      numeric,
  fair_a      numeric,                   -- vig-free probability of player_a from the last odds
  fetched_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slug, source)
);
