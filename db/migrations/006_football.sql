-- Football: fixtures + bookmaker odds from TheStatsAPI, team aliases, external API budget.

-- Hard budget per external API (after the old bot burned the whole TheStatsAPI month on 2026-12-03).
CREATE TABLE IF NOT EXISTS ps_api_budget (
  api             text PRIMARY KEY,
  day             date NOT NULL DEFAULT current_date,
  calls_today     integer NOT NULL DEFAULT 0,
  daily_cap       integer NOT NULL,
  monthly_reserve integer NOT NULL DEFAULT 0,   -- stop when the monthly quota left drops below this
  quota_limit     integer,
  quota_remaining integer,
  quota_reset     timestamptz,
  blocked_until   timestamptz,                  -- no calls before this time
  last_error      text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ps_api_budget (api, daily_cap, monthly_reserve) VALUES ('thestatsapi', 2000, 5000) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS ps_football_fixtures (
  match_id        text PRIMARY KEY,             -- TheStatsAPI mt_…
  competition_id  text NOT NULL,
  league          text,
  home            text NOT NULL,
  away            text NOT NULL,
  home_id         text,
  away_id         text,
  kickoff         timestamptz NOT NULL,
  status          text,
  odds_available  boolean,
  odds            jsonb,                        -- raw match_odds per bookmaker {opening, last_seen}
  fair_home       numeric, fair_draw numeric, fair_away numeric,   -- vig-free probabilities
  fair_source     text,                         -- pinnacle | betfair-exchange | average
  odds_at         timestamptz,
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ps_football_fixtures_kickoff ON ps_football_fixtures (kickoff);

-- Manual overrides when automatic name matching fails: Polymarket name key → API team name.
CREATE TABLE IF NOT EXISTS ps_team_aliases (
  pm_key     text PRIMARY KEY,
  api_name   text NOT NULL,
  note       text,
  created_at timestamptz NOT NULL DEFAULT now()
);
