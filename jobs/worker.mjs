#!/usr/bin/env node
// poly-sports-worker — the single scheduler for all jobs (replaces the old crons).
// Schedule and live/DRY state live in ps_jobs; every run is recorded in ps_job_runs.
// One job at a time (keeps Polymarket rate limits calm); chained jobs (then_jobs) run right after.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(ROOT, '.env'));
const { sql, closeDb } = await import('../lib/db.mjs');
const { JOBS, jobByName } = await import('./index.mjs');
const { runJob, makeLog } = await import('./runner.mjs');
const log = makeLog('worker');

let stopping = false;
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function seed() {
  for (const j of JOBS) {
    await sql`
      INSERT INTO ps_jobs (name, description, live, every_sec, then_jobs, manual_only, enabled)
      VALUES (${j.name}, ${j.description}, ${j.live}, ${j.every}, ${j.then}, ${!!j.manualOnly}, ${!j.manualOnly})
      ON CONFLICT (name) DO UPDATE SET description = EXCLUDED.description, manual_only = EXCLUDED.manual_only`;
  }
}

async function runWithChain(name, trigger, seen = new Set()) {
  if (seen.has(name) || !jobByName(name)) return;
  seen.add(name);
  const [cfg] = await sql`SELECT enabled, every_sec, then_jobs FROM ps_jobs WHERE name = ${name}`;
  if (!cfg?.enabled) return;
  await sql`UPDATE ps_jobs SET next_run = now() + make_interval(secs => ${cfg.every_sec}) WHERE name = ${name}`;
  const res = await runJob(name, { trigger });
  if (res.ok) for (const next of cfg.then_jobs ?? []) if (!stopping) await runWithChain(next, 'chain', seen);
}

// On-demand runs requested from the dashboard (ps_job_requests). Run even for disabled / manual-only jobs.
async function takeRequest() {
  const [req] = await sql`
    UPDATE ps_job_requests SET status = 'running', started_at = now()
    WHERE id = (SELECT id FROM ps_job_requests WHERE status = 'pending' ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
    RETURNING *`;
  if (!req) return false;
  if (!jobByName(req.job)) {
    await sql`UPDATE ps_job_requests SET status = 'failed', finished_at = now(), summary = 'unbekannter Job' WHERE id = ${req.id}`;
    return true;
  }
  let res;
  try {
    res = await runJob(req.job, { trigger: 'dashboard', live: req.live,
      onStart: runId => sql`UPDATE ps_job_requests SET run_id = ${runId} WHERE id = ${req.id}` });
  } catch (e) { res = { ok: false, error: `${e.name}: ${e.message}`.slice(0, 1000) }; }
  await sql`UPDATE ps_job_requests SET status = ${res.ok ? 'done' : 'failed'}, finished_at = now(),
    summary = ${res.summary ?? res.error ?? (res.skipped ? 'läuft schon' : null)} WHERE id = ${req.id}`;
  return true;
}

async function loop() {
  while (!stopping) {
    try {
      if (await takeRequest()) continue;
      const [due] = await sql`
        SELECT name FROM ps_jobs
        WHERE enabled AND (next_run IS NULL OR next_run <= now())
        ORDER BY next_run NULLS FIRST LIMIT 1`;
      if (due) { await runWithChain(due.name, 'schedule'); continue; }
    } catch (e) { log(`loop error: ${e.name}: ${String(e.message).slice(0, 200)}`); await sleep(30_000); }
    // Idle: check for dashboard requests every 2 s, for scheduled jobs every 10 s.
    for (let i = 0; i < 5 && !stopping; i++) {
      await sleep(2_000);
      const [p] = await sql`SELECT 1 FROM ps_job_requests WHERE status = 'pending' LIMIT 1`.catch(() => []);
      if (p) break;
    }
  }
}

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { log(`${sig}: stopping after current job`); stopping = true; });

await seed();
log(`started: ${JOBS.map(j => j.name).join(', ')}`);
await loop();
await closeDb();
log('stopped');
