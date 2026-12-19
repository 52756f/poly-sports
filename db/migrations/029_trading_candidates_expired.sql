-- A trading candidate whose match has already ended can never become a live order (user 2026-12-19:
-- "wenn das Spiel vorbei ist kann es kein Trading Kandidat sein"). status gets a new value "expired" for
-- that case, set by signals-resolve once the underlying ps_signals row gets a result; a backfill below
-- closes out the two candidates whose matches already resolved before this fix existed.
ALTER TABLE ps_trading_candidates DROP CONSTRAINT ps_trading_candidates_status_check;
ALTER TABLE ps_trading_candidates ADD CONSTRAINT ps_trading_candidates_status_check
  CHECK (status IN ('open', 'discarded', 'live', 'expired'));

UPDATE ps_trading_candidates c SET status = 'expired'
FROM ps_signals s
WHERE c.status = 'open' AND s.sport = c.sport AND s.condition_id = c.condition_id AND s.result IS NOT NULL;
