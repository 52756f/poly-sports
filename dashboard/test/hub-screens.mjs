// Screenshots via browser_hub (remote Chromium). Usage: node test/hub-screens.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire('/mnt/abf24/crons-deps/node_modules/')('playwright-core');
process.loadEnvFile(new URL('../../.env', import.meta.url).pathname);
const HUB = process.env.BROWSERHUB_URL, KEY = process.env.BROWSERHUB_KEY;
const B = 'https://vpsone.abf24.net/dashboard/';
const out = process.argv[2];
if (!out) { console.error('Usage: node dashboard/test/hub-screens.mjs <outdir>'); process.exit(1); }
const r = await fetch(`${HUB}/sessions`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}` }, signal: AbortSignal.timeout(20000) });
if (!r.ok) { console.error('session failed: HTTP', r.status); process.exit(1); }
const { sessionId, wsEndpoint } = await r.json();
const errs = [];
try {
  const browser = await chromium.connectOverCDP(wsEndpoint, { timeout: 30000 });
  for (const [name, vp] of [['desk', { width: 1440, height: 900 }], ['mobile', { width: 390, height: 844 }]]) {
    const ctx = await browser.newContext({ viewport: vp, locale: 'de-DE' });
    const p = await ctx.newPage();
    p.on('pageerror', e => errs.push(`${name}: ${e.message}`));
    p.on('response', res => res.status() >= 400 && !res.url().endsWith('/api/auth') && errs.push(`${name}: ${res.status()} ${res.url()}`));
    await p.goto(B, { waitUntil: 'load', timeout: 30000 });
    await p.fill('#login-pw', process.env.DASHBOARD_PASSWORD);
    await p.click('#login-form button');
    await p.waitForSelector('#app:not(.hidden)', { timeout: 15000 });
    for (const pg of name === 'desk' ? ['overview', 'tennis-herren', 'tennis-damen', 'football', 'rankings', 'scalper', 'positions', 'politics', 'history', 'jobs', 'status'] : ['overview', 'history']) {
      await p.goto(`${B}#${pg}`); await p.waitForTimeout(1500);
      await p.screenshot({ path: `${out}/hub-${name}-${pg}.png` });
    }
    await ctx.close();
  }
  await browser.close();
} finally {
  await fetch(`${HUB}/sessions/${sessionId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${KEY}` } }).catch(() => {});
}
console.log(errs.join('\n') || 'no errors');
