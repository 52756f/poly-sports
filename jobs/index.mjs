// The one list of all poly-sports jobs. The worker seeds ps_jobs from it (new jobs only);
// after that, enabled / live / every_sec / then_jobs are controlled in the ps_jobs table.
// live: false = DRY. Only the user switches a job to live (exception: sync-trades + redeemer,
// started live on the user's instruction 2026-12-04 — they never buy).
export const JOBS = [
  {
    name: 'redeemer',
    description: 'Gewonnene Positionen der Deposit-Wallet einlösen (pUSD), danach sync-trades',
    every: 60 * 60, live: true, then: ['sync-trades'], timeoutSec: 15 * 60,
    load: () => import('./redeemer.mjs'),
  },
  {
    name: 'sync-trades',
    description: 'trades-Tabelle aus Polymarket-Aktivität aktuell halten (beide Wallets)',
    every: 15 * 60, live: true, then: [], timeoutSec: 10 * 60,
    load: () => import('./sync-trades.mjs'),
  },
  // Polymarket data for the dashboard (read-only, public data; live/DRY makes no difference).
  {
    name: 'positions',
    description: 'Guthaben (pUSD) und offene Positionen beider Wallets → Dashboard',
    every: 5 * 60, live: true, then: [], timeoutSec: 5 * 60,
    load: () => import('./positions.mjs'),
  },
  {
    name: 'pnl',
    description: 'Gewinn-Verlauf (30 Tage) und Gewinn heute der Deposit-Wallet → Dashboard',
    every: 15 * 60, live: true, then: [], timeoutSec: 3 * 60,
    load: () => import('./pnl.mjs'),
  },
  {
    name: 'history',
    description: 'Abgeschlossene Positionen beider Wallets (Polymarket) → Dashboard-Historie',
    every: 30 * 60, live: true, then: [], timeoutSec: 10 * 60,
    load: () => import('./history.mjs'),
  },
  // Scanners: DRY until the user switches them to live (and ordering is built).
  {
    name: 'tennis-scan',
    description: 'Tennis-Einzel auf Polymarket prüfen: Strategie A (Favorit 0,60–0,85) und B (Ranglisten-Modell) → Signale',
    every: 10 * 60, live: false, then: [], timeoutSec: 6 * 60,
    load: () => import('./tennis-scan.mjs'),
  },
  {
    name: 'signals-resolve',
    description: 'Ergebnisse der Scanner-Signale nachtragen (gewonnen/verloren/abgesagt) für die Auswertung',
    every: 10 * 60, live: true, then: [], timeoutSec: 10 * 60,
    load: () => import('./signals-resolve.mjs'),
  },
  {
    name: 'tennis-players',
    description: 'Spielerprofile Tennis: neue abgeschlossene Spiele (inkl. Walkover) holen, Bilanz/Form/Ranking je Spieler neu berechnen',
    every: 3 * 60 * 60, live: true, then: [], timeoutSec: 20 * 60,
    load: () => import('./tennis-players.mjs'),
  },
  {
    name: 'itf-entries',
    description: 'ITF-Zulassungslisten (diese + nächste Woche, Damen + Herren) von world.tennis über browser_hub: WTN, ITF-/WTA-/ATP-Rang je Spieler → Ränge für tennis-scan',
    every: 12 * 60 * 60, live: true, then: [], timeoutSec: 20 * 60,
    load: () => import('./itf-entries.mjs'),
  },
  {
    name: 'itf-draws',
    description: 'ITF-Auslosungen (Quali + Hauptfeld, Einzel) und Spielplan der laufenden Turniere von world.tennis über browser_hub → echte Runde je ITF-Spiel',
    every: 3 * 60 * 60, live: true, then: [], timeoutSec: 30 * 60,
    load: () => import('./itf-draws.mjs'),
  },
  {
    name: 'football-odds',
    description: 'Fußball-Spielpläne und 1X2-Quoten (Pinnacle, Betfair, Bet365) von TheStatsAPI holen – nur Spiele in 12 h, eine Quote pro Spiel, festes Budget',
    every: 60 * 60, live: true, then: ['football-scan'], timeoutSec: 15 * 60,
    load: () => import('./football-odds.mjs'),
  },
  {
    name: 'football-odds-toa',
    description: 'Fußball-Quoten von The Odds API (Gratis-Plan, ~15 Credits/Tag) – nur Spiele in 12 h, die auf Polymarket stehen und noch keine Quote haben',
    every: 60 * 60, live: true, then: ['football-scan'], timeoutSec: 15 * 60,
    load: () => import('./football-odds-toa.mjs'),
  },
  {
    name: 'football-scan',
    description: 'Fußball auf Polymarket prüfen: Strategie A (Favorit 0,50–0,80) und B (Buchmacher-Vorteil ≥ 0,04) → Signale',
    every: 10 * 60, live: false, then: [], timeoutSec: 8 * 60,
    load: () => import('./football-scan.mjs'),
  },
  {
    name: 'usdce-convert',
    description: 'USDC.e auf dem Deposit Wallet in pUSD umwandeln (Collateral Onramp, gasfrei) – nur per Knopf im Dashboard',
    every: 15 * 60, live: true, manualOnly: true, then: [], timeoutSec: 5 * 60,
    load: () => import('./usdce-convert.mjs'),
  },
  {
    name: 'rankings-reminder',
    description: 'Dienstags Erinnerungs-Mail: neue ATP/WTA-Ranglisten hochladen (08:00 und 18:00, nur wenn noch nicht hochgeladen)',
    every: 30 * 60, live: true, then: [], timeoutSec: 2 * 60,
    load: () => import('./rankings-reminder.mjs'),
  },
];
export const jobByName = name => JOBS.find(j => j.name === name);
