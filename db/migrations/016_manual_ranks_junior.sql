-- scale 'junior' = ITF World Junior Ranking (or 0 if unknown) for juniors without a pro ranking (user 2026-12-06).
-- Not comparable with pro ranks: kept for evaluating matches with juniors, never used by the ranking model.
ALTER TABLE ps_tennis_manual_ranks DROP CONSTRAINT IF EXISTS ps_tennis_manual_ranks_scale_check;
ALTER TABLE ps_tennis_manual_ranks ADD CONSTRAINT ps_tennis_manual_ranks_scale_check CHECK (scale IN ('itf', 'atp_wta', 'junior'));
