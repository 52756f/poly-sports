-- Hand-kept player blacklist (user, 2026-12-18): exclude a player from tennis-scan's picks
-- entirely (age/walkover-unreliable/etc.) regardless of price/rank. Lives on ps_tennis_player_info
-- like the rest of the Steckbrief — never touched by the tennis-players job, only by the user
-- (SQL or the dashboard checkbox) or Claude on explicit instruction.
ALTER TABLE ps_tennis_player_info ADD COLUMN IF NOT EXISTS blacklisted boolean NOT NULL DEFAULT false;
ALTER TABLE ps_tennis_player_info ADD COLUMN IF NOT EXISTS blacklist_reason text;
