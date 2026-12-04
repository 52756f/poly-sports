#!/usr/bin/env node
// sync-trades — keeps the shared `trades` ledger (PostgreSQL) complete from Polymarket activity.
// Node port of poly-hub-v1 client/sync-trades.pl, for both wallets (DEPOSIT_WALLET, PROXY_WALLET).
// Reads Polymarket only (no orders, no on-chain transactions); writes only to `trades`.
//
// Passes (same rules as the Perl original):
//   1. BUY    → insert missing positions (id = first buy tx hash, source 'polymarket-sync')
//   2. SELL   → close open rows: exit='exit', exit_price, pnl   (before REDEEM, so sells win)
//   3. REDEEM → close open rows: win / walkover (<75¢ per share) / loss
//   4. RESOLVE→ rows still open whose market is closed: win / loss / cancel (CLOB winner flags)
//
// Worker job: export run({ live, log, days }) → summary string.
// CLI:  node jobs/sync-trades.mjs [days=30] [--dry-run]
//   --dry-run runs everything inside a transaction and rolls it back (shows what would change).
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(ROOT, '.env'));   // never .env.trading: this job needs no keys

const { pm, sleep, withRateLimit, categoryFromText, EXCLUDED_CATEGORIES } = await import('../lib/polymarket.mjs');
const { sql, closeDb } = await import('../lib/db.mjs');

const CLOB = 'https://clob.polymarket.com';
const LOG_FILE = '/mnt/abf24/logs/vps-debian13/poly-sports-worker.log';
let DRY = false;
let log = msg => {
  const line = `[${new Date().toISOString()}] [sync-trades] ${DRY ? '[DRY] ' : ''}${msg}`;
  console.log(line);
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch { /* logging must never stop the sync */ }
};
const counts = {};
const utc = ms => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');   // 'YYYY-MM-DD HH:MM:SS', as in the Perl version
const n = v => (v === null || v === undefined || v === '' ? 0 : Number(v));
const short = s => String(s ?? '').slice(0, 55);

// ── Fetch activity (newest first) until the window ends ───────────────────────
async function fetchActivity(wallet, cutoffMs) {
  const out = [];
  const query = () => pm.listActivity({ user: wallet, type: ['TRADE', 'REDEEM'], pageSize: 100 });
  let page = await withRateLimit(() => query().firstPage());
  for (;;) {
    for (const a of page.items) {
      if (n(a.timestamp) < cutoffMs) return out;
      out.push(a);
    }
    if (!page.hasMore || page.limitReached) return out;
    await sleep(1200);
    const cursor = page.nextCursor;
    page = await withRateLimit(() => query().from(cursor).firstPage());
  }
}

async function fetchClobMarket(conditionId) {
  const r = await fetch(`${CLOB}/markets/${conditionId}`, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) return null;
  return r.json();
}

// ── Passes ────────────────────────────────────────────────────────────────────
async function passBuys(tx, buys) {
  // A position bought in several fills becomes one row: shares and cost summed, price share-weighted.
  const agg = new Map();
  for (const a of buys.sort((x, y) => n(x.timestamp) - n(y.timestamp))) {
    if (!a.conditionId || !a.assetId || !a.transactionHash) continue;
    const k = `${a.conditionId}\0${a.assetId}`;
    const g = agg.get(k) ?? { first: a, shares: 0, cost: 0, priceShares: 0 };
    g.shares += n(a.shares); g.cost += n(a.amount); g.priceShares += n(a.price) * n(a.shares);
    agg.set(k, g);
  }
  let inserted = 0, backfilled = 0, skippedCrypto = 0;
  for (const { first: a, shares, cost, priceShares } of agg.values()) {
    const [byId] = await tx`select market from trades where id = ${a.transactionHash}`;
    if (byId) {
      if (a.slug && !byId.market) backfilled += (await tx`update trades set market = ${a.slug}, token_id = ${a.assetId} where id = ${a.transactionHash} and (market is null or market = '')`).count;
      continue;
    }
    const [dupe] = await tx`select 1 from trades where condition_id = ${a.conditionId} and token_id = ${a.assetId} limit 1`;
    if (dupe) continue;
    const sport = categoryFromText(a.title, a.slug);
    if (EXCLUDED_CATEGORIES.has(sport)) { skippedCrypto++; continue; }
    const row = {
      id: a.transactionHash, condition_id: a.conditionId, token_id: a.assetId, source: 'polymarket-sync',
      sport, market: a.slug ?? '', question: a.title ?? '', outcome_name: a.outcome ?? '', side: 'BUY',
      entry_price: shares > 0 ? +(priceShares / shares).toFixed(6) : n(a.price), shares, size_usd: +cost.toFixed(6),
      filled: true, ts: Math.floor(n(a.timestamp) / 1000), buy_time: utc(n(a.timestamp)),
      market_slug: a.slug ?? null, event_slug: a.eventSlug ?? null,
    };
    const res = await tx`insert into trades ${tx(row)} on conflict do nothing`;
    if (res.count) { inserted++; log(`  BUY  ${row.buy_time}  ${sport.padEnd(8)} ${shares.toFixed(2)} sh @ ${row.entry_price}  ${short(a.title)} [${a.outcome}]`); }
  }
  Object.assign(counts, { buys: inserted });
  log(`BUY: ${inserted} inserted, ${backfilled} market/token backfilled${skippedCrypto ? `, ${skippedCrypto} crypto skipped` : ''}`);
}

async function passSells(tx, sells) {
  // Several partial sells of one position are summed and applied once.
  const agg = new Map();
  for (const a of sells) {
    if (!a.conditionId) continue;
    const k = `${a.conditionId}\0${a.outcome ?? ''}`;
    const g = agg.get(k) ?? { cid: a.conditionId, outcome: a.outcome ?? '', proceeds: 0, shares: 0, last: 0, title: a.title };
    g.proceeds += n(a.amount); g.shares += n(a.shares); g.last = Math.max(g.last, n(a.timestamp));
    agg.set(k, g);
  }
  let closed = 0, noMatch = 0;
  for (const s of agg.values()) {
    const avg = s.shares > 0 ? s.proceeds / s.shares : 0;
    // Match on condition + outcome so the opposite side of the same market is never closed.
    const res = await tx`
      update trades set exit = 'exit',
        exit_price = case when shares > 0 then ${s.proceeds}::numeric / shares else ${avg}::numeric end,
        exit_time = ${utc(s.last)}, pnl = ${s.proceeds}::numeric - coalesce(size_usd, 0)
      where condition_id = ${s.cid} and outcome_name = ${s.outcome} and side = 'BUY' and exit is null and pnl is null`;
    if (res.count) { closed += res.count; log(`  SELL ${utc(s.last)}  proceeds $${s.proceeds.toFixed(2)}  ${short(s.title)} [${s.outcome}]`); }
    else noMatch++;
  }
  counts.sells = closed;
  log(`SELL: ${closed} row(s) closed, ${noMatch} without open match`);
}

async function passRedeems(tx, redeems) {
  let wins = 0, walkovers = 0, losses = 0, noMatch = 0;
  const seen = new Set();
  for (const a of redeems) {
    if (!a.conditionId) continue;
    const outcome = a.outcome ?? '';
    const k = `${a.conditionId}\0${outcome}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const t = utc(n(a.timestamp)), payout = n(a.amount), size = n(a.shares);
    let res, kind;
    if (payout > 0) {
      // Walkover/retirement: Polymarket settles at ~50¢ per share.
      kind = (size > 0 ? payout / size : 1) < 0.75 ? 'walkover' : 'win';
      res = await tx`
        update trades set outcome = ${kind}, exit = 'resolve', exit_price = ${payout}::numeric / nullif(shares, 0),
          exit_time = ${t}, pnl = ${payout}::numeric - coalesce(size_usd, 0)
        where condition_id = ${a.conditionId} and outcome_name = ${outcome} and side = 'BUY' and exit is null and pnl is null`;
    } else {
      kind = 'loss';
      res = await tx`
        update trades set outcome = 'loss', exit = 'resolve', exit_price = 0, exit_time = ${t}, pnl = 0 - coalesce(size_usd, 0)
        where condition_id = ${a.conditionId} and outcome_name = ${outcome} and side = 'BUY' and exit is null and pnl is null`;
    }
    if (res.count) {
      if (kind === 'win') wins += res.count; else if (kind === 'walkover') walkovers += res.count; else losses += res.count;
      log(`  ${kind.toUpperCase().padEnd(8)} ${t}  payout $${payout.toFixed(2)}  ${short(a.title)} [${outcome}]`);
    } else noMatch++;
  }
  counts.redeems = wins + walkovers + losses;
  log(`REDEEM: ${wins} win(s), ${walkovers} walkover(s), ${losses} loss(es), ${noMatch} without open match`);
}

async function passResolve(tx) {
  // Catches positions whose REDEEM event names the wrong outcome or that were never redeemed.
  const open = await tx`select distinct condition_id from trades where side = 'BUY' and exit is null and pnl is null and condition_id like '0x%'`;
  const now = utc(Date.now());
  let wins = 0, losses = 0, cancels = 0, stillOpen = 0;
  for (const { condition_id: cid } of open) {
    const m = await fetchClobMarket(cid).catch(() => null);
    await sleep(250);
    if (!m) { stillOpen++; continue; }
    if (!m.closed) continue;
    const winnerOf = new Map((m.tokens ?? []).map(t => [t.outcome, !!t.winner]));
    if (!winnerOf.size) continue;
    if (![...winnerOf.values()].some(Boolean)) {
      // Cancelled market: refund 50¢ per share; also corrects rows wrongly booked as loss.
      const res = await tx`
        update trades set outcome = 'cancel', exit = 'resolve', exit_price = 0.50, exit_time = ${now},
          pnl = shares * 0.50 - coalesce(size_usd, 0)
        where condition_id = ${cid} and side = 'BUY' and (exit is null or (exit = 'resolve' and outcome = 'loss'))`;
      if (res.count) { cancels += res.count; log(`  RESOLVE CANCEL ${cid.slice(0, 20)} (${res.count} row(s))`); }
      continue;
    }
    const rows = await tx`select id, outcome_name, question from trades where condition_id = ${cid} and side = 'BUY' and exit is null and pnl is null`;
    for (const r of rows) {
      if (!winnerOf.has(r.outcome_name)) { stillOpen++; continue; }
      const won = winnerOf.get(r.outcome_name);
      await (won
        ? tx`update trades set outcome = 'win', exit = 'resolve', exit_price = 1, exit_time = ${now}, pnl = shares - coalesce(size_usd, 0) where id = ${r.id} and exit is null and pnl is null`
        : tx`update trades set outcome = 'loss', exit = 'resolve', exit_price = 0, exit_time = ${now}, pnl = 0 - coalesce(size_usd, 0) where id = ${r.id} and exit is null and pnl is null`);
      if (won) wins++; else losses++;
      log(`  RESOLVE ${won ? 'WIN ' : 'LOSS'} ${short(r.question)} [${r.outcome_name}]`);
    }
  }
  counts.resolved = wins + losses + cancels;
  log(`RESOLVE: ${wins} win(s), ${losses} loss(es), ${cancels} cancel(s), ${stillOpen} still open / unknown (${open.length} open markets checked)`);
}

// ── Main ──────────────────────────────────────────────────────────────────────
class DryRunRollback extends Error {}

async function main(DAYS) {
  const wallets = [process.env.DEPOSIT_WALLET, process.env.PROXY_WALLET].filter(w => /^0x[0-9a-fA-F]{40}$/.test(w ?? ''));
  if (!wallets.length) throw new Error('DEPOSIT_WALLET not set');
  const cutoff = Date.now() - DAYS * 86_400_000;
  log(`sync start: ${wallets.length} wallet(s), last ${DAYS} day(s)`);

  const acts = [];
  for (const w of wallets) {
    const a = await fetchActivity(w, cutoff);
    log(`  ${w.slice(0, 6)}…${w.slice(-4)}: ${a.length} activities`);
    acts.push(...a);
    await sleep(1500);
  }
  const buys = acts.filter(a => a.type === 'TRADE' && a.side === 'BUY');
  const sells = acts.filter(a => a.type === 'TRADE' && a.side === 'SELL');
  const redeems = acts.filter(a => a.type === 'REDEEM');
  log(`fetched: ${buys.length} BUY, ${sells.length} SELL, ${redeems.length} REDEEM`);

  try {
    await sql.begin(async tx => {
      await passBuys(tx, buys);
      await passSells(tx, sells);
      await passRedeems(tx, redeems);
      await passResolve(tx);
      if (DRY) throw new DryRunRollback();
    });
  } catch (e) {
    if (!(e instanceof DryRunRollback)) throw e;
    log('dry run: all changes rolled back');
  }
  log('sync done');
}

export async function run({ live = true, log: logFn, days = 30 } = {}) {
  DRY = !live;
  if (logFn) log = logFn;
  for (const k of Object.keys(counts)) delete counts[k];
  await main(days);
  return `${DRY ? 'Test: ' : ''}${counts.buys ?? 0} Käufe neu, ${counts.sells ?? 0} Verkäufe, ${counts.redeems ?? 0} Einlösungen, ${counts.resolved ?? 0} aufgelöst`;
}

// CLI
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  try {
    console.log(await run({ live: !(args.includes('--dry-run') || args.includes('--dry')), days: Number(args.find(a => /^\d+$/.test(a)) ?? 30) }));
  } catch (e) { log(`ERROR ${e.name}: ${String(e.message).slice(0, 300)}`); process.exitCode = 1; }
  finally { await closeDb(); }
}
