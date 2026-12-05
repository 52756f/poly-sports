// Category of a Polymarket position: event tags (cached in ps_event_categories), else title/slug heuristics.
import { pm, sleep, withRateLimit, categoryFromTags, categoryFromText } from './polymarket.mjs';
import { sql } from './db.mjs';

// Sets r._category on every row. At most `lookups` new tag requests per call (rate limits).
export async function categorize(rows, { lookups = 40 } = {}) {
  const ids = [...new Set(rows.map(r => r.eventId && String(r.eventId)).filter(Boolean))];
  const cache = new Map();
  if (ids.length) for (const r of await sql`SELECT event_id, category FROM ps_event_categories WHERE event_id = ANY(${ids})`) cache.set(r.event_id, r.category);
  let budget = lookups;
  for (const ev of ids) {
    if (cache.has(ev) || budget <= 0) continue;
    budget--;
    let cat;
    try { cat = categoryFromTags(await withRateLimit(() => pm.fetchEventTags({ id: ev }))); }
    catch { await sleep(800); continue; } // lookup failed → text fallback now, retry on a later run (never cache the failure)
    cache.set(ev, cat);
    await sql`INSERT INTO ps_event_categories (event_id, category) VALUES (${ev}, ${cat}) ON CONFLICT (event_id) DO NOTHING`;
    await sleep(800);
  }
  for (const r of rows) {
    const fromTags = r.eventId ? cache.get(String(r.eventId)) : null;
    r._category = fromTags && fromTags !== 'sports' ? fromTags : categoryFromText(r.title, r.slug);
    if (fromTags === 'sports' && !['tennis', 'football'].includes(r._category)) r._category = 'other';
  }
}
