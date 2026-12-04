#!/usr/bin/env node
// Order path check for the deposit wallet.
//   node test/order-check.mjs                    → authenticate + read only (no order)
//   node test/order-check.mjs --place <tokenId>  → ONE postOnly BUY of 5 shares at 0.01 (won't fill), then cancel it
// Never prints keys or API credentials.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(ROOT, '.env'));
process.loadEnvFile(path.join(ROOT, '.env.trading'));

const { createSecureClient, OrderSide } = await import('@polymarket/client');
const { privateKey } = await import('@polymarket/client/viem');

const WALLET = process.env.DEPOSIT_WALLET;
const placeIdx = process.argv.indexOf('--place');
const TOKEN = placeIdx > 0 ? process.argv[placeIdx + 1] : null;
const step = (name, v) => console.log(`✔ ${name}:`, typeof v === 'string' ? v : JSON.stringify(v, (k, x) => (typeof x === 'bigint' ? x.toString() : x)));
const fail = (name, e) => { console.log(`✘ ${name}: ${e?.name}: ${String(e?.message).slice(0, 400)}`); };

let client;
try {
  client = await createSecureClient({ signer: privateKey(process.env.PRIVATE_KEY), wallet: WALLET });
  step('authenticated', 'ok');
} catch (e) { fail('createSecureClient', e); process.exit(1); }

const acct = client.account ?? {};
step('account', { signer: acct.signer, wallet: acct.wallet, walletType: acct.walletType, signerType: acct.signerType });

for (const [name, fn] of [
  ['closed-only mode', () => client.fetchClosedOnlyMode()],
  ['trading approvals', () => client.fetchTradingApprovalsState({ user: WALLET })],
  ['open orders', async () => (await client.listOpenOrders().firstPage()).items.map(o => ({ id: String(o.id).slice(0, 12), side: o.side, price: o.price, size: o.originalSize ?? o.size }))],
]) {
  try { step(name, await fn()); } catch (e) { fail(name, e); }
}

if (TOKEN) {
  let orderId;
  try {
    const res = await client.placeLimitOrder({ assetId: TOKEN, side: OrderSide.BUY, price: 0.01, size: 5, postOnly: true });
    orderId = res.orderId ?? res.orderID ?? res.id;
    step('placed', { orderId: String(orderId).slice(0, 14), status: res.status, success: res.success, error: res.errorMsg ?? res.error });
  } catch (e) { fail('placeLimitOrder', e); }
  if (orderId) {
    try { step('cancelled', await client.cancelOrder({ orderId })); } catch (e) { fail('cancelOrder', e); }
  }
}
// --buy <tokenId> <price>: one REAL limit BUY of 5 shares at <price> (≤ 0.60, so at most 3 pUSD);
// waits for settlement of immediate fills, cancels any unfilled rest.
const buyIdx = process.argv.indexOf('--buy');
if (buyIdx > 0) {
  const token = process.argv[buyIdx + 1], price = Number(process.argv[buyIdx + 2]);
  if (!token || !(price > 0 && price <= 0.6)) { console.log('✘ --buy needs <tokenId> <price ≤ 0.60>'); process.exit(1); }
  let res;
  try {
    res = await client.placeLimitOrder({ assetId: token, side: OrderSide.BUY, price, size: 5 });
    step('placed', { orderId: String(res.orderId ?? res.id).slice(0, 14), status: res.status, ok: res.ok, making: res.makingAmount, taking: res.takingAmount, error: res.errorMsg ?? res.error });
  } catch (e) { fail('placeLimitOrder', e); }
  if (res?.ok !== false && res) {
    try { step('settlement tx', await client.waitForOrderFillSettlement(res)); } catch (e) { fail('waitForOrderFillSettlement', e); }
    const id = res.orderId ?? res.id;
    try { step('order now', await client.fetchOrder({ orderId: id })); } catch (e) { fail('fetchOrder', e); }
    try { const c = await client.cancelOrder({ orderId: id }); step('cancel rest', c); } catch (e) { fail('cancel rest', e); }
  }
}
process.exit(0);
