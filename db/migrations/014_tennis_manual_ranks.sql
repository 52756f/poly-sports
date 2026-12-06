-- Manually entered tennis rankings for players missing in the ATP/WTA PDF lists (mostly ITF players), entered on the
-- dashboard page "Ranglisten" (user 2026-12-06). An entry is valid for 60 days after entered_at; the newest per
-- (tour, name_key) wins. scale: 'itf' = ITF World Tennis Tour ranking, 'atp_wta' = ATP/WTA ranking (different scales —
-- the ranking model only compares two ranks of the same scale).
CREATE TABLE IF NOT EXISTS ps_tennis_manual_ranks (
  id          serial PRIMARY KEY,
  tour        text NOT NULL CHECK (tour IN ('atp', 'wta')),
  name        text NOT NULL,
  name_key    text NOT NULL,
  rank        int  NOT NULL CHECK (rank BETWEEN 1 AND 9999),
  scale       text NOT NULL CHECK (scale IN ('itf', 'atp_wta')),
  entered_at  timestamptz NOT NULL DEFAULT now(),
  entered_by  text
);
CREATE INDEX IF NOT EXISTS ps_tennis_manual_ranks_key ON ps_tennis_manual_ranks (tour, name_key, entered_at DESC);
