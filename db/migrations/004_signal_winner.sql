-- Actual winner of the market (set by signals-resolve), so SKIP rows can be evaluated too.
ALTER TABLE ps_signals ADD COLUMN IF NOT EXISTS winner text;
CREATE INDEX IF NOT EXISTS ps_signals_unresolved ON ps_signals (start_time) WHERE result IS NULL;
