-- Tournament name per player match, so the dashboard joins ps_tennis_surfaces live (a surface typed in shows at once).
ALTER TABLE ps_tennis_player_matches ADD COLUMN IF NOT EXISTS tournament text;
CREATE INDEX IF NOT EXISTS ps_tennis_player_matches_tournament ON ps_tennis_player_matches (tournament);
