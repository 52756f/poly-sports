// redeemer — redeems won (settled) positions of the deposit wallet into pUSD, via the SDK
// (gasless relayer). Replaces poly-hub-v1 crons/redeemer.mjs. Runs before sync-trades (chained).
// Only DEPOSIT_WALLET: the proxy/profile wallet's key is not ours.
// Worker job: export run({ live, log }) → summary string. DRY = list only, no transaction.
import { pm, listAll, sleep } from '../lib/polymarket.mjs';
import { sql } from '../lib/db.mjs';
import { dataApiGuard } from '../lib/data-api.mjs';
import { tradingClient } from '../lib/trading.mjs';

const MAX_PER_RUN = 20;

async function runJob({ live = false, log = console.log } = {}) {
  const wallet = process.env.DEPOSIT_WALLET;
  const rows = await listAll(() => pm.listPositions({ user: wallet, status: 'REDEEMABLE', pageSize: 100 }), { max: 500 });
  // Worth something = won (or cancelled at 50¢). Lost positions pay nothing; redeeming them only costs relayer quota.
  const byCondition = new Map();
  for (const p of rows) if (Number(p.currentValue) > 0.001 && p.conditionId) {
    const g = byCondition.get(p.conditionId) ?? { title: p.title, value: 0, tokens: [] };
    g.value += Number(p.currentValue); g.tokens.push(String(p.assetId ?? p.tokenId)); byCondition.set(p.conditionId, g);
  }
  log(`${byCondition.size} redeemable market(s), ${[...byCondition.values()].reduce((a, g) => a + g.value, 0).toFixed(2)} pUSD`);
  if (!byCondition.size) return 'nichts einzulösen';
  if (!live) {
    for (const [cid, g] of byCondition) log(`  DRY would redeem ${g.value.toFixed(2)} pUSD  ${g.title.slice(0, 60)} (${cid.slice(0, 12)}…)`);
    return `Test: ${byCondition.size} Markt/Märkte einlösbar`;
  }

  const client = await tradingClient();
  let ok = 0, total = 0;
  const errors = [];
  for (const [cid, g] of [...byCondition].slice(0, MAX_PER_RUN)) {
    try {
      const handle = await client.redeemPositions({ conditionId: cid });
      const outcome = await handle.wait();
      const tx = outcome?.transactionHash ?? '?';
      // Only the redeemed (winning) tokens — not the losing side of the same market.
      await sql`UPDATE trades SET redeemed = true, updated_at = now() WHERE condition_id = ${cid} AND token_id = ANY(${g.tokens}) AND side = 'BUY'`;
      ok++; total += g.value;
      log(`  redeemed ${g.value.toFixed(2)} pUSD  ${g.title.slice(0, 60)}  tx ${tx}`);
    } catch (e) {
      errors.push(`${g.title.slice(0, 40)}: ${e.name}: ${String(e.message).slice(0, 160)}`);
      log(`  FAILED ${g.title.slice(0, 60)}: ${e.name}: ${String(e.message).slice(0, 200)}`);
    }
    await sleep(2000);
  }
  const summary = `${ok}/${byCondition.size} eingelöst, ${total.toFixed(2)} pUSD`;
  // All failed → error. Partly done → OK with a note, so the chained sync-trades still books the redeemed ones.
  if (errors.length && !ok) throw new Error(`${summary}; ${errors.length} fehlgeschlagen — ${errors[0]}`);
  return errors.length ? `${summary}; ${errors.length} fehlgeschlagen (nächster Lauf versucht es erneut) — ${errors[0]}` : summary;
}

// Data-API 429 → shared short pause instead of a failed run (lib/data-api.mjs).
export const run = (opts = {}) => dataApiGuard(opts.log ?? console.log, () => runJob(opts));
