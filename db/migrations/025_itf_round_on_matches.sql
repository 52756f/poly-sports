-- Real ITF round on paper signals and on the price history (user 2026-12-09: Kelly sizing in paper mode by segment
-- gender × level × round × price band; only segments with z ≥ 2). Filled from ps_itf_draw_matches by lib/itf-draws.mjs
-- assignRounds (job itf-draws after each run, tools/itf-draws-backfill.mjs at the end). Null = no draw match found
-- (Challenger / WTA 125, or name/tournament not matched).
ALTER TABLE ps_signals         ADD COLUMN IF NOT EXISTS itf_round text, ADD COLUMN IF NOT EXISTS itf_match_id bigint;
ALTER TABLE ps_tennis_history  ADD COLUMN IF NOT EXISTS itf_round text, ADD COLUMN IF NOT EXISTS itf_match_id bigint;
