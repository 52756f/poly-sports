// Checks that the 30-s auto refresh patches the page instead of rebuilding it (browser_hub).
// Usage: node dashboard/test/hub-refresh.mjs [page=tennis-herren]
import { createRequire } from 'node:module';
const { chromium } = createRequire('/mnt/abf24/crons-deps/node_modules/')('playwright-core');
process.loadEnvFile(new URL('../../.env', import.meta.url).pathname);
const HUB = process.env.BROWSERHUB_URL, KEY = process.env.BROWSERHUB_KEY;
const B = 'https://vpsone.abf24.net/dashboard/';
const pg = process.argv[2] || 'tennis-herren';
const r = await fetch(`${HUB}/sessions`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}` }, signal: AbortSignal.timeout(20000) });
if (!r.ok) { console.error('session failed: HTTP', r.status); process.exit(1); }
const { sessionId, wsEndpoint } = await r.json();
const errs = [];
try {
  const browser = await chromium.connectOverCDP(wsEndpoint, { timeout: 30000 });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: 'de-DE' });
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => m.type() === 'error' && errs.push(`console: ${m.text()}`));
  await p.goto(B, { waitUntil: 'load', timeout: 30000 });
  await p.fill('#login-pw', process.env.DASHBOARD_PASSWORD);
  await p.click('#login-form button');
  await p.waitForSelector('#app:not(.hidden)', { timeout: 15000 });
  await p.goto(`${B}#${pg}`); await p.waitForTimeout(3000);
  // Tag the current nodes; after a refresh they must still be the same objects.
  const before = await p.evaluate(() => {
    const c = document.querySelector('canvas'), t = document.querySelector(`#page-${location.hash.slice(1)} table`);
    if (c) c.__tag = 1; if (t) t.__tag = 1;
    window.scrollTo(0, 600);
    return { canvas: !!c, table: !!t, y: window.scrollY };
  });
  await p.click('#refresh-btn'); await p.waitForTimeout(4000);           // same code path as the 30-s timer
  const after = await p.evaluate(() => ({
    canvasKept: document.querySelector('canvas')?.__tag === 1, tableKept: document.querySelector(`#page-${location.hash.slice(1)} table`)?.__tag === 1,
    y: window.scrollY, rows: document.querySelectorAll(`#page-${location.hash.slice(1)} tbody tr`).length,
  }));
  console.log(JSON.stringify({ page: pg, before, after }));
  await ctx.close(); await browser.close();
} finally {
  await fetch(`${HUB}/sessions/${sessionId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${KEY}` } }).catch(() => {});
}
console.log(errs.join('\n') || 'no errors');
