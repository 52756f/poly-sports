// poly-sports dashboard server — read-only, no trading actions.
// Node 24, no framework. Start: node server.mjs  (settings in ../.env)
import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { TENNIS_STRATEGIES, strategyKeys, isMainTour, tourOf, itfLevel, MANUAL_RANK_DAYS } from '../lib/tennis-strategies.mjs';
import { rankIndex, nameKey } from '../lib/names.mjs';
import { SURFACES, aliasMap, tournamentOf } from '../lib/tennis-players.mjs';

// A name of an upcoming match without its own profile ("Agustin Eduardo Cuellar") → the one profile whose key holds all its
// name parts plus more ("… Cuellar Lorberg"); null when none or several fit. Same rule as mergeAliases in the job.
async function resolvePlayerKey(key) {
  const parts = key.split(' ').filter(Boolean);
  if (parts.length < 2) return null;
  const longest = [...parts].sort((a, b) => b.length - a.length)[0];
  const cands = await db`SELECT player_key FROM ps_tennis_players WHERE player_key LIKE ${'%' + longest + '%'}`;
  return aliasMap(new Map([[key, null], ...cands.map(c => [c.player_key, null])])).get(key) ?? null;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ENV_FILE = path.join(HERE, '..', '.env');
if (fs.existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
// All data comes from the shared DB (written by poly-sports-worker). Never load .env.trading here.
if (!process.env.DATABASE_URL) { console.error('DATABASE_URL missing in poly-sports/.env'); process.exit(1); }
const db = (await import('../lib/db.mjs')).sql;

const PORT = Number(process.env.DASHBOARD_PORT || 5070);
const HOST = process.env.DASHBOARD_HOST || '127.0.0.1';
const PASSWORD = process.env.DASHBOARD_PASSWORD || '';
const POLITICS_UNTIL = process.env.POLITICS_UNTIL || '2026-12-31';
const SHARE = '/mnt/abf24';
const LOG_DIR = process.env.LOG_DIR || `${SHARE}/logs/vps-debian13`;
const LOG_FILE = path.join(LOG_DIR, 'poly-sports-dashboard.log');
const PUBLIC_DIR = path.join(HERE, 'public');
const SESSION_TTL = 7 * 24 * 3600 * 1000;
const STARTED = Date.now();

if (!PASSWORD) {
  console.error('DASHBOARD_PASSWORD missing in poly-sports/.env');
  process.exit(1);
}

// ── Logging ──────────────────────────────────────────────────────────────────
function log(level, msg) {
  const line = `[${new Date().toISOString()}] [${level}] ${msg}\n`;
  process.stdout.write(line);
  fs.appendFile(LOG_FILE, line, () => {});
}

// ── Sessions (DB table ps_sessions; only the sha256 of the token is stored) ──
const sessions = new Map();   // token hash → expiry (ms); in-memory copy of ps_sessions
const tokenHash = t => crypto.createHash('sha256').update(t).digest('hex');

async function loadSessions() {
  await db`DELETE FROM ps_sessions WHERE expires_at < now()`;
  const rows = await db`SELECT token_hash, expires_at FROM ps_sessions`;
  sessions.clear();   // rebuilt from the DB, so a session deleted there is gone here within a minute
  for (const r of rows) sessions.set(r.token_hash, r.expires_at.getTime());
}
async function addSession(token) {
  const h = tokenHash(token), exp = Date.now() + SESSION_TTL;
  await db`INSERT INTO ps_sessions (token_hash, expires_at) VALUES (${h}, ${new Date(exp)}) ON CONFLICT (token_hash) DO NOTHING`;
  sessions.set(h, exp);
}
async function removeSession(token) {
  const h = tokenHash(token);
  sessions.delete(h);
  await db`DELETE FROM ps_sessions WHERE token_hash = ${h}`;
}

function cookieToken(req) {
  const m = /(?:^|;\s*)ps_session=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  return m ? m[1] : null;
}

function authed(req) {
  const t = cookieToken(req);
  return !!t && (sessions.get(tokenHash(t)) || 0) > Date.now();
}

// Login rate limit: 5 failures per IP → 15 min lockout.
const fails = new Map();
function locked(ip) {
  const f = fails.get(ip);
  if (!f) return false;
  if (Date.now() - f.first > 15 * 60 * 1000) { fails.delete(ip); return false; }
  return f.count >= 5;
}
// Count an attempt BEFORE the password is checked, so parallel requests can't slip past the limit;
// a successful login clears it again.
function countAttempt(ip) {
  const f = fails.get(ip) || { count: 0, first: Date.now() };
  f.count++; fails.set(ip, f);
}

function samePassword(a) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(PASSWORD).digest();
  return crypto.timingSafeEqual(x, y);
}

// ── Reverse proxy (Caddy on the same host) ───────────────────────────────────
// Trust X-Forwarded-* only when the request comes from the local proxy.
function fromLocalProxy(req) {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
}
function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (xff && fromLocalProxy(req)) return String(xff).split(',').pop().trim();
  return req.socket.remoteAddress;
}
// Path prefix the proxy serves us under (Caddy sends X-Forwarded-Prefix: /dashboard).
function cookiePath(req) {
  const p = fromLocalProxy(req) ? String(req.headers['x-forwarded-prefix'] || '') : '';
  return /^\/[A-Za-z0-9/_-]*$/.test(p) ? p : '/';
}
function viaHttpsProxy(req) {
  return fromLocalProxy(req) && req.headers['x-forwarded-proto'] === 'https';
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function send(res, status, body, headers = {}) {
  const isJson = typeof body !== 'string' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isJson ? 'application/json; charset=utf-8' : headers['Content-Type'] || 'text/plain',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    ...headers,
  });
  res.end(isJson ? JSON.stringify(body) : body);
}

async function readRaw(req, limit) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > limit) throw Object.assign(new Error('Datei zu groß'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks);
}

async function readBody(req, limit = 10_000) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > limit) throw Object.assign(new Error('body too large'), { status: 413 });
  }
  return data ? JSON.parse(data) : {};
}

// Last `bytes` of a file as text (logs grow; never read them whole).
async function readTail(file, bytes) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat();
    const len = Math.min(size, bytes), buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len);
    const text = buf.toString('utf8');
    return size > len ? text.slice(text.indexOf('\n') + 1) : text;   // drop the cut first line
  } catch { return ''; }
  finally { await fh?.close(); }
}

// ── DB reads ─────────────────────────────────────────────────────────────────
const N = v => (v === null || v === undefined ? null : Number(v));   // numeric columns arrive as strings
const isoOrNull = d => (d ? new Date(d).toISOString() : null);

async function positionRows(where = db``) {
  const rows = await db`
    SELECT p.*, w.label AS wallet_label FROM ps_positions p
    LEFT JOIN ps_wallets w ON lower(w.address) = p.wallet
    ${where} ORDER BY p.value DESC NULLS LAST`;
  return rows.map(p => ({
    market: p.market, slug: p.slug, event_slug: p.event_slug, category: p.category, outcome: p.outcome,
    wallet: p.wallet_label || 'Proxy', shares: N(p.shares), entry: N(p.entry), current: N(p.current), value: N(p.value),
    cost: N(p.cost), pnl: N(p.pnl), end_date: isoOrNull(p.end_date), redeemable: p.redeemable, take_profit: null,
  }));
}

const RPC = 'https://polygon-bor-rpc.publicnode.com';
const TOKENS = { usdce: '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174', pusd: '0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB' };
async function erc20Balance(token, owner) {
  const data = '0x70a08231' + owner.toLowerCase().replace(/^0x/, '').padStart(64, '0');   // balanceOf(owner)
  const r = await fetch(RPC, { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: token, data }, 'latest'] }) });
  const j = await r.json();
  return j.result ? Number(BigInt(j.result)) / 1e6 : null;
}
async function walletTokenBalances() {
  const w = process.env.DEPOSIT_WALLET;
  if (!w) return { usdce: null, pusd: null };
  const [usdce, pusd] = await Promise.all([erc20Balance(TOKENS.usdce, w).catch(() => null), erc20Balance(TOKENS.pusd, w).catch(() => null)]);
  return { usdce, pusd };
}
async function lastRequest(job) {
  const [r] = await db`
    SELECT q.id, q.status, q.requested_at, q.started_at, q.finished_at, q.summary, r.log, r.ok
    FROM ps_job_requests q LEFT JOIN ps_job_runs r ON r.id = q.run_id
    WHERE q.job = ${job} ORDER BY q.id DESC LIMIT 1`;
  return r ? { ...r, requested_at: isoOrNull(r.requested_at), started_at: isoOrNull(r.started_at), finished_at: isoOrNull(r.finished_at) } : null;
}

// Women's football leagues: league name with "Frauen" or a Polymarket women's code (list: WOMEN_LEAGUES in jobs/football-scan.mjs).
const WOMEN = /Frauen|^(WWCQUEFA|WEUQ|WEUC|UWEC|UWCL|WSL2?|NWSL|FIFAW|U20WWC|ASEANW)$/i;

// Tennis tabs Herren / Damen (user 2026-12-07: "2 Tabs Damen Herren getrennt mit den gleichen Strategien"):
// ?gender=atp|wta, decided per match like the strategies (tourOf: atp-/wta- slug, ITF title M… / W…).
const genderParam = url => { const g = url.searchParams.get('gender'); return g === 'atp' || g === 'wta' ? g : null; };

async function signalRows(tail) {
  const rows = await db`SELECT * FROM ps_signals ${tail}`;
  return rows.map(r => ({
    sport: r.sport, league: r.tier, tier: r.tier, start: isoOrNull(r.start_time), match: r.match, player_a: r.player_a, player_b: r.player_b,
    favourite: r.favourite, pick: r.pick, rank_pick: r.pick === r.player_a ? r.rank_a : r.rank_b,
    rank_other: r.pick === r.player_a ? r.rank_b : r.rank_a,
    model_prob: N(r.model_prob), pm_price: N(r.pm_price), edge: N(r.edge), spread: N(r.spread), depth: N(r.depth),
    strategy: r.strategy, decision: r.decision, reason: r.reason, mode: r.dry_run ? 'DRY' : 'LIVE', dry_run: r.dry_run, result: r.result,
  }));
}

// Scanner state (tennis/football) comes from their worker jobs once they exist.
async function botStatus() {
  const rows = await db`
    SELECT j.name, j.live, r.started_at, r.summary, r.error FROM ps_jobs j
    LEFT JOIN LATERAL (SELECT * FROM ps_job_runs r WHERE r.job = j.name ORDER BY started_at DESC LIMIT 1) r ON true
    WHERE j.name IN ('tennis-scan', 'football-scan')`;
  return ['tennis', 'football'].map(id => {
    const r = rows.find(x => x.name === `${id}-scan`);
    return r ? { id, mode: r.live ? 'LIVE' : 'DRY', last_run: isoOrNull(r.started_at), message: r.error || r.summary } : { id };
  });
}

async function collectorStatus() {
  const rows = await db`
    SELECT j.name,
      r.started_at, r.finished_at, r.ok, r.error,
      (SELECT max(finished_at) FROM ps_job_runs x WHERE x.job = j.name AND x.ok) AS last_success
    FROM ps_jobs j
    LEFT JOIN LATERAL (SELECT * FROM ps_job_runs r WHERE r.job = j.name ORDER BY started_at DESC LIMIT 1) r ON true
    WHERE j.name IN ('positions', 'pnl', 'history')`;
  if (!rows.length) return null;
  const one = name => {
    const r = rows.find(x => x.name === name);
    if (!r || !r.started_at) return undefined;
    return { ok: r.ok !== false, running: !r.finished_at, last_success: isoOrNull(r.last_success),
      error: r.error, last_error: r.ok === false ? isoOrNull(r.finished_at) : null };
  };
  return { jobs: { live: one('positions'), pnl: one('pnl'), history: one('history') } };
}

function politicsActive() {
  return new Date() <= new Date(`${POLITICS_UNTIL}T23:59:59`);
}

async function diskInfo(p) {
  try {
    const s = await fsp.statfs(p);
    return { path: p, total: s.blocks * s.bsize, free: s.bavail * s.bsize };
  } catch { return { path: p, total: null, free: null }; }
}

async function shareMounted() {
  try {
    const mounts = await fsp.readFile('/proc/mounts', 'utf8');
    return mounts.split('\n').some(l => l.split(' ')[1] === SHARE);
  } catch { return false; }
}

// ── API ──────────────────────────────────────────────────────────────────────
// "Auswertung nach Merkmal" (user 2026-12-06: "die Ergebnisse von allen Seiten beleuchten"): decided paper buys grouped
// by one feature at a time. z = (wins − Σ price) / √Σ price·(1−price): how far the hit count is from what the prices
// predicted; |z| < 2 is indistinguishable from chance. Voids count half a win (refund at 0.5 is not modelled exactly).
function signalFacets(sport, done, SH) {
  const N = v => (v === null || v === undefined ? null : Number(v));
  const level = r => {
    if (sport !== 'tennis') return r.tier || '—';
    if (r.tier === 'itf') return itfLevel('itf', r.match) ?? 'ITF';
    const main = isMainTour(r.tier, r.match);
    return r.tier === 'atp' ? (main ? 'ATP-Tour' : 'Challenger') : (main ? 'WTA-Tour' : 'WTA 125');
  };
  const band = r => { const p = N(r.pm_price), lo = Math.floor(p * 20 + 1e-9) / 20;
    return `${lo.toFixed(2).replace('.', ',')}–${(lo + 0.05).toFixed(2).replace('.', ',')}`; };
  const lead = r => { const t = r.decided_at ?? r.first_seen; if (!t) return '—';
    const h = (new Date(r.start_time) - new Date(t)) / 3_600_000;
    return h < 2 ? 'unter 2 h' : h < 8 ? '2–8 h' : h < 24 ? '8–24 h' : 'über 24 h'; };
  const spread = r => { const s = N(r.spread); return s === null ? '—' : s <= 0.0105 ? '≤ 1 ¢' : s <= 0.0205 ? '2 ¢' : '3–4 ¢'; };
  const ranks = r => r.rank_a && r.rank_b ? 'beide bekannt' : r.rank_a || r.rank_b ? 'nur einer bekannt' : 'keiner bekannt';
  const ORDER = { lead: ['unter 2 h', '2–8 h', '8–24 h', 'über 24 h', '—'], spread: ['≤ 1 ¢', '2 ¢', '3–4 ¢', '—'] };
  const defs = [
    { key: 'level', title: sport === 'tennis' ? 'Turnierstufe' : 'Liga', f: level, sort: 'n', max: sport === 'tennis' ? 20 : 12 },
    { key: 'band', title: 'Preis beim Kauf', f: band, sort: 'label' },
    { key: 'side', title: 'Favorit oder Außenseiter', f: r => r.pick === r.favourite ? 'Favorit' : 'Außenseiter', sort: 'n' },
    ...(sport === 'tennis' ? [{ key: 'ranks', title: 'Rangliste', f: ranks, sort: 'n' }] : []),
    { key: 'lead', title: 'Vorlauf bis Spielbeginn', f: lead, sort: 'lead' },
    { key: 'spread', title: 'Spread beim Kauf', f: spread, sort: 'spread' },
  ];
  return defs.map(d => {
    const g = new Map();
    for (const r of done) {
      const k = d.f(r), p = N(r.pm_price);
      const x = g.get(k) ?? { label: k, n: 0, wins: 0, losses: 0, voids: 0, sp: 0, var: 0, pnl: 0 };
      x.n++; x.sp += p; x.var += p * (1 - p);
      if (r.result === 'win') { x.wins++; x.pnl += SH * (1 - p); }
      else if (r.result === 'loss') { x.losses++; x.pnl -= SH * p; }
      else { x.voids++; x.pnl += SH * (0.5 - p); }
      g.set(k, x);
    }
    let groups = [...g.values()].map(x => ({ label: x.label, n: x.n, wins: x.wins, losses: x.losses,
      hit: x.wins + x.losses ? x.wins / (x.wins + x.losses) : null, avg_price: x.sp / x.n, pnl: +x.pnl.toFixed(2),
      z: x.var > 0 ? +((x.wins + 0.5 * x.voids - x.sp) / Math.sqrt(x.var)).toFixed(2) : null }));
    if (d.sort === 'n') groups.sort((a, b) => b.n - a.n);
    else if (d.sort === 'label') groups.sort((a, b) => a.label.localeCompare(b.label));
    else groups.sort((a, b) => ORDER[d.sort].indexOf(a.label) - ORDER[d.sort].indexOf(b.label));
    if (d.max) groups = groups.slice(0, d.max);
    return { key: d.key, title: d.title, groups };
  });
}

const api = {
  'GET /api/config': async () => ({
    politicsUntil: POLITICS_UNTIL,
    politicsActive: politicsActive(),
    readOnly: true,
  }),

  'GET /api/overview': async () => {
    const wallets = await db`SELECT label, pusd FROM ps_wallets`;
    let kpis = null;                          // null until the worker has written data
    if (wallets.length) {
      const [pos] = await db`SELECT coalesce(sum(value), 0) AS v, count(*)::int AS n, coalesce(sum(value) FILTER (WHERE redeemable), 0) AS r FROM ps_positions`;
      const m = Object.fromEntries((await db`SELECT key, value FROM ps_metrics`).map(r => [r.key, N(r.value)]));
      const [h] = await db`SELECT count(*)::int AS n, count(*) FILTER (WHERE result = 'WIN')::int AS w FROM ps_closed_positions WHERE closed_at >= now() - interval '30 days'`;
      kpis = {
        balance: N(wallets.find(w => w.label === 'Deposit')?.pusd), proxy_balance: N(wallets.find(w => w.label === 'Proxy')?.pusd),
        positions_value: N(pos.v), positions_count: pos.n, redeemable_value: N(pos.r),
        pnl_today: m.pnl_today ?? null, pnl_total: m.pnl_total ?? null,
        trades_30d: h.n, win_rate_30d: h.n ? h.w / h.n : null,
      };
    }
    const days = await db`SELECT day, pnl FROM ps_pnl_daily WHERE day >= current_date - 30 ORDER BY day`;
    const base = days.length ? N(days[0].pnl) : 0;
    const pnl = days.map(d => ({
      date: new Date(d.day).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', timeZone: 'UTC' }),
      pnl: Math.round((N(d.pnl) - base) * 100) / 100,
    }));
    const signals = await signalRows(db`WHERE decision = 'BUY' AND start_time > now() ORDER BY start_time LIMIT 10`);
    return { kpis, pnl, bots: await botStatus(), signals };
  },

  // Paper-mode evaluation: every BUY signal as if 5 shares were bought at pm_price.
  'GET /api/signals/stats': async (req, url) => {
    const sport = url.searchParams.get('sport') || 'tennis';
    const gender = sport === 'tennis' ? genderParam(url) : null;
    const rows = (await db`SELECT strategy, tier, pm_price, result, resolved_at, start_time, match, pick, favourite, rank_a, rank_b, spread,
        decided_at, first_seen FROM ps_signals
      WHERE sport = ${sport} AND decision = 'BUY' AND dry_run`).filter(r => !gender || tourOf(r.tier, r.match) === gender);
    const tiers = sport === 'tennis' ? ['atp', 'wta', 'itf']
      : Object.entries(rows.reduce((a, r) => (a[r.tier] = (a[r.tier] || 0) + 1, a), {})).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([t]) => t);
    const SH = 5;
    // Strategy lines: tennis has several paper strategies (a signal can carry "A+C+D"), football A/B.
    const lines = sport === 'tennis' ? TENNIS_STRATEGIES.map(x => ({ key: x.key, label: x.label }))
      : [{ key: 'A', label: 'A (Favorit)' }, { key: 'B', label: 'B (Buchmacher)' }];
    const has = (r, k) => strategyKeys(r.strategy).includes(k);
    const groups = [
      ['Alle Kaufsignale', () => true],
      ...lines.map(l => [l.label, r => has(r, l.key)]),
      ...(sport === 'football' ? [['nur A', r => r.strategy === 'A'], ['nur B', r => r.strategy === 'B'], ['A+B', r => r.strategy === 'A+B']] : []),
      // Women's football did best in the past real trades (user, 2026-12-04): own rows (league name with "Frauen" or a women's league code).
      ...(sport === 'football' ? [['Frauen', r => WOMEN.test(r.tier ?? '')], ['Männer', r => !WOMEN.test(r.tier ?? '')]] : []),
      ...tiers.map(t => [`${sport === 'tennis' ? 'Tour' : 'Liga'} ${String(t).toUpperCase()}`, r => r.tier === t]),
    ];
    const stats = groups.map(([label, f]) => {
      const g = rows.filter(f), done = g.filter(r => r.result);
      const wins = done.filter(r => r.result === 'win').length, losses = done.filter(r => r.result === 'loss').length;
      let pnl = 0, stake = 0;
      for (const r of done) {
        const p = N(r.pm_price); stake += SH * p;
        pnl += r.result === 'win' ? SH * (1 - p) : r.result === 'loss' ? -SH * p : SH * (0.5 - p);
      }
      return { label, signals: g.length, resolved: done.length, wins, losses,
        hit: wins + losses ? wins / (wins + losses) : null,
        avg_price: done.length ? done.reduce((a, r) => a + N(r.pm_price), 0) / done.length : null,
        pnl: done.length ? pnl : null, roi: stake ? pnl / stake : null };
    }).filter(s => s.signals > 0 || lines.some(l => l.label === s.label) || s.label === 'Frauen');
    // Running evaluation: cumulative paper P&L in order of the match start (all / A / B), plus the decided signals.
    const pnlOf = r => { const p = N(r.pm_price); return r.result === 'win' ? SH * (1 - p) : r.result === 'loss' ? -SH * p : SH * (0.5 - p); };
    const done = rows.filter(r => r.result).sort((a, b) => a.start_time - b.start_time);
    let all = 0;
    const cum = Object.fromEntries(lines.map(l => [l.key, 0]));
    const timeline = done.map(r => {
      const x = pnlOf(r); all += x;
      for (const k of strategyKeys(r.strategy)) if (k in cum) cum[k] += x;
      return { t: isoOrNull(r.start_time), all: +all.toFixed(2), s: Object.fromEntries(Object.entries(cum).map(([k, v]) => [k, +v.toFixed(2)])) };
    });
    const decided = done.slice().reverse().map(r => ({ start: isoOrNull(r.start_time), match: r.match, pick: r.pick, strategy: r.strategy,
      tier: r.tier, pm_price: N(r.pm_price), result: r.result, pnl: +pnlOf(r).toFixed(2) }));
    const pending = rows.filter(r => !r.result && r.start_time < new Date()).length;
    const upcoming = rows.filter(r => !r.result && r.start_time >= new Date()).length;
    return { shares: SH, lines, stats, timeline, decided, pending, upcoming, facets: signalFacets(sport, done, SH) };
  },

  'GET /api/signals': async (req, url) => {
    const sport = url.searchParams.get('sport');
    const gender = sport === 'tennis' ? genderParam(url) : null;
    // Upcoming and the last 2 days (to see how decided matches went).
    const signals = await signalRows(sport
      ? db`WHERE sport = ${sport} AND start_time > now() - interval '2 days' ORDER BY start_time`
      : db`WHERE start_time > now() - interval '2 days' ORDER BY start_time`);
    return { signals: gender ? signals.filter(r => tourOf(r.tier, r.match) === gender) : signals };
  },

  // ScalperV2 (weather scalper, /root/scalperv2) — read-only from its sv2_* tables.
  'GET /api/scalper': async () => {
    const [st] = await db`SELECT instance, updated_at, status FROM sv2_status WHERE instance = 'beijing-shanghai'`;
    const num = v => v == null ? null : Number(v);
    // Price and value per position: open → bid now (unrealized); resolved → payout per share (win 1, loss 0, void 0.5);
    // exited → exit price. Before, resolved rows showed "—" and looked like missing data (user 2026-12-06).
    const posValue = r => {
      const unit = r.status === 'open' ? num(r.last_bid)
        : r.result === 'win' ? 1 : r.result === 'loss' ? 0 : r.result === 'void' ? 0.5
        : r.status === 'exited' ? num(r.exit_price) : null;
      if (unit == null) return { unit_price: null, value: null, upnl: null, final: r.status !== 'open' };
      const value = +(Number(r.shares) * unit).toFixed(4);
      return { unit_price: unit, value, upnl: +(value - Number(r.cost)).toFixed(4), final: r.status !== 'open' };
    };
    const decisions = (await db`SELECT d.city, d.ymd, d.decision, d.reason, d.leader_temp, d.leader_ask, d.metar_phase, d.detail, d.first_at, d.last_at, d.n, d.nowcast_p,
        c.timezone
      FROM sv2_decisions d LEFT JOIN sv2_cities c ON c.instance = d.instance AND c.city = d.city
      WHERE d.instance = 'beijing-shanghai' ORDER BY d.last_at DESC LIMIT 200`).map(r => ({ ...r, leader_ask: num(r.leader_ask), nowcast_p: num(r.nowcast_p) }));
    const positions = (await db`SELECT p.id, p.dry_run, p.city, p.ymd, p.temp_label, p.entry_price, p.shares, p.cost, p.opened_at, p.metar_phase, p.min_from_obs,
        p.status, p.exit_price, p.exit_at, p.exit_reason, p.result, p.winner_label, p.resolved_at, p.pnl, p.nowcast_p, p.last_bid, p.last_ask, p.last_price_at,
        c.timezone
      FROM sv2_positions p LEFT JOIN sv2_cities c ON c.instance = p.instance AND c.city = p.city
      WHERE p.instance = 'beijing-shanghai' ORDER BY p.opened_at DESC LIMIT 200`)
      .map(r => ({ ...r, entry_price: num(r.entry_price), shares: num(r.shares), cost: num(r.cost), exit_price: num(r.exit_price), pnl: num(r.pnl), min_from_obs: num(r.min_from_obs), nowcast_p: num(r.nowcast_p),
        last_bid: num(r.last_bid), last_ask: num(r.last_ask),
        ...posValue(r) }));
    const collapses = (await db`SELECT city, ymd, temp_label, from_ask, to_ask, started_at, metar_phase, min_from_obs
      FROM sv2_collapses WHERE instance = 'beijing-shanghai' ORDER BY started_at DESC LIMIT 200`)
      .map(r => ({ ...r, from_ask: num(r.from_ask), to_ask: num(r.to_ask), min_from_obs: num(r.min_from_obs) }));
    // Evaluation per METAR phase at entry / at the start of a collapse.
    const phases = ['pre', 'hard', 'post', 'free'];
    const byPhase = phases.map(ph => {
      const ps = positions.filter(x => x.metar_phase === ph), done = ps.filter(x => x.result);
      return { phase: ph, buys: ps.length, resolved: done.length, wins: done.filter(x => x.result === 'win').length,
        pnl: ps.some(x => x.pnl != null) ? ps.reduce((a, x) => a + (x.pnl ?? 0), 0) : null, collapses: collapses.filter(c => c.metar_phase === ph).length };
    });
    // Risk limits from the instance params (were hard-coded "20 $" / "−5 $" in the page before 2026-12-06).
    const [inst] = await db`SELECT params FROM sv2_instances WHERE name = 'beijing-shanghai'`.catch(() => []);
    const pr = inst?.params ?? {};
    const limits = { daily_notional_cap: num(pr.daily_notional_cap), daily_loss_cap: num(pr.daily_loss_cap), max_open_total: num(pr.max_open_total) };
    return { status: st ? { ...st.status, updated_at: st.updated_at } : null, limits, decisions, positions, collapses, byPhase };
  },

  'GET /api/politics': async () => {
    if (!politicsActive()) return { active: false, positions: [] };
    return { active: true, until: POLITICS_UNTIL, positions: await positionRows(db`WHERE p.category = 'politics'`) };
  },

  'GET /api/positions': async () => ({ positions: await positionRows() }),

  'GET /api/history': async () => {
    const rows = await db`
      SELECT c.*, w.label AS wallet_label FROM ps_closed_positions c
      LEFT JOIN ps_wallets w ON lower(w.address) = c.wallet
      ORDER BY c.closed_at DESC NULLS LAST`;
    return { trades: rows.map(t => ({
      closed_at: isoOrNull(t.closed_at), category: t.category, market: t.market, outcome: t.outcome, wallet: t.wallet_label || 'Proxy',
      shares: N(t.shares), entry: N(t.entry), exit: N(t.exit), cost: N(t.cost), pnl: N(t.pnl), result: t.result,
    })) };
  },

  'GET /api/logs': async (req, url) => {
    const level = (url.searchParams.get('level') || 'ALL').toUpperCase();
    let files = [];
    try { files = (await fsp.readdir(LOG_DIR)).filter(f => f.startsWith('poly-sports') && f.endsWith('.log')); }
    catch { /* share not mounted */ }
    const lines = [];
    for (const f of files) {
      const text = await readTail(path.join(LOG_DIR, f), 256 * 1024);
      for (const l of text.trim().split('\n').slice(-300)) {
        if (!l) continue;
        const lv = (/\[(DEBUG|INFO|WARN|ERROR)\]/.exec(l) || [])[1] || 'INFO';
        if (level === 'ALL' || lv === level) lines.push({ file: f, level: lv, text: l });
      }
    }
    lines.sort((a, b) => a.text.localeCompare(b.text));
    return { lines: lines.slice(-500) };
  },

  'GET /api/jobs': async () => {
    if (!db) return { jobs: [], runs: [], error: 'DATABASE_URL not set' };
    const jobs = await db`
      SELECT j.name, j.description, j.enabled, j.live, j.every_sec, j.then_jobs, j.next_run,
             r.started_at AS last_start, r.finished_at AS last_finish, r.ok AS last_ok, r.summary AS last_summary, r.error AS last_error,
             (SELECT max(started_at) FROM ps_job_runs x WHERE x.job = j.name AND x.ok) AS last_success,
             (SELECT count(*)::int FROM ps_job_runs x WHERE x.job = j.name AND x.ok = false AND x.started_at > now() - interval '24 hours') AS fails_24h
      FROM ps_jobs j
      LEFT JOIN LATERAL (SELECT * FROM ps_job_runs r WHERE r.job = j.name ORDER BY started_at DESC LIMIT 1) r ON true
      ORDER BY j.name`;
    const runs = await db`
      SELECT id, job, trigger, live, started_at, finished_at, ok, summary, error,
             extract(epoch FROM (coalesce(finished_at, now()) - started_at))::float AS secs
      FROM ps_job_runs ORDER BY started_at DESC LIMIT 200`;
    return { jobs, runs, now: new Date().toISOString() };
  },

  // Tennis rankings: weekly PDF upload (dashboard write actions: this, manual ranks, USDC.e → pUSD request; no trading).
  'GET /api/rankings': async () => ({
    tours: await db`
      SELECT t.tour, count(r.*)::int AS players, max(r.rank) AS max_rank,
             (SELECT max(uploaded_at) FROM ps_ranking_uploads u WHERE u.tour = t.tour) AS uploaded_at,
             (SELECT filename FROM ps_ranking_uploads u WHERE u.tour = t.tour ORDER BY uploaded_at DESC LIMIT 1) AS filename
      FROM (VALUES ('atp'), ('wta')) AS t(tour) LEFT JOIN ps_tennis_rankings r ON r.tour = t.tour
      GROUP BY t.tour ORDER BY t.tour`,
  }),

  'POST /api/rankings/upload': async (req, url) => {
    const want = url.searchParams.get('tour');
    if (!['atp', 'wta'].includes(want)) return { status: 400, body: { ok: false, message: 'tour muss atp oder wta sein' } };
    try {
    const buf = await readRaw(req, 25 * 1024 * 1024);
    if (buf.subarray(0, 5).toString() !== '%PDF-') return { status: 400, body: { ok: false, message: 'Keine PDF-Datei.' } };
    const { pdfToText, parseRankingsText, storeRankings } = await import('../lib/rankings.mjs');
    const parsed = parseRankingsText(await pdfToText(buf));
    if (parsed.tour !== want) return { status: 400, body: { ok: false, message: `Das PDF sieht nach ${parsed.tour.toUpperCase()} aus, nicht ${want.toUpperCase()}.` } };
    const filename = String(url.searchParams.get('name') || '').replace(/[^\w. -]/g, '').slice(0, 100);
    const count = await storeRankings(db, { tour: want, players: parsed.players, filename, by: req.clientIp });
    log('INFO', `rankings ${want} uploaded: ${count} players (${filename}) from ${req.clientIp}`);
    return { ok: true, tour: want, count, top: parsed.players.slice(0, 3).map(p => `${p.rank}. ${p.name}`) };
    } catch (e) {
      log('WARN', `rankings ${want} upload failed: ${e.message}`);
      // Details only in the log; the browser gets a plain message.
      const message = e.status === 413 ? 'Datei zu groß (max. 25 MB).' : 'Upload fehlgeschlagen: Das PDF konnte nicht gelesen oder gespeichert werden.';
      return { status: e.status || 400, body: { ok: false, message } };
    }
  },

  // Manual tennis ranks (user 2026-12-06): the page "Ranglisten" lists players of upcoming matches that have no rank in
  // the ATP/WTA PDF lists and no manual entry younger than 60 days; the user types the rank in. Second write action.
  'GET /api/rankings/manual': async () => {
    const days = MANUAL_RANK_DAYS;
    const pdf = await db`SELECT tour, name_key, rank FROM ps_tennis_rankings`;
    const pdfIdx = { atp: rankIndex(pdf.filter(r => r.tour === 'atp')), wta: rankIndex(pdf.filter(r => r.tour === 'wta')) };
    const entries = await db`SELECT DISTINCT ON (tour, name_key) id, tour, name, name_key, rank, scale, entered_at,
        (entered_at > now() - make_interval(days => ${days})) AS valid,
        ${days} - extract(epoch FROM now() - entered_at)::float / 86400 AS days_left
      FROM ps_tennis_manual_ranks ORDER BY tour, name_key, entered_at DESC`;
    const man = new Map(entries.map(e => [`${e.tour}:${e.name_key}`, e]));
    const sigs = await db`SELECT tier, match, player_a, player_b, ask_a, ask_b, start_time FROM ps_signals
      WHERE sport = 'tennis' AND start_time > now() AND result IS NULL ORDER BY start_time`;
    const missing = new Map();
    for (const g of sigs) {
      if (isMainTour(g.tier, g.match)) continue;
      const tour = tourOf(g.tier, g.match); if (!tour) continue;
      const pl = [[g.player_a, g.ask_a], [g.player_b, g.ask_b]];
      pl.forEach(([name, ask], i) => {
        if (pdfIdx[tour](name)) return;
        const key = `${tour}:${nameKey(name)}`, m = man.get(key);
        if (m?.valid) return;
        const [opp] = pl[1 - i], oppPdf = pdfIdx[tour](opp), oppMan = man.get(`${tour}:${nameKey(opp)}`);
        const row = missing.get(key) ?? { name, tour, matches: 0, next: g.start_time, tournament: String(g.match).split(':')[0],
          opponent: opp, opp_rank: oppPdf ?? (oppMan?.valid && (oppMan.rank > 0 || oppMan.scale === 'junior') ? oppMan.rank : null), opp_scale: oppPdf ? 'atp_wta' : oppMan?.valid && (oppMan.rank > 0 || oppMan.scale === 'junior') ? oppMan.scale : null,
          price: ask === null ? null : Number(ask), expired: m ? m.entered_at : null };
        row.matches++; missing.set(key, row);
      });
    }
    return { days, missing: [...missing.values()], entries: entries.filter(e => e.valid) };
  },

  'POST /api/rankings/manual': async req => {
    const b = await readBody(req, 2000);
    const name = String(b.name ?? '').trim().slice(0, 80), tour = b.tour, scale = b.scale, rank = Number(b.rank);
    if (!name || !['atp', 'wta'].includes(tour) || !['itf', 'atp_wta', 'junior'].includes(scale) || !Number.isInteger(rank) || rank < 0 || rank > 9999)
      return { status: 400, body: { ok: false, message: 'Name, Tour, Skala und Rang (0 = kein Ranking, sonst 1–9999) angeben.' } };
    const [r] = await db`INSERT INTO ps_tennis_manual_ranks (tour, name, name_key, rank, scale, entered_by)
      VALUES (${tour}, ${name}, ${nameKey(name)}, ${rank}, ${scale}, ${req.clientIp ?? null}) RETURNING id`;
    log('INFO', `manual rank ${tour} ${name} = ${rank} (${scale}) from ${req.clientIp}`);
    return { ok: true, id: r.id };
  },

  'POST /api/rankings/manual/delete': async req => {
    const id = Number((await readBody(req, 200)).id);
    if (!Number.isInteger(id)) return { status: 400, body: { ok: false, message: 'id fehlt' } };
    await db`DELETE FROM ps_tennis_manual_ranks WHERE id = ${id}`;
    log('INFO', `manual rank #${id} deleted from ${req.clientIp}`);
    return { ok: true };
  },

  // Tennis player profiles (user 2026-12-06): stats from ps_tennis_players / ps_tennis_player_matches (job tennis-players),
  // plus the hand-kept "Steckbrief" (ps_tennis_player_info) and match notes (ps_tennis_match_notes) typed in here.
  'GET /api/players': async (req, url) => {
    const q = String(url.searchParams.get('q') || '').trim().slice(0, 60);
    const cols = db`p.player_key, p.name, p.gender, p.matches, p.wins, p.losses, p.voids, p.exp_wins, p.priced, p.form, p.streak,
      p.last_match, p.levels, p.rank, p.rank_source, (i.player_key IS NOT NULL) AS has_info`;
    let rows;
    if (q) {
      const like = `%${q.replace(/[%_\\]/g, m => '\\' + m)}%`;
      rows = await db`SELECT ${cols} FROM ps_tennis_players p LEFT JOIN ps_tennis_player_info i USING (player_key)
        WHERE p.name ILIKE ${like} OR p.player_key LIKE ${`%${nameKey(q)}%`} ORDER BY p.last_match DESC NULLS LAST LIMIT 100`;
    } else {
      // Default: the players of upcoming tennis matches in our scans (what one wants to look up before a decision).
      const sigs = await db`SELECT player_a, player_b FROM ps_signals WHERE sport = 'tennis' AND result IS NULL AND start_time > now() - interval '6 hours'`;
      const keys = [...new Set(sigs.flatMap(s => [nameKey(s.player_a), nameKey(s.player_b)]))];
      rows = keys.length ? await db`SELECT ${cols} FROM ps_tennis_players p LEFT JOIN ps_tennis_player_info i USING (player_key)
        WHERE p.player_key IN ${db(keys)} ORDER BY p.name` : [];
      const known = new Set(rows.map(r => r.player_key));
      const names = new Map(sigs.flatMap(s => [[nameKey(s.player_a), s.player_a], [nameKey(s.player_b), s.player_b]]));
      for (const k of keys) if (!known.has(k)) {
        const full = await resolvePlayerKey(k);           // shortened name → its full profile (once, not twice)
        if (full && !known.has(full)) {
          const [r] = await db`SELECT ${cols} FROM ps_tennis_players p LEFT JOIN ps_tennis_player_info i USING (player_key) WHERE p.player_key = ${full}`;
          if (r) { rows.push(r); known.add(full); continue; }
        }
        if (!full) rows.push({ player_key: k, name: names.get(k), matches: 0, wins: 0, losses: 0, voids: 0 });
      }
    }
    const [{ n, upd }] = await db`SELECT count(*)::int AS n, max(updated_at) AS upd FROM ps_tennis_players`;
    return { q, total: n, updated_at: isoOrNull(upd), players: rows.map(r => ({ ...r, exp_wins: N(r.exp_wins), last_match: isoOrNull(r.last_match) })) };
  },

  'GET /api/player': async (req, url) => {
    let key = url.searchParams.get('key') || nameKey(url.searchParams.get('name') || '');
    if (!key) return { status: 400, body: { ok: false, message: 'Spieler fehlt' } };
    let [p] = await db`SELECT * FROM ps_tennis_players WHERE player_key = ${key}`;
    const short = p ? null : key;                       // shortened name in an upcoming match → full profile
    if (!p) { const full = await resolvePlayerKey(key); if (full) { key = full; [p] = await db`SELECT * FROM ps_tennis_players WHERE player_key = ${key}`; } }
    const isMe = n => { const k = nameKey(n); return k === key || (short && k === short); };
    const [info] = await db`SELECT * FROM ps_tennis_player_info WHERE player_key = ${key}`;
    const matches = await db`SELECT m.slug, m.start_time, m.level, m.tournament, coalesce(s.surface, m.surface) AS surface,
        m.opponent, m.opp_key, m.result, m.price, m.rank, m.opp_rank, n.note, o.form AS opp_form,
        CASE WHEN m.result <> 'void' OR w.slug IS NULL THEN NULL WHEN w.withdrew_key = m.player_key THEN 'gave' ELSE 'got' END AS wo
      FROM ps_tennis_player_matches m
      LEFT JOIN ps_tennis_surfaces s ON s.tournament = m.tournament
      LEFT JOIN ps_tennis_walkovers w ON w.slug = m.slug
      LEFT JOIN ps_tennis_match_notes n ON n.player_key = m.player_key AND n.slug = m.slug
      LEFT JOIN ps_tennis_players o ON o.player_key = m.opp_key
      WHERE m.player_key = ${key} ORDER BY m.start_time DESC NULLS LAST, m.slug`;
    // Upcoming matches from our scans (not settled yet), so the profile also shows what is next.
    const next = await db`SELECT event_slug AS slug, start_time, match, player_a, player_b, ask_a, ask_b, decision, strategy
      FROM ps_signals WHERE sport = 'tennis' AND result IS NULL AND start_time > now() - interval '6 hours' ORDER BY start_time`;
    const upcoming = next.filter(s => isMe(s.player_a) || isMe(s.player_b)).map(s => {
      const a = isMe(s.player_a);
      return { slug: s.slug, start: isoOrNull(s.start_time), tournament: String(s.match).split(':')[0], opponent: a ? s.player_b : s.player_a,
        price: N(a ? s.ask_a : s.ask_b), decision: s.decision, strategy: s.strategy };
    });
    const name = p?.name ?? info?.name ?? url.searchParams.get('name') ?? key;
    // Win rate per surface and per level, live (manual surfaces count at once); expected = Σ pre-game price.
    const split = by => {
      const g = {};
      for (const m of matches) {
        if (m.result === 'void') continue;
        const k = by(m) ?? 'unbekannt', x = g[k] ??= { key: k, n: 0, w: 0, exp: 0, priced: 0 };
        x.n++; if (m.result === 'win') x.w++;
        if (m.price !== null) { x.exp += Number(m.price); x.priced++; }
      }
      return Object.values(g).sort((a, b) => b.n - a.n);
    };
    if (p) p.withdrawals = matches.filter(m => m.wo === 'gave').length;     // live (the job recounts every 3 h)
    return {
      key, name, by_surface: split(m => m.surface), by_level: split(m => m.level),
      stats: p ? { ...p, exp_wins: N(p.exp_wins), first_match: isoOrNull(p.first_match), last_match: isoOrNull(p.last_match), updated_at: isoOrNull(p.updated_at) } : null,
      info: info ? { ...info, updated_at: isoOrNull(info.updated_at) } : null,
      matches: matches.map(m => ({ ...m, start_time: isoOrNull(m.start_time), price: N(m.price) })),
      upcoming,
    };
  },

  'POST /api/player/info': async req => {
    const b = await readBody(req, 20_000);
    const key = String(b.key ?? ''), name = String(b.name ?? '').trim().slice(0, 80);
    if (!key || !name || key !== nameKey(name) && !(await db`SELECT 1 FROM ps_tennis_players WHERE player_key = ${key}`).length)
      return { status: 400, body: { ok: false, message: 'Spieler unbekannt' } };
    const txt = (v, n = 120) => { const s = String(v ?? '').trim().slice(0, n); return s || null; };
    const born = b.born === '' || b.born === null || b.born === undefined ? null : Number(b.born);
    if (born !== null && !(Number.isInteger(born) && born >= 1960 && born <= 2020))
      return { status: 400, body: { ok: false, message: 'Jahrgang: vierstellige Jahreszahl (1960–2020)' } };
    const extra = (Array.isArray(b.extra) ? b.extra : []).slice(0, 40)
      .map(e => ({ k: String(e?.k ?? '').trim().slice(0, 40), v: String(e?.v ?? '').trim().slice(0, 300) })).filter(e => e.k || e.v);
    const row = { player_key: key, name, country: txt(b.country, 60), born, hand: txt(b.hand, 20), backhand: txt(b.backhand, 20),
      surface: txt(b.surface, 40), status: txt(b.status, 200), notes: txt(b.notes, 4000), extra: db.json(extra),
      updated_at: new Date(), updated_by: req.clientIp ?? null };
    await db`INSERT INTO ps_tennis_player_info ${db(row)} ON CONFLICT (player_key) DO UPDATE SET
      name = EXCLUDED.name, country = EXCLUDED.country, born = EXCLUDED.born, hand = EXCLUDED.hand, backhand = EXCLUDED.backhand,
      surface = EXCLUDED.surface, status = EXCLUDED.status, notes = EXCLUDED.notes, extra = EXCLUDED.extra,
      updated_at = EXCLUDED.updated_at, updated_by = EXCLUDED.updated_by`;
    log('INFO', `player info ${name} saved from ${req.clientIp}`);
    return { ok: true };
  },

  // Surfaces per tournament: SofaSport fills what it knows; the rest is typed in here (manual wins).
  'GET /api/surfaces': async () => {
    const rows = await db`SELECT m.tournament, count(DISTINCT m.slug)::int AS matches, max(m.start_time) AS last,
        s.surface, s.source, s.updated_at
      FROM ps_tennis_player_matches m LEFT JOIN ps_tennis_surfaces s USING (tournament)
      WHERE m.tournament IS NOT NULL GROUP BY m.tournament, s.surface, s.source, s.updated_at`;
    // Tournaments of upcoming scans first (what matters next), then by number of matches.
    const next = new Set((await db`SELECT DISTINCT match FROM ps_signals
      WHERE sport = 'tennis' AND result IS NULL AND start_time > now() - interval '6 hours'`).map(r => tournamentOf(r.match)).filter(Boolean));
    // Upcoming tournaments without a finished match yet: still show the surface that is already stored (bug 2026-12-06).
    const stored = new Map((await db`SELECT tournament, surface, source, updated_at FROM ps_tennis_surfaces`).map(r => [r.tournament, r]));
    for (const t of next) if (!rows.some(r => r.tournament === t)) {
      const st = stored.get(t);
      rows.push({ tournament: t, matches: 0, last: null, surface: st?.surface ?? null, source: st?.source ?? null, updated_at: st?.updated_at ?? null });
    }
    return { surfaces: rows.map(r => ({ ...r, last: isoOrNull(r.last), updated_at: isoOrNull(r.updated_at), upcoming: next.has(r.tournament) })) };
  },

  'POST /api/surface': async req => {
    const b = await readBody(req, 1000);
    const t = String(b.tournament ?? '').trim().slice(0, 100), surface = b.surface;
    if (!t) return { status: 400, body: { ok: false, message: 'Turnier fehlt' } };
    if (!surface) { await db`DELETE FROM ps_tennis_surfaces WHERE tournament = ${t}`; return { ok: true }; }
    if (!SURFACES.includes(surface)) return { status: 400, body: { ok: false, message: `Belag: ${SURFACES.join(', ')}` } };
    await db`INSERT INTO ps_tennis_surfaces (tournament, surface, source, updated_by) VALUES (${t}, ${surface}, 'manuell', ${req.clientIp ?? null})
      ON CONFLICT (tournament) DO UPDATE SET surface = EXCLUDED.surface, source = 'manuell', updated_at = now(), updated_by = EXCLUDED.updated_by`;
    log('INFO', `surface ${t} = ${surface} from ${req.clientIp}`);
    return { ok: true };
  },

  // After a manual rank from the Steckbrief: put it into the profile at once (the job does the same every 3 h).
  'POST /api/player/rank-refresh': async req => {
    const key = String((await readBody(req, 500)).key ?? '');
    const [m] = await db`SELECT rank, scale FROM ps_tennis_manual_ranks WHERE name_key = ${key} ORDER BY entered_at DESC LIMIT 1`;
    if (!m) return { ok: false };
    await db`UPDATE ps_tennis_players SET rank = ${m.rank > 0 ? m.rank : null}, rank_source = ${m.rank > 0 ? `manuell, ${({ itf: 'ITF-Rangliste', atp_wta: 'ATP/WTA', junior: 'Junioren' })[m.scale] ?? m.scale}` : 'manuell: kein Ranking'}
      WHERE player_key = ${key} AND coalesce(rank_source, '') NOT LIKE '%Liste'`;
    return { ok: true };
  },

  // Cancelled match: who withdrew (user research). who = self | opp | '' (unknown → delete).
  'POST /api/player/walkover': async req => {
    const b = await readBody(req, 1000);
    const key = String(b.key ?? ''), slug = String(b.slug ?? ''), who = String(b.who ?? '');
    const [m] = await db`SELECT opp_key FROM ps_tennis_player_matches WHERE player_key = ${key} AND slug = ${slug} AND result = 'void'`;
    if (!m || !['self', 'opp', ''].includes(who)) return { status: 400, body: { ok: false, message: 'Spiel unbekannt oder nicht abgesagt' } };
    if (!who) await db`DELETE FROM ps_tennis_walkovers WHERE slug = ${slug}`;
    else await db`INSERT INTO ps_tennis_walkovers (slug, withdrew_key, updated_by) VALUES (${slug}, ${who === 'self' ? key : m.opp_key}, ${req.clientIp ?? null})
      ON CONFLICT (slug) DO UPDATE SET withdrew_key = EXCLUDED.withdrew_key, updated_at = now(), updated_by = EXCLUDED.updated_by`;
    log('INFO', `walkover ${slug}: ${who || 'unknown'} (${key}) from ${req.clientIp}`);
    return { ok: true };
  },

  'POST /api/player/match-note': async req => {
    const b = await readBody(req, 2000);
    const key = String(b.key ?? ''), slug = String(b.slug ?? ''), note = String(b.note ?? '').trim().slice(0, 300);
    const [m] = await db`SELECT 1 FROM ps_tennis_player_matches WHERE player_key = ${key} AND slug = ${slug}`;
    if (!m) return { status: 400, body: { ok: false, message: 'Spiel unbekannt' } };
    if (note) await db`INSERT INTO ps_tennis_match_notes (player_key, slug, note, updated_by) VALUES (${key}, ${slug}, ${note}, ${req.clientIp ?? null})
      ON CONFLICT (player_key, slug) DO UPDATE SET note = EXCLUDED.note, updated_at = now(), updated_by = EXCLUDED.updated_by`;
    else await db`DELETE FROM ps_tennis_match_notes WHERE player_key = ${key} AND slug = ${slug}`;
    return { ok: true };
  },

  // USDC.e → pUSD on demand: the dashboard only queues a request (ps_job_requests); the worker runs the
  // job with the trading key. Balances are read on-chain (public RPC, no keys).
  'GET /api/convert': async () => ({ ...(await walletTokenBalances()), request: await lastRequest('usdce-convert') }),

  'POST /api/convert': async req => {
    const { usdce } = await walletTokenBalances();
    if (usdce === null || usdce < 0.1) return { status: 400, body: { ok: false, message: 'Kein USDC.e zum Umwandeln auf dem Deposit Wallet.' } };
    // Check and insert in one statement under a transaction lock, so two quick clicks can't queue two runs.
    const [r] = await db.begin(async tx => {
      await tx`SELECT pg_advisory_xact_lock(hashtext('ps_request:usdce-convert'))`;
      return tx`INSERT INTO ps_job_requests (job, live, requested_by)
        SELECT 'usdce-convert', true, ${req.clientIp ?? null}
        WHERE NOT EXISTS (SELECT 1 FROM ps_job_requests WHERE job = 'usdce-convert' AND status IN ('pending', 'running'))
        RETURNING id`;
    });
    if (!r) return { status: 409, body: { ok: false, message: 'Umwandlung läuft bereits.' } };
    log('INFO', `usdce-convert requested (${usdce.toFixed(2)} USDC.e) from ${req.clientIp}`);
    return { ok: true, id: r.id };
  },

  'GET /api/status': async () => {
    const w = await db`SELECT address, label, pusd, updated_at FROM ps_wallets`;
    const dep = w.find(x => x.label === 'Deposit'), prx = w.find(x => x.label === 'Proxy');
    return {
      server: { uptime: Math.round((Date.now() - STARTED) / 1000), node: process.version, host: os.hostname(), pid: process.pid },
      memory: { total: os.totalmem(), free: os.freemem() },
      disk: await diskInfo('/'),
      share: { mounted: await shareMounted(), ...(await diskInfo(SHARE)) },
      bots: await botStatus(),
      collector: await collectorStatus(),
      wallets: dep ? {
        deposit: { address: dep.address, pusd: N(dep.pusd) },
        proxy: prx ? { address: prx.address, pusd: N(prx.pusd) } : null,
        updated: isoOrNull(dep.updated_at),
      } : null,
    };
  },
};

// ── Static files ─────────────────────────────────────────────────────────────
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png',
};

async function serveStatic(res, urlPath) {
  const rel = urlPath === '/' ? '/index.html' : urlPath;
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'forbidden');
  try {
    const buf = await fsp.readFile(file);
    send(res, 200, buf, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  } catch { send(res, 404, 'not found'); }
}

// ── Router ───────────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const ip = clientIp(req);
  const secure = viaHttpsProxy(req) ? '; Secure' : '';
  const cpath = cookiePath(req);
  try {
    if (req.method === 'POST' && url.pathname === '/api/login') {
      if (locked(ip)) return send(res, 429, { ok: false, message: 'Zu viele Fehlversuche. Bitte 15 Minuten warten.' });
      countAttempt(ip);
      const { password } = await readBody(req);
      if (!samePassword(password || '')) {
        log('WARN', `login failed from ${ip}`);
        return send(res, 401, { ok: false, message: 'Falsches Passwort.' });
      }
      fails.delete(ip);
      const token = crypto.randomBytes(32).toString('hex');
      await addSession(token);
      log('INFO', `login ok from ${ip}`);
      return send(res, 200, { ok: true }, {
        'Set-Cookie': `ps_session=${token}; HttpOnly; SameSite=Strict; Path=${cpath}; Max-Age=${SESSION_TTL / 1000}${secure}`,
      });
    }
    if (req.method === 'POST' && url.pathname === '/api/logout') {
      const t = cookieToken(req);
      if (t) await removeSession(t);
      return send(res, 200, { ok: true }, { 'Set-Cookie': `ps_session=; HttpOnly; SameSite=Strict; Path=${cpath}; Max-Age=0${secure}` });
    }
    if (url.pathname === '/api/auth') return send(res, 200, { ok: authed(req) });

    if (url.pathname.startsWith('/api/')) {
      if (!authed(req)) return send(res, 401, { error: 'unauthorized' });
      const handler = api[`${req.method} ${url.pathname}`];
      if (!handler) return send(res, 404, { error: 'not found' });
      req.clientIp = ip;
      const out = await handler(req, url);
      // Handlers may return { status, body } for errors; everything else is a 200 JSON body.
      return out && out.status && out.body ? send(res, out.status, out.body) : send(res, 200, out);
    }
    if (req.method !== 'GET') return send(res, 405, 'method not allowed');
    return serveStatic(res, url.pathname);
  } catch (e) {
    log('ERROR', `${req.method} ${url.pathname}: ${e.message}`);
    if (e.status === 413) return send(res, 413, { error: 'request too large' });
    if (e instanceof SyntaxError) return send(res, 400, { error: 'bad request' });
    return send(res, 500, { error: 'internal error' });
  }
});

await loadSessions();
setInterval(() => loadSessions().catch(e => log('WARN', `session refresh failed: ${e.message}`)), 60_000).unref();
server.listen(PORT, HOST, () => log('INFO', `dashboard listening on http://${HOST}:${PORT} (read-only, data from DB)`));

