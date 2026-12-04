// Player name matching between Polymarket ("Linda Klimovicova") and ranking lists ("Klimovicova, Linda").
// Key: accents removed, lower case, letters only, name parts sorted → order and hyphens don't matter.
export function nameKey(name) {
  return String(name ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase().replace(/[^a-z\s-]/g, ' ').replace(/-/g, ' ')
    .split(/\s+/).filter(Boolean).sort().join(' ');
}

// Rank lookup with a fallback for middle names ("Stefan Haita" ↔ "Stefan Horia Haita", "Igor Ribeiro Marcondes" ↔ "Igor Marcondes"):
// one name's parts must all appear in the other (≥ 2 parts) and the hit must be unique.
export function rankIndex(entries) {            // entries: [{ name_key, rank }]
  const exact = new Map(entries.map(e => [e.name_key, e.rank]));
  const list = entries.map(e => ({ parts: new Set(e.name_key.split(' ')), rank: e.rank }));
  return name => {
    const key = nameKey(name);
    if (exact.has(key)) return exact.get(key);
    const parts = key.split(' ').filter(Boolean);
    if (parts.length < 2) return null;
    const hits = list.filter(e => {
      const [small, big] = e.parts.size <= parts.length ? [[...e.parts], new Set(parts)] : [parts, e.parts];
      return small.length >= 2 && small.every(t => big.has(t));
    });
    return hits.length === 1 ? hits[0].rank : null;
  };
}
