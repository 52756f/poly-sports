-- rank 0 = "player has no ranking" (user 2026-12-06): hides the player from the list for 60 days; not used by the model.
ALTER TABLE ps_tennis_manual_ranks DROP CONSTRAINT IF EXISTS ps_tennis_manual_ranks_rank_check;
ALTER TABLE ps_tennis_manual_ranks ADD CONSTRAINT ps_tennis_manual_ranks_rank_check CHECK (rank BETWEEN 0 AND 9999);
