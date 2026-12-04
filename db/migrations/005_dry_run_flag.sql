-- Explicit paper-mode flag (user, 2026-12-04): DRY rows must never count as real trades / history.
ALTER TABLE ps_signals ADD COLUMN IF NOT EXISTS dry_run boolean NOT NULL DEFAULT true;
UPDATE ps_signals SET dry_run = (mode <> 'LIVE');
-- Shared ledger: real trades = false (all existing rows). Any paper trade written here must set true.
ALTER TABLE trades ADD COLUMN IF NOT EXISTS dry_run boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS trades_dry_run ON trades (dry_run) WHERE dry_run;
