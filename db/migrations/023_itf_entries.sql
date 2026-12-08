-- ITF acceptance lists (user 2026-12-08: "ja bau den job"): job itf-entries reads the ITF calendar and the acceptance
-- list of every ITF World Tennis Tour tournament (this and next week) from world.tennis via browser_hub
-- (TournamentApi/GetCalendar, TournamentApi/GetAcceptanceList). Per player: WTN (worldRating), ITF World Tennis
-- ranking, ATP/WTA rank, junior rank — as of the entry deadline. tennis-scan uses the ranks when the PDF lists and
-- manual entries have none (or to put both players on the ITF scale).
CREATE TABLE IF NOT EXISTS ps_itf_tournaments (
  tournament_key text PRIMARY KEY,           -- e.g. W-ITF-PER-2026-002
  circuit        text NOT NULL,              -- WT = women, MT = men
  name           text NOT NULL,              -- "W15 Lima"
  category       text,                       -- W15, M25, …
  start_date     date,
  end_date       date,
  surface        text,                       -- Clay / Hard / Grass / Carpet (ITF wording)
  indoor         boolean,
  host_nation    text,
  entries        int,                        -- players in the last fetched list
  fetched_at     timestamptz
);

CREATE TABLE IF NOT EXISTS ps_itf_entries (
  tournament_key text NOT NULL REFERENCES ps_itf_tournaments ON DELETE CASCADE,
  player_id      bigint NOT NULL,            -- ITF player id
  tour           text NOT NULL,              -- wta | atp (from the circuit)
  name           text NOT NULL,              -- "Onalee Wagner"
  name_key       text NOT NULL,              -- lib/names.mjs nameKey
  nation         text,
  birth_year     int,
  wtn            numeric,                    -- World Tennis Number singles (40 = beginner … 1 = top)
  itf_rank       int,                        -- ITF World Tennis Ranking
  wta_atp_rank   int,
  junior_rank    int,
  classification text,                       -- MDA main draw, Q qualifying, JR junior reserved, W withdrawn, …
  fetched_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tournament_key, player_id)
);
CREATE INDEX IF NOT EXISTS ps_itf_entries_name ON ps_itf_entries (tour, name_key);
