// history — closed and lost positions of both wallets as Polymarket reports them → ps_closed_positions.
// Read-only towards Polymarket. Worker job, every 30 min (slow: many pages).
import { pm, sleep, listAll, EXCLUDED_CATEGORIES } from '../lib/polymarket.mjs';
import { sql } from '../lib/db.mjs';
import { dataApiGuard } from '../lib/data-api.mjs';
import { categorize } from '../lib/categorize.mjs';

const num = v => (v === null || v === undefined || v === '' ? null : Number(v));
const iso = v => { if (!v) return null; const d = new Date(/^\d+$/.test(String(v)) ? Number(v) : v); return isNaN(d) ? null : d; };

async function runJob() {
  const rows = [];
  // Only the bot's deposit wallet (PROXY_WALLET = user's browser account, not relevant; user 2026-12-05).
  for (const w of [process.env.DEPOSIT_WALLET].filter(a => /^0x[0-9a-fA-F]{40}$/.test(a ?? ''))) {
    rows.push(...await listAll(() => pm.listPositions({ user: w, status: 'CLOSED', pageSize: 100 }), { max: 10_000 }));
    await sleep(1500);
    // Lost positions that were never redeemed still show as REDEEMABLE with value 0.
    rows.push(...await listAll(() => pm.listPositions({ user: w, status: 'REDEEMABLE_LOST', pageSize: 100 }), { max: 5000 }));
    await sleep(1500);
  }
  const seen = new Set();
  const uniq = rows.filter(p => { const k = `${p.wallet}:${p.assetId}`; if (seen.has(k)) return false; seen.add(k); return true; });
  await categorize(uniq);
  const closed = uniq.filter(p => !EXCLUDED_CATEGORIES.has(p._category)).map(p => {
    const pnl = num(p.totalPnl ?? p.realizedPnl);
    return {
      wallet: p.wallet.toLowerCase(), asset_id: String(p.assetId), closed_at: iso(p.lastEventAt || p.endDate),
      category: p._category, market: p.title, outcome: p.outcome, shares: num(p.totalSize), entry: num(p.avgPrice),
      exit: num(p.currentPrice),
      // totalCostUsdc of a closed position is only the fees (entry cost is 0 after closing) → cost = bought × avg price.
      cost: num(p.totalSize) * num(p.avgPrice), pnl, result: pnl === null ? 'UNKNOWN' : pnl > 0 ? 'WIN' : 'LOSS',
    };
  });
  await sql.begin(async tx => {
    await tx`DELETE FROM ps_closed_positions`;
    for (let i = 0; i < closed.length; i += 500) await tx`INSERT INTO ps_closed_positions ${tx(closed.slice(i, i + 500))}`;
  });
  return `${closed.length} abgeschlossene Positionen`;
}

// Data-API 429 → shared short pause instead of a failed run (lib/data-api.mjs).
export const run = (opts = {}) => dataApiGuard(opts.log ?? console.log, () => runJob(opts));
