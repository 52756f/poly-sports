#!/usr/bin/env node
// Read-only report of worker job runs from ps_jobs / ps_job_runs (for the log-watch agent and humans).
// Usage: node tools/job-report.mjs [hours=24]
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(ROOT, '.env'));
const { sql, closeDb } = await import('../lib/db.mjs');
const hours = Number(process.argv[2] ?? 24);
const t = d => (d ? new Date(d).toISOString().replace('T', ' ').slice(0, 19) + 'Z' : '—');

try {
  await sql.begin('ISOLATION LEVEL READ COMMITTED READ ONLY', async tx => {
    const jobs = await tx`
      SELECT j.name, j.enabled, j.live, j.every_sec, j.next_run,
        count(r.*) FILTER (WHERE r.started_at > now() - make_interval(hours => ${hours}))::int AS runs,
        count(r.*) FILTER (WHERE r.ok = false AND r.started_at > now() - make_interval(hours => ${hours}))::int AS fails,
        count(r.*) FILTER (WHERE r.finished_at IS NULL)::int AS unfinished,
        max(r.started_at) AS last_start,
        max(r.finished_at) FILTER (WHERE r.ok) AS last_ok,
        round(avg(extract(epoch FROM r.finished_at - r.started_at)) FILTER (WHERE r.started_at > now() - make_interval(hours => ${hours})))::int AS avg_s,
        max(extract(epoch FROM r.finished_at - r.started_at)) FILTER (WHERE r.started_at > now() - make_interval(hours => ${hours}))::int AS max_s
      FROM ps_jobs j LEFT JOIN ps_job_runs r ON r.job = j.name
      GROUP BY j.name ORDER BY j.name`;
    console.log(`Jobs (last ${hours} h):`);
    for (const j of jobs) {
      const overdue = j.enabled && j.next_run && Date.now() - new Date(j.next_run).getTime() > 10 * 60_000;
      console.log(`  ${j.name.padEnd(12)} ${j.enabled ? (j.live ? 'LIVE' : 'DRY ') : 'OFF '} every ${j.every_sec}s | runs ${j.runs} | fails ${j.fails} | unfinished ${j.unfinished} | avg ${j.avg_s ?? '—'}s max ${j.max_s ?? '—'}s | last start ${t(j.last_start)} | last ok ${t(j.last_ok)}${overdue ? ' | OVERDUE (next_run ' + t(j.next_run) + ')' : ''}`);
    }
    const fails = await tx`
      SELECT job, trigger, started_at, error FROM ps_job_runs
      WHERE ok = false AND started_at > now() - make_interval(hours => ${hours}) ORDER BY started_at DESC LIMIT 30`;
    console.log(`\nFailed runs (last ${hours} h): ${fails.length}`);
    for (const f of fails) console.log(`  ${t(f.started_at)} ${f.job} (${f.trigger}): ${String(f.error).slice(0, 300)}`);
    const stuck = await tx`SELECT job, started_at FROM ps_job_runs WHERE finished_at IS NULL AND started_at < now() - interval '30 minutes'`;
    if (stuck.length) { console.log('\nRuns started > 30 min ago and never finished (worker crash/restart?):'); for (const s of stuck) console.log(`  ${t(s.started_at)} ${s.job}`); }
  });
} finally { await closeDb(); }
