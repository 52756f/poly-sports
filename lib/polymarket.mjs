// poly-sports — the one place that talks to Polymarket (read-only part).
// Trading (orders) will live in a separate module that loads .env.trading.
import { createPublicClient as createPmClient } from '@polymarket/client';
import { createPublicClient as createChainClient, http, erc20Abi, formatUnits } from 'viem';
import { polygon } from 'viem/chains';

export const PUSD = '0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB';
export const POLYGON_RPC = process.env.POLYGON_RPC || 'https://polygon-bor-rpc.publicnode.com';

export const pm = createPmClient();
const chain = createChainClient({ chain: polygon, transport: http(POLYGON_RPC) });

export const sleep = ms => new Promise(r => setTimeout(r, ms));

export const isRateLimit = e => e?.name === 'RateLimitError';

// Wait before retry number `attempt` (0-based): the server's Retry-After if it sent one (capped), else base × (attempt+1).
export function retryDelayMs(err, attempt, baseMs = 10_000, capMs = 120_000) {
  const ra = Number(err?.retryAfter);
  if (Number.isFinite(ra) && ra > 0) return Math.min(ra * 1000, capMs);
  return baseMs * (attempt + 1);
}

// Retry on Polymarket rate limits with growing pauses (SDK already retries briefly).
export async function withRateLimit(fn, { tries = 4, baseMs = 10_000 } = {}) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) {
      if (!isRateLimit(e) || i >= tries - 1) throw e;
      await sleep(retryDelayMs(e, i, baseMs));
    }
  }
}

// Shared Data-API pause (lib/data-api.mjs): skip quietly while 429s are short-lived, fail visibly once they last longer.
export const DATA_API_PAUSE_MS = 5 * 60_000;
export const DATA_API_MAX_SKIP_MS = 60 * 60_000;
export function rateLimitOutcome({ now, since, maxSkipMs = DATA_API_MAX_SKIP_MS }) {
  return since && now - since > maxSkipMs ? 'fail' : 'skip';
}

// Page through a paginated SDK list slowly. Returns ALL items, or throws if that is not possible
// (more than max, or the API's paging limit reached) — callers replace whole tables with the result,
// so a silently truncated list would wipe data.
export async function listAll(makeQuery, { max = 2000, pauseMs = 1200 } = {}) {
  const items = [];
  let page = await withRateLimit(() => makeQuery().firstPage());
  items.push(...page.items);
  while (page.hasMore) {
    if (page.limitReached) throw new Error(`listAll: API paging limit reached after ${items.length} items`);
    if (items.length >= max) throw new Error(`listAll: more than ${max} items — raise max`);
    await sleep(pauseMs);
    const cursor = page.nextCursor;
    page = await withRateLimit(() => makeQuery().from(cursor).firstPage());
    items.push(...page.items);
  }
  return items;
}

export async function pusdBalance(address) {
  const raw = await chain.readContract({ address: PUSD, abi: erc20Abi, functionName: 'balanceOf', args: [address] });
  return Number(formatUnits(raw, 6));
}

// ── Categories ───────────────────────────────────────────────────────────────
const TAG_MAP = [
  [/^tennis$|^atp$|^wta$|^itf/i, 'tennis'],
  [/^soccer$|^football$|premier league|la liga|bundesliga|serie a|ligue 1|nwsl|wsl|champions league|mls/i, 'football'],
  [/^politics$|elections?|geopolitics|^trump$|world leaders/i, 'politics'],
  [/^weather$|temperature|climate/i, 'weather'],
  [/^crypto$|bitcoin|ethereum|solana/i, 'crypto'],   // detected only to be excluded
];

export function categoryFromTags(tags = []) {
  for (const [re, cat] of TAG_MAP) if (tags.some(t => re.test(t.label || '') || re.test(t.slug || ''))) return cat;
  if (tags.some(t => /^sports$/i.test(t.label || ''))) return 'sports';
  return null;
}

// Fallback when tags are not cached yet: guess from title/slug.
export function categoryFromText(title = '', slug = '') {
  const s = `${title} ${slug}`;
  if (/^(atp|wta|itf|challenger)-|\b(ATP|WTA|ITF|Challenger)\b|^[MW]\d{2,3} |^(M|W)\d{2,3}[ :]/.test(title) || /^(atp|wta|itf)-/.test(slug)) return 'tennis';
  if (/highest temperature|lowest temperature|°C|°F|rain|snow/i.test(s)) return 'weather';
  if (/bitcoin|ethereum|\bBTC\b|\bETH\b|solana|\bXRP\b|up or down/i.test(s)) return 'crypto';  // detected only to be excluded
  if (/world cup|fifa|uefa|champions league|europa league|team to advance|bundesliga|premier league|la liga|serie a|ligue 1|borussia|eintracht|real madrid|barcelona|\bFC\b|\bCF\b|\bSC\b|nwsl|\bwsl\b/i.test(s)) return 'football';
  if (/election|president|parliament|senate|congress|coalition|prime minister|chancellor|trump|biden|putin|xi jinping|nomination|out as|government|military|nato|russia|ukraine|israel|iran|yemen|ceasefire|strait of hormuz|\bwar\b|fed |interest rates|tariff/i.test(s)) return 'politics';
  if (/^(epl|lal|bun|sea|fl1|ucl|uel|nwsl|wsl|mls|ere|por|bra|arg|mex|tur|sco)-|\bwin on \d{4}-\d{2}-\d{2}|\bFC\b|\bvs\.? .* (draw|end in a draw)/i.test(s) || / win on 20\d\d-/.test(title)) return 'football';
  return 'other';
}

// Crypto is out of scope for poly-sports: excluded from all dashboard data (user's wish, 2026-12-04).
export const EXCLUDED_CATEGORIES = new Set(['crypto']);
