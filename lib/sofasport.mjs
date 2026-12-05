// SofaSport client (RapidAPI, host SOFASPORT_HOST, key RAPIDAPI_KEY in poly-sports/.env) with a hard budget in
// ps_api_budget (api 'sofasport'). Basic plan: 200 requests/month, every request beyond is billed — and RapidAPI
// counts every request, also errors (a 422 cost one). So: each call is reserved first and quota_remaining is
// lowered before sending (no refunds); the x-ratelimit-requests-remaining header then sets the real value.
// Stops when quota_remaining ≤ monthly_reserve (10) or the daily cap is reached. Max 5 requests/s.
import { sql } from './db.mjs';
import { BudgetError } from './statsapi.mjs';

const API = 'sofasport';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastCall = 0;

async function reserve() {
  const [b] = await sql`
    UPDATE ps_api_budget SET
      calls_today = CASE WHEN day = current_date THEN calls_today ELSE 0 END + 1,
      quota_remaining = quota_remaining - 1, day = current_date, updated_at = now()
    WHERE api = ${API}
      AND (blocked_until IS NULL OR blocked_until < now())
      AND (day <> current_date OR calls_today < daily_cap)
      AND quota_remaining IS NOT NULL AND quota_remaining > monthly_reserve
    RETURNING quota_remaining`;
  if (b) return;
  const [s] = await sql`SELECT * FROM ps_api_budget WHERE api = ${API}`;
  if (!s) throw new BudgetError('kein Budget-Eintrag für sofasport (Migration 011)');
  if (s.blocked_until && s.blocked_until > new Date()) throw new BudgetError(`SofaSport gesperrt bis ${s.blocked_until.toISOString().slice(0, 16)} UTC`);
  if (s.quota_remaining === null || s.quota_remaining <= s.monthly_reserve) throw new BudgetError(`SofaSport-Monatskontingent leer (${s.quota_remaining} übrig, Reserve ${s.monthly_reserve})`);
  throw new BudgetError(`SofaSport-Tageslimit ${s.daily_cap} erreicht`);
}

// GET /v1/... with query params. Returns the parsed body's `data` (or the body). Throws BudgetError when out of budget.
export async function sofaGet(path, params = {}) {
  const key = process.env.RAPIDAPI_KEY, host = process.env.SOFASPORT_HOST || 'sofasport.p.rapidapi.com';
  if (!key) throw new BudgetError('RAPIDAPI_KEY fehlt in .env');
  await reserve();
  const gap = Date.now() - lastCall;
  if (gap < 300) await sleep(300 - gap);
  lastCall = Date.now();
  const r = await fetch(`https://${host}${path}?${new URLSearchParams(params)}`,
    { headers: { 'x-rapidapi-key': key, 'x-rapidapi-host': host }, signal: AbortSignal.timeout(30_000) });
  const rem = r.headers.get('x-ratelimit-requests-remaining'), lim = r.headers.get('x-ratelimit-requests-limit');
  const reset = r.headers.get('x-ratelimit-requests-reset');
  const body = await r.json().catch(() => null);
  await sql`UPDATE ps_api_budget SET
      quota_remaining = COALESCE(${rem === null ? null : Number(rem)}, quota_remaining),
      quota_limit = COALESCE(${lim === null ? null : Number(lim)}, quota_limit),
      quota_reset = COALESCE(${reset === null ? null : new Date(Date.now() + Number(reset) * 1000)}, quota_reset),
      last_error = ${r.ok ? null : `HTTP ${r.status} ${path}`}, updated_at = now()
    WHERE api = ${API}`;
  if (r.status === 401 || r.status === 403) {
    await sql`UPDATE ps_api_budget SET blocked_until = now() + interval '12 hours' WHERE api = ${API}`;
    throw new BudgetError(`SofaSport ${r.status}: ${body?.message ?? 'Zugriff verweigert'}`);
  }
  if (r.status === 429) {
    await sql`UPDATE ps_api_budget SET blocked_until = now() + interval '1 minute' WHERE api = ${API}`;
    throw new BudgetError('SofaSport Rate-Limit');
  }
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`SofaSport HTTP ${r.status} ${path}: ${JSON.stringify(body)?.slice(0, 200)}`);
  return body?.data ?? body;
}
