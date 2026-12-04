#!/usr/bin/env node
// Applies db/migrations/*.sql in order, once each (tracked in ps_migrations).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
process.loadEnvFile(path.join(ROOT, '.env'));
const { sql, closeDb } = await import('../lib/db.mjs');

try {
  await sql`CREATE TABLE IF NOT EXISTS ps_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`;
  const done = new Set((await sql`SELECT name FROM ps_migrations`).map(r => r.name));
  const dir = path.join(ROOT, 'db', 'migrations');
  for (const f of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    if (done.has(f)) continue;
    await sql.begin(async tx => {
      await tx.unsafe(fs.readFileSync(path.join(dir, f), 'utf8'));
      await tx`INSERT INTO ps_migrations (name) VALUES (${f})`;
    });
    console.log('applied', f);
  }
  console.log('migrations up to date');
} finally { await closeDb(); }
