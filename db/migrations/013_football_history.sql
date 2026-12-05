-- Closed Polymarket football matches (3 moneyline Yes/No markets) with result and pre-game Yes prices,
-- for backtesting football strategies incl. NO buys (2026-12-05).
CREATE TABLE IF NOT EXISTS ps_football_history (
  slug        text PRIMARY KEY,
  league      text,                      -- event slug prefix (epl, bun, wsl …)
  title       text,
  home        text,
  away        text,
  start_time  timestamptz,
  p_home      numeric,                   -- last Yes price before kickoff: home win / draw / away win
  p_draw      numeric,
  p_away      numeric,
  result      text,                      -- 'home' | 'draw' | 'away'
  fetched_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ps_football_history_start ON ps_football_history (start_time);
