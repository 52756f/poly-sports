// positions — pUSD balances and open positions of both wallets → ps_wallets, ps_positions.
// Read-only towards Polymarket (public data). Worker job, every 5 min.
import { pm, sleep, listAll, pusdBalance, EXCLUDED_CATEGORIES } from '../lib/polymarket.mjs';
import { sql } from '../lib/db.mjs';
import { dataApiGuard } from '../lib/data-api.mjs';
import { categorize } from '../lib/categorize.mjs';

const num = v => (v === null || v === undefined || v === '' ? null : Number(v));
const iso = v => { if (!v) return null; const d = new Date(/^\d+$/.test(String(v)) ? Number(v) : v); return isNaN(d) ? null : d; };

async function runJob() {
  // Only the bot's deposit wallet. PROXY_WALLET is the user's browser account — not relevant for the bots (user, 2026-12-05).
  const wallets = [['Deposit', process.env.DEPOSIT_WALLET]].filter(([, a]) => /^0x[0-9a-fA-F]{40}$/.test(a ?? ''));
  const balances = [];
  for (const [label, address] of wallets) balances.push({ address, label, pusd: await pusdBalance(address) });

  const rows = [];
  for (const [, address] of wallets) {
    rows.push(...await listAll(() => pm.listPositions({ user: address, pageSize: 100 }), { max: 5000 }));
    await sleep(1200);
  }
  // Open = still running, or settled winners not yet redeemed. Lost (worth 0) belongs to history.
  const open = rows.filter(p => p.status === 'OPEN' || (p.redeemable && num(p.currentValue) > 0));
  await categorize(open, { lookups: 50 });
  const positions = open.filter(p => !EXCLUDED_CATEGORIES.has(p._category)).map(p => ({
    wallet: p.wallet.toLowerCase(), asset_id: String(p.assetId ?? p.tokenId), condition_id: p.conditionId ?? null,
    market: p.title, slug: p.slug ?? null, event_slug: p.eventSlug ?? null, category: p._category, outcome: p.outcome,
    shares: num(p.currentSize), entry: num(p.avgPrice), current: num(p.currentPrice), value: num(p.currentValue),
    cost: num(p.totalCostUsdc), pnl: num(p.unrealizedPnl), end_date: iso(p.endDate), redeemable: !!p.redeemable,
  }));

  await sql.begin(async tx => {
    for (const b of balances) await tx`
      INSERT INTO ps_wallets (address, label, pusd, updated_at) VALUES (${b.address}, ${b.label}, ${b.pusd}, now())
      ON CONFLICT (address) DO UPDATE SET label = EXCLUDED.label, pusd = EXCLUDED.pusd, updated_at = now()`;
    await tx`DELETE FROM ps_wallets WHERE NOT (address = ANY(${balances.map(b => b.address)}))`;
    await tx`DELETE FROM ps_positions`;
    if (positions.length) await tx`INSERT INTO ps_positions ${tx(positions)}`;
  });
  const dep = balances.find(b => b.label === 'Deposit');
  return `${positions.length} offene Positionen, Deposit ${dep ? dep.pusd.toFixed(2) : '—'} pUSD`;
}

// Data-API 429 → shared short pause instead of a failed run (lib/data-api.mjs).
export const run = (opts = {}) => dataApiGuard(opts.log ?? console.log, () => runJob(opts));
