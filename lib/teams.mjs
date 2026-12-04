// Football team name matching — Node port of poly-hub-v1 FootballScout/MenModel.inc (_norm_team, _dice_sim, _teams_match).
// Whole-name aliases live in the DB (ps_team_aliases: alias → canonical); pass them in as a Map.
const TOKEN_ALIASES = { internazionale: 'inter', oh: '', nj: '', ny: '', and: '', de: '', cf: '', ec: '', fbpa: '' };
const STRIP = /\b(?:afc|fc|sc|ac|cf|bv|sv|vv|if|bf|bk|sk|fk|nk|hk|ok|rk|us|as|ss|cd|sd|ssc|bc|osc|kv|rc|rcd|cda|cfc|ud|uds|aa|fsv|stade|clube|club|women|ladies|femmes|damen|damer|kvinner|frauen|calcio|balompie|futebol|futbol)\b/g;

export function normTeam(name, aliases = new Map()) {
  if (!name) return '';
  let n = String(name).replace(/[øØ]/g, 'o').normalize('NFKD').replace(/[^\x00-\x7F]/g, '').toLowerCase();
  n = n.replace(STRIP, ' ')
    .replace(/\b(?:18|19|20)\d{2}\b/g, ' ').replace(/\b\d{1,2}\b/g, ' ')
    .replace(/\s+w(?:fc)?$/, '')
    .replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim();
  n = n.split(' ').map(t => TOKEN_ALIASES[t] ?? t).filter(Boolean).join(' ').trim();
  n = aliases.get(n) ?? n;
  return n.split(' ').filter(Boolean).sort().join(' ');
}

// Sørensen–Dice on character bigrams.
export function diceSim(a, b) {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const grams = s => { const m = new Map(); s = ` ${s} `; for (let i = 0; i < s.length - 1; i++) { const g = s.slice(i, i + 2); m.set(g, (m.get(g) ?? 0) + 1); } return m; };
  const A = grams(a), B = grams(b);
  let inter = 0, ta = 0, tb = 0;
  for (const [g, c] of A) { ta += c; if (B.has(g)) inter += Math.min(c, B.get(g)); }
  for (const c of B.values()) tb += c;
  return ta + tb ? (2 * inter) / (ta + tb) : 0;
}

// Token-set ratio as in the old scout: needs a shared token; single shared token → compare full names only.
export function teamScore(a, b, aliases) {
  a = normTeam(a, aliases); b = normTeam(b, aliases);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const sa = new Set(a.split(' ')), sb = new Set(b.split(' '));
  const inter = [...sa].filter(t => sb.has(t)).sort();
  if (!inter.length) return 0;
  const t0 = inter.join(' '), ta = [...sa].sort().join(' '), tb = [...sb].sort().join(' ');
  const s3 = diceSim(ta, tb);
  if (inter.length === 1) return s3;
  return Math.max(diceSim(t0, ta), diceSim(t0, tb), s3);
}
export const MATCH_MIN = 0.72;
export const teamsMatch = (a, b, aliases) => teamScore(a, b, aliases) >= MATCH_MIN;
