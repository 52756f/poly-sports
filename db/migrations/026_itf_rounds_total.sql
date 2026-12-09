-- Number of rounds in the draw of the matched ITF match (2026-12-09): the edge sits in the early quali rounds,
-- the last quali round (Q2 of 2 or Q3 of 3) has none, so Kelly needs to know which quali round is the last.
ALTER TABLE ps_signals        ADD COLUMN IF NOT EXISTS itf_rounds_total smallint;
ALTER TABLE ps_tennis_history ADD COLUMN IF NOT EXISTS itf_rounds_total smallint;
UPDATE ps_signals s SET itf_rounds_total = d.rounds_total FROM ps_itf_draw_matches d WHERE d.match_id = s.itf_match_id AND s.itf_rounds_total IS NULL;
UPDATE ps_tennis_history h SET itf_rounds_total = d.rounds_total FROM ps_itf_draw_matches d WHERE d.match_id = h.itf_match_id AND h.itf_rounds_total IS NULL;
