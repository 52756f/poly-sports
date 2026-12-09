-- ITF draws and order of play (user 2026-12-09: "wir brauchen gesicherte Turnierdaten"). The round inferred from
-- Polymarket results (tools/tennis-rounds.mjs) was wrong: e.g. W15 Antalya has a 3-round quali Sun–Tue, so all
-- Tuesday-morning quali matches counted as main draw. Job itf-draws and tools/itf-draws-backfill.mjs read the real
-- draws from world.tennis (TournamentApi/GetEventFilters, GetDrawsheet, GetOrderOfPlayDays, GetOrderOfPlay).
ALTER TABLE ps_itf_tournaments
  ADD COLUMN IF NOT EXISTS itf_tournament_id bigint,      -- internal id the draw API needs (from GetEventFilters)
  ADD COLUMN IF NOT EXISTS tour_type text,                -- GetEventFilters tourType (N …), also needed by GetDrawsheet
  ADD COLUMN IF NOT EXISTS draws text,                    -- singles draws offered: 'QM', 'M' (no quali) or '' (none / cancelled)
  ADD COLUMN IF NOT EXISTS draws_fetched_at timestamptz,
  ADD COLUMN IF NOT EXISTS draws_done boolean NOT NULL DEFAULT false;   -- main-draw final decided (or cancelled): never fetched again

CREATE TABLE IF NOT EXISTS ps_itf_draw_matches (
  match_id       bigint PRIMARY KEY,                      -- ITF match id
  tournament_key text NOT NULL REFERENCES ps_itf_tournaments ON DELETE CASCADE,
  draw           text NOT NULL,                           -- Q = qualifying, M = main draw (singles only)
  round_no       int NOT NULL,                            -- 1 = first round of this draw
  rounds_total   int NOT NULL,                            -- rounds in this draw (quali 2 or 3, main 5 for a 32 draw)
  round          text NOT NULL,                           -- Q1 Q2 Q3 · R1 R2 QF SF F (lib/itf.mjs roundLabel)
  a_id bigint, a_name text, a_key text, a_entry text, a_seed int,   -- entry: DA direct, Q qualifier, WC, LL, SE, JE, ALT …
  b_id bigint, b_name text, b_key text, b_entry text, b_seed int,
  winner         text,                                    -- 'a' | 'b' | null (not played yet)
  play_status    text,                                    -- TP to be played, IP in progress, PC played, NP not played
  result_status  text,                                    -- RET retired, WO walkover, DEF … (null = normal)
  score          text,                                    -- "7-5 5-7 6-0", tiebreak "7-6(5)"
  play_date      date,                                    -- from the order of play
  court          text,
  schedule       text,                                    -- "Starting at 9:30", "Followed By", "Not Before 12:00"
  order_no       int,                                     -- match number on the court that day
  fetched_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ps_itf_draw_matches_tour ON ps_itf_draw_matches (tournament_key);
CREATE INDEX IF NOT EXISTS ps_itf_draw_matches_keys ON ps_itf_draw_matches (a_key, b_key);
