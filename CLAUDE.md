# poly-sports

Project inside /root/polymarket for Polymarket sports markets.

- **Path:** /root/polymarket/poly-sports
- **Stack:** Node.js 24, ES modules. Uses `@polymarket/client` and `viem` from the parent folder (/root/polymarket/node_modules) — no separate install needed.
- **Status:** dashboard on the DB; worker with redeemer, sync-trades, positions, pnl, history; tennis-scan + football-scan in paper mode (2026-12-04).

## ⚠️ Data rule: everything goes through the database
- **All data is stored in and read from PostgreSQL (`DATABASE_URL`, db `polybot`). No intermediate JSON files** — not for scanner output, signals, bot status, positions, trades, KPIs, PnL history, caches or dashboard data. (User decision, 2026-12-04.)
- Scanners/bots write to the DB; the dashboard reads from the DB; the Polymarket collector writes what it fetches into the DB.
- Trades belong in the existing `public.trades` table (the shared ledger; poly-sports rows use `source` = `poly-sports-tennis` / `poly-sports-football`). New data gets its own tables (prefix `ps_`), created via migrations in `poly-sports/db/migrations/`.
- Polymarket stays the source of truth for holdings/values; the DB stores what we fetched plus the "why" (bot, edge, exit reason).
- Only exceptions: configuration and secrets (`.env`, `.env.trading`) and log files.
- **sync-trades is needed (user, 2026-12-04):** port poly-hub-v1 `client/sync-trades.pl` to poly-sports (Node, `@polymarket/client`) as a recurring job that keeps `trades` complete for the deposit wallet: insert BUYs (id = buy tx hash, `source='polymarket-sync'`, skip if `condition_id`+`token_id` exists), record SELLs/exits, REDEEMs and resolutions (win/loss/cancel). The `trades` table stopped being updated on 2026-11-28; the 2 missing open tennis positions were inserted manually on 2026-12-04.

## ⚠️ Polymarket access: only Claude
- **Only Claude talks to Polymarket** (user decision, 2026-12-04): reading APIs (data/gamma/clob), orders, cancels, redeems, wallet operations — always via code that Claude writes and runs in this project (`lib/polymarket.mjs`, `lib/trading.mjs`, worker jobs).
- **Gemini never talks to Polymarket:** no Polymarket API calls, no orders, no wallet/key access, no trading decisions. Gemini (`tools/gemini-research.mjs`, agent `gemini-research`) is only for general internet research (tournaments, rankings, injuries, schedules) and its answers are data for Claude to check, never actions.
- No other AI (Gemini, DeepSeek, xAI/Grok, …) gets `.env.trading`, makes BUY/SKIP decisions or sends anything to Polymarket.

## Goal
Automatic Polymarket trader for **tennis** and **football**, the successor to the sports part of poly-hub-v1 (which runs on another server; on /mnt/abf24 there are only its npm packages and Claude notes in `/mnt/abf24/.claude/projects/-root-poly-hub-v1/memory/` and `-root-polymarket/memory/`).

## Rules carried over from poly-hub-v1
- **Pre-game only:** never trade matches that have already started (in-play is off-limits).
- **Football:** only buy the favourite (highest fair probability), no draws, no underdogs/longshots. Edge = bookie fair probability − Polymarket price, minimum about 0.04.
- **Tennis:** ranking-based model `P(fav) = rank_und^0.35 / (rank_fav^0.35 + rank_und^0.35)`; strategies: big rank gap → buy favourite winner market; small gap → over X.5 sets. Rankings via RapidAPI (matchstat tennis API).
- **No real orders without explicit instruction:** build with DRY_RUN on; the user switches to live trading.
- **Don't start/stop/restart trading services yourself:** present the commands and wait for approval.
- **Polymarket minimum order:** 5 shares per order.
- **Dashboard is not the source of truth:** verify positions against the API/chain before acting.
- Never print API keys, private keys or session tokens.
- **Politics (until 2026-12-31):** the dashboard also shows the remaining politics positions (market, entry, current price, shares, cost, take-profit). Remove the page after the end of the year.

## Reference code
poly-hub-v1 (private GitHub repo `52756f/poly-hub-v1`, local clone deleted 2026-12-05; read files with `gh api repos/52756f/poly-hub-v1/contents/<path>` or clone it into /mnt/abf24/tmp/vps-debian13/ when needed — read-only reference, don't run its services here):
- Tennis scout: `client/auto-scout-tennis.pl` (Gamma API → Pinnacle odds, Elo, surface win rate → xAI Grok decides BUY/SKIP → `buyer.mjs`; `TENNIS_LIVE=true` for real orders)
- Football scout: `client/auto-scout-football.pl` (women's leagues NWSL/WSL) and `client/auto-scout-men-football.pl` (BetExplorer/OddsPortal/Pinnacle 1X2 odds → remove vig → favourite only → hub `orders.create`; `FOOTBALL_DRY_RUN=false` for real orders)
- Odds fetchers: `client/*-odds-fetch.mjs`, `client/*-football-fetch.mjs`
- Dashboard: `client/gui-daemon.pl` + `client/dashboard/`; order hub: Go code in `cmd/` and `internal/`
- Redeemer for won positions: `crons/redeemer.mjs`

## Dashboard template
The poly-sports dashboard should be modelled on the poly-hub-v1 dashboard: `client/dashboard/dashboard.html`, `client/dashboard/js/hub.js`, `client/dashboard/css/`, plus the API routes in `client/gui-daemon.pl` and `client/lib/PolyHub/Dashboard/*.pm`.
It is a template only: not a service and not part of poly-sports. It used to be startable for viewing without data.
(The local clone with its `client/.env` was deleted on 2026-12-05, so the template can no longer be started here; read its files from GitHub.)

## Dashboard design
Dark navy theme (not black), based on the `dashboard-a` skill. Tokens:
`--bg-base #0f1f37` · `--bg-surface #192c46` · `--bg-elevated #263854` · `--border #374863` · `--text #eef2f9` · `--text-2 #b4bfce` · `--muted #7f8da2` · `--accent #43cae7` (cyan) · `--pos #52cd86` · `--neg #f66d67` · `--warn #f3b94c`.
Charts: cyan, green, amber, pink, violet — no plain blue (it disappears on navy).

## Dashboard (built)
- Code: `dashboard/server.mjs` (node:http, read-only API, login), `dashboard/public/` (index.html, app.js, app.css), Tailwind source `dashboard/src/app.css`.
- After changing classes or CSS: `cd dashboard && npm run build:css` (Tailwind 4 from /root/polymarket/node_modules).
- Settings in `poly-sports/.env` (mode 600, loaded by the dashboard): DASHBOARD_PASSWORD, DASHBOARD_PORT=5070, DASHBOARD_HOST=127.0.0.1, POLITICS_UNTIL=2026-12-31, BROWSERHUB_URL/KEY, public addresses WALLET_ADDRESS (signer 0xac2b…bbfd), DEPOSIT_WALLET (active deposit wallet 0x764b…2A0A: pUSD + open positions), PROXY_WALLET (user's browser account 0x0341…51b1 — not used by any job, see "Only the deposit wallet counts").
- Trading secrets in `poly-sports/.env.trading` (mode 600): PRIVATE_KEY, BUILDER_API_KEY/SECRET/PASSPHRASE. Only the future order/trading code may load it — never the dashboard.
- Polymarket access: `@polymarket/client` public client for reads (markets, prices, `listPositions`/`listActivity`/`fetchPortfolioValue` by wallet); pUSD cash = ERC-20 balanceOf on Polygon (pUSD 0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB, RPC https://polygon-bor-rpc.publicnode.com). Data API rate-limits quickly: cache, page slowly. Server IP is not geoblocked (CY).
- Public URL: https://vpsone.abf24.net/dashboard via Caddy (`/etc/caddy/Caddyfile`: `handle_path /dashboard/*` → 127.0.0.1:5070 with `X-Forwarded-Prefix /dashboard`; the site root stays a placeholder). Frontend uses relative paths so it works under the prefix. The server trusts X-Forwarded-* only from 127.0.0.1 and sets `Secure` cookies behind HTTPS.
- **Refresh without rebuild (2026-12-05, user: page looked like it reloaded):** pages render with `el.html = …` (app.js: patches only changed DOM nodes, keeps chart canvases, rendered icons, focused inputs); charts get new data with `update('none')`; the 30-s auto refresh pauses while text is selected or an input has focus. Test: `node dashboard/test/hub-refresh.mjs [page]` (nodes must survive a refresh).
- **Signal lists show only open matches (user 2026-12-06: "sonst ein sinnloser Datenhaufen"):** rows with a `result` (win/loss/void) are hidden in "Nächste Kauf-Signale", "Tennis-Spiele und Signale" and "Fußball-Spiele und Signale" (`unresolved()` in app.js); they stay in "Entschiedene Kaufsignale" and the evaluation. The "läuft" badge shows only for started matches without result, up to 6 h after start.
- Screenshots via browser_hub (no local Chromium): `node dashboard/test/hub-screens.mjs <dir>` — reads `.env` itself (Node parser; don't `source` it in bash, the password has special characters). `dashboard/test/sample-data/` is from the JSON era and no longer used.
- Log: /mnt/abf24/logs/vps-debian13/poly-sports-dashboard.log
- Service: `poly-sports-dashboard.service` (systemd, enabled at boot, Restart=on-failure, sandboxed: writes only to the log dir). After code or `.env` changes: `systemctl restart poly-sports-dashboard` (read-only dashboard, not a trading service).

## Database (PostgreSQL)
- `DATABASE_URL` in `poly-sports/.env` → abf24.net:5432, db `polybot`, user `polyadmin` (PostgreSQL 14, from poly-hub-v1). Port 5432 opened for 193.201.15.123 on 2026-12-04.
- pg_hba only allows SSL; `DATABASE_URL` ends with `?sslmode=require` (encrypted, cert not verified — server cert is self-signed; pin it as CA for verify-full).
- Client: npm `postgres` (porsager) — available at /mnt/abf24/node_modules/poly-hub-v1/postgres; install locally in /root/polymarket if used in production.
- Useful existing tables: `trades` (~2k), `tennis_players` (rankings, max #900), `tennis_daily_buys`, `tennis_shadow_predictions`, `kalshi_tennis_signals`, `fd_matches` (~300k football matches), `football_paper_findings`, weather tables, schema `agent_helsinki`.
- polyadmin can create tables (admin rights) — prefer a dedicated, limited user for poly-sports.

## Orders (tested 2026-12-04)
- `@polymarket/client` `createSecureClient({ signer: privateKey(PRIVATE_KEY), wallet: DEPOSIT_WALLET })` works: signer 0xac2b…bbfd is OWNER of deposit wallet 0x764b…2A0A (walletType 3). Not closed-only.
- Test: postOnly BUY 5 sh @ 0.01 on a tennis market → accepted (`live`), then cancelled. Balance unchanged. Script: `test/order-check.mjs` (read-only by default; `--place <tokenId>` sends one non-filling order and cancels it).
- Real fill tested 2026-12-04: GTC limit BUY 5 sh @ 0.36 (Hersonissos 5 doubles, Kalaitzis/Schinas) → `matched`, settled on-chain (tx 0xce5c3a21…, status ok), position visible, cost 1.8576 pUSD incl. 0.0576 fee. `test/order-check.mjs --buy <tokenId> <price ≤0.60>`.
- So the order path works with the SDK even though `fetchTradingApprovalsState` reports missing approvals (those are for other contracts/workflows) — don't run `setupTradingApprovals` without reason and user approval.

## Jobs: one worker instead of crons (built 2026-12-04)
- **No crons, no separate timers.** All scheduled work runs in `poly-sports-worker.service` (systemd, `jobs/worker.mjs`). Log: /mnt/abf24/logs/vps-debian13/poly-sports-worker.log.
- **The one list of jobs:** `jobs/index.mjs` (name, description, interval, default live, `then` chain, timeout, module). New jobs are seeded into DB table `ps_jobs`; after that `enabled` / `live` / `every_sec` / `then_jobs` are controlled in `ps_jobs`. Every run → `ps_job_runs` (trigger schedule|chain|manual, ok, summary, error).
- `jobs/runner.mjs`: per-job Postgres advisory lock (never runs twice, also vs. manual runs), timeout, run record. Worker runs one job at a time; chained jobs run right after a successful run.
- Manual: `node jobs/run.mjs <job> [--dry-run|--live]`. Migrations: `node db/migrate.mjs` (files in `db/migrations/`, tracked in `ps_migrations`).
- Job module contract: `export async function run({ live, log })` → short German summary string; throw on failure. `live=false` = DRY (no on-chain tx / DB changes rolled back).
- Only the worker may load `.env.trading` (via `lib/trading.mjs`). New money-moving jobs (scanners) start with `live: false`; only the user switches them to live.
- Current jobs (both LIVE on the user's instruction 2026-12-04, they never buy):
  - `redeemer` hourly → then `sync-trades`: redeems won positions of DEPOSIT_WALLET via SDK `client.redeemPositions({ conditionId })` (gasless relayer), marks `trades.redeemed`. Proxy wallet can't be redeemed (not our key). Live redeem not yet exercised (nothing redeemable at start).
  - `sync-trades` every 15 min — **rebuilt 2026-12-05** (old event-based port lost re-buys, booked partial sells as full exits, mixed wallets): reconciles `trades` with the Data API positions of DEPOSIT_WALLET (OPEN / CLOSED / REDEEMABLE_LOST), one `polymarket-sync` row per token (new id `pos:<token>`): shares = totalSize, entry = avgPrice, pnl = totalPnl, outcome win/loss/cancel, exit resolve/exit. Tokens with a row from another source (engine, xai_scalper, manual …) are left to that source; old rows without token_id are matched by condition+outcome or removed as duplicates; sync rows without any position are only reported (28 from Aug 2026). `--dry-run` logs every change (`FIX …`, `changed fields …`). Live rebuild 2026-12-05: 799 rows corrected, 195 duplicates removed, PnL of synced positions +18.67 → −366.75 $; backup `trades_bak_20261205`. History job: `cost` = totalSize × avgPrice (totalCostUsdc of a closed position is only the fees).
- Dashboard page **Jobs** (`GET /api/jobs`, read-only from `ps_jobs`/`ps_job_runs`). The dashboard reads the DB via `lib/db.mjs`.
- **Collector moved into the worker (2026-12-04):** jobs `positions` (5 min since 2026-12-05, was 3 min: fewer Data-API 429s → ps_wallets, ps_positions), `pnl` (15 min → ps_pnl_daily, ps_metrics), `history` (30 min → ps_closed_positions); tag cache ps_event_categories (`lib/categorize.mjs`). Migration `002_dashboard_data.sql`.
- **Dashboard reads only the DB** (no `dashboard/data/`, no collector.mjs; sessions in `ps_sessions` as sha256 hashes). API shapes unchanged, so the frontend did not change. Scanner state comes from jobs `tennis-scan` / `football-scan` in ps_jobs; signals will come from a DB table (`/api/signals` returns [] until then).
- Next: tennis scanner as a worker job (DRY) writing signals to the DB → fills the Tennis tab.
- **Only the deposit wallet counts (user decision 2026-12-05).** PROXY_WALLET (0x0341…51b1) is the user's polymarket.com browser account: what is traded there is irrelevant for the sports and weather bots and must not be in the DB. Jobs `positions`, `history`, `sync-trades` read only DEPOSIT_WALLET; on 2026-12-05 81 proxy rows were removed from `trades` (identified as polymarket-sync rows whose tx hash/token never appear on the deposit wallet, `tools/oneoff/proxy-rows.mjs`; backup `trades_bak_20261205`). Don't read the proxy wallet.

## Audit fixes (2026-12-05, DeepSeek audit verified by Claude)
- `listAll` (lib/polymarket.mjs) returns all items or throws (max reached / API paging limit) — jobs replace whole tables, so a truncated list must never be written. Limits: positions 5000, history 10000/5000, sync-trades 10000.
- runner: lock + connection released if a job fails before it starts; a timed-out job is marked failed and its real end is appended to the run's error later. Worker marks failed dashboard requests as failed.
- redeemer: marks only the redeemed tokens; partial success returns OK with a note (chain to sync-trades still runs), all failed → error.
- statsapi: a call that got no response is given back to the daily budget. signals-resolve: closed market without winner is only `void` after 3 days from start.
- pnl: empty series never overwrites ps_metrics; history: pnl null → result UNKNOWN; mail: .env re-read with override (`util.parseEnv`; `process.loadEnvFile` never overrides).
- Dashboard: login attempts counted before the password check (no parallel bypass); 400/413 for bad/oversized bodies; upload errors only in the log; convert request check+insert atomic; /api/logs reads only the last 256 KB per file; sessions reloaded from ps_sessions every minute (deleting a row there logs the session out).
- Not done (hardening only): unique index on ps_signals (sport, event_slug) for football — the per-job advisory lock already prevents parallel scans.

## Agents / tools
- **Internet research:** subagent `gemini-research` (`~/.claude/agents/gemini-research.md`, model haiku, read-only) runs `node tools/gemini-research.mjs "<question>" [--model X] [--json]` — Gemini with Google Search grounding, answer + sources. Key `GOOGLE_API_KEY`, model `GOOGLE_MODEL` (gemini-3.8-flash) in `poly-sports/.env`. Questions go to Google: never put secrets or personal data in them. Research only — no Polymarket access (see "Polymarket access: only Claude").
- **Worker (simple coding + audits):** subagent `deepseek-worker` (`~/.claude/agents/deepseek-worker.md`, model haiku; tools Bash/Read/Edit/Write/Grep/Glob) runs `node tools/deepseek.mjs --mode code|audit|ask --file <path>... "<task>"` (DeepSeek chat API; `DEEPSEEK_API_KEY`, `DEEPSEEK_MODEL` = deepseek-v4-pro in `.env`; `--model deepseek-flash` for quick/cheap). The tool refuses `.env*`/key files (also via symlink) and any file/task containing a secret value from `.env`/`.env.trading`. The agent applies code with Edit, runs `node --check`, verifies audit findings; no git, no systemctl, no DB writes, no Polymarket, no .env. Claude reviews its changes before commit/restart. Files go to DeepSeek (external) — send only what the task needs. Built 2026-12-05.
- **Log review:** subagent `log-watch` (`~/.claude/agents/log-watch.md`, model haiku, read-only) checks worker/dashboard logs, systemd journal and job runs (`node tools/job-report.mjs [hours]` — read-only report from ps_jobs/ps_job_runs) and reports problems. Never restarts anything, never talks to Polymarket.

## Tennis scanner (step 1 built 2026-12-04)
- Job `tennis-scan` (every 10 min, DRY; no ordering code yet — even if switched to live it runs DRY). Singles only (atp-/wta-/itf- slugs; no doubles, no UTR), pre-game ≥ 30 min, horizon 36 h, spread ≤ 0.04, ≥ 5 shares at best ask (checked on the CLOB book before BUY).
- **Both strategies run in paper mode** (user decision 2026-12-04; "im Papermode ist alles erlaubt" — experiment freely in DRY, LIVE needs approval):
  - A = market favourite (higher price) with ask 0.60–0.85. No rankings needed.
  - B = ranking model `P(a) = rank_b^0.35/(rank_a^0.35+rank_b^0.35)`, buy side with edge ≥ 0.04 and ask 0.25–0.85. Needs rankings.
  - Conflict A vs B → SKIP. Config in `CONFIG` at the top of `jobs/tennis-scan.mjs`.
  - **More paper strategies (2026-12-05, user: "weitere Strategien im Papermode: out of deathzone, ratio limit …", plus a dead-zone control; bands set by the user after the backtest):** defined in `lib/tennis-strategies.mjs` (shared with the dashboard): A favourite 0.60–0.85 · B ranking ^0.35, in ITF not in the underdog dead zones 0.20–0.30 / 0.45–0.50 · C ITF favourite 0.70–0.80 · D ITF favourite 0.50–0.55 or 0.70–0.80, ATP/WTA favourite 0.80–0.95 · E favourite 0.60–0.85 with ≥ 3× better rank · F ITF only, ranking ^1 · Z control: Challenger/WTA 125 favourite 0.50–0.80 (should lose). **ATP/WTA main tour is skipped (user 2026-12-05: "ATP/WTA gleich raus")**: `isMainTour(tier, title)` in `lib/tennis-strategies.mjs` — Challenger/WTA 125 have the same atp-/wta- slugs but plain city titles ("Champaign: …"), tour events have event names (Open, Masters, Swiss Indoors, Finals, Cup, Classic, International, Championships …); checked against all tournament names Aug–Dec 2026. One signal can carry several strategies (`strategy` = "A+C+D"), counted for each. B/F on the underdog vs A → favourite strategies buy; B/F on the underdog without A → B/F buy. **Analysis and data: `docs/tennis-analysis-2026-12-05.md`** (ps_tennis_history, ps_tennis_bookodds, tools/tennis-history.mjs, tools/tennis-backtest.mjs, tools/sofa-itf-test.mjs). Level check (tools/tennis-tiers.mjs, same doc): ATP/WTA tour gives nothing reliable, Challenger favourites slightly overpriced, ITF favourites 0.50–0.60 and 0.70–0.80 ★; tour dropped on 2026-12-05; the other proposals (D 0.50–0.60, G Challenger underdogs, football men out) are deferred — user: "vorläufig lassen wir alles laufen". Key results: ITF underdogs overpriced (dead zones), ATP/WTA favourites 0.50–0.80 slightly overpriced, ranking edge was look-ahead bias (gone on December matches), Polymarket beats Bet365 on ITF.
- **DRY flag in the DB (user, 2026-12-04):** `ps_signals.dry_run` (true for paper signals) and `trades.dry_run` (default false = real). Paper results never go into `trades`/history unless marked `dry_run = true`; every query for real trades/PnL/history must filter `NOT dry_run`. Dashboard history reads only real Polymarket data (`ps_closed_positions`).
- Signals: table `ps_signals` (one row per market; BUY entry stays fixed after the decision, later scans only refresh prices). Shown in the Tennis tab and overview.
- Rankings: uploaded weekly (Tuesdays) as PDF on the dashboard Status page (ATP `singles_entry_numerical.pdf`, WTA `Singles_Numeric.pdf`) → `lib/rankings.mjs` (pdftotext via stdin, port of parse_rankings_pdf.pl) → `ps_tennis_rankings` (+ `ps_ranking_uploads`). Names matched with `lib/names.mjs` `nameKey`. ITF players are matched if they have ATP/WTA ranks. Dashboard write actions: this upload and the USDC.e → pUSD request button (nothing else). The old `tennis_players` table is stale (July).
- Job `signals-resolve` (every 30 min): for signals from 1 h after start up to 14 days, reads the CLOB market; sets `result` (win/loss/void for the pick) and `winner` (also for SKIP rows). Migration 004.
- Evaluation: `GET /api/signals/stats?sport=tennis` → Tennis tab "Auswertung im Papiermodus": per strategy (A incl. A+B, B incl. A+B, only A/B, A+B, per tour) signals, resolved, hit rate vs. Ø price, paper PnL with 5 shares per signal (void = refund 0.50), ROI.
- Running evaluation (2026-12-04, Tennis + Fußball tabs): same endpoint also returns `timeline` (cumulative paper PnL in match-start order: all / A / B → line chart), `decided` (all resolved BUY signals → table "Entschiedene Kaufsignale") and counts `pending` (started, no result yet) / `upcoming`.
- Next: LIVE ordering with limits (only after enough paper results and user approval); football scanner.

## Football scanner (built 2026-12-04, paper mode)
- **TheStatsAPI** (`THESTATSAPI_KEY` in `.env`, docs https://api.thestatsapi.com/llms.txt): fixtures + odds from Pinnacle, Betfair exchange, Bet365, Paddy Power, BetMGM (`/football/matches/{id}/odds`, prices `{opening, last_seen}`), also lineups (~1 h before), injuries, team stats/xG, coverage. Plan: 100,000 calls/month, 120/min.
- **Quota incident:** the old poly-hub bot burned the whole month on 2026-12-03 (old crons are now off). Blocked until **2026-12-12 10:05 UTC**; strategy B starts automatically after that.
- **Hard budget** in table `ps_api_budget` (`lib/statsapi.mjs`): every call is reserved in the DB first; max 2000/day, stop when monthly quota left < 5000, `USAGE_LIMIT_EXCEEDED` → blocked until reset (no retries), per-minute 429 → 2 min pause. Out of budget = job ends OK with "pausiert".
- **User rule (2026-12-04): only matches within 12 h** (earlier odds are inaccurate) and **odds fetched once per match** — once a match has odds it is done (no-odds retry every 2 h).
- Job `football-odds` (hourly, chains `football-scan`): schedules of 27 leagues every 6 h (1 day ahead) → `ps_football_fixtures`; odds → vig-free fair probabilities (Pinnacle, else Betfair exchange, else average).
- Job `football-scan` (every 10 min, DRY, `dry_run = true`): Polymarket soccer events with 3 moneyline markets (home win / draw / away win, Yes/No each), kickoff 30 min–12 h. A = market favourite ask 0.50–0.80; B = bookmaker favourite with fair − ask ≥ 0.02 (paper mode, was 0.04 until 2026-12-05; ask 0.40–0.85, not if the draw is most likely). Never draw/underdog; spread ≤ 0.03, ≥ 5 shares (CLOB book). Signal condition = the picked team's "Will X win?" market; `signals-resolve` counts `Yes` as win. Team matching: `lib/teams.mjs` (port of poly-hub-v1 FootballScout `_norm_team`/`_teams_match`: normalize, Dice bigram ≥ 0.72 for both teams) + kickoff ±3 h; whole-name aliases in DB `ps_team_aliases` (alias → canonical, 118 seeded from poly-hub-v1, add more with source 'manual'). League names from the event slug prefix (`LEAGUE_NAMES`).
- **The Odds API as second odds source (2026-12-05, free plan 500 credits/month):** job `football-odds-toa` (hourly, chains football-scan; `lib/oddsapi.mjs`, key `ODDS_API_FREE` (or `ODDS_API_KEY`) in `.env`). Free `/sports` + `/events` list matches in 12 h → `ps_football_fixtures` (match_id `toa:<id>`, competition_id = sport key); only matches that are also on Polymarket (football rows in `ps_signals`) and still lack odds count; one paid `/odds` call per league (regions=eu, h2h = 1 credit; empty answers free and refunded), max 2 per run (was 4 until 2026-12-05), budget `ps_api_budget` 'theoddsapi' (daily_cap 15, stop below 10 left; 401/403 → 12 h pause). Fair source pinnacle → betfair_ex_eu → average (`fair_source` 'toa:…'). DRY = free calls only. No NWSL/WSL in The Odds API (UWCL and Frauen-Bundesliga yes).
- **NO buys checked and rejected (user 2026-12-05: "lass es so"):** backtest on 3,629 closed Polymarket matches (`ps_football_history`, `tools/football-history.mjs`, `tools/football-backtest.mjs`, `docs/football-no-analysis-2026-12-05.md`): Polymarket prices football almost exactly; NO on the favourite when a draw is likely / no clear favourite ≈ 0 %, NO on the underdog −3 %, NO draw at 0.15–0.20 +3.5 % (z 1.6, not significant, fees would eat it). Women's favourites 0.50–0.80: +22 % (51, z 2.1).
- Past real football trades (trades table): entry 0.50–0.70 → 53 trades, 72 % hit, +143 $; below 0.50 → −78 $.
- **Women's football did best (user, checked 2026-12-04, real trades `sport = 'wfootball'`):** 24 trades, 79 % hit, Ø price 0.67, +46.92 $ on 109 $ (ROI 43 %); WSL 9/9, NWSL 4/5, UWCL 6/10. Men (`sport = 'football'`): 179 trades, 49 % hit, ROI 6 % — losses came from draws (38 trades, −74 $) and prices < 0.50; men's favourites 0.50–0.80 without draws were also good (55, 69 %, ROI 49 %). So the edge is mostly "favourite 0.50–0.80, never draw", women hit more often.
- Polymarket women's football codes (from gamma `/sports`, soccer tag 100350, checked 2026-12-04; list `WOMEN_LEAGUES` in `jobs/football-scan.mjs`): `wwcquefa` UEFA Women's WC qualifying (https://polymarket.com/sports/wwcquefa/games), `weuq` / `weuc` Women's Euro qualifying / Euro, `uwec` UEFA Women's Europa Cup, `uwcl`, `wsl`, `wsl2`, `nwsl`, `fifaw`, `u20wwc`, `aseanw`. (`*wq` codes like afwq/aswq/nawq/sawq/icwq are men's WC qualifiers; there is no `uwnl`/`wnfl` code.) They carry the `soccer` tag (no separate women's tag), so football-scan already scans them. Dashboard Fußball tab has rows "Frauen"/"Männer" (`WOMEN` regex in `dashboard/server.mjs`: league name with "Frauen" or one of these codes).

## SofaSport (RapidAPI, 2026-12-05)
- Key `RAPIDAPI_KEY`, host `SOFASPORT_HOST` in `.env`. Basic plan: 200 requests/month free, **every request beyond is billed ($0.002)** and every request counts (also errors). Client `lib/sofasport.mjs` with hard budget `ps_api_budget` 'sofasport' (migration 011): reserved and counted down before sending, stop at ≤ 10 left, header `x-ratelimit-requests-remaining` sets the real value; reset ~5th of the month.
- Tennis: ITF Men category 785, ITF Women 213 (`/v1/events/schedule/category`), pre-match odds of finished events via `/v1/events/odds/all` (Bet365, market "Home/Away"). Used once for the ITF test (Polymarket was more accurate) — user buys access only if the data is useful.

## USDC.e → pUSD converter (built + tested 2026-12-04)
- Job `usdce-convert` (`jobs/usdce-convert.mjs`), **on demand only** (user decision 2026-12-04; `ps_jobs.manual_only`, not scheduled): converts the whole USDC.e balance of DEPOSIT_WALLET (min 0.10) into pUSD via the Collateral Onramp — one gasless relayer tx from the deposit wallet: `USDC.e.approve(ONRAMP)` + `ONRAMP.wrap(USDC.e, wallet, amount)` (same as poly-hub-v1 `convert_to_pusd.mjs`), built with `prepareGaslessTransaction` from `@polymarket/client/actions`. Funds stay in the same wallet.
- Addresses: USDC.e 0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174, pUSD 0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB, Onramp 0x93070a847efEf7F70739046A929D47a521F5B8ee.
- **Dashboard button** (Status page, card "USDC.e → pUSD"): shows USDC.e/pUSD of the deposit wallet (read on-chain via public RPC), button `POST /api/convert` only queues a row in `ps_job_requests`; the worker picks it up within ~2 s and runs the job LIVE with the trading key (the dashboard never loads `.env.trading`). The card polls `GET /api/convert` and shows the run log live.
- Generic: any job can be requested via `ps_job_requests` (job, live) — worker runs it even if disabled/manual-only (trigger `dashboard`). Every run stores its log lines in `ps_job_runs.log` (flushed every 1.5 s). Migration 008.
- Tested live 2026-12-04: 1.00 USDC.e → pUSD 4.97 → 5.97 (tx 0x0793de5c12…). Manual: `node jobs/run.mjs usdce-convert --live`.
- **Gasless transactions need the builder API key:** `lib/trading.mjs` passes `apiKey: builderApiKey({BUILDER_API_KEY/SECRET/PASSPHRASE})` from `@polymarket/client/node` (without it: "Gasless transactions require a Relayer API Key or Builder API Key"). This also fixes the redeemer's live redeem path (not yet exercised before 2026-12-04).

## Tuesday ranking reminder (built 2026-12-04)
- Job `rankings-reminder` (every 30 min, live): on Tuesdays (Europe/Vienna) sends a mail at 08:00 — and again at 18:00 — if ATP and/or WTA were not uploaded that Tuesday. One mail per slot (key `rankings_reminder_YYYYMMDD_H` in ps_metrics).
- Mail via SMTP of the user's own domain (user decision): `lib/mail.mjs` (nodemailer, installed in /root/polymarket), settings in `poly-sports/.env`: `SMTP_HOST`, `SMTP_PORT` (587 STARTTLS / 465 SSL), `SMTP_USER`, `SMTP_PASS`; optional `MAIL_TO` (default = SMTP_USER, user decision) and `MAIL_FROM`. `.env` is re-read per send (no restart needed). Test: `node tools/send-test-mail.mjs`. Until set, the job reports "Mail nicht möglich: … fehlt".
- Ranking lookup in tennis-scan uses `rankIndex` (lib/names.mjs): exact name key, else unique match where all name parts of one name appear in the other (middle names, e.g. "Stefan Haita" ↔ "Stefan Horia Haita").

## Wetter-Scalper tab (ScalperV2, 2026-12-04)
- Separate project **/root/scalperv2** (see its CLAUDE.md): weather scalper V2, own service `scalperv2-worker`, tables `sv2_*` in the same DB. Paper mode, no order code. When LIVE it uses the same wallet as poly-sports (user decision).
- Dashboard tab **Wetter-Scalper** (`#scalper`): `GET /api/scalper` reads `sv2_status`, `sv2_decisions`, `sv2_positions`, `sv2_collapses` (read-only). Screenshot list in `dashboard/test/hub-screens.mjs` includes `scalper`.

## Git
- Private repo `git@github.com:52756f/poly-sports.git` (branch main, since 2026-12-04). `.gitignore` excludes `.env*` (secrets), `node_modules`, logs. The DB is not in git — it is backed up on the remote DB server (abf24.net), no local backup needed (user, 2026-12-04).
