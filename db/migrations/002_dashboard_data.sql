-- Polymarket data fetched by the worker (jobs positions / pnl / history), read by the dashboard.
-- Replaces the former JSON files in dashboard/data/.
CREATE TABLE IF NOT EXISTS ps_wallets (
  address    text PRIMARY KEY,
  label      text NOT NULL,                 -- Deposit | Proxy
  pusd       numeric,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Open positions (incl. settled winners not yet redeemed). Replaced as a whole on every positions run.
CREATE TABLE IF NOT EXISTS ps_positions (
  wallet       text NOT NULL,
  asset_id     text NOT NULL,
  condition_id text,
  market       text,
  slug         text,
  event_slug   text,
  category     text,
  outcome      text,
  shares       numeric,
  entry        numeric,
  current      numeric,
  value        numeric,
  cost         numeric,
  pnl          numeric,
  end_date     timestamptz,
  redeemable   boolean NOT NULL DEFAULT false,
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (wallet, asset_id)
);

-- Closed / lost positions as Polymarket reports them (dashboard history). Replaced on every history run.
CREATE TABLE IF NOT EXISTS ps_closed_positions (
  wallet     text NOT NULL,
  asset_id   text NOT NULL,
  closed_at  timestamptz,
  category   text,
  market     text,
  outcome    text,
  shares     numeric,
  entry      numeric,
  exit       numeric,
  cost       numeric,
  pnl        numeric,
  result     text,                          -- WIN | LOSS
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (wallet, asset_id)
);
CREATE INDEX IF NOT EXISTS ps_closed_positions_closed_at ON ps_closed_positions (closed_at DESC);

-- Account PnL per day (Polymarket economic PnL, raw value; the chart makes it relative).
CREATE TABLE IF NOT EXISTS ps_pnl_daily (
  day        date PRIMARY KEY,
  pnl        numeric NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Single values (pnl_today, pnl_total, ...).
CREATE TABLE IF NOT EXISTS ps_metrics (
  key        text PRIMARY KEY,
  value      numeric,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Polymarket event id → category from event tags (cache; never changes for an event).
CREATE TABLE IF NOT EXISTS ps_event_categories (
  event_id   text PRIMARY KEY,
  category   text,                          -- null = tags gave no category
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Dashboard login sessions: only the sha256 of the cookie token is stored.
CREATE TABLE IF NOT EXISTS ps_sessions (
  token_hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
