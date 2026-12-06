-- Hand-kept player data (2026-12-06, user: "jeder spieler braucht einen steckbrief den man erweitern und vervollständigen kann",
-- "die walkover kann ich manuell recherchieren"). Typed in on the dashboard; the job tennis-players never touches these tables.

CREATE TABLE IF NOT EXISTS ps_tennis_player_info (
  player_key  text PRIMARY KEY,           -- lib/names.mjs nameKey
  name        text NOT NULL,
  country     text,
  born        int CHECK (born IS NULL OR born BETWEEN 1960 AND 2020),
  hand        text,                       -- rechts / links
  backhand    text,                       -- einhändig / beidhändig
  surface     text,                       -- Lieblingsbelag
  status      text,                       -- e.g. "verletzt (Knie) seit 11/2026"
  notes       text,
  extra       jsonb NOT NULL DEFAULT '[]', -- own fields: [{ "k": "Trainer", "v": "…" }, …]
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text
);

-- A note per player and match, e.g. the researched reason of a walkover ("Rückzug: Rücken") or a retirement.
CREATE TABLE IF NOT EXISTS ps_tennis_match_notes (
  player_key  text NOT NULL,
  slug        text NOT NULL,
  note        text NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text,
  PRIMARY KEY (player_key, slug)
);

-- Opponent key (link to the opponent's profile) and court surface per match (user 2026-12-06: "winrate auf surface").
ALTER TABLE ps_tennis_player_matches ADD COLUMN IF NOT EXISTS opp_key text;
ALTER TABLE ps_tennis_player_matches ADD COLUMN IF NOT EXISTS surface text;
ALTER TABLE ps_tennis_players ADD COLUMN IF NOT EXISTS surfaces jsonb;   -- { "Sand": { "w": 5, "l": 2 }, … }

-- Surface per tournament (title part before the colon, e.g. "M15 Monastir"): Polymarket has none. Filled from
-- SofaSport schedules (groundType) where we have them, the rest typed in on the dashboard. A weekly ITF event at
-- the same place keeps its name, so one entry covers many matches; a manual entry wins over SofaSport.
CREATE TABLE IF NOT EXISTS ps_tennis_surfaces (
  tournament  text PRIMARY KEY,
  surface     text NOT NULL CHECK (surface IN ('Hart', 'Halle', 'Sand', 'Rasen')),
  source      text NOT NULL,              -- sofasport / manuell
  updated_at  timestamptz NOT NULL DEFAULT now(),
  updated_by  text
);
