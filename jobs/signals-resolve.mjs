// signals-resolve — sets the outcome of scanner signals once their market is settled.
// result is about the pick: win | loss | void (cancelled / no winner, refunded at 50¢).
// winner = the outcome that won (for evaluating SKIP rows and the model too). Read-only towards Polymarket.
import { sleep } from '../lib/polymarket.mjs';
import { sql } from '../lib/db.mjs';

const CLOB = 'https://clob.polymarket.com';
const MAX_PER_RUN = 300;

async function market(cid) {
  const r = await fetch(`${CLOB}/markets/${cid}`, { signal: AbortSignal.timeout(20_000) });
  if (r.status === 429) { await sleep(10_000); return null; }
  return r.ok ? r.json() : null;
}

export async function run({ log = console.log } = {}) {
  // Matches are usually settled within hours; check from 1 h after the start, give up after 14 days.
  const rows = await sql`
    SELECT id, sport, condition_id, pick, player_a, player_b, start_time FROM ps_signals
    WHERE result IS NULL AND start_time < now() - interval '1 hour' AND start_time > now() - interval '14 days'
    ORDER BY start_time LIMIT ${MAX_PER_RUN}`;
  const n = { win: 0, loss: 0, void: 0, open: 0, err: 0 };
  for (const r of rows) {
    const m = await market(r.condition_id).catch(() => null);
    await sleep(250);
    if (!m) { n.err++; continue; }
    if (!m.closed) { n.open++; continue; }
    const winner = (m.tokens ?? []).find(t => t.winner)?.outcome ?? null;
    // Closed but no winner yet can mean "settlement pending": only call it void (cancelled) after 3 days,
    // because a result once set is never looked at again.
    if (!winner && Date.now() - new Date(r.start_time).getTime() < 3 * 86_400_000) { n.open++; continue; }
    // Tennis: outcomes are the player names. Football: the pick's own "Will X win?" market, outcomes Yes/No.
    const won = r.sport === 'football' ? winner === 'Yes' : winner === r.pick;
    const result = !winner ? 'void' : won ? 'win' : 'loss';
    await sql`UPDATE ps_signals SET result = ${result}, winner = ${winner}, resolved_at = now() WHERE id = ${r.id}`;
    // A finished match can never become a live order — close out any trading candidate still open for it
    // (user 2026-12-19: wenn das Spiel vorbei ist kann es kein Trading Kandidat sein).
    await sql`UPDATE ps_trading_candidates SET status = 'expired' WHERE status = 'open' AND sport = ${r.sport} AND condition_id = ${r.condition_id}`;
    n[result]++;
  }
  if (n.err) log(`${n.err} market(s) not readable (will retry)`);
  return `${rows.length} geprüft: ${n.win} gewonnen, ${n.loss} verloren, ${n.void} abgesagt, ${n.open} noch offen`;
}
