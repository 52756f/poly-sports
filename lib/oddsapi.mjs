// The Odds API client (https://the-odds-api.com, v4) with a hard credit budget in ps_api_budget (api 'theoddsapi').
// Free plan: 500 credits/month. /sports and /events are free; /odds costs regions × markets (here 1) unless empty.
// Every paid call is reserved in the DB before it is sent (daily cap, monthly reserve); a call without a
// response is given back. Key: ODDS_API_KEY (or ODDS_API_FREE) in poly-sports/.env.
import { sql } from './db.mjs';
import { BudgetError } from './statsapi.mjs';

const BASE = 'https://api.the-odds-api.com/v4';
const API = 'theoddsapi';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastCall = 0;

async function reserve() {
  const [b] = await sql`
    UPDATE ps_api_budget SET
      calls_today = CASE WHEN day = current_date THEN calls_today ELSE 0 END + 1,
      day = current_date, updated_at = now()
    WHERE api = ${API}
      AND (blocked_until IS NULL OR blocked_until < now())
      AND (day <> current_date OR calls_today < daily_cap)
      AND (quota_remaining IS NULL OR quota_remaining > monthly_reserve)
    RETURNING calls_today`;
  if (b) return;
  const [s] = await sql`SELECT * FROM ps_api_budget WHERE api = ${API}`;
  if (!s) throw new BudgetError('kein Budget-Eintrag für theoddsapi (Migration 009)');
  if (s.blocked_until && s.blocked_until > new Date()) throw new BudgetError(`gesperrt bis ${s.blocked_until.toISOString().slice(0, 16)} UTC`);
  if (s.quota_remaining !== null && s.quota_remaining <= s.monthly_reserve) throw new BudgetError(`Monatskontingent fast leer (${s.quota_remaining} übrig)`);
  throw new BudgetError(`Tageslimit ${s.daily_cap} erreicht`);
}
const refund = () => sql`UPDATE ps_api_budget SET calls_today = calls_today - 1 WHERE api = ${API} AND day = current_date AND calls_today > 0`.catch(() => {});

async function record(headers, error) {
  const rem = headers?.get('x-requests-remaining'), used = headers?.get('x-requests-used');
  const remaining = rem === null || rem === undefined || rem === '' ? null : Math.floor(Number(rem));
  const limit = remaining !== null && used ? remaining + Math.floor(Number(used)) : null;
  await sql`UPDATE ps_api_budget SET quota_remaining = COALESCE(${remaining}, quota_remaining),
      quota_limit = COALESCE(${limit}, quota_limit), last_error = ${error ?? null}, updated_at = now() WHERE api = ${API}`;
}

// GET a path. paid=true → budget reservation first. Returns parsed JSON; null for 404.
export async function oddsGet(path, params = {}, { paid = false } = {}) {
  const key = process.env.ODDS_API_KEY || process.env.ODDS_API_FREE;
  if (!key) throw new BudgetError('ODDS_API_KEY / ODDS_API_FREE fehlt in .env');
  if (paid) await reserve();
  const gap = Date.now() - lastCall;
  if (gap < 1200) await sleep(1200 - gap);       // "space out requests over several seconds"
  lastCall = Date.now();
  const qs = new URLSearchParams({ ...params, apiKey: key });
  let r;
  try { r = await fetch(`${BASE}${path}?${qs}`, { signal: AbortSignal.timeout(20_000) }); }
  catch (e) { if (paid) await refund(); throw e; }
  const body = await r.json().catch(() => null);
  if (r.status === 401 || r.status === 403) {
    // Invalid key or credits used up: stop for 12 h, no retries.
    await record(r.headers, `HTTP ${r.status} ${body?.error_code ?? ''}`.trim());
    await sql`UPDATE ps_api_budget SET blocked_until = now() + interval '12 hours' WHERE api = ${API}`;
    throw new BudgetError(`The Odds API ${r.status}: ${body?.message ?? 'Zugriff verweigert'}`);
  }
  if (r.status === 429) {
    await record(r.headers, 'RATE_LIMITED');
    await sql`UPDATE ps_api_budget SET blocked_until = now() + interval '2 minutes' WHERE api = ${API}`;
    throw new BudgetError('Rate-Limit erreicht');
  }
  await record(r.headers, r.ok || r.status === 404 ? null : `HTTP ${r.status}`);
  // Empty answers cost nothing at the API → give the reserved call back.
  if (paid && r.ok && Array.isArray(body) && !body.length) await refund();
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`The Odds API HTTP ${r.status} ${path}: ${body?.message ?? ''}`);
  return body;
}
