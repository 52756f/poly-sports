#!/usr/bin/env node
// Run one job by hand:  node jobs/run.mjs <job> [--dry-run | --live]
// Without a flag it uses the job's live setting from ps_jobs. Recorded in ps_job_runs (trigger manual).
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(ROOT, '.env'));
const { closeDb } = await import('../lib/db.mjs');
const { JOBS } = await import('./index.mjs');
const { runJob } = await import('./runner.mjs');

const [name] = process.argv.slice(2).filter(a => !a.startsWith('--'));
const flags = process.argv.slice(2);
if (!name) { console.log(`usage: node jobs/run.mjs <${JOBS.map(j => j.name).join('|')}> [--dry-run|--live]`); process.exit(1); }
const live = flags.includes('--dry-run') ? false : flags.includes('--live') ? true : undefined;
const res = await runJob(name, { trigger: 'manual', live });
await closeDb();
process.exit(res.ok ? 0 : 1);
