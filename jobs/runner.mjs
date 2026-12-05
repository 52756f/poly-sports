// Runs one job with a per-job DB lock (no overlap between worker and manual runs),
// a timeout, and a ps_job_runs record. Shared by worker.mjs and run.mjs.
import fs from 'node:fs';
import { sql } from '../lib/db.mjs';
import { jobByName } from './index.mjs';

const LOG_FILE = '/mnt/abf24/logs/vps-debian13/poly-sports-worker.log';
export function makeLog(prefix, sink) {
  return msg => {
    const line = `[${new Date().toISOString()}] [${prefix}] ${msg}`;
    console.log(line);
    sink?.(line);
    try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch { /* never let logging stop a job */ }
  };
}

// Returns { ok, summary?, error?, skipped? }.
export async function runJob(name, { trigger = 'manual', live, onStart } = {}) {
  const def = jobByName(name);
  if (!def) throw new Error(`unknown job ${name}`);
  const [row] = await sql`SELECT live FROM ps_jobs WHERE name = ${name}`;
  const isLive = live ?? row?.live ?? false;
  // Lines are also stored in ps_job_runs.log (flushed every 1.5 s) so the dashboard can show live output.
  const lines = []; let dirty = false, runId = null;
  const log = makeLog(`${name}${isLive ? '' : ' DRY'}`, line => { lines.push(line); dirty = true; });
  const flush = async () => {
    if (!dirty || !runId) return;
    dirty = false;
    await sql`UPDATE ps_job_runs SET log = ${lines.join('\n').slice(-20000)} WHERE id = ${runId}`.catch(() => {});
  };

  const conn = await sql.reserve();
  const unlock = async () => {
    await conn`SELECT pg_advisory_unlock(hashtext(${'ps_job:' + name}))`.catch(() => {});
    conn.release();
  };
  let locked = false;
  try {
    [{ locked }] = await conn`SELECT pg_try_advisory_lock(hashtext(${'ps_job:' + name})) AS locked`;
  } catch (e) { conn.release(); throw e; }
  if (!locked) { conn.release(); log('skipped: already running'); return { ok: false, skipped: true }; }

  // Anything that fails before the job starts must give the lock and the connection back
  // (otherwise the job reports "already running" until the worker restarts).
  let run;
  try {
    [run] = await sql`INSERT INTO ps_job_runs (job, trigger, live) VALUES (${name}, ${trigger}, ${isLive}) RETURNING id`;
    runId = run.id;
    await onStart?.(run.id);
  } catch (e) { await unlock(); throw e; }
  log(`start (${trigger}${isLive ? ', LIVE' : ', Test'})`);
  const flusher = setInterval(flush, 1500);
  const work = (async () => (await def.load()).run({ live: isLive, log }))();
  // The lock is held until the job really ends, even after a timeout, so it can never run twice.
  const released = work.catch(() => {}).finally(unlock);

  let timer;
  const timedOut = new Error(`timeout after ${def.timeoutSec}s (job still running in the background)`);
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(timedOut), def.timeoutSec * 1000); });
  try {
    const summary = String(await Promise.race([work, timeout]) ?? 'ok').slice(0, 1000);
    await released; // lock is free again before the caller can request the next run
    await sql`UPDATE ps_job_runs SET finished_at = now(), ok = true, summary = ${summary} WHERE id = ${run.id}`;
    log(`done: ${summary}`);
    return { ok: true, summary };
  } catch (e) {
    if (e === timedOut) {
      // The job keeps running in the background (it holds the lock, so it can't start twice).
      // Record how it really ended once it does.
      work.then(
        sum => sql`UPDATE ps_job_runs SET error = error || ${` — danach doch beendet: ${String(sum ?? 'ok').slice(0, 300)}`} WHERE id = ${run.id}`,
        err => sql`UPDATE ps_job_runs SET error = error || ${` — danach mit Fehler beendet: ${String(err?.message).slice(0, 300)}`} WHERE id = ${run.id}`,
      ).catch(() => {});
    }
    const error = `${e.name}: ${String(e.message)}`.slice(0, 1000);
    await sql`UPDATE ps_job_runs SET finished_at = now(), ok = false, error = ${error} WHERE id = ${run.id}`;
    log(`FAILED: ${error}`);
    return { ok: false, error };
  } finally { clearTimeout(timer); clearInterval(flusher); dirty = true; await flush(); }
}
