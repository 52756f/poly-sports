-- Trading candidates (user, 2026-12-18): when tennis-scan decides BUY under a strategy earmarked for a real
-- live trial (first case: strategy I, women's ITF favourite 0.75-0.85, age <= 25), it also marks the match here,
-- separate from the ordinary ps_signals paper-mode list, so the dashboard can show "these are up for a live
-- decision" on its own. status starts 'open'; 'discarded'/'live' are for a later dashboard action once real
-- order-placement code exists for tennis (today: no ordering code at all, see jobs/tennis-scan.mjs header).
CREATE TABLE IF NOT EXISTS ps_trading_candidates (
  id bigserial PRIMARY KEY,
  sport text NOT NULL,
  condition_id text NOT NULL,
  strategy text NOT NULL,
  match text NOT NULL,
  pick text NOT NULL,
  price numeric,
  start_time timestamptz,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'discarded', 'live')),
  marked_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sport, condition_id, strategy)
);
