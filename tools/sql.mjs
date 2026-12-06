#!/usr/bin/env node
// Read-only SQL for quick looks at the polybot DB (poly-sports ps_* and ScalperV2 sv2_* tables share it).
// Runs inside BEGIN READ ONLY with a statement timeout, then ROLLBACK — INSERT/UPDATE/DELETE/DDL fail by design.
// Usage: node --env-file=.env tools/sql.mjs "SELECT …" [--json] [--limit=200]
//        echo "SELECT …" | node --env-file=.env tools/sql.mjs -        (query from stdin: no shell quoting trouble)
// Output: console.table (default) or JSON. Rows are capped (default 200) so a forgotten WHERE cannot flood the terminal.
import fs from 'node:fs';
import { sql, closeDb } from '../lib/db.mjs';

const args = process.argv.slice(2);
const json = args.includes('--json');
const limit = Number(args.find(a => a.startsWith('--limit='))?.split('=')[1] ?? 200);
let query = args.find(a => !a.startsWith('--'));
if (!query || query === '-') query = fs.readFileSync(0, 'utf8');
query = query.trim().replace(/;\s*$/, '');
if (!query) { console.error('Usage: node --env-file=.env tools/sql.mjs "SELECT …" [--json] [--limit=N]'); process.exit(2); }

let rows;
try {
  rows = await sql.begin('READ ONLY', async tx => {
    await tx`SET LOCAL statement_timeout = '60s'`;
    return tx.unsafe(query);
  });
} catch (e) {
  console.error(`SQL-Fehler: ${e.message}`);
  await closeDb(); process.exit(1);
}
await closeDb();

const shown = rows.slice(0, limit);
if (json) console.log(JSON.stringify(shown, null, 1));
else if (!shown.length) console.log('(keine Zeilen)');
else console.table(shown.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) =>
  [k, v instanceof Date ? v.toISOString().replace('T', ' ').slice(0, 19) : v]))));
if (rows.length > limit) console.log(`… ${rows.length - limit} weitere Zeilen (--limit=N)`);
else console.log(`${rows.length} Zeile(n)`);
