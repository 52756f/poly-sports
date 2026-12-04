-- On-demand job runs requested from the dashboard (e.g. USDC.e → pUSD) + per-run log text for live output.
ALTER TABLE ps_job_runs ADD COLUMN IF NOT EXISTS log text;
ALTER TABLE ps_jobs ADD COLUMN IF NOT EXISTS manual_only boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS ps_job_requests (
  id           bigserial PRIMARY KEY,
  job          text NOT NULL,
  live         boolean NOT NULL DEFAULT true,
  status       text NOT NULL DEFAULT 'pending',   -- pending | running | done | failed
  requested_at timestamptz NOT NULL DEFAULT now(),
  requested_by text,                               -- client IP
  started_at   timestamptz,
  finished_at  timestamptz,
  run_id       bigint,
  summary      text
);
CREATE INDEX IF NOT EXISTS ps_job_requests_open ON ps_job_requests (id) WHERE status IN ('pending', 'running');

-- The converter only runs on demand (user decision 2026-12-04).
UPDATE ps_jobs SET manual_only = true, enabled = false, live = true WHERE name = 'usdce-convert';
