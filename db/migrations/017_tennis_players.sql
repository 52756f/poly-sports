-- Tennis player profiles (2026-12-06, user: "players table der mitschreibt … win, loss, walkover … Formverlauf",
-- "papermode sammelt auch wichtige daten", "ein players profile"). Rebuilt by the job tennis-players.

-- Cancelled matches (walkover / withdrawn, settled 50/50) are now kept in the history too.
ALTER TABLE ps_tennis_history ADD COLUMN IF NOT EXISTS void boolean NOT NULL DEFAULT false;

-- One row per player and match, from ps_tennis_history (all closed Polymarket singles)
-- and ps_signals (our scans, incl. SKIP: ranks at decision time).
CREATE TABLE IF NOT EXISTS ps_tennis_player_matches (
  player_key  text NOT NULL,             -- lib/names.mjs nameKey
  slug        text NOT NULL,             -- event slug
  start_time  timestamptz,
  tier        text,                      -- atp / wta / itf
  level       text,                      -- M15, W35 … / Challenger / WTA 125 / ATP / WTA
  player      text NOT NULL,
  opponent    text NOT NULL,
  result      text NOT NULL CHECK (result IN ('win', 'loss', 'void')),
  price       numeric,                   -- this player's price before the start (null for void)
  rank        int,                       -- this player's rank when we scanned (signals only)
  opp_rank    int,
  source      text NOT NULL,             -- history / signal / both
  PRIMARY KEY (player_key, slug)
);
CREATE INDEX IF NOT EXISTS ps_tennis_player_matches_time ON ps_tennis_player_matches (player_key, start_time DESC);

CREATE TABLE IF NOT EXISTS ps_tennis_players (
  player_key   text PRIMARY KEY,
  name         text NOT NULL,            -- most recent spelling
  gender       text,                     -- m / w (from tier / ITF level)
  matches      int NOT NULL,             -- decided matches
  wins         int NOT NULL,
  losses       int NOT NULL,
  voids        int NOT NULL,             -- walkover / withdrawn
  exp_wins     numeric,                  -- Σ pre-game price over decided matches with a price
  priced       int,                      -- decided matches with a price
  form         text,                      -- last 10, newest first: S win, N loss, A void
  streak       int,                       -- +n wins / −n losses in a row (voids skipped)
  first_match  timestamptz,
  last_match   timestamptz,
  levels       text,                      -- e.g. "M15 12 · M25 3"
  rank         int,                       -- current: PDF list, else manual entry, else last scan
  rank_source  text,
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ps_tennis_players_last ON ps_tennis_players (last_match DESC);
