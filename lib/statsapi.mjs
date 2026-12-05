// TheStatsAPI client (football fixtures + bookmaker odds) with a hard budget kept in ps_api_budget.
// Every call is counted in the DB *before* it is sent. No call when: blocked_until in the future,
// daily cap reached, or monthly quota left below the reserve. USAGE_LIMIT_EXCEEDED → blocked until reset, no retry.
// Reason: the old poly-hub bot burned the whole monthly quota in one day (2026-12-03).
import { sql } from './db.mjs';

const BASE = 'https://api.thestatsapi.com/api';
const API = 'thestatsapi';
let lastCall = 0;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class BudgetError extends Error {}

// Reserve one call in the DB, or throw BudgetError.
async function reserve() {
  const [b] = await sql`
    UPDATE ps_api_budget SET
      calls_today = CASE WHEN day = current_date THEN calls_today ELSE 0 END + 1,
      day = current_date, updated_at = now()
    WHERE api = ${API}
      AND (blocked_until IS NULL OR blocked_until < now())
      AND (day <> current_date OR calls_today < daily_cap)
      AND (quota_remaining IS NULL OR quota_remaining > monthly_reserve
           OR (quota_reset IS NOT NULL AND quota_reset < now()))
    RETURNING calls_today`;
  if (b) return;
  const [s] = await sql`SELECT * FROM ps_api_budget WHERE api = ${API}`;
  if (!s) throw new BudgetError('kein Budget-Eintrag für thestatsapi');
  if (s.blocked_until && s.blocked_until > new Date()) throw new BudgetError(`gesperrt bis ${s.blocked_until.toISOString().slice(0, 16)} UTC`);
  if (s.day?.toISOString?.().slice(0, 10) === new Date().toISOString().slice(0, 10) && s.calls_today >= s.daily_cap) throw new BudgetError(`Tageslimit ${s.daily_cap} erreicht`);
  throw new BudgetError(`Monatskontingent fast leer (${s.quota_remaining} übrig, Reserve ${s.monthly_reserve})`);
}

async function record(headers, error) {
  const n = h => { const v = headers?.get(h); return v === null || v === undefined || v === '' || Number(v) < 0 ? null : Number(v); };
  const limit = n('x-monthly-quota-limit'), rem = n('x-monthly-quota-remaining'), reset = n('x-monthly-quota-reset');
  await sql`UPDATE ps_api_budget SET
      quota_limit = COALESCE(${limit}, quota_limit), quota_remaining = COALESCE(${rem}, quota_remaining),
      quota_reset = COALESCE(${reset ? new Date(reset * 1000) : null}, quota_reset),
      last_error = ${error ?? null}, updated_at = now()
    WHERE api = ${API}`;
}

export async function statsGet(path) {
  const key = process.env.THESTATSAPI_KEY;
  if (!key) throw new BudgetError('THESTATSAPI_KEY fehlt in .env');
  await reserve();
  const gap = Date.now() - lastCall;
  if (gap < 700) await sleep(700 - gap);          // ≤ ~85/min, limit is 120/min
  lastCall = Date.now();
  let r;
  try {
    r = await fetch(BASE + path, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    // No response (network/DNS/timeout): give the reserved call back so failures don't eat the daily cap.
    await sql`UPDATE ps_api_budget SET calls_today = calls_today - 1 WHERE api = ${API} AND day = current_date AND calls_today > 0`.catch(() => {});
    throw e;
  }
  const body = await r.json().catch(() => ({}));
  if (r.status === 429 && body?.error?.code === 'USAGE_LIMIT_EXCEEDED') {
    const reset = Number(r.headers.get('x-monthly-quota-reset')) || null;
    await record(r.headers, 'USAGE_LIMIT_EXCEEDED');
    await sql`UPDATE ps_api_budget SET blocked_until = ${reset ? new Date(reset * 1000) : new Date(Date.now() + 86400_000)} WHERE api = ${API}`;
    throw new BudgetError('Monatskontingent aufgebraucht');
  }
  if (r.status === 429) {                           // per-minute limit: pause this run, no retry loop
    await record(r.headers, 'RATE_LIMITED');
    await sql`UPDATE ps_api_budget SET blocked_until = now() + interval '2 minutes' WHERE api = ${API}`;
    throw new BudgetError('Minutenlimit erreicht');
  }
  await record(r.headers, r.ok || r.status === 404 ? null : `HTTP ${r.status}`);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`TheStatsAPI HTTP ${r.status} ${path.split('?')[0]}: ${body?.error?.message ?? ''}`);
  return body;
}

// Decimal odds {home, draw, away} → vig-free probabilities.
export function devig(o) {
  const inv = ['home', 'draw', 'away'].map(k => 1 / Number(o[k]));
  if (inv.some(x => !Number.isFinite(x) || x <= 0)) return null;
  const s = inv.reduce((a, b) => a + b, 0);
  return { home: inv[0] / s, draw: inv[1] / s, away: inv[2] / s };
}
