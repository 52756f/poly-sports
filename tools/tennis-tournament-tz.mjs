#!/usr/bin/env node
// Fill / re-check the local timezone per tournament place (ps_tennis_tournament_tz). Logic in lib/tournament-tz.mjs;
// tennis-scan also fills new places itself before it decides (strategy S needs the local weekday).
// Usage: node --env-file=.env tools/tennis-tournament-tz.mjs [--recheck] [--dry-run]
//   --recheck  re-run the start-hour check (and candidate choice) for all non-manual places
import { closeDb } from '../lib/db.mjs';
import { fillTimezones } from '../lib/tournament-tz.mjs';

const dry = process.argv.includes('--dry-run');
const { saved, alt, unsure } = await fillTimezones({ recheck: process.argv.includes('--recheck'), dry });
console.log(`${saved} Orte ${dry ? 'geprüft (DRY)' : 'gespeichert'}, ${alt} mit anderem Kandidaten als dem ersten, ${unsure.length} unsicher:`);
for (const u of unsure) console.log('  ' + u);
await closeDb();
