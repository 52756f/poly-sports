#!/usr/bin/env node
// sync-trades — keeps the shared `trades` ledger (PostgreSQL) in line with Polymarket's own positions
// of the bot's DEPOSIT_WALLET (only that wallet counts — user decision 2026-12-05).
// Reads Polymarket only (no orders, no on-chain transactions); writes only to `trades`.
//
// Rebuilt 2026-12-05: the old event-based port of sync-trades.pl (BUY/SELL/REDEEM passes) lost re-buys,
// booked partial sells as full exits and mixed wallets. Now one row per position (token) is taken
// straight from the Data API positions, which already aggregate every fill, sell and redeem:
//   totalSize = shares bought · avgPrice = average entry · realizedPnl / totalPnl = result.
//
// Rules
//   • One 'polymarket-sync' row per token. id of new rows = 'pos:<token>'; existing rows keep their id.
//     Several sync rows for one token (old re-buy rows) → the oldest is kept and updated, the rest deleted.
//   • A token that already has a row from another source (bots like xai_scalper, manual rows) is left to
//     that source — no sync row is added.
//   • Open position  → shares/size_usd = bought so far, exit/pnl NULL.
//     Closed position → pnl = realized result; outcome win / loss / cancel (settled at 0.50);
//       exit = 'resolve' if the average proceeds per share equal the settlement price, else 'exit' (sold);
//       exit_price = average proceeds per share; exit_time = last event.
//   • Sync rows whose token is not a deposit-wallet position at all are only reported (never deleted).
//   • Crypto positions are skipped (EXCLUDED_CATEGORIES), as before.
//
// Worker job: export run({ live, log }) → summary string.
// CLI:  node jobs/sync-trades.mjs [--dry-run]
//   --dry-run runs everything inside a transaction and rolls it back (shows what would change).
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(ROOT, '.env'));   // never .env.trading: this job needs no keys

const { pm, sleep, listAll, categoryFromText, EXCLUDED_CATEGORIES } = await import('../lib/polymarket.mjs');
const { sql, closeDb } = await import('../lib/db.mjs');
const { dataApiGuard } = await import('../lib/data-api.mjs');

const LOG_FILE = '/mnt/abf24/logs/vps-debian13/poly-sports-worker.log';
let DRY = false;
let log = msg => {
  const line = `[${new Date().toISOString()}] [sync-trades] ${DRY ? '[DRY] ' : ''}${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch { /* logging must never stop the sync */ }
};
const counts = {};
const n = v => (v === null || v === undefined || v === '' ? 0 : Number(v));
const utc = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');   // 'YYYY-MM-DD HH:MM:SS', as before
const short = s => String(s ?? '').slice(0, 55);
const r6 = v => Math.round(v * 1e6) / 1e6;

// ── Fetch all positions of the wallet ────────────────────────────────────────
async function fetchPositions(wallet) {
  const byToken = new Map();
  // Order matters: OPEN (incl. redeemable winners) wins over CLOSED / REDEEMABLE_LOST for the same token.
  for (const status of ['REDEEMABLE_LOST', 'CLOSED', 'OPEN']) {
    const rows = await listAll(() => pm.listPositions({ user: wallet, status, pageSize: 100 }), { max: 10_000 });
    for (const p of rows) byToken.set(String(p.assetId ?? p.tokenId), { ...p, _status: status });
    log(`  ${status}: ${rows.length}`);
    await sleep(1500);
  }
  return byToken;
}

// Target state of the trades row for one position.
function target(p) {
  const shares = n(p.totalSize), avg = n(p.avgPrice);
  const cost = shares * avg;
  const first = n(p.firstEntryAt) || n(p.lastEventAt) || Date.now();
  const row = {
    condition_id: p.conditionId, token_id: String(p.assetId ?? p.tokenId), source: 'polymarket-sync',
    sport: categoryFromText(p.title, p.slug), market: p.slug ?? '', question: p.title ?? '', outcome_name: p.outcome ?? '',
    neg_risk: !!p.negativeRisk, side: 'BUY', entry_price: r6(avg), shares: r6(shares), size_usd: r6(cost), filled: true,
    ts: Math.floor(first / 1000), buy_time: utc(first), market_slug: p.slug ?? null, event_slug: p.eventSlug ?? null,
    exit: null, exit_price: null, exit_time: null, pnl: null, outcome: null,
  };
  const isOpen = p._status === 'OPEN';
  if (!isOpen && shares > 0) {
    const pnl = n(p.totalPnl ?? p.realizedPnl);
    const proceeds = (cost + pnl) / shares;            // average received per share (sell price or payout)
    const settle = n(p.currentPrice);
    const settled = [0, 0.5, 1].some(x => Math.abs(settle - x) < 1e-6);
    row.pnl = r6(pnl);
    row.exit_price = r6(Math.max(0, proceeds));
    row.exit = settled && Math.abs(proceeds - settle) < 0.02 ? 'resolve' : 'exit';
    row.outcome = row.exit === 'resolve' && Math.abs(settle - 0.5) < 1e-6 ? 'cancel' : pnl > 0 ? 'win' : 'loss';
    row.exit_time = utc(n(p.lastEventAt) || Date.now());
  }
  return row;
}

const FIELDS = ['condition_id', 'sport', 'market', 'question', 'outcome_name', 'neg_risk', 'entry_price', 'shares', 'size_usd',
  'ts', 'buy_time', 'market_slug', 'event_slug', 'exit', 'exit_price', 'exit_time', 'pnl', 'outcome'];
const same = (a, b) => (a == null && b == null) || (a != null && b != null &&
  (typeof b === 'number' ? Math.abs(Number(a) - b) < 1e-4 : String(a) === String(b)));

// ── Reconcile ─────────────────────────────────────────────────────────────────
async function reconcile(tx, positions) {
  // Old rows (Perl era) without token_id: match them by market (condition) + outcome to a position first.
  const byCondOutcome = new Map([...positions.values()].map(p => [`${p.conditionId}\0${p.outcome ?? ''}`, String(p.assetId ?? p.tokenId)]));
  let backfilled = 0, dropped = 0;
  for (const r of await tx`SELECT id, condition_id, outcome_name FROM trades WHERE source = 'polymarket-sync' AND NOT dry_run AND token_id IS NULL ORDER BY buy_time NULLS LAST, id`) {
    const token = byCondOutcome.get(`${r.condition_id}\0${r.outcome_name ?? ''}`);
    if (!token) continue;
    // If the position already has a row (sync or another source, which then owns it), this one is a duplicate.
    const [has] = await tx`SELECT 1 FROM trades WHERE NOT dry_run AND side = 'BUY' AND token_id = ${token} LIMIT 1`;
    if (has) { dropped += (await tx`DELETE FROM trades WHERE id = ${r.id}`).count; continue; }
    backfilled += (await tx`UPDATE trades SET token_id = ${token} WHERE id = ${r.id}`).count;
  }
  if (backfilled || dropped) log(`old rows without token_id: ${backfilled} matched to their position, ${dropped} duplicate(s) removed`);
  const existing = await tx`SELECT id, source, token_id, ${tx(FIELDS)} FROM trades WHERE NOT dry_run AND side = 'BUY' AND token_id IS NOT NULL ORDER BY buy_time NULLS LAST, id`;
  const byToken = new Map();
  for (const r of existing) { const l = byToken.get(r.token_id) ?? []; l.push(r); byToken.set(r.token_id, l); }

  const fieldDiffs = {};
  let inserted = 0, updated = 0, merged = 0, unchanged = 0, otherSource = 0, crypto = 0, pnlBefore = 0, pnlAfter = 0;
  for (const [token, p] of positions) {
    const t = target(p);
    if (EXCLUDED_CATEGORIES.has(t.sport)) { crypto++; continue; }
    const rows = byToken.get(token) ?? [];
    const sync = rows.filter(r => r.source === 'polymarket-sync');
    if (!sync.length) {
      if (rows.length) { otherSource++; continue; }               // owned by another source
      await tx`INSERT INTO trades ${tx({ id: `pos:${token}`, ...t })} ON CONFLICT (id) DO NOTHING`;
      inserted++; pnlAfter += t.pnl ?? 0;
      log(`  NEW  ${t.buy_time}  ${t.shares} sh @ ${t.entry_price}  ${t.outcome ?? 'open'}  ${short(t.question)} [${t.outcome_name}]`);
      continue;
    }
    const [keep, ...dupes] = sync;
    for (const d of dupes) { pnlBefore += Number(d.pnl ?? 0); await tx`DELETE FROM trades WHERE id = ${d.id}`; merged++; }
    pnlBefore += Number(keep.pnl ?? 0); pnlAfter += t.pnl ?? 0;
    const diff = FIELDS.filter(f => !same(keep[f], t[f]));
    if (!diff.length) { unchanged++; continue; }
    for (const f of diff) fieldDiffs[f] = (fieldDiffs[f] ?? 0) + 1;
    const set = Object.fromEntries(diff.map(f => [f, t[f]]));
    await tx`UPDATE trades SET ${tx(set)}, updated_at = now() WHERE id = ${keep.id}`;
    updated++;
    if (['shares', 'pnl', 'outcome', 'exit'].some(f => diff.includes(f)))
      log(`  FIX  ${short(t.question)} [${t.outcome_name}]: ${['shares', 'pnl', 'outcome', 'exit'].filter(f => diff.includes(f))
        .map(f => `${f} ${keep[f] ?? '—'} → ${t[f] ?? '—'}`).join(', ')}`);
  }
  // Sync rows that are no deposit-wallet position at all: report only.
  const known = new Set(positions.keys());
  const orphans = existing.filter(r => r.source === 'polymarket-sync' && !known.has(r.token_id));
  for (const o of orphans.slice(0, 20)) log(`  ORPHAN ${o.buy_time}  ${short(o.question)} [${o.outcome_name}] (${o.exit ?? 'open'})`);

  log(`changed fields: ${Object.entries(fieldDiffs).sort((a, b) => b[1] - a[1]).map(([f, c]) => `${f} ${c}`).join(', ')}`);
  Object.assign(counts, { inserted, updated, merged, unchanged, otherSource, crypto, orphans: orphans.length,
    pnlBefore: r6(pnlBefore), pnlAfter: r6(pnlAfter) });
  log(`reconcile: ${inserted} new, ${updated} corrected, ${merged} duplicate row(s) merged, ${unchanged} unchanged, ` +
    `${otherSource} owned by another source, ${crypto} crypto skipped, ${orphans.length} orphan sync row(s); ` +
    `pnl of synced positions ${pnlBefore.toFixed(2)} → ${pnlAfter.toFixed(2)} $`);
}

// ── Main ──────────────────────────────────────────────────────────────────────
class DryRunRollback extends Error {}

async function main() {
  const wallet = process.env.DEPOSIT_WALLET;
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet ?? '')) throw new Error('DEPOSIT_WALLET not set');
  log(`sync start: ${wallet.slice(0, 6)}…${wallet.slice(-4)}`);
  const positions = await fetchPositions(wallet);
  log(`fetched ${positions.size} positions`);
  try {
    await sql.begin(async tx => {
      await reconcile(tx, positions);
      if (DRY) throw new DryRunRollback();
    });
  } catch (e) {
    if (!(e instanceof DryRunRollback)) throw e;
    log('dry run: all changes rolled back');
  }
  log('sync done');
}

async function runJob({ live = true, log: logFn } = {}) {
  DRY = !live;
  if (logFn) log = logFn;
  for (const k of Object.keys(counts)) delete counts[k];
  await main();
  return `${DRY ? 'Test: ' : ''}${counts.inserted ?? 0} neu, ${counts.updated ?? 0} korrigiert, ${counts.merged ?? 0} zusammengeführt, ` +
    `${counts.orphans ?? 0} ohne Position`;
}

// Data-API 429 → shared short pause instead of a failed run (lib/data-api.mjs).
export const run = (opts = {}) => dataApiGuard(opts.log ?? log, () => runJob(opts));

// CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    console.log(await run({ live: !(args.includes('--dry-run') || args.includes('--dry')) }));
  } catch (e) { log(`ERROR ${e.name}: ${String(e.message).slice(0, 300)}`); process.exitCode = 1; }
  finally { await closeDb(); }
}
