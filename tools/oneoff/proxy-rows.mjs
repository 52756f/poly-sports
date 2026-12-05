// One-off (2026-12-05): remove everything of PROXY_WALLET (user's browser account) from the DB.
// Works only from DEPOSIT_WALLET data: a 'polymarket-sync' trades row whose tx hash (id) and token
// never appear on the deposit wallet came from the proxy wallet. Rows of other sources are left alone.
// Read-only unless --delete is given. Backup: table trades_bak_20261205.
import { listAll, pm, sleep } from '../../lib/polymarket.mjs';
import { sql } from '../../lib/db.mjs';
const DEP = process.env.DEPOSIT_WALLET, PROXY = (process.env.PROXY_WALLET ?? '').toLowerCase();
const DELETE = process.argv.includes('--delete');

// Full activity history of the deposit wallet via the raw Data API v2 (cursor pages).
const txs = new Set(), tokens = new Set();
let cursor = null, pages = 0, complete = false;
for (;;) {
  const url = `https://data-api.polymarket.com/v2/activity?user=${DEP}&limit=500${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
  let j;
  for (let t = 0; t < 5 && !j; t++) {
    const r = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (r.status === 429) { await sleep(10_000 * (t + 1)); continue; }
    if (!r.ok) throw new Error(`activity HTTP ${r.status}`);
    j = await r.json();
  }
  if (!j) throw new Error('activity: rate limited');
  pages++;
  for (const a of j.data ?? []) {
    if (a.transaction_hash) txs.add(a.transaction_hash.toLowerCase());
    if (a.token_id) tokens.add(String(a.token_id));
  }
  if (!j.pagination?.has_more) { complete = true; break; }
  cursor = j.pagination.next_cursor;
  if (!cursor || pages > 200) break;
  await sleep(1200);
}
// Plus every token the deposit wallet holds or held (positions API).
for (const status of ['OPEN', 'CLOSED', 'REDEEMABLE_LOST']) {
  for (const p of await listAll(() => pm.listPositions({ user: DEP, status, pageSize: 100 }), { max: 5000 })) tokens.add(String(p.assetId ?? p.tokenId));
  await sleep(1500);
}
console.log(`deposit wallet: ${pages} activity pages, complete=${complete}, ${txs.size} tx hashes, ${tokens.size} tokens`);
if (!complete) throw new Error('activity history incomplete — refusing to judge rows');

const where = sql`source = 'polymarket-sync' AND NOT dry_run
  AND NOT (lower(id) = ANY(${[...txs]})) AND NOT (coalesce(token_id, '') = ANY(${[...tokens]}))`;
const [sum] = await sql`SELECT count(*)::int n, count(*) FILTER (WHERE exit IS NULL AND pnl IS NULL)::int open,
  min(buy_time) first_buy, max(buy_time) last_buy, round(coalesce(sum(pnl), 0), 2) pnl FROM trades WHERE ${where}`;
const [keep] = await sql`SELECT count(*)::int n FROM trades WHERE source = 'polymarket-sync' AND NOT dry_run AND NOT (${where})`;
console.log('polymarket-sync rows NOT on deposit wallet (→ proxy):', sum);
console.log('polymarket-sync rows on deposit wallet (kept):', keep.n);
const [other] = await sql`SELECT (SELECT count(*)::int FROM ps_wallets WHERE lower(address) = ${PROXY}) wallets,
  (SELECT count(*)::int FROM ps_positions WHERE wallet = ${PROXY}) positions,
  (SELECT count(*)::int FROM ps_closed_positions WHERE wallet = ${PROXY}) closed`;
console.log('ps_* rows of proxy:', other);

if (DELETE) {
  await sql.begin(async tx => {
    const t = await tx`DELETE FROM trades WHERE ${where}`;
    const w = await tx`DELETE FROM ps_wallets WHERE lower(address) = ${PROXY}`;
    const p = await tx`DELETE FROM ps_positions WHERE wallet = ${PROXY}`;
    const c = await tx`DELETE FROM ps_closed_positions WHERE wallet = ${PROXY}`;
    console.log(`deleted: trades ${t.count}, ps_wallets ${w.count}, ps_positions ${p.count}, ps_closed_positions ${c.count}`);
  });
}
await sql.end();
