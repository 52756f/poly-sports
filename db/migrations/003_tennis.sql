-- Tennis rankings (uploaded weekly as PDF via the dashboard) and scanner signals (tennis + football later).
CREATE TABLE IF NOT EXISTS ps_tennis_rankings (
  tour        text NOT NULL,                -- atp | wta
  name_key    text NOT NULL,                -- normalized name for matching (see lib/names.mjs)
  name        text NOT NULL,
  rank        integer NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tour, name_key)
);
CREATE INDEX IF NOT EXISTS ps_tennis_rankings_rank ON ps_tennis_rankings (tour, rank);

CREATE TABLE IF NOT EXISTS ps_ranking_uploads (
  id          bigserial PRIMARY KEY,
  tour        text NOT NULL,
  filename    text,
  players     integer NOT NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  uploaded_by text                          -- client IP
);

-- One row per market (match); updated on every scan until the start. Once a BUY is decided,
-- the entry fields (pick, pm_price, model_prob, edge, strategy, decided_at) stay fixed.
CREATE TABLE IF NOT EXISTS ps_signals (
  id           bigserial PRIMARY KEY,
  sport        text NOT NULL,               -- tennis | football
  condition_id text NOT NULL,
  event_slug   text,
  market_slug  text,
  tier         text,                        -- tennis: atp | wta | itf; football: league
  match        text,
  start_time   timestamptz,
  player_a     text, player_b text,
  token_a      text, token_b text,
  rank_a       integer, rank_b integer,
  ask_a        numeric, ask_b numeric,       -- best ask per side (last scan)
  bid_a        numeric, bid_b numeric,
  favourite    text,                         -- market favourite (higher price)
  pick         text,                         -- side the decision is about
  pick_token   text,
  model_prob   numeric,                      -- model probability of pick (null = no model)
  pm_price     numeric,                      -- ask of pick at decision / last scan
  spread       numeric,
  depth        numeric,                      -- shares available at the best ask of pick
  edge         numeric,                      -- model_prob - pm_price
  strategy     text,                         -- A (favourite) | B (ranking model) | A+B
  decision     text NOT NULL,                -- BUY | SKIP
  reason       text,
  mode         text NOT NULL DEFAULT 'DRY',  -- DRY | LIVE
  decided_at   timestamptz,                  -- when BUY was decided
  order_id     text,
  first_seen   timestamptz NOT NULL DEFAULT now(),
  last_seen    timestamptz NOT NULL DEFAULT now(),
  result       text,                         -- win | loss | void (set by signals-resolve)
  resolved_at  timestamptz,
  UNIQUE (sport, condition_id)
);
CREATE INDEX IF NOT EXISTS ps_signals_sport_start ON ps_signals (sport, start_time DESC);
