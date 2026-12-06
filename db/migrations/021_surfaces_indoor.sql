-- Surface list split by indoor/outdoor (2026-12-06, user: "Halle?? Halle Sand oder?"): "Halle" was a place, not a
-- surface. Now: Hart, Hart (Halle), Sand, Sand (Halle), Rasen, Teppich. The old 'Halle' (SofaSport "Hardcourt indoor") → 'Hart (Halle)'.
ALTER TABLE ps_tennis_surfaces DROP CONSTRAINT IF EXISTS ps_tennis_surfaces_surface_check;
UPDATE ps_tennis_surfaces SET surface = 'Hart (Halle)' WHERE surface = 'Halle';
UPDATE ps_tennis_player_matches SET surface = 'Hart (Halle)' WHERE surface = 'Halle';
UPDATE ps_tennis_player_info SET surface = 'Hart (Halle)' WHERE surface = 'Halle';
ALTER TABLE ps_tennis_surfaces ADD CONSTRAINT ps_tennis_surfaces_surface_check
  CHECK (surface IN ('Hart', 'Hart (Halle)', 'Sand', 'Sand (Halle)', 'Rasen', 'Teppich'));
