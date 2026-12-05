-- Closed Polymarket tennis singles (moneyline) with winner and pre-game price, for backtesting strategy B (2026-12-05).
CREATE TABLE IF NOT EXISTS ps_tennis_history (
  slug         text PRIMARY KEY,
  tier         text NOT NULL,            -- atp / wta / itf (slug prefix)
  title        text,
  player_a     text NOT NULL,
  player_b     text NOT NULL,
  token_a      text,
  start_time   timestamptz,              -- gameStartTime; ITF often only a date (00:00)
  start_exact  boolean,                  -- false = start time unknown, pre-game price taken 4 h before close
  closed_at    timestamptz,
  winner       text,                     -- player_a or player_b
  price_a      numeric,                  -- last price of player_a's token before the start
  price_at     timestamptz,
  fetched_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ps_tennis_history_start ON ps_tennis_history (start_time);
