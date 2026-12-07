// Shared rate-limit pause for the jobs that list wallet positions on the Polymarket Data API
// (positions, history, sync-trades, redeemer). The Data API answers 429 in short bursts; the next run
// a few minutes later works. So: after a 429 that survived withRateLimit's retries, all these jobs pause
// for DATA_API_PAUSE_MS (state in ps_metrics → also covers manual runs) and end OK with "pausiert …",
// leaving their tables untouched. If the 429s last longer than DATA_API_MAX_SKIP_MS, they fail visibly.
import { sql } from './db.mjs';
import { isRateLimit, rateLimitOutcome, DATA_API_PAUSE_MS } from './polymarket.mjs';

const KEY_UNTIL = 'data_api_pause_until';   // epoch ms
const KEY_SINCE = 'data_api_429_since';     // epoch ms of the first 429 of the current streak

const hhmm = ms => new Date(ms).toLocaleTimeString('de-AT', { timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit' });

async function state() {
  const rows = await sql`SELECT key, value FROM ps_metrics WHERE key IN (${KEY_UNTIL}, ${KEY_SINCE})`;
  const m = Object.fromEntries(rows.map(r => [r.key, Number(r.value)]));
  return { until: m[KEY_UNTIL] ?? 0, since: m[KEY_SINCE] ?? 0 };
}

export async function dataApiGuard(log, fn) {
  const { until, since } = await state();
  const now = Date.now();
  if (until > now) {
    if (rateLimitOutcome({ now, since }) === 'fail')
      throw new Error(`Data-API seit ${Math.round((now - since) / 60_000)} min rate-limited (429)`);
    return `pausiert: Data-API Rate-Limit (429), weiter ab ${hhmm(until)}`;
  }
  try {
    const result = await fn();
    if (since || until) await sql`DELETE FROM ps_metrics WHERE key IN (${KEY_UNTIL}, ${KEY_SINCE})`;
    return result;
  } catch (e) {
    if (!isRateLimit(e)) throw e;
    const t = Date.now(), next = t + DATA_API_PAUSE_MS;
    const first = since && until > t - 30 * 60_000 ? since : t;   // a pause that ended long ago starts a new streak
    await sql`INSERT INTO ps_metrics (key, value, updated_at) VALUES (${KEY_UNTIL}, ${next}, now()), (${KEY_SINCE}, ${first}, now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
    log(`Data-API 429 after retries${e.retryAfter ? ` (Retry-After ${e.retryAfter}s)` : ''}: ${String(e.message).slice(0, 120)}`);
    if (rateLimitOutcome({ now: t, since: first }) === 'fail') throw e;
    return `pausiert: Data-API Rate-Limit (429), weiter ab ${hhmm(next)}`;
  }
}
