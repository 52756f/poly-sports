// poly-sports — authenticated Polymarket client (orders, redeem). Only the worker may import this:
// it loads .env.trading (PRIVATE_KEY). Never import it from the dashboard.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSecureClient } from '@polymarket/client';
import { privateKey } from '@polymarket/client/viem';
import { builderApiKey } from '@polymarket/client/node';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let clientPromise = null;

export function tradingClient() {
  if (!clientPromise) {
    process.loadEnvFile(path.join(ROOT, '.env.trading'));
    if (!process.env.PRIVATE_KEY) throw new Error('PRIVATE_KEY missing in .env.trading');
    if (!/^0x[0-9a-fA-F]{40}$/.test(process.env.DEPOSIT_WALLET ?? '')) throw new Error('DEPOSIT_WALLET not set');
    const { BUILDER_API_KEY: key, BUILDER_SECRET: secret, BUILDER_PASSPHRASE: passphrase } = process.env;
    // Builder API key: required for gasless relayer transactions (redeem, USDC.e → pUSD) and attributes orders.
    const apiKey = key && secret && passphrase ? builderApiKey({ key, secret, passphrase }) : undefined;
    clientPromise = createSecureClient({ signer: privateKey(process.env.PRIVATE_KEY), wallet: process.env.DEPOSIT_WALLET, apiKey })
      .catch(e => { clientPromise = null; throw e; });   // retry authentication on the next run
  }
  return clientPromise;
}
