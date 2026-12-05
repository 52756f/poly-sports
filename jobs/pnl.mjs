// pnl — account PnL of the deposit wallet (Polymarket series) → ps_pnl_daily, ps_metrics (pnl_today, pnl_total).
// Note: Polymarket's PnL series is account-wide (includes everything traded on the wallet). Worker job, every 15 min.
import { pm, sleep, withRateLimit } from '../lib/polymarket.mjs';
import { sql } from '../lib/db.mjs';

const num = v => (v === null || v === undefined || v === '' ? null : Number(v));
const val = p => num(p.economicPnl ?? p.positionPnl ?? p.realizedPnl);
const berlinDay = ts => new Date(ts).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });   // YYYY-MM-DD

export async function run() {
  const user = process.env.DEPOSIT_WALLET;
  const month = await withRateLimit(() => pm.fetchUserPnl({ user, interval: '1m', fidelity: '1d' }));
  await sleep(1500);
  const day = await withRateLimit(() => pm.fetchUserPnl({ user, interval: '1d', fidelity: '1h' }));

  const byDay = new Map();   // the latest point of a day wins
  for (const p of month.points ?? []) if (val(p) !== null) byDay.set(berlinDay(p.timestamp), val(p));
  const hourly = (day.points ?? []).filter(p => val(p) !== null);
  const today = hourly.length >= 2 ? val(hourly.at(-1)) - val(hourly[0]) : null;
  const total = hourly.length ? val(hourly.at(-1)) : null;

  await sql.begin(async tx => {
    for (const [d, pnl] of byDay) await tx`
      INSERT INTO ps_pnl_daily (day, pnl, updated_at) VALUES (${d}, ${pnl}, now())
      ON CONFLICT (day) DO UPDATE SET pnl = EXCLUDED.pnl, updated_at = now()`;
    // Empty series (API hiccup) must not wipe the last known values.
    for (const [key, value] of [['pnl_today', today], ['pnl_total', total]].filter(([, v]) => v !== null)) await tx`
      INSERT INTO ps_metrics (key, value, updated_at) VALUES (${key}, ${value}, now())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  });
  return `${byDay.size} Tage, heute ${today === null ? '—' : today.toFixed(2)} $`;
}
