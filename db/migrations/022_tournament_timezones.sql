-- Local timezone per tournament place (user 2026-12-07: weekday analysis must use local time, not UTC).
-- place = tournament name without level / week number ("M15 Monastir" → "Monastir", "Bogota 2" → "Bogota").
-- Filled by tools/tennis-tournament-tz.mjs (Open-Meteo geocoding, checked against local start hours);
-- source 'manual' rows are never overwritten.
CREATE TABLE IF NOT EXISTS ps_tennis_tournament_tz (
  place       text PRIMARY KEY,
  timezone    text,
  country     text,
  lat         double precision,
  lon         double precision,
  source      text NOT NULL,              -- geocode | geocode-alt (other candidate fits start hours better) | manual | none
  day_share   numeric,                    -- share of exact match starts between 08:00 and 21:00 local
  matches     int,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
