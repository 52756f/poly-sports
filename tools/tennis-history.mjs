// tennis-history — collects closed Polymarket tennis singles (moneyline) with winner and pre-game price
// into ps_tennis_history, for backtesting and the player profiles. Re-runnable: known slugs are skipped.
// Usage: node --env-file=.env tools/tennis-history.mjs [since=2026-09-01]
// The daily job tennis-players does the same for the last days; this tool is for backfills.
import { sql } from '../lib/db.mjs';
import { collectTennisHistory } from '../lib/tennis-history.mjs';

const r = await collectTennisHistory({ since: process.argv[2] || '2026-09-01' });
console.log(`fertig: ${r.added} neu (${r.void} abgesagt), ${r.withPrice} mit Preis, ${r.noPrice} ohne Preis, HTTP ${JSON.stringify(r.http)}`);
await sql.end();
