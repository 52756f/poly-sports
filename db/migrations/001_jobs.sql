-- Job control for poly-sports-worker: one row per job, one row per run.
CREATE TABLE IF NOT EXISTS ps_jobs (
  name        text PRIMARY KEY,
  description text,
  enabled     boolean NOT NULL DEFAULT true,
  live        boolean NOT NULL DEFAULT false,   -- false = DRY (no on-chain tx / no DB commit, depending on job)
  every_sec   integer NOT NULL,
  then_jobs   text[]  NOT NULL DEFAULT '{}',    -- run these right after a successful run
  next_run    timestamptz,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ps_job_runs (
  id          bigserial PRIMARY KEY,
  job         text NOT NULL,
  trigger     text NOT NULL,                    -- schedule | chain | manual
  live        boolean NOT NULL,
  started_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  ok          boolean,
  summary     text,
  error       text
);
CREATE INDEX IF NOT EXISTS ps_job_runs_job_started ON ps_job_runs (job, started_at DESC);
