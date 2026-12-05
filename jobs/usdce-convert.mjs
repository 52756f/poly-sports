// usdce-convert — converts USDC.e on the Deposit Wallet into pUSD (Polymarket collateral) via the Collateral Onramp:
// one gasless relayer transaction from the deposit wallet: USDC.e.approve(ONRAMP, amount) + ONRAMP.wrap(USDC.e, wallet, amount).
// Same contracts/calls as poly-hub-v1 convert_to_pusd.mjs, but with @polymarket/client (prepareGaslessTransaction).
// DRY: only reads balances. LIVE: converts the whole USDC.e balance (min 0.10). Funds stay in the same wallet.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPublicClient, http, encodeFunctionData, parseAbi, formatUnits } from 'viem';
import { polygon } from 'viem/chains';

const USDCE = '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174';
const PUSD = '0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB';
const ONRAMP = '0x93070a847efEf7F70739046A929D47a521F5B8ee';
const MIN = 100_000n;                       // 0.10 USDC.e (6 decimals)
const ERC20 = parseAbi(['function approve(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)']);
const ONRAMP_ABI = parseAbi(['function wrap(address,address,uint256)']);
const rpc = createPublicClient({ chain: polygon, transport: http('https://polygon-bor-rpc.publicnode.com') });
const bal = (token, who) => rpc.readContract({ address: token, abi: ERC20, functionName: 'balanceOf', args: [who] });
const fmt = v => Number(formatUnits(v, 6)).toFixed(2);

// Drives an SDK gasless workflow with the signer (address + signatures only; the relayer pays gas).
async function runWorkflow(wf, signer) {
  let step = await wf.next();
  while (!step.done) {
    const r = step.value;
    switch (r.kind) {
      case 'requestAddress': step = await wf.next(await signer.getAddress()); break;
      case 'signGaslessTypedData': step = await wf.next(await signer.signTypedData(r.payload)); break;
      case 'signGaslessMessage': step = await wf.next(await signer.signMessage(r.payload)); break;
      default: throw new Error(`unexpected workflow step: ${r.kind}`);
    }
  }
  return step.value;   // TransactionHandle
}

export async function run({ live = false, log = console.log } = {}) {
  const wallet = process.env.DEPOSIT_WALLET;
  if (!/^0x[0-9a-fA-F]{40}$/.test(wallet ?? '')) throw new Error('DEPOSIT_WALLET not set');
  const [usdce, pusd] = await Promise.all([bal(USDCE, wallet), bal(PUSD, wallet)]);
  log(`Deposit Wallet ${wallet.slice(0, 6)}…${wallet.slice(-4)}: ${fmt(usdce)} USDC.e, ${fmt(pusd)} pUSD`);
  if (usdce < MIN) return `kein USDC.e zum Umwandeln (${fmt(usdce)} USDC.e, ${fmt(pusd)} pUSD)`;
  if (!live) return `Test: würde ${fmt(usdce)} USDC.e → pUSD umwandeln (pUSD jetzt ${fmt(pusd)})`;

  const { tradingClient } = await import('../lib/trading.mjs');
  const { prepareGaslessTransaction } = await import('@polymarket/client/actions');
  const { privateKey } = await import('@polymarket/client/viem');
  const client = await tradingClient();
  const signer = privateKey(process.env.PRIVATE_KEY);   // loaded from .env.trading by tradingClient()
  const wf = await prepareGaslessTransaction(client, {
    calls: [
      { to: USDCE, data: encodeFunctionData({ abi: ERC20, functionName: 'approve', args: [ONRAMP, usdce] }) },
      { to: ONRAMP, data: encodeFunctionData({ abi: ONRAMP_ABI, functionName: 'wrap', args: [USDCE, wallet, usdce] }) },
    ],
    metadata: 'poly-sports: USDC.e -> pUSD',
  });
  log(`wandle ${fmt(usdce)} USDC.e → pUSD um (approve + wrap, gasfrei über den Relayer)`);
  const handle = await runWorkflow(wf, signer);
  log('Transaktion signiert und gesendet, warte auf Bestätigung …');
  const outcome = await handle.wait();
  const tx = outcome?.transactionHash ?? '?';
  log(`bestätigt: https://polygonscan.com/tx/${tx}`);
  let after = pusd;
  for (let i = 0; i < 6 && after === pusd; i++) { await new Promise(r => setTimeout(r, 5000)); after = await bal(PUSD, wallet); }
  if (after === pusd) return `Transaktion bestätigt (tx ${tx.slice(0, 12)}…), aber pUSD-Stand nach 30 s noch unverändert (${fmt(pusd)}) — bitte später prüfen`;
  return `${fmt(usdce)} USDC.e → pUSD umgewandelt, pUSD ${fmt(pusd)} → ${fmt(after)} (tx ${tx.slice(0, 12)}…)`;
}
