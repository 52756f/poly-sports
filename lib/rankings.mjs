// Tennis rankings from the official PDFs (ATP "singles_entry_numerical.pdf", WTA "Singles_Numeric.pdf").
// Node port of poly-hub-v1 scanners/tennis/parse_rankings_pdf.pl. Needs pdftotext (poppler-utils).
import { spawn } from 'node:child_process';
import { nameKey } from './names.mjs';

// PDF bytes → text via pdftotext reading stdin (no temp file).
export function pdfToText(buf) {
  return new Promise((resolve, reject) => {
    const p = spawn('pdftotext', ['-layout', '-enc', 'UTF-8', 'fd://0', '-'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [], err = [];
    p.stdout.on('data', d => out.push(d));
    p.stderr.on('data', d => err.push(d));
    p.on('error', reject);
    p.on('close', code => code === 0 ? resolve(Buffer.concat(out).toString('utf8'))
      : reject(new Error(`pdftotext exit ${code}: ${Buffer.concat(err).toString().slice(0, 200)}`)));
    p.stdin.end(buf);
  });
}

const titlecase = s => s.toLowerCase().replace(/\b([a-z])/g, c => c.toUpperCase()).replace(/([-'])([a-z])/g, (m, a, b) => a + b.toUpperCase());
function lastFirst(raw, wta) {
  const m = /^([^,]+),\s*(.*)$/.exec(raw.trim());
  let [last, first] = m ? [m[1], m[2]] : [raw, ''];
  if (wta) { last = titlecase(last); first = titlecase(first); }   // WTA names are ALL CAPS
  return `${first} ${last}`.replace(/\s+/g, ' ').trim();
}

// Text → { tour, players: [{ rank, name }] }. Detects WTA (ALL-CAPS "LAST, FIRST") vs ATP ("Last, First (CTR)").
export function parseRankingsText(text) {
  const lines = text.split('\n');
  const wta = lines.slice(0, 60).some(l => /\s[A-Z]{4,},\s+[A-Z]{2,}/.test(l));
  const players = [], seen = new Set();
  for (const l of lines) {
    let m, rank, raw;
    if (wta) {
      // "   1483      (1480)       KOSTINA, ARINA       4   3"
      if (!(m = /^\s+(\d+)\s+\(\d+[^)]*\)\s{2,}(.+?)\s{2,}/.exec(l))) continue;
      [rank, raw] = [Number(m[1]), m[2].trim()];
      if (/^(?:Rank|WTA|Printed|Singles|Numeric|For:|Please|CONTACT)/i.test(raw) || !/[A-Z]/.test(raw)) continue;
    } else {
      // "     1     Sinner, Jannik       (ITA)    12800"  (country missing for RUS/BLR; optional T = tied)
      if (!(m = /^\s{1,6}(\d+)(?:\s+T)?\s{2,}([A-Za-z].+?)\s{2,}(?:\([A-Z]{3}\)\s+)?\d/.exec(l))) continue;
      [rank, raw] = [Number(m[1]), m[2].trim()];
      if (/^(?:Rank|Player|Natl|Points|Total)/i.test(raw)) continue;
    }
    const name = lastFirst(raw, wta);
    const key = nameKey(name);
    if (!name || seen.has(key)) continue;
    seen.add(key);
    players.push({ rank, name, name_key: key });
  }
  return { tour: wta ? 'wta' : 'atp', players };
}

// Replace one tour's list in the DB. Returns the number of players.
export async function storeRankings(sql, { tour, players, filename, by }) {
  if (players.length < 200) throw new Error(`nur ${players.length} Spieler erkannt — falsche Datei?`);
  await sql.begin(async tx => {
    await tx`DELETE FROM ps_tennis_rankings WHERE tour = ${tour}`;
    const rows = players.map(p => ({ tour, name_key: p.name_key, name: p.name, rank: p.rank }));
    for (let i = 0; i < rows.length; i += 1000) await tx`INSERT INTO ps_tennis_rankings ${tx(rows.slice(i, i + 1000))}`;
    await tx`INSERT INTO ps_ranking_uploads (tour, filename, players, uploaded_by) VALUES (${tour}, ${filename ?? null}, ${players.length}, ${by ?? null})`;
  });
  return players.length;
}
