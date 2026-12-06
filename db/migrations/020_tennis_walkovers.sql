-- Who withdrew in a cancelled (50/50-settled) match (2026-12-06, user: "war aber ein walkover von Abhik Khatry").
-- Polymarket does not say it; the user researches and picks it in the player panel. One row per match.
CREATE TABLE IF NOT EXISTS ps_tennis_walkovers (
  slug          text PRIMARY KEY,
  withdrew_key  text NOT NULL,            -- nameKey of the player who withdrew (the other one got the walkover)
  updated_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    text
);
ALTER TABLE ps_tennis_player_matches ADD COLUMN IF NOT EXISTS wo text;          -- gave (withdrew) / got (walkover win) / null
ALTER TABLE ps_tennis_players ADD COLUMN IF NOT EXISTS withdrawals int NOT NULL DEFAULT 0;
