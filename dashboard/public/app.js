// poly-sports dashboard — frontend (read-only)
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const REFRESH_MS = 30_000;
let config = { politicsActive: false };
let currentPage = 'overview';
let lastUpdate = 0;
const charts = {};

// ── DOM patching ─────────────────────────────────────────────────────────────
// el.html = '…' renders like innerHTML but only patches what changed (user 2026-12-05: the 30-s refresh rebuilt
// everything — charts re-animated, selection/hover/scroll got lost). Kept as is: unchanged nodes, chart canvases,
// rendered lucide icons (<svg data-lucide>) for the same <i data-lucide>, the value of a focused input.
function patchNode(a, b) {
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) {
    if (a.nodeName === 'svg' && b.nodeName === 'I' && b.dataset?.lucide && a.getAttribute('data-lucide') === b.dataset.lucide) return;
    a.replaceWith(b); return;
  }
  if (a.nodeType === Node.TEXT_NODE || a.nodeType === Node.COMMENT_NODE) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; return; }
  if (a.nodeType !== Node.ELEMENT_NODE || a.nodeName === 'CANVAS') return;   // Chart.js owns the canvas
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  if (a.nodeName === 'INPUT' || a.nodeName === 'TEXTAREA') { if (a !== document.activeElement && a.value !== b.value) a.value = b.value; return; }
  patchChildren(a, b);
  // A <select> the user changed ignores later "selected" attributes: set its value from the new markup, or a reused
  // row (rows shift when one leaves a filtered list) keeps showing the old choice (bug 2026-12-06, "Belag je Turnier").
  if (a.nodeName === 'SELECT' && a !== document.activeElement) {
    const want = (b.querySelector('option[selected]') ?? b.querySelector('option'))?.value ?? '';
    if (a.value !== want) a.value = want;
  }
}
function patchChildren(a, b) {
  const old = [...a.childNodes], neu = [...b.childNodes];
  let i = 0, j = 0;
  for (; j < neu.length; j++, i++) {
    while (old[i]?.nodeName === 'CANVAS' && neu[j].nodeName !== 'CANVAS') i++;   // never drop a live chart canvas
    if (i < old.length) patchNode(old[i], neu[j]); else a.appendChild(neu[j]);
  }
  for (; i < old.length; i++) if (old[i].nodeName !== 'CANVAS') old[i].remove();
}
Object.defineProperty(Element.prototype, 'html', {
  get() { return this.innerHTML; },
  set(v) { const t = document.createElement('template'); t.innerHTML = v; patchChildren(this, t.content); },
});

// ── Formatting ───────────────────────────────────────────────────────────────
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isNum = v => typeof v === 'number' && Number.isFinite(v);
const nf = (d) => new Intl.NumberFormat('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const fmt = {
  usd: v => isNum(v) ? `${nf(2).format(v)} $` : '—',
  signedUsd: v => isNum(v) ? `${v > 0 ? '+' : ''}${nf(2).format(v)} $` : '—',
  pct: v => isNum(v) ? `${nf(1).format(v * 100)} %` : '—',
  signedPct: v => isNum(v) ? `${v > 0 ? '+' : ''}${nf(1).format(v * 100)} %` : '—',
  price: v => isNum(v) ? `${nf(1).format(v * 100)} ¢` : '—',
  num: v => isNum(v) ? nf(0).format(v) : '—',
  dt: v => v ? new Date(v).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '—',
  bytes: v => isNum(v) ? `${nf(1).format(v / 1024 ** 3)} GB` : '—',
  ago: ts => {
    if (!ts) return 'nie';
    const s = Math.round((Date.now() - new Date(ts).getTime()) / 1000);
    if (s < 60) return `vor ${s} s`;
    if (s < 3600) return `vor ${Math.round(s / 60)} min`;
    if (s < 86400) return `vor ${Math.round(s / 3600)} h`;
    return `vor ${Math.round(s / 86400)} d`;
  },
  duration: s => {
    const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
    return d ? `${d} d ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
  },
};
const tone = v => !isNum(v) || v === 0 ? 'text-ink' : v > 0 ? 'text-pos' : 'text-neg';
const icons = () => window.lucide && lucide.createIcons();

// ── API ──────────────────────────────────────────────────────────────────────
async function api(path, opts = {}) {
  const res = await fetch(path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opts });
  if (res.status === 401 && !path.startsWith('api/login')) { showLogin(); throw new Error('unauthorized'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || data.error || res.statusText), { status: res.status });
  return data;
}

// ── Building blocks ──────────────────────────────────────────────────────────
function emptyState(icon, title, text) {
  return `<div class="flex flex-col items-center justify-center text-center py-12 px-4 gap-2">
    <span class="w-12 h-12 rounded-full bg-elevated text-muted flex items-center justify-center"><i data-lucide="${icon}" class="w-6 h-6"></i></span>
    <p class="font-medium text-ink">${esc(title)}</p>
    <p class="text-sm text-muted max-w-sm">${esc(text)}</p>
  </div>`;
}

function errorState(err) {
  return emptyState('triangle-alert', 'Daten konnten nicht geladen werden', err?.message || 'Unbekannter Fehler');
}

function kpiCard({ label, icon, value, sub, valueClass = 'text-ink', iconClass = 'bg-accent-soft text-accent' }) {
  return `<div class="card p-6">
    <div class="flex items-center justify-between">
      <span class="text-sm font-medium text-muted">${esc(label)}</span>
      <span class="w-10 h-10 rounded-lg ${iconClass} flex items-center justify-center"><i data-lucide="${icon}" class="w-5 h-5"></i></span>
    </div>
    <div class="mt-3 text-3xl font-bold num ${valueClass}">${value}</div>
    <div class="mt-2 text-sm text-muted">${sub}</div>
  </div>`;
}

function kpiSkeleton(n = 4) {
  return Array.from({ length: n }, () => `<div class="card p-6 space-y-4">
    <div class="skeleton h-4 w-1/2"></div><div class="skeleton h-8 w-2/3"></div><div class="skeleton h-3 w-1/3"></div></div>`).join('');
}

function tableSkeleton() {
  return `<div class="card p-6 space-y-3">${Array.from({ length: 5 }, () => '<div class="skeleton h-5 w-full"></div>').join('')}</div>`;
}

const badge = (cls, text) => `<span class="badge ${cls}">${esc(text)}</span>`;
const decisionBadge = d => d === 'BUY' ? badge('badge-pos', 'Kaufen') : d === 'SKIP' ? badge('badge-neutral', 'Auslassen') : badge('badge-neutral', d || '—');
const modeBadge = m => m === 'LIVE' ? badge('badge-neg', 'LIVE') : m === 'DRY' ? badge('badge-warn', 'Testmodus') : badge('badge-neutral', 'Unbekannt');
const catLabel = { tennis: 'Tennis', football: 'Fußball', politics: 'Politik', weather: 'Wetter', sports: 'Sport', other: 'Sonstiges' };
const walletBadge = w => w === 'Proxy' ? badge('badge-neutral', 'Proxy') : badge('badge-info', 'Deposit');
const shortAddr = a => a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '—';
const catFilter = (rows, extra = []) => ({ options: [['ALL', 'Alle'], ...[...new Set(rows.map(r => r.category))].filter(Boolean).sort().map(c => [c, catLabel[c] || c]), ...extra], test: (r, f) => r.category === f });

// Data table with search, filter pills, sort and pagination; becomes cards on mobile.
const tables = {};
function dataTable(id, opts) {
  const el = document.getElementById(id);
  const st = tables[id] ||= { q: '', filter: opts.defaultFilter || 'ALL', sort: opts.defaultSort || null, dir: opts.defaultDir || 1, page: 0 };
  const pageSize = opts.pageSize || 10;
  let rows = opts.rows || [];
  if (opts.filters && st.filter !== 'ALL') rows = rows.filter(r => opts.filters.test(r, st.filter));
  if (st.q) {
    const q = st.q.toLowerCase();
    rows = rows.filter(r => opts.columns.some(c => String(c.text ? c.text(r) : r[c.key] ?? '').toLowerCase().includes(q)));
  }
  if (st.sort) {
    const col = opts.columns.find(c => c.key === st.sort);
    const v = r => col.sortValue ? col.sortValue(r) : r[col.key];
    rows = [...rows].sort((a, b) => { const x = v(a), y = v(b); return (x > y ? 1 : x < y ? -1 : 0) * st.dir; });
  }
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  st.page = Math.min(st.page, pages - 1);
  const view = rows.slice(st.page * pageSize, st.page * pageSize + pageSize);
  const total = (opts.rows || []).length;

  const head = opts.columns.map(c => `<th class="th ${c.align === 'right' ? 'text-right' : ''}">
      ${c.sortable === false ? esc(c.label) : `<button data-sort="${c.key}" class="inline-flex items-center gap-1 hover:text-ink ${c.align === 'right' ? 'flex-row-reverse' : ''}">
        ${esc(c.label)}<i data-lucide="${st.sort === c.key ? (st.dir > 0 ? 'chevron-up' : 'chevron-down') : 'chevrons-up-down'}" class="w-3 h-3"></i></button>`}
    </th>`).join('');
  const cell = (c, r) => c.render ? c.render(r) : esc(r[c.key] ?? '—');
  const body = view.map(r => `<tr class="hover:bg-elevated/60 transition-colors ${opts.rowClass ? opts.rowClass(r) : ''}">
      ${opts.columns.map(c => `<td class="td ${c.align === 'right' ? 'text-right num' : ''} ${c.wrap ? '!whitespace-normal min-w-64' : ''}">${cell(c, r)}</td>`).join('')}</tr>`).join('');
  const cards = view.map(r => `<div class="p-4 space-y-2 ${opts.rowClass ? opts.rowClass(r) : ''}">
      ${opts.columns.map(c => `<div class="flex justify-between gap-4 text-sm"><span class="text-muted">${esc(c.label)}</span><span class="text-right ${c.align === 'right' ? 'num' : ''}">${cell(c, r)}</span></div>`).join('')}</div>`).join('');

  el.html = `<div class="card overflow-hidden">
    <div class="px-4 md:px-6 py-4 border-b border-line flex flex-wrap items-center justify-between gap-3">
      <div class="flex items-center gap-3">
        <h2 class="font-semibold">${esc(opts.title)}</h2>
        <span class="bg-elevated text-ink-2 text-xs font-medium px-2.5 py-0.5 rounded-full num" title="${rows.length === total ? '' : `${fmt.num(total)} insgesamt`}">${fmt.num(rows.length)}</span>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        ${opts.filters ? `<div class="flex gap-1" role="group">${opts.filters.options.map(([v, l]) => `<button class="pill ${st.filter === v ? 'active' : ''}" data-filter="${esc(v)}">${esc(l)}</button>`).join('')}</div>` : ''}
        <input type="search" placeholder="Suchen…" value="${esc(st.q)}" class="input w-full sm:w-56" data-search aria-label="Suchen">
      </div>
    </div>
    ${total === 0 ? emptyState(opts.empty[0], opts.empty[1], opts.empty[2])
      : rows.length === 0 ? emptyState('search-x', 'Keine Treffer', 'Suche oder Filter anpassen.')
      : `<div class="hidden md:block overflow-x-auto"><table class="w-full text-sm">
          <thead class="sticky top-0 bg-surface"><tr class="border-b border-line">${head}</tr></thead>
          <tbody class="divide-y divide-line/60">${body}</tbody></table></div>
        <div class="md:hidden divide-y divide-line">${cards}</div>
        <div class="px-4 md:px-6 py-3 border-t border-line flex items-center justify-between text-sm">
          <span class="text-muted num">${st.page * pageSize + 1}–${st.page * pageSize + view.length} von ${rows.length}</span>
          <div class="flex gap-1">
            <button class="btn" data-page-step="-1" ${st.page === 0 ? 'disabled' : ''}>Zurück</button>
            <button class="btn" data-page-step="1" ${st.page >= pages - 1 ? 'disabled' : ''}>Weiter</button>
          </div>
        </div>`}
  </div>`;

  const rerender = () => dataTable(id, opts);
  $$('[data-sort]', el).forEach(b => b.onclick = () => {
    st.dir = st.sort === b.dataset.sort ? -st.dir : 1; st.sort = b.dataset.sort; rerender();
  });
  $$('[data-filter]', el).forEach(b => b.onclick = () => { st.filter = b.dataset.filter; st.page = 0; rerender(); });
  $$('[data-page-step]', el).forEach(b => b.onclick = () => { st.page += Number(b.dataset.pageStep); rerender(); });
  const s = $('[data-search]', el);
  s.oninput = () => { st.q = s.value; st.page = 0; const pos = s.selectionStart; rerender(); const n = $('[data-search]', el); n.focus(); n.setSelectionRange(pos, pos); };   // keep the caret where it was (user: Entf/Backspace)
  icons();
}

// ── Charts ───────────────────────────────────────────────────────────────────
const cssVar = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

function renderChart(id, build, empty) {
  const box = document.getElementById(id);
  if (!build) { charts[id]?.destroy(); delete charts[id]; box.innerHTML = emptyState(...empty); icons(); return; }
  const live = charts[id] && box.contains(charts[id].canvas) ? charts[id] : null;
  const grid = cssVar('--border'), ink = cssVar('--muted');
  const cfg = build();
  cfg.options = {
    responsive: true, maintainAspectRatio: false,
    plugins: { legend: { display: false }, tooltip: { backgroundColor: cssVar('--bg-elevated'), titleColor: cssVar('--text'), bodyColor: cssVar('--text-2'), borderColor: grid, borderWidth: 1 } },
    scales: {
      x: { grid: { display: false }, ticks: { color: ink, maxRotation: 0, autoSkip: true, maxTicksLimit: 8 }, border: { color: grid } },
      y: { grid: { color: grid }, ticks: { color: ink, maxTicksLimit: 6 }, border: { display: false, dash: [4, 4] }, ...(cfg.yBeginAtZero ? { beginAtZero: true } : {}) },
    },
    ...cfg.options,
  };
  if (live && live.config.type === cfg.type) {          // refresh: swap data, no re-animation
    live.data = cfg.data; live.options = cfg.options; live.update('none'); return;
  }
  charts[id]?.destroy(); delete charts[id];
  box.innerHTML = '<canvas></canvas>';
  charts[id] = new Chart($('canvas', box), cfg);
}

// ── Pages ────────────────────────────────────────────────────────────────────
const signalColumns = (sport) => [
  { key: 'start', label: 'Start', render: r => `${fmt.dt(r.start)}${running(r) ? ' ' + badge('badge-neutral', 'läuft') : ''}`, text: r => fmt.dt(r.start) },
  ...(sport === 'football' ? [{ key: 'league', label: 'Liga', render: r => esc(String(r.league || '').toUpperCase()) }] : []),
  { key: 'match', label: 'Spiel', render: r => sport === 'tennis' || r.sport === 'tennis' ? tennisMatchCell(r) : `<span class="text-ink">${esc(r.match)}</span>`, text: r => r.match },
  ...(sport === 'tennis' ? [
    { key: 'tier', label: 'Tour', render: r => esc((r.tier || '').toUpperCase()) },
    { key: 'pick', label: 'Tipp', render: r => `${esc(r.pick)}${r.rank_pick ? ` <span class="text-muted">#${r.rank_pick}</span>` : ''}${r.pick !== r.favourite ? ' ' + badge('badge-warn', 'Außenseiter') : ''}`, text: r => r.pick },
  ] : [{ key: 'pick', label: 'Tipp', render: r => `${esc(r.pick)}${r.pick !== r.favourite ? ' ' + badge('badge-warn', 'nicht Markt-Favorit') : ''}`, text: r => r.pick }]),
  { key: 'model_prob', label: sport === 'football' ? 'Fair' : 'Modell', align: 'right', render: r => fmt.pct(r.model_prob ?? r.fair_prob), sortValue: r => r.model_prob ?? r.fair_prob },
  { key: 'pm_price', label: 'Preis', align: 'right', render: r => fmt.price(r.pm_price) },
  { key: 'decision', label: 'Entscheidung', render: r => decisionBadge(r.decision) },
  ...(['tennis', 'football'].includes(sport) ? [
    { key: 'strategy', label: 'Strategie', render: r => esc(r.strategy || '—') },
    { key: 'reason', label: 'Grund', wrap: true, render: r => `<span class="text-ink-2">${esc(r.reason || '')}</span>` },
    { key: 'result', label: 'Ergebnis', render: r => r.result === 'win' ? badge('badge-pos', 'Gewonnen') : r.result === 'loss' ? badge('badge-neg', 'Verloren') : r.result === 'void' ? badge('badge-neutral', 'Abgesagt') : started(r) ? badge('badge-neutral', 'offen') : '—' },
  ] : []),
];
const started = r => r.start && new Date(r.start).getTime() <= Date.now();
// Finished and resolved matches leave the signal lists (user 2026-12-06); they stay in "Entschiedene Kaufsignale".
const unresolved = rows => (rows ?? []).filter(r => !r.result);
// "läuft" only for a started match without result, up to 6 h after start (a tennis match or football game is over by then).
const running = r => started(r) && !r.result && Date.now() - new Date(r.start).getTime() < 6 * 3600_000;
const decisionFilter = { options: [['ALL', 'Alle'], ['BUY', 'Kaufen'], ['SKIP', 'Auslassen']], test: (r, f) => r.decision === f };

// ScalperV2 skip reasons → German.
const REASONS = {
  paper_buy: 'Papier-Kauf', city_day_done: 'heute schon gekauft', no_ask: 'kein Angebot', leader_tie: 'kein eindeutiger Führer',
  ask_band: 'Preis außerhalb 87–93 ¢', thin_book: 'zu wenig Angebot', history_cold: 'Kursverlauf noch zu kurz', thin_depth: 'Tiefe nicht stabil',
  upward_spike: 'Preissprung nach oben unbestätigt', falling_knife: 'Kurs fällt', leader_unstable: 'Abstand zum Zweiten zu klein',
  challenger_rising: 'andere Stufe steigt', challenger_rel_rising: 'andere Stufe steigt stark', next_bracket_high: 'höhere Nachbarstufe zu teuer',
  next_bracket_low: 'tiefere Nachbarstufe zu teuer', dist_drift: 'Marktmitte wandert weg', flow_drift: 'Geldfluss gegen die Stufe',
  metar_unavailable: 'keine aktuelle METAR', metar_fetch_stale: 'METAR-Abruf zuletzt fehlgeschlagen', metar_contradiction: 'gemessene Temperatur schon höher', metar_hard_block: 'Sperre: Messung noch nicht öffentlich',
  metar_publication_race: 'vor Meldung: Führer wackelt', risk_stopped: 'Tagesverlust erreicht', risk_max_open: 'max. offene Positionen',
  risk_daily_notional: 'Tageseinsatz erreicht', risk_balance_cap: 'Budget erschöpft', ladder_error: 'Markt nicht lesbar',
};
const reasonLabel = r => REASONS[r] || (String(r).startsWith('BUY') ? r.replace('BUY', 'Kauf') : r);

const pages = {
  async overview() {
    $('#kpis').html ||= kpiSkeleton();
    const d = await api('api/overview');
    const k = d.kpis || {};
    const noData = d.kpis ? '' : 'Noch keine Daten';
    $('#kpis').html = [
      kpiCard({ label: 'Guthaben (pUSD)', icon: 'wallet', value: fmt.usd(k.balance), sub: noData || (k.proxy_balance > 0.01 ? `+ ${fmt.usd(k.proxy_balance)} auf Proxy-Wallet` : 'Deposit-Wallet') }),
      kpiCard({ label: 'Offene Positionen', icon: 'layers', value: fmt.usd(k.positions_value), sub: noData || `${fmt.num(k.positions_count)} Positionen${k.redeemable_value > 0.01 ? ` · ${fmt.usd(k.redeemable_value)} einlösbar` : ''}` }),
      kpiCard({ label: 'Gewinn heute', icon: 'trending-up', value: fmt.signedUsd(k.pnl_today), valueClass: tone(k.pnl_today), sub: noData || 'letzte 24 h, Deposit-Wallet',
        iconClass: isNum(k.pnl_today) && k.pnl_today < 0 ? 'bg-neg-soft text-neg' : 'bg-pos-soft text-pos' }),
      kpiCard({ label: 'Trefferquote 30 Tage', icon: 'target', value: fmt.pct(k.win_rate_30d), sub: noData || `${fmt.num(k.trades_30d)} abgeschlossene Trades`, iconClass: 'bg-warn-soft text-warn' }),
    ].join('');

    renderChart('pnl-chart', d.pnl?.length ? () => ({
      type: 'line',
      data: { labels: d.pnl.map(p => p.date), datasets: [{ data: d.pnl.map(p => p.pnl), borderColor: cssVar('--chart-1'), backgroundColor: cssVar('--accent-soft'), fill: true, tension: 0.3, pointRadius: 0 }] },
    }) : null, ['line-chart', 'Noch kein Verlauf', 'Sobald Trades abgeschlossen sind, erscheint hier der Gewinn-Verlauf.']);

    $('#bots').html = d.bots.map(b => `<div class="flex items-center justify-between gap-3 p-3 rounded-lg bg-elevated/50">
      <div class="flex items-center gap-3">
        <i data-lucide="${b.id === 'tennis' ? 'target' : 'goal'}" class="w-5 h-5 text-muted"></i>
        <div><div class="text-sm font-medium text-ink">${esc(catLabel[b.id])}</div>
        <div class="text-xs text-muted">Letzter Lauf: ${fmt.ago(b.last_run)}</div></div>
      </div>${b.last_run ? modeBadge(b.mode) : badge('badge-neutral', 'Noch nicht gelaufen')}</div>`).join('');

    dataTable('overview-signals', {
      title: 'Nächste Kauf-Signale', rows: unresolved(d.signals), pageSize: 5, defaultSort: 'start',
      columns: [{ key: 'sport', label: 'Sport', render: r => esc(catLabel[r.sport] || r.sport) }, ...signalColumns().filter(c => c.key !== 'decision')],
      empty: ['radar', 'Keine Kauf-Signale', 'Die Scanner haben noch nichts gefunden oder sind noch nicht eingerichtet.'],
    });
  },

  // Tennis split into Herren / Damen (user 2026-12-07): same strategies and layout, filtered by gender on the server.
  'tennis-herren': () => tennisPage('atp', 'Herren'),
  'tennis-damen': () => tennisPage('wta', 'Damen'),
  'strategy-i': strategyIPage,

  // Manual ranks (user 2026-12-06): players of upcoming matches without a rank in the ATP/WTA PDFs; entries count 60 days.
  async rankings() {
    $('#rankings-missing').html ||= tableSkeleton();
    const d = await api('api/rankings/manual');
    const scaleLabel = s => s === 'itf' ? 'ITF' : s === 'atp_wta' ? 'ATP/WTA' : s === 'junior' ? 'Junior' : '—';
    $('#rankings-help').html = `<div class="card p-4 md:p-6 text-sm text-ink-2 space-y-1">
      <p>Spieler aus kommenden Matches ohne Rang in den ATP/WTA-Listen. Rang eintragen und speichern (<b>0</b> = Spieler hat kein Ranking) — der Eintrag gilt <b>${d.days} Tage</b>, danach erscheint der Spieler wieder hier.</p>
      <p class="text-muted">Skala: <b>ITF</b> = ITF-World-Tennis-Tour-Rangliste, <b>ATP/WTA</b> = ATP/WTA-Rang, <b>Junior</b> = ITF-Junioren-Rang (0, wenn unbekannt; nur für die Auswertung, nicht fürs Modell). Das Ranglistenmodell (B, E, F) vergleicht nur zwei Ränge derselben Skala — hat der Gegner einen ATP/WTA-Rang, hilft ein ITF-Rang für dieses Match nicht.</p>
      <p id="rank-manual-msg" class="hidden"></p></div>`;
    dataTable('rankings-missing', {
      title: 'Rang fehlt', rows: d.missing, defaultSort: 'next', pageSize: 25,
      filters: { options: [['ALL', 'Alle'], ['atp', 'Herren'], ['wta', 'Damen']], test: (r, f) => r.tour === f },
      columns: [
        { key: 'name', label: 'Spieler', render: r => `<span class="text-ink">${esc(r.name)}</span>${r.expired ? ' ' + badge('badge-warn', 'abgelaufen') : ''}` },
        { key: 'tour', label: 'Tour', render: r => r.tour === 'wta' ? 'Damen' : 'Herren' },
        { key: 'next', label: 'Nächstes Match', render: r => fmt.dt(r.next), text: r => fmt.dt(r.next) },
        { key: 'tournament', label: 'Turnier', render: r => esc(r.tournament) },
        { key: 'opponent', label: 'Gegner', render: r => `${esc(r.opponent)}${r.opp_scale ? ` <span class="text-muted">${r.opp_rank ? '#' + r.opp_rank + ' ' : ''}${scaleLabel(r.opp_scale)}</span>` : ''}` },
        { key: 'price', label: 'Preis', align: 'right', render: r => fmt.price(r.price) },
        { key: 'matches', label: 'Matches', align: 'right' },
        { key: 'entry', label: 'Rang eintragen', sortable: false, render: r => `<span class="inline-flex items-center gap-1">
            <input type="number" min="0" max="9999" placeholder="0 = keiner" inputmode="numeric" class="input w-20 py-1" data-rank-input="${esc(r.tour)}|${esc(r.name)}" aria-label="Rang ${esc(r.name)}">
            <select class="input py-1" data-rank-scale="${esc(r.tour)}|${esc(r.name)}"><option value="itf"${r.opp_scale === 'atp_wta' ? '' : ' selected'}>ITF</option><option value="atp_wta"${r.opp_scale === 'atp_wta' ? ' selected' : ''}>ATP/WTA</option><option value="junior">Junior</option></select>
            <button class="btn py-1" data-rank-save="${esc(r.tour)}|${esc(r.name)}" title="Speichern"><i data-lucide="check" class="w-4 h-4"></i></button></span>` },
      ],
      empty: ['list-checks', 'Nichts offen', 'Alle Spieler der kommenden Matches haben einen Rang (PDF oder Eintrag jünger als 60 Tage).'],
    });
    dataTable('rankings-entries', {
      title: 'Eingetragene Ränge (gültig)', rows: d.entries, defaultSort: 'days_left', pageSize: 10,
      columns: [
        { key: 'name', label: 'Spieler', render: r => `<span class="text-ink">${esc(r.name)}</span>` },
        { key: 'tour', label: 'Tour', render: r => r.tour === 'wta' ? 'Damen' : 'Herren' },
        { key: 'rank', label: 'Rang', align: 'right', render: r => r.rank ? fmt.num(r.rank) : '<span class="text-muted">ohne Rang</span>' },
        { key: 'scale', label: 'Skala', render: r => scaleLabel(r.scale) },
        { key: 'entered_at', label: 'Eingetragen', render: r => fmt.dt(r.entered_at), text: r => fmt.dt(r.entered_at) },
        { key: 'days_left', label: 'Gültig noch', align: 'right', render: r => `<span class="${r.days_left < 7 ? 'text-warn' : ''}">${Math.max(0, Math.floor(r.days_left))} Tage</span>` },
        { key: 'del', label: '', sortable: false, render: r => `<button class="btn py-1" data-rank-del="${r.id}" title="Löschen"><i data-lucide="trash-2" class="w-4 h-4"></i></button>` },
      ],
      empty: ['list-ordered', 'Noch keine Einträge', 'Einträge aus der Liste oben erscheinen hier mit ihrer Restlaufzeit.'],
    });
  },

  // Tennis player profiles (user 2026-12-06): list + search; the Steckbrief opens in the side panel.
  async players() {
    const q = $('#players-q').value.trim();
    $('#players-table').html ||= tableSkeleton();
    const d = await api(`api/players${q.length >= 2 ? `?q=${encodeURIComponent(q)}` : ''}`);
    $('#players-info').textContent = `${fmt.num(d.total)} Spieler mit Profil · berechnet ${fmt.ago(d.updated_at)}`;
    dataTable('players-table', {
      title: q.length >= 2 ? `Suche „${q}“` : 'Spieler der nächsten Tennis-Spiele', rows: d.players, pageSize: 25, defaultSort: 'name',
      columns: [
        { key: 'name', label: 'Spieler', render: r => `<span class="inline-flex items-center gap-1.5"><span class="inline-block w-5 text-center" title="${r.country ? esc(r.country) : ''}">${countryFlag(r.country)}</span>${playerLink(r.name, r.player_key)}${r.has_info ? ' <i data-lucide="file-text" class="w-3.5 h-3.5 inline text-accent" title="Steckbrief vorhanden"></i>' : ''}</span>` },
        { key: 'gender', label: '', render: r => r.gender === 'w' ? 'Damen' : r.gender === 'm' ? 'Herren' : '' },
        { key: 'matches', label: 'Bilanz', align: 'right', render: r => r.matches || r.voids ? `${r.wins}–${r.losses}${r.voids ? ` <span class="text-muted">(${r.voids} abgesagt)</span>` : ''}` : '<span class="text-muted">keine Spiele</span>', sortValue: r => r.matches },
        { key: 'rate', label: 'Quote', align: 'right', render: r => r.matches ? fmt.pct(r.wins / r.matches) : '—', sortValue: r => r.matches ? r.wins / r.matches : -1 },
        { key: 'vs', label: 'vs. Markt', align: 'right', render: r => vsMarket(r.wins, r.exp_wins, r.priced, r.matches), sortValue: r => r.priced ? r.wins - r.exp_wins : -99 },
        { key: 'form', label: 'Form (neueste links)', sortable: false, render: r => formChips(r.form) },
        { key: 'levels', label: 'Stufen', render: r => `<span class="text-ink-2">${esc(r.levels || '—')}</span>` },
        { key: 'rank', label: 'Rang', align: 'right', render: r => r.rank ? `#${r.rank}` : '—', sortValue: r => r.rank ?? 99999 },
        { key: 'last_match', label: 'Letztes Spiel', render: r => r.last_match ? fmt.day(r.last_match) : '—' },
      ],
      empty: ['contact', 'Keine Spieler gefunden', q ? 'Anderen Namen oder Teil des Namens versuchen.' : 'Für die nächsten Spiele liegen noch keine Signale vor.'],
    });
    const sf = await api('api/surfaces');
    dataTable('surfaces-table', {
      title: 'Belag je Turnier', rows: sf.surfaces, pageSize: 15, defaultSort: 'prio',
      filters: { options: [['OPEN', 'ohne Belag'], ['ALL', 'Alle']], test: (r, f) => f === 'OPEN' ? !r.surface : true }, defaultFilter: 'OPEN',
      columns: [
        { key: 'tournament', label: 'Turnier', render: r => `<span class="text-ink">${esc(r.tournament)}</span>${r.upcoming ? ' ' + badge('badge-info', 'demnächst') : ''}` },
        { key: 'matches', label: 'Spiele', align: 'right', render: r => fmt.num(r.matches) },
        { key: 'prio', label: 'Belag', render: r => surfaceSelect(r.tournament, r.surface), sortValue: r => (r.upcoming ? -1e6 : 0) - r.matches },
        { key: 'source', label: 'Quelle', render: r => r.source ? badge(r.source === 'manuell' ? 'badge-info' : 'badge-neutral', ({ manuell: 'manuell', sofasport: 'SofaSport', titel: 'Polymarket-Titel', ort: 'gleicher Ort', recherche: 'Recherche' })[r.source] ?? r.source) : '—' },
      ],
      empty: ['check', 'Alle Turniere haben einen Belag', ''],
    });
  },

  async football() {
    $('#football-table').html ||= tableSkeleton();
    await renderSignalStats('football');
    const { signals } = await api('api/signals?sport=football');
    const leagues = [...new Set(unresolved(signals).map(s => s.league).filter(Boolean))].sort();
    dataTable('football-table', {
      title: 'Fußball-Spiele und Signale', rows: unresolved(signals), columns: signalColumns('football'), defaultSort: 'start',
      filters: leagues.length
        ? { options: [['ALL', 'Alle Ligen'], ...leagues.map(l => [l, l])], test: (r, f) => r.league === f }
        : decisionFilter,
      rowClass: r => started(r) ? 'opacity-50' : '',
      empty: ['goal', 'Keine Fußballspiele', 'In den nächsten 12 Stunden gibt es keine passenden Spiele. Gekauft wird nur der Favorit, nie das Remis.'],
    });
  },

  async scalper() {
    $('#scalper-kpis').html ||= kpiSkeleton();
    const d = await api('api/scalper');
    const st = d.status;
    if (!st) { $('#scalper-kpis').html = `<div class="card sm:col-span-2 xl:col-span-4">${emptyState('cloud-sun', 'Worker noch nicht gelaufen', 'Der ScalperV2-Worker hat noch keinen Status geschrieben.')}</div>`; return; }
    const fresh = Date.now() - new Date(st.updated_at).getTime() < 3 * 60_000;
    const done = d.positions.filter(p => p.result), wins = done.filter(p => p.result === 'win').length;
    const pnl = d.positions.some(p => p.pnl != null) ? d.positions.reduce((a, p) => a + (p.pnl ?? 0), 0) : null;
    const r = st.risk || {};
    const open = d.positions.filter(p => !p.final && isNum(p.value));
    const openVal = open.length ? { value: open.reduce((a, p) => a + p.value, 0), upnl: open.reduce((a, p) => a + p.upnl, 0) } : null;
    $('#scalper-kpis').html = [
      kpiCard({ label: 'Modus', icon: 'flask-conical', value: st.dry_run ? 'Papier' : 'LIVE', valueClass: st.dry_run ? 'text-warn' : 'text-neg',
        sub: `${esc(st.label)} · Worker ${fresh ? `aktiv, ${fmt.ago(st.updated_at)}` : `<span class="text-neg">steht seit ${fmt.ago(st.updated_at).replace('vor ', '')}</span>`}`, iconClass: 'bg-warn-soft text-warn' }),
      kpiCard({ label: 'Papier-Gewinn gesamt', icon: 'trending-up', value: fmt.signedUsd(pnl), valueClass: tone(pnl), sub: `${fmt.num(d.positions.length)} Käufe · 5 Shares je Kauf${openVal ? ` · offen ${fmt.usd(openVal.value)} wert (<span class="${tone(openVal.upnl)}">${fmt.signedUsd(openVal.upnl)}</span>)` : ''}`,
        iconClass: isNum(pnl) && pnl < 0 ? 'bg-neg-soft text-neg' : 'bg-pos-soft text-pos' }),
      kpiCard({ label: 'Trefferquote', icon: 'target', value: done.length ? fmt.pct(wins / done.length) : '—', sub: done.length ? `${wins} von ${done.length} entschieden` : 'noch nichts entschieden' }),
      kpiCard({ label: 'Heute', icon: 'shield', value: fmt.signedUsd(r.pnl_today), valueClass: tone(r.pnl_today),
        sub: r.stopped ? '<span class="text-neg">Tagesverlust erreicht – keine Käufe mehr</span>' : `offen ${fmt.num(r.open_n)}${isNum(d.limits?.max_open_total) ? ` von ${d.limits.max_open_total}` : ''} · Einsatz ${fmt.usd(r.notional_today)}${isNum(d.limits?.daily_notional_cap) ? ` von ${fmt.usd(d.limits.daily_notional_cap)}` : ''}${isNum(d.limits?.daily_loss_cap) ? ` · Stopp bei ${fmt.signedUsd(d.limits.daily_loss_cap)}` : ''}`, iconClass: 'bg-accent-soft text-accent' }),
    ].join('');

    const phaseBadge = ph => ({ hard: badge('badge-neg', 'gesperrt (Meldung)'), pre: badge('badge-warn', 'vor Meldung'), post: badge('badge-pos', 'nach Meldung'), free: badge('badge-neutral', 'frei') })[ph] || badge('badge-neutral', '—');
    const row = (k, v) => `<div class="flex justify-between gap-4 text-sm py-1"><span class="text-muted">${k}</span><span class="text-ink num text-right">${v}</span></div>`;
    $('#scalper-cities').html = (st.cities || []).map(c => `<div class="card p-6">
      <div class="flex items-center justify-between gap-2">
        <h2 class="font-semibold">${esc(c.city)} <span class="text-muted font-normal text-sm">${esc(c.station?.icao || '')}</span></h2>
        ${c.inWindow ? badge('badge-pos', 'Einstiegsfenster') : c.idle ? badge('badge-neutral', 'Pause') : badge('badge-info', 'beobachtet')}
      </div>
      <div class="mt-3">
        ${row('Ortszeit', `${esc(c.local || '—')} · Fenster ${esc(c.window || '—')}`)}
        ${c.error ? row('Fehler', `<span class="text-neg">${esc(c.error)}</span>`) : ''}
        ${c.phase ? row('METAR-Phase', `${phaseBadge(c.phase)} <span class="text-muted">${isNum(c.minFromObs) ? `${c.minFromObs} min nach Messung` : ''}</span>`) : ''}
        ${row('Veröffentlichung', c.station?.median != null ? `≈ ${nf(1).format(c.station.median)} min nach Messung (p90 ${nf(1).format(c.station.p90)})` : '—')}
        ${c.leader ? row('Marktführer', `${esc(c.leader.label)} · ${fmt.price(c.leader.ask)} · Tiefe ${fmt.num(c.leader.depth)}`) : ''}
        ${c.leader?.nowcast ? row('Nowcast (nur Anzeige)', `<span title="Wahrscheinlichkeit aus METAR-Historie 2018–2025 + heutigen Meldungen. Beeinflusst keine Käufe.">${fmt.pct(c.leader.nowcast.p)} gewinnt</span> <span class="text-muted">· bisher max ${c.leader.nowcast.max_so_far} °C, jetzt ${c.leader.nowcast.temp} °C</span>`) : ''}
        ${c.decision ? row('Entscheidung', esc(reasonLabel(c.decision.replace(/^SKIP /, '')))) : ''}
      </div></div>`).join('');

    $('#scalper-phase').html = `<div class="card overflow-hidden">
      <div class="px-4 md:px-6 py-4 border-b border-line flex flex-wrap items-center justify-between gap-2">
        <h2 class="font-semibold">Auswertung nach METAR-Phase</h2>
        <span class="text-xs text-muted">Wann wurde gekauft, wann stürzten Kurse ab? Zeigt, ob die Fallen wirklich um die Meldung herum zuschnappen.</span>
      </div>
      <div class="overflow-x-auto"><table class="w-full text-sm">
        <thead><tr>${['Phase', 'Käufe', 'Entschieden', 'Gewonnen', 'Papier-Gewinn', 'Preisstürze'].map((h, i) => `<th class="th ${i ? 'text-right' : ''}">${h}</th>`).join('')}</tr></thead>
        <tbody>${d.byPhase.map(x => `<tr class="hover:bg-elevated/60"><td class="td">${phaseBadge(x.phase)}</td>
          <td class="td text-right num">${fmt.num(x.buys)}</td><td class="td text-right num">${fmt.num(x.resolved)}</td>
          <td class="td text-right num">${fmt.num(x.wins)}</td><td class="td text-right num ${tone(x.pnl)}">${fmt.signedUsd(x.pnl)}</td>
          <td class="td text-right num">${fmt.num(x.collapses)}</td></tr>`).join('')}</tbody>
      </table></div></div>`;

    const cities = [...new Set(d.decisions.map(x => x.city))];
    const localHm = (ts, tz) => new Date(ts).toLocaleTimeString('de-DE', { timeZone: tz, hour: '2-digit', minute: '2-digit' });
    dataTable('scalper-decisions', {
      title: 'Entscheidungen im Einstiegsfenster', rows: d.decisions, defaultSort: 'last_at', defaultDir: -1,
      filters: { options: [['ALL', 'Alle'], ['BUY', 'Kaufen'], ...cities.map(c => [c, c])], test: (r, f) => f === 'BUY' ? r.decision === 'BUY' : r.city === f },
      columns: [
        { key: 'last_at', label: 'Zeit (MEZ)', sortValue: r => r.last_at,
          render: r => `${fmt.dt(r.first_at)}${r.n > 1 ? ` <span class="text-muted">– ${fmt.dt(r.last_at).slice(-5)}</span>` : ''}`
            + (r.timezone ? `<div class="text-muted text-xs">${esc(r.city)} ${localHm(r.first_at, r.timezone)}${r.n > 1 ? ` – ${localHm(r.last_at, r.timezone)}` : ''} Ortszeit</div>` : '') },
        { key: 'city', label: 'Stadt' },
        { key: 'decision', label: 'Entscheidung', render: r => decisionBadge(r.decision) },
        { key: 'reason', label: 'Grund', render: r => `<span title="${esc(JSON.stringify(r.detail || {}))}">${esc(reasonLabel(r.reason))}</span>`, text: r => reasonLabel(r.reason), wrap: true },
        { key: 'leader_temp', label: 'Führer' },
        { key: 'leader_ask', label: 'Ask', align: 'right', render: r => fmt.price(r.leader_ask) },
        { key: 'nowcast_p', label: 'Nowcast', align: 'right', render: r => fmt.pct(r.nowcast_p) },
        { key: 'metar_phase', label: 'Phase', render: r => phaseBadge(r.metar_phase) },
        { key: 'n', label: 'Scans', align: 'right', render: r => fmt.num(r.n) },
      ],
      empty: ['cloud-sun', 'Noch keine Entscheidungen', 'Entscheidungen entstehen nur in den Einstiegsfenstern der Städte (Ortszeit, siehe Stadt-Karten oben).'],
    });
    dataTable('scalper-positions', {
      title: 'Papier-Käufe', rows: d.positions, defaultSort: 'opened_at', defaultDir: -1,
      columns: [
        { key: 'opened_at', label: 'Gekauft (MEZ)', sortValue: r => r.opened_at,
          render: r => `${fmt.dt(r.opened_at)}${r.timezone ? `<div class="text-muted text-xs">${esc(r.city)} ${localHm(r.opened_at, r.timezone)} Ortszeit</div>` : ''}` },
        { key: 'city', label: 'Stadt' },
        { key: 'temp_label', label: 'Stufe' },
        { key: 'entry_price', label: 'Preis', align: 'right', render: r => fmt.price(r.entry_price) },
        { key: 'cost', label: 'Einsatz', align: 'right', render: r => fmt.usd(r.cost) },
        { key: 'unit_price', label: 'Aktuell', align: 'right', sortValue: r => r.unit_price,
          render: r => r.final
            ? (isNum(r.unit_price) ? `${fmt.price(r.unit_price)}<div class="text-muted text-xs">${r.status === 'exited' ? 'Verkaufspreis' : 'Auszahlung je Anteil'}</div>` : '<span class="text-muted">Auflösung offen</span>')
            : isNum(r.last_bid)
              ? `${fmt.price(r.last_bid)} <span class="text-muted text-xs">Geld · Brief ${fmt.price(r.last_ask)}</span><div class="text-muted text-xs">${fmt.ago(r.last_price_at)}</div>`
              : isNum(r.last_ask)
                ? `${fmt.price(r.last_ask)} <span class="text-muted text-xs">nur Brief, kein Geld</span><div class="text-muted text-xs">${fmt.ago(r.last_price_at)}</div>`
                : '<span class="text-muted">noch kein Kurs</span>' },
        { key: 'value', label: 'Wert', align: 'right', sortValue: r => r.value,
          render: r => isNum(r.value) ? `${fmt.usd(r.value)}<div class="text-xs ${tone(r.upnl)}">${fmt.signedUsd(r.upnl)} ${r.final ? 'Ergebnis' : 'offen'}${r.bidMissing ? ' · nur Brief' : ''}</div>` : '<span class="text-muted">—</span>' },
        { key: 'nowcast_p', label: 'Nowcast', align: 'right', render: r => fmt.pct(r.nowcast_p) },
        { key: 'metar_phase', label: 'Phase', render: r => `${phaseBadge(r.metar_phase)} <span class="text-muted text-xs">${isNum(r.min_from_obs) ? r.min_from_obs + ' min' : ''}</span>` },
        { key: 'status', label: 'Stand', render: r => r.result === 'win' ? badge('badge-pos', 'gewonnen') : r.result === 'loss' ? badge('badge-neg', 'verloren')
            : r.status === 'exited' ? badge('badge-warn', `verkauft @ ${fmt.price(r.exit_price)}`) : badge('badge-info', 'offen') },
        { key: 'pnl', label: 'Gewinn', align: 'right', render: r => `<span class="${tone(r.pnl)}">${fmt.signedUsd(r.pnl)}</span>` },
      ],
      empty: ['shopping-cart', 'Noch keine Papier-Käufe', 'Gekauft wird nur, wenn alle Gates frei sind – das kann Tage dauern.'],
    });
    dataTable('scalper-collapses', {
      title: 'Preisstürze (≥ 15 ¢ in 15 min ab ≥ 80 ¢)', rows: d.collapses, defaultSort: 'started_at', defaultDir: -1, pageSize: 5,
      columns: [
        { key: 'started_at', label: 'Beginn', render: r => fmt.dt(r.started_at), sortValue: r => r.started_at },
        { key: 'city', label: 'Stadt' },
        { key: 'temp_label', label: 'Stufe' },
        { key: 'from_ask', label: 'Von → bis', align: 'right', render: r => `${fmt.price(r.from_ask)} → ${fmt.price(r.to_ask)}` },
        { key: 'metar_phase', label: 'Phase', render: r => `${phaseBadge(r.metar_phase)} <span class="text-muted text-xs">${isNum(r.min_from_obs) ? r.min_from_obs + ' min nach Messung' : ''}</span>` },
      ],
      empty: ['activity', 'Keine Preisstürze', 'Noch kein Marktführer ist innerhalb von 15 Minuten eingebrochen.'],
    });
  },

  async politics() {
    const d = await api('api/politics');
    if (!d.active) { location.hash = '#overview'; return; }
    $('#politics-until').textContent = new Date(d.until).toLocaleDateString('de-DE');
    const p = d.positions;
    const sum = (f) => p.length ? p.reduce((a, r) => a + (Number(r[f]) || 0), 0) : null;
    const value = p.length ? p.reduce((a, r) => a + (r.current ?? 0) * (r.shares ?? 0), 0) : null;
    const cost = sum('cost');
    $('#politics-kpis').html = [
      kpiCard({ label: 'Positionen', icon: 'landmark', value: fmt.num(p.length), sub: 'offen' }),
      kpiCard({ label: 'Aktueller Wert', icon: 'wallet', value: fmt.usd(value), sub: p.length ? 'zu aktuellen Preisen' : 'Noch keine Daten' }),
      kpiCard({ label: 'Einsatz', icon: 'coins', value: fmt.usd(cost), sub: p.length ? 'Kosten gesamt' : 'Noch keine Daten', iconClass: 'bg-warn-soft text-warn' }),
      kpiCard({ label: 'Gewinn offen', icon: 'trending-up', value: fmt.signedUsd(value != null && cost != null ? value - cost : null), valueClass: tone(value - cost), sub: p.length ? 'nicht realisiert' : 'Noch keine Daten', iconClass: 'bg-pos-soft text-pos' }),
    ].join('');
    dataTable('politics-table', {
      title: 'Politik-Positionen', rows: p,
      columns: [
        { key: 'market', label: 'Markt', wrap: true, render: r => `<span class="text-ink">${esc(r.market)}</span>` },
        { key: 'outcome', label: 'Seite' },
        { key: 'entry', label: 'Einstieg', align: 'right', render: r => fmt.price(r.entry) },
        { key: 'current', label: 'Aktuell', align: 'right', render: r => `<span class="${tone(r.current - r.entry)}">${fmt.price(r.current)}</span>` },
        { key: 'shares', label: 'Shares', align: 'right', render: r => fmt.num(r.shares) },
        { key: 'cost', label: 'Kosten', align: 'right', render: r => fmt.usd(r.cost) },
        { key: 'take_profit', label: 'Gewinnziel', align: 'right', render: r => fmt.price(r.take_profit) },
      ],
      empty: ['landmark', 'Keine Politik-Positionen', 'Polymarket meldet derzeit keine offenen Politik-Positionen.'],
    });
  },

  async positions() {
    $('#positions-table').html ||= tableSkeleton();
    const { positions } = await api('api/positions');
    dataTable('positions-table', {
      title: 'Offene Positionen', rows: positions, filters: catFilter(positions), defaultSort: 'value', defaultDir: -1,
      columns: [
        { key: 'market', label: 'Markt', wrap: true, render: r => `<span class="text-ink">${esc(r.market)}</span>${r.redeemable ? ' ' + badge('badge-pos', 'einlösbar') : ''}`, text: r => r.market },
        { key: 'wallet', label: 'Wallet', render: r => walletBadge(r.wallet) },
        { key: 'category', label: 'Kategorie', render: r => esc(catLabel[r.category] || r.category) },
        { key: 'outcome', label: 'Seite' },
        { key: 'shares', label: 'Shares', align: 'right', render: r => fmt.num(r.shares) },
        { key: 'entry', label: 'Einstieg', align: 'right', render: r => fmt.price(r.entry) },
        { key: 'current', label: 'Aktuell', align: 'right', render: r => fmt.price(r.current) },
        { key: 'value', label: 'Wert', align: 'right', render: r => fmt.usd(r.value) },
        { key: 'pnl', label: 'Gewinn', align: 'right', render: r => `<span class="${tone(r.pnl)}">${fmt.signedUsd(r.pnl)}</span>` },
      ],
      empty: ['wallet', 'Keine offenen Positionen', 'Polymarket meldet derzeit keine offenen Positionen auf dem Deposit-Wallet.'],
    });
  },

  async history() {
    $('#history-table').html ||= tableSkeleton();
    const { trades } = await api('api/history');
    const by = {};
    for (const t of trades) by[t.category] = (by[t.category] || 0) + (Number(t.pnl) || 0);
    const keys = Object.keys(by);
    renderChart('history-chart', keys.length ? () => ({
      type: 'bar', yBeginAtZero: true,
      data: { labels: keys.map(k => catLabel[k] || k), datasets: [{ data: keys.map(k => by[k]), backgroundColor: keys.map(k => by[k] >= 0 ? cssVar('--pos') : cssVar('--neg')), borderRadius: 6, maxBarThickness: 56 }] },
    }) : null, ['bar-chart-3', 'Noch keine abgeschlossenen Trades', 'Hier erscheint der Gewinn je Kategorie.']);
    dataTable('history-table', {
      title: 'Abgeschlossene Trades', rows: trades, defaultSort: 'closed_at', defaultDir: -1,
      filters: { options: [['ALL', 'Alle'], ['WIN', 'Gewonnen'], ['LOSS', 'Verloren'], ...catFilter(trades).options.slice(1)], test: (r, f) => f === 'WIN' || f === 'LOSS' ? r.result === f : r.category === f },
      pageSize: 15,
      columns: [
        { key: 'closed_at', label: 'Geschlossen', render: r => fmt.dt(r.closed_at) },
        { key: 'category', label: 'Kategorie', render: r => esc(catLabel[r.category] || r.category) },
        { key: 'market', label: 'Markt', wrap: true, render: r => `<span class="text-ink">${esc(r.market)}</span> <span class="text-muted">· ${esc(r.outcome || '')}</span>`, text: r => `${r.market} ${r.outcome || ''}` },
        { key: 'wallet', label: 'Wallet', render: r => walletBadge(r.wallet) },
        { key: 'shares', label: 'Shares', align: 'right', render: r => fmt.num(r.shares) },
        { key: 'entry', label: 'Einstieg', align: 'right', render: r => fmt.price(r.entry) },
        { key: 'exit', label: 'Ausstieg', align: 'right', render: r => fmt.price(r.exit) },
        { key: 'pnl', label: 'Gewinn', align: 'right', render: r => `<span class="${tone(r.pnl)}">${fmt.signedUsd(r.pnl)}</span>` },
        { key: 'result', label: 'Ergebnis', render: r => r.result === 'WIN' ? badge('badge-pos', 'Gewonnen') : r.result === 'LOSS' ? badge('badge-neg', 'Verloren') : badge('badge-neutral', r.result || 'offen') },
      ],
      empty: ['history', 'Noch keine Trades', 'Abgeschlossene Trades aus Tennis, Fußball und Politik erscheinen hier.'],
    });
  },

  async logs() {
    const level = $('#page-logs .pill.active').dataset.level;
    const { lines } = await api(`api/logs?level=${level}`);
    const box = $('#logs-box');
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
    const cls = { ERROR: 'text-neg', WARN: 'text-warn', INFO: 'text-ink-2', DEBUG: 'text-muted' };
    box.html = lines.length
      ? lines.map(l => `<div class="${cls[l.level] || ''} whitespace-pre">${esc(l.text)}</div>`).join('')
      : emptyState('scroll-text', 'Keine Log-Einträge', 'Für diesen Filter gibt es noch keine Einträge.');
    if (atBottom) box.scrollTop = box.scrollHeight;
    icons();
  },

  async jobs() {
    const d = await api('api/jobs');
    const every = s => s % 3600 === 0 ? `alle ${s / 3600} h` : s % 60 === 0 ? `alle ${s / 60} min` : `alle ${s} s`;
    const row = (k, v) => `<div class="flex justify-between gap-4 text-sm py-1"><span class="text-muted shrink-0">${k}</span><span class="text-ink text-right">${v}</span></div>`;
    const state = j => !j.enabled ? badge('badge-neutral', 'Aus')
      : j.last_start && !j.last_finish ? badge('badge-warn', 'Läuft…')
      : j.last_ok === false ? badge('badge-neg', 'Fehler')
      : j.last_ok ? badge('badge-pos', 'OK') : badge('badge-neutral', 'Noch nicht gelaufen');
    const mode = live => modeBadge(live ? 'LIVE' : 'DRY');   // same look as the scanners' mode
    $('#jobs-cards').html = d.jobs.length ? d.jobs.map(j => `<div class="card p-6">
        <div class="flex items-center justify-between gap-2"><h2 class="font-semibold font-mono">${esc(j.name)}</h2><div class="flex gap-1.5">${mode(j.live)}${state(j)}</div></div>
        <p class="text-sm text-ink-2 mt-1">${esc(j.description)}</p>
        <div class="mt-3">
          ${row('Rhythmus', every(j.every_sec) + (j.then_jobs?.length ? ` → danach ${esc(j.then_jobs.join(', '))}` : ''))}
          ${row('Letzter Lauf', fmt.ago(j.last_start))}
          ${row('Ergebnis', j.last_ok === false ? `<span class="text-neg" title="${esc(j.last_error)}">${esc(String(j.last_error || '').slice(0, 80))}</span>` : esc(j.last_summary || '—'))}
          ${row('Nächster Lauf', j.enabled ? (j.next_run ? fmt.dt(j.next_run) : 'sofort') : '—')}
          ${row('Fehler (24 h)', j.fails_24h ? `<span class="text-neg">${j.fails_24h}</span>` : '0')}
        </div></div>`).join('')
      : `<div class="card md:col-span-2 xl:col-span-3">${emptyState('timer-off', 'Keine Jobs', d.error || 'Der Worker hat sich noch nicht gemeldet.')}</div>`;
    dataTable('jobs-runs', {
      title: 'Letzte Läufe', rows: d.runs, pageSize: 15, defaultSort: 'started_at', defaultDir: -1,
      empty: ['history', 'Noch keine Läufe', 'Sobald der Worker Jobs ausführt, erscheinen sie hier.'],
      filters: { options: [['ALL', 'Alle'], ['OK', 'OK'], ['FAIL', 'Fehler']], test: (r, f) => f === 'OK' ? r.ok === true : r.ok === false },
      columns: [
        { key: 'started_at', label: 'Start', render: r => fmt.dt(r.started_at), text: r => fmt.dt(r.started_at) },
        { key: 'job', label: 'Job', render: r => `<span class="font-mono">${esc(r.job)}</span>` },
        { key: 'trigger', label: 'Auslöser', render: r => esc({ schedule: 'Zeitplan', chain: 'Kette', manual: 'von Hand' }[r.trigger] || r.trigger) },
        { key: 'live', label: 'Modus', render: r => mode(r.live), sortValue: r => r.live ? 1 : 0 },
        { key: 'secs', label: 'Dauer', align: 'right', render: r => r.finished_at ? `${nf(0).format(r.secs)} s` : 'läuft…' },
        { key: 'ok', label: 'Status', render: r => r.ok === null ? badge('badge-warn', 'Läuft') : r.ok ? badge('badge-pos', 'OK') : badge('badge-neg', 'Fehler'), sortValue: r => r.ok ? 1 : 0 },
        { key: 'summary', label: 'Bericht', wrap: true, render: r => r.ok === false ? `<span class="text-neg">${esc(r.error)}</span>` : esc(r.summary || '—'), text: r => r.summary || r.error || '' },
      ],
    });
  },

  async status() {
    const s = await api('api/status');
    const used = (d) => d.total ? 1 - d.free / d.total : null;
    const bar = (frac) => `<div class="w-full bg-elevated rounded-full h-2 mt-3"><div class="h-2 rounded-full transition-all duration-500 ${frac > 0.9 ? 'bg-neg' : frac > 0.75 ? 'bg-warn' : 'bg-accent'}" style="width:${Math.round((frac || 0) * 100)}%"></div></div>`;
    const row = (k, v) => `<div class="flex justify-between gap-4 text-sm py-1"><span class="text-muted">${k}</span><span class="text-ink num text-right">${v}</span></div>`;
    const rk = await api('api/rankings').catch(() => ({ tours: [] }));
    const rkRow = t => {
      const days = t.uploaded_at ? (Date.now() - new Date(t.uploaded_at).getTime()) / 86400000 : null;
      const stand = !t.uploaded_at ? '<span class="text-warn">fehlt</span>' : `<span class="${days > 8 ? 'text-warn' : ''}" title="${esc(t.filename || '')}">${fmt.dt(t.uploaded_at)}</span>`;
      return row(t.tour.toUpperCase(), `${fmt.num(t.players)} Spieler · ${stand}`);
    };
    const rkOld = rk.tours.some(t => !t.uploaded_at || (Date.now() - new Date(t.uploaded_at).getTime()) / 86400000 > 8);
    $('#status-cards').html = [
      `<div class="card p-6" id="convert-card">${convertCardSkeleton()}</div>`,
      `<div class="card p-6"><div class="flex items-center justify-between"><h2 class="font-semibold">Tennis-Ranglisten</h2>${rkOld ? badge('badge-warn', 'Hochladen') : badge('badge-pos', 'Aktuell')}</div>
        <div class="mt-3">${rk.tours.map(rkRow).join('')}</div>
        <div class="mt-4 flex flex-wrap gap-2">
          <label class="btn cursor-pointer"><i data-lucide="upload" class="w-4 h-4"></i>ATP-PDF<input type="file" accept="application/pdf,.pdf" class="hidden" data-rank-upload="atp"></label>
          <label class="btn cursor-pointer"><i data-lucide="upload" class="w-4 h-4"></i>WTA-PDF<input type="file" accept="application/pdf,.pdf" class="hidden" data-rank-upload="wta"></label>
        </div>
        <p class="text-xs text-muted mt-2">ATP: singles_entry_numerical.pdf · WTA: Singles_Numeric.pdf — jeden Dienstag.</p>
        <p id="rank-msg" class="text-sm mt-2 hidden"></p></div>`,
      `<div class="card p-6"><div class="flex items-center justify-between"><h2 class="font-semibold">Dashboard-Server</h2>${badge('badge-pos', 'Läuft')}</div>
        <div class="mt-3">${row('Laufzeit', fmt.duration(s.server.uptime))}${row('Node.js', esc(s.server.node))}${row('Rechner', esc(s.server.host))}${row('Modus', 'nur lesend')}</div></div>`,
      `<div class="card p-6"><div class="flex items-center justify-between"><h2 class="font-semibold">Lokale Festplatte</h2>${used(s.disk) > 0.9 ? badge('badge-neg', 'Fast voll') : badge('badge-pos', 'OK')}</div>
        ${bar(used(s.disk))}<div class="mt-3">${row('Frei', fmt.bytes(s.disk.free))}${row('Gesamt', fmt.bytes(s.disk.total))}${row('Arbeitsspeicher frei', fmt.bytes(s.memory.free))}</div></div>`,
      `<div class="card p-6"><div class="flex items-center justify-between"><h2 class="font-semibold">Netzlaufwerk /mnt/abf24</h2>${s.share.mounted ? badge('badge-pos', 'Eingebunden') : badge('badge-neg', 'Nicht eingebunden')}</div>
        ${bar(used(s.share))}<div class="mt-3">${row('Frei', fmt.bytes(s.share.free))}${row('Gesamt', fmt.bytes(s.share.total))}${row('Logs', 'logs/vps-debian13')}</div></div>`,
      `<div class="card p-6"><div class="flex items-center justify-between"><h2 class="font-semibold">Wallets (pUSD)</h2>${s.wallets ? badge('badge-pos', 'Gelesen') : badge('badge-neutral', 'Noch keine Daten')}</div>
        <div class="mt-3">${s.wallets ? row(`Deposit <span class="text-muted">${shortAddr(s.wallets.deposit?.address)}</span>`, fmt.usd(s.wallets.deposit?.pusd)) + (s.wallets.proxy ? row(`Proxy <span class="text-muted">${shortAddr(s.wallets.proxy.address)}</span>`, fmt.usd(s.wallets.proxy.pusd)) : '') + row('Stand', fmt.ago(s.wallets.updated)) : row('Stand', '—')}</div></div>`,
      `<div class="card p-6"><div class="flex items-center justify-between"><h2 class="font-semibold">Polymarket-Abruf</h2>${!s.collector ? badge('badge-neutral', 'Startet…') : Object.values(s.collector.jobs).every(j => j.ok) ? badge('badge-pos', 'OK') : badge('badge-warn', 'Teilweise Fehler')}</div>
        <div class="mt-3">${[['live', 'Guthaben & Positionen'], ['pnl', 'Gewinn-Verlauf'], ['history', 'Historie']].map(([k, l]) => {
          const j = s.collector?.jobs?.[k];
          return row(l, !j ? 'ausstehend' : j.running ? 'läuft…' : j.ok ? fmt.ago(j.last_success) : `<span class="text-neg" title="${esc(j.error)}">Fehler ${fmt.ago(j.last_error)}</span>`);
        }).join('')}</div></div>`,
      ...s.bots.map(b => `<div class="card p-6"><div class="flex items-center justify-between"><h2 class="font-semibold">${esc(catLabel[b.id])}-Scanner</h2>${b.last_run ? modeBadge(b.mode) : badge('badge-neutral', 'Nicht eingerichtet')}</div>
        <div class="mt-3">${row('Letzter Lauf', fmt.ago(b.last_run))}${row('Meldung', esc(b.message || '—'))}</div></div>`),
    ].join('');
    $$('[data-rank-upload]').forEach(inp => inp.onchange = () => uploadRankings(inp));
    loadConvert();
    icons();
  },
};

// Strategy line colours: 'alle' is --chart-1; strategies A, B, C, D use --chart-2…5, E the secondary text colour,
// the dead-zone control Z red.
const lineColor = (i, key) => (key === 'Z' ? '--neg' : key === 'F' ? '--muted' : i < 4 ? `--chart-${i + 2}` : '--text-2');

// "Auswertung nach Merkmal": decided paper buys grouped by one feature at a time (level, price, side, ranks, lead time,
// spread). z shows how far the hits are from what the prices predicted; only |z| ≥ 2 stands out from chance.
function facetsCard(st) {
  if (!st.facets?.length || !st.decided.length) return '';
  const zCell = z => !isNum(z) ? '—' : `<span class="${z >= 2 ? 'text-pos font-semibold' : z <= -2 ? 'text-neg font-semibold' : 'text-muted'}">${z > 0 ? '+' : ''}${z.toFixed(1).replace('.', ',')}${z >= 2 ? ' ★' : z <= -2 ? ' ⚠' : ''}</span>`;
  const table = f => `<div class="border border-line rounded-lg overflow-hidden">
    <div class="px-4 py-2 bg-elevated/40 text-sm font-semibold text-ink">${esc(f.title)}</div>
    <div class="overflow-x-auto"><table class="w-full text-sm">
      <thead><tr><th class="th">Gruppe</th><th class="th text-right">Käufe</th><th class="th text-right">Treffer</th><th class="th text-right">Ø Preis</th><th class="th text-right">Gewinn</th><th class="th text-right">z</th></tr></thead>
      <tbody>${f.groups.map(g => `<tr class="hover:bg-elevated/60">
        <td class="td text-ink-2">${esc(g.label)}</td>
        <td class="td text-right num">${fmt.num(g.n)} <span class="text-muted text-xs">(${g.wins}/${g.losses})</span></td>
        <td class="td text-right num ${isNum(g.hit) ? (g.hit > g.avg_price ? 'text-pos' : 'text-neg') : ''}">${fmt.pct(g.hit)}</td>
        <td class="td text-right num">${fmt.price(g.avg_price)}</td>
        <td class="td text-right num ${tone(g.pnl)}">${fmt.signedUsd(g.pnl)}</td>
        <td class="td text-right num">${zCell(g.z)}</td></tr>`).join('')}</tbody>
    </table></div></div>`;
  return `<div class="card mt-4 md:mt-6 overflow-hidden">
    <div class="px-4 md:px-6 py-4 border-b border-line flex flex-wrap items-center justify-between gap-2">
      <h2 class="font-semibold">Auswertung nach Merkmal</h2>
      <span class="text-xs text-muted">Alle entschiedenen Papier-Käufe, je Merkmal anders gruppiert. z = Abstand der Treffer zu dem, was die Preise erwarten ließen; erst ab ±2 mehr als Zufall (★ besser, ⚠ schlechter).</span>
    </div>
    <div class="grid grid-cols-1 xl:grid-cols-2 gap-4 p-4 md:p-6">${st.facets.map(table).join('')}</div></div>`;
}

async function tennisPage(gender, label) {
  const id = `tennis-${gender}`;
  $(`#${id}-table`).html ||= tableSkeleton();
  await renderSignalStats('tennis', { gender, id });
  const { signals } = await api(`api/signals?sport=tennis&gender=${gender}`);
  dataTable(`${id}-table`, {
    title: `Tennis ${label}: Spiele und Signale`, rows: unresolved(signals), columns: signalColumns('tennis'), filters: decisionFilter, defaultSort: 'start',
    rowClass: r => started(r) ? 'opacity-50' : '',
    empty: ['target', `Keine Tennis-Spiele (${label})`, 'In den nächsten 36 Stunden gibt es keine passenden Einzel. Gestartete Spiele werden grau angezeigt.'],
  });
}

// Strategie I (user 2026-12-18): Damen ITF, Favorit 0.75-0.85, Alter <= 25. Eigene Papiermodus-Seite — kein eigener
// Order-/Redeem-Code: ps_signals + signals-resolve liefern schon den ganzen Lebenszyklus (Kauf -> Auflösung).
// ps_trading_candidates markiert jeden Kauf hier zusätzlich zur späteren Live-Entscheidung (noch kein Order-Code).
async function strategyIPage() {
  const d = await api('api/strategy-i');
  $('#strati-kpis').html = [
    kpiCard({ label: 'Signale', icon: 'radar', value: fmt.num(d.signals), sub: `${fmt.num(d.pending)} gestartet, Ergebnis offen · ${fmt.num(d.upcoming)} noch nicht gestartet` }),
    kpiCard({ label: 'Trefferquote', icon: 'crosshair', value: d.resolved ? fmt.pct(d.hit) : '—', sub: d.resolved ? `${fmt.num(d.wins)} von ${fmt.num(d.resolved)} entschieden` : 'noch nichts entschieden' }),
    kpiCard({ label: 'Papier-Gewinn', icon: 'trending-up', value: fmt.signedUsd(d.pnl), valueClass: tone(d.pnl), sub: `${fmt.num(d.resolved)} entschieden · ${d.shares} Shares je Kauf · Ø Preis ${fmt.price(d.avgPrice)}`,
      iconClass: isNum(d.pnl) && d.pnl < 0 ? 'bg-neg-soft text-neg' : 'bg-pos-soft text-pos' }),
    kpiCard({ label: 'Trading-Kandidaten', icon: 'flag', value: fmt.num(d.candidates.filter(c => c.status === 'open').length), sub: 'markiert, noch nicht live', iconClass: 'bg-warn-soft text-warn' }),
  ].join('');
  $('#strati-chart-card').html = `<div class="card p-6">
    <div class="flex items-center justify-between"><h2 class="font-semibold">Strategie I — Damen ITF, Favorit 0,75–0,85, Alter ≤ 25</h2>${badge('badge-warn', 'Papier-Modus')}</div>
    <p class="text-xs text-muted mt-2">Gefunden 2026-12-18 in der vollen Spielhistorie (n=981, Trefferquote 82,5 % vs. Ø Preis 79,8 %, z=2,10 — Kontrollgruppe gleiches Preisband, Alter &gt; 25: z=0,47). Nach Belag: Sand am stärksten (n=319, z=2,32), Hart schwächer (n=449, z=0,95), Halle/Teppich zu wenig Fälle. Läuft seit heute im Scanner mit, um eine eigene Spur zu sammeln. Keine echte Order — erst wenn das hier sauber durchläuft, wird über Live-Trading entschieden.</p>
    <div id="strati-pnl-chart" class="mt-4 h-64"></div></div>`;
  renderChart('strati-pnl-chart', d.timeline.length ? () => ({
    type: 'line',
    data: { labels: d.timeline.map(x => fmt.dt(x.t)), datasets: [
      { label: 'Papier-Gewinn', data: d.timeline.map(x => x.pnl), borderColor: cssVar('--chart-2'), tension: 0.2, pointRadius: d.timeline.length > 40 ? 0 : 2 }] },
    options: { plugins: { legend: { display: false }, tooltip: { backgroundColor: cssVar('--bg-elevated'), titleColor: cssVar('--text'), bodyColor: cssVar('--text-2'), callbacks: { label: c => fmt.signedUsd(c.parsed.y) } } } },
  }) : null, ['line-chart', 'Noch nichts entschieden', 'Sobald die ersten Signale entschieden sind, erscheint hier der Verlauf.']);
  dataTable('strati-candidates', {
    title: 'Trading-Kandidaten', rows: d.candidates, defaultSort: 'marked_at', defaultDir: -1,
    columns: [
      { key: 'marked_at', label: 'Markiert', render: r => fmt.dt(r.marked_at), sortValue: r => r.marked_at },
      { key: 'match', label: 'Spiel', wrap: true },
      { key: 'pick', label: 'Tipp' },
      { key: 'price', label: 'Preis', align: 'right', render: r => fmt.price(r.price) },
      { key: 'status', label: 'Status', render: r => r.status === 'live' ? badge('badge-pos', 'live') : r.status === 'discarded' ? badge('badge-neutral', 'verworfen') : r.status === 'expired' ? badge('badge-neutral', 'Spiel vorbei') : badge('badge-warn', 'offen') },
    ],
    empty: ['flag', 'Noch keine Kandidaten', 'Sobald tennis-scan unter Strategie I kauft, erscheint das Signal hier.'],
  });
  dataTable('strati-table', {
    title: 'Kaufverlauf', rows: d.decided, defaultSort: 'start', defaultDir: -1,
    columns: [
      { key: 'start', label: 'Start (MEZ)', render: r => fmt.dt(r.start), sortValue: r => r.start },
      { key: 'match', label: 'Spiel', wrap: true },
      { key: 'pick', label: 'Tipp' },
      { key: 'price', label: 'Einkaufspreis', align: 'right', render: r => fmt.price(r.price) },
      { key: 'result', label: 'Ergebnis', render: r => r.result === 'win' ? badge('badge-pos', 'gewonnen') : r.result === 'loss' ? badge('badge-neg', 'verloren') : badge('badge-neutral', 'abgesagt') },
      { key: 'pnl', label: 'Gewinn', align: 'right', render: r => `<span class="${tone(r.pnl)}">${fmt.signedUsd(r.pnl)}</span>` },
    ],
    empty: ['shopping-cart', 'Noch keine Käufe', 'Strategie I kauft nur, wenn Preis, Oberfläche-unabhängig, 0,75–0,85 beträgt und die Favoritin 25 oder jünger ist.'],
  });
}

// Kelly in paper mode (2026-12-09, lib/kelly.mjs): notional bankroll, stake only in history segments with z ≥ 2.
function kellyCard(st, id) {
  const k = st.kelly;
  if (!k) return '';
  const c = k.cfg, act = k.segments.filter(x => x.active);
  const kpi = (label, value, cls = '') => `<div><div class="text-xs text-muted">${esc(label)}</div><div class="text-lg font-semibold num ${cls}">${value}</div></div>`;
  return `<div class="card mt-4 md:mt-6 overflow-hidden">
    <div class="px-4 md:px-6 py-4 border-b border-line flex flex-wrap items-center justify-between gap-2">
      <h2 class="font-semibold">Kelly im Papiermodus</h2>
      <span class="text-xs text-muted">Angenommene Start-Bankroll ${fmt.usd(c.start)} (echtes Guthaben erst im Live-Modus) · ${c.fraction * 100} % Kelly · max ${c.maxBet * 100} % je Kauf, ${c.maxOpen * 100} % offen · nur Segmente mit z ≥ ${c.zMin}</span>
    </div>
    <div class="p-4 md:p-6 grid grid-cols-2 md:grid-cols-6 gap-4">
      ${kpi('Bankroll jetzt', fmt.usd(k.end))}
      ${kpi('Gewinn', fmt.signedUsd(k.pnl), tone(k.pnl))}
      ${kpi('Rendite', fmt.signedPct(k.roi), tone(k.roi))}
      ${kpi('Kelly-Käufe', `${fmt.num(k.bets)} <span class="text-sm text-muted">(${k.wins}/${k.losses})</span>`)}
      ${kpi('größter Rückgang', fmt.pct(k.maxDrawdown), k.maxDrawdown > 0 ? 'text-neg' : '')}
      ${kpi('ohne Einsatz', fmt.num(k.skipped.noEdge + k.skipped.tooSmall + k.skipped.noRoom))}
    </div>
    <p class="px-4 md:px-6 text-xs text-muted">Ohne Einsatz: ${fmt.num(k.skipped.noEdge)} kein belegter Vorteil · ${fmt.num(k.skipped.tooSmall)} Kelly-Einsatz unter ${c.minShares} Anteilen · ${fmt.num(k.skipped.noRoom)} kein Platz (zu viel offen).</p>
    <div id="${id}-kelly-chart" class="h-48 px-4 md:px-6 mt-2"></div>
    <div class="px-4 md:px-6 py-4">
      <div class="text-sm font-semibold mb-2">Segmente mit belegtem Vorteil (z ≥ ${c.zMin}, Historie vor dem ersten Papierkauf)</div>
      ${act.length ? `<div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr>
        ${['Segment', 'Spiele', 'Favorit gewinnt', 'Ø Preis', 'z', 'Vorteil netto'].map((h, i) => `<th class="th ${i ? 'text-right' : ''}">${h}</th>`).join('')}</tr></thead>
        <tbody>${act.map(x => `<tr><td class="td text-ink">${esc(x.label)}</td><td class="td text-right num">${fmt.num(x.n)}</td>
          <td class="td text-right num">${fmt.pct(x.hit)}</td><td class="td text-right num">${fmt.price(x.avgPrice)}</td>
          <td class="td text-right num text-pos">${x.z.toFixed(1)}</td><td class="td text-right num ${tone(x.edge)}">${fmt.signedPct(x.edge)}</td></tr>`).join('')}</tbody></table></div>`
        : '<p class="text-sm text-muted">Kein Segment mit z ≥ 2 — Kelly setzt nichts.</p>'}
      <p class="text-xs text-muted mt-2">Vorteil netto = Trefferquote − Ø Preis − 1 ct Kosten − 1 Standardfehler. Einsatz = ${c.fraction * 100} % × Vorteil ÷ (1 − Preis) × Bankroll.</p>
    </div></div>`;
}

// id = element prefix (#<id>-stats, -pnl-chart, -decided); defaults to the sport.
async function renderSignalStats(sport, { gender = null, id = sport } = {}) {
  const st = await api(`api/signals/stats?sport=${sport}${gender ? `&gender=${gender}` : ''}`);
  const head = ['Strategie', 'Signale', 'Entschieden', 'Trefferquote', 'Ø Preis', `Papier-Gewinn (${st.shares} Shares)`, 'Rendite'];
  $(`#${id}-stats`).html = `<div class="card overflow-hidden">
    <div class="px-4 md:px-6 py-4 border-b border-line flex flex-wrap items-center justify-between gap-2">
      <h2 class="font-semibold">Auswertung im Papiermodus</h2>
      <span class="text-xs text-muted">Jedes Kaufsignal so gerechnet, als wären ${st.shares} Shares zum Signalpreis gekauft worden. Trefferquote über dem Ø Preis = Gewinn.</span>
    </div>
    <div class="overflow-x-auto"><table class="w-full text-sm">
      <thead><tr>${head.map((h, i) => `<th class="th ${i ? 'text-right' : ''}">${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${st.stats.map(x => `<tr class="hover:bg-elevated/60">
        <td class="td ${/^[A-Z] \(/.test(x.label) ? 'font-semibold text-ink' : 'text-ink-2'}">${esc(x.label)}</td>
        <td class="td text-right num">${fmt.num(x.signals)}</td>
        <td class="td text-right num">${fmt.num(x.resolved)}${x.resolved ? ` <span class="text-muted">(${x.wins}/${x.losses})</span>` : ''}</td>
        <td class="td text-right num ${x.hit !== null && x.avg_price !== null ? (x.hit > x.avg_price ? 'text-pos' : 'text-neg') : ''}">${fmt.pct(x.hit)}</td>
        <td class="td text-right num">${fmt.price(x.avg_price)}</td>
        <td class="td text-right num ${tone(x.pnl)}">${fmt.signedUsd(x.pnl)}</td>
        <td class="td text-right num ${tone(x.roi)}">${fmt.signedPct(x.roi)}</td></tr>`).join('')}</tbody>
    </table></div></div>
    ${facetsCard(st)}
    ${kellyCard(st, id)}
    <div class="card p-6 mt-4 md:mt-6">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h2 class="font-semibold">Laufende Auswertung: Papier-Gewinn kumuliert</h2>
        <span class="text-xs text-muted">${fmt.num(st.decided.length)} entschieden · ${fmt.num(st.pending)} gestartet, Ergebnis ausstehend · ${fmt.num(st.upcoming)} noch nicht gestartet</span>
      </div>
      <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted mt-2">
        <span><span class="inline-block w-3 h-0.5 align-middle" style="background:var(--chart-1)"></span> alle</span>
        ${st.lines.map((l, i) => `<span><span class="inline-block w-3 h-0.5 align-middle" style="background:var(${lineColor(i, l.key)})"></span> ${esc(l.label)}</span>`).join('')}
      </div>
      <div id="${id}-pnl-chart" class="mt-4 h-64"></div>
    </div>
    <div id="${id}-decided" class="mt-4 md:mt-6"></div>`;
  const tl = st.timeline;
  renderChart(`${id}-pnl-chart`, tl.length ? () => ({
    type: 'line',
    data: { labels: tl.map(x => fmt.dt(x.t)), datasets: [
      { label: 'alle', data: tl.map(x => x.all), borderColor: cssVar('--chart-1'), tension: 0.2, pointRadius: tl.length > 40 ? 0 : 2 },
      ...st.lines.map((l, i) => ({ label: l.key, data: tl.map(x => x.s[l.key] ?? 0), borderColor: cssVar(lineColor(i, l.key)), tension: 0.2, pointRadius: 0 })),
    ] },
    options: { plugins: { legend: { display: false }, tooltip: { backgroundColor: cssVar('--bg-elevated'), titleColor: cssVar('--text'), bodyColor: cssVar('--text-2'), callbacks: { label: c => `${c.dataset.label}: ${fmt.signedUsd(c.parsed.y)}` } } } },
  }) : null, ['line-chart', 'Noch nichts entschieden', 'Sobald die ersten Kaufsignale entschieden sind, erscheint hier der Verlauf.']);
  const ktl = st.kelly?.timeline ?? [];
  if (st.kelly) renderChart(`${id}-kelly-chart`, ktl.length ? () => ({
    type: 'line',
    data: { labels: [fmt.dt(st.decided.at(-1)?.start), ...ktl.map(x => fmt.dt(x.t))], datasets: [
      { label: 'Bankroll', data: [st.kelly.start, ...ktl.map(x => x.equity)], borderColor: cssVar('--chart-2'), tension: 0.2, pointRadius: ktl.length > 40 ? 0 : 2 }] },
    options: { plugins: { legend: { display: false }, tooltip: { backgroundColor: cssVar('--bg-elevated'), titleColor: cssVar('--text'), bodyColor: cssVar('--text-2'), callbacks: { label: c => fmt.usd(c.parsed.y) } } } },
  }) : null, ['line-chart', 'Noch kein Kelly-Kauf', 'Kelly setzt nur in Segmenten mit z ≥ 2 und wenn der Einsatz mindestens 5 Anteile ergibt.']);
  const res = r => r.result === 'win' ? badge('badge-pos', 'gewonnen') : r.result === 'loss' ? badge('badge-neg', 'verloren') : badge('badge-neutral', 'abgesagt');
  dataTable(`${id}-decided`, {
    title: 'Entschiedene Kaufsignale', rows: st.decided, defaultSort: 'start', defaultDir: -1,
    columns: [
      { key: 'start', label: 'Start', render: r => fmt.dt(r.start), sortValue: r => r.start },
      { key: 'match', label: 'Spiel', wrap: true },
      { key: 'pick', label: 'Kauf' },
      { key: 'strategy', label: 'Strategie' },
      { key: 'pm_price', label: 'Preis', align: 'right', render: r => fmt.price(r.pm_price) },
      { key: 'result', label: 'Ergebnis', render: res },
      { key: 'pnl', label: `Gewinn (${st.shares} Sh.)`, align: 'right', render: r => `<span class="${tone(r.pnl)}">${fmt.signedUsd(r.pnl)}</span>` },
      ...(st.kelly ? [
        { key: 'round', label: 'Runde', render: r => r.round ? esc(r.round) : '<span class="text-muted">—</span>' },
        { key: 'k_stake', label: 'Kelly-Einsatz', align: 'right', render: r => r.k_stake ? fmt.usd(r.k_stake) : `<span class="text-muted" title="${esc(r.k_why ?? '')}">—</span>` },
        { key: 'k_pnl', label: 'Kelly-Gewinn', align: 'right', render: r => r.k_stake ? `<span class="${tone(r.k_pnl)}">${fmt.signedUsd(r.k_pnl)}</span>` : '' },
      ] : []),
    ],
    empty: ['hourglass', 'Noch nichts entschieden', 'Ergebnisse werden alle 30 Minuten ab 1 Stunde nach Spielbeginn abgeholt.'],
  });
}

// ── USDC.e → pUSD (on demand; the worker runs it, the dashboard only queues and shows the log) ──
const convertCardSkeleton = () => `<h2 class="font-semibold">USDC.e → pUSD</h2><p class="text-sm text-muted mt-2">lädt …</p>`;
let convertPoll = null;
async function loadConvert() {
  const el = $('#convert-card');
  if (!el) return;
  const d = await api('api/convert').catch(() => null);
  if (!d) { el.html = `<h2 class="font-semibold">USDC.e → pUSD</h2><p class="text-sm text-neg mt-2">Status nicht lesbar.</p>`; return; }
  const q = d.request, busy = q && (q.status === 'pending' || q.status === 'running');
  const st = !q ? '' : busy ? badge('badge-warn', q.status === 'pending' ? 'wartet auf Worker' : 'läuft')
    : q.status === 'done' ? badge('badge-pos', 'fertig') : badge('badge-neg', 'Fehler');
  const can = !busy && d.usdce !== null && d.usdce >= 0.1;
  const row = (k, v) => `<div class="flex justify-between gap-4 text-sm py-1"><span class="text-muted">${k}</span><span class="text-ink num text-right">${v}</span></div>`;
  el.html = `<div class="flex items-center justify-between"><h2 class="font-semibold">USDC.e → pUSD</h2>${st}</div>
    <div class="mt-3">${row('USDC.e (Deposit Wallet)', d.usdce === null ? '—' : fmt.usd(d.usdce))}${row('pUSD (Deposit Wallet)', d.pusd === null ? '—' : fmt.usd(d.pusd))}</div>
    <button id="convert-btn" class="btn mt-4 ${can ? '' : 'opacity-50 cursor-not-allowed'}" ${can ? '' : 'disabled'}>
      <i data-lucide="repeat" class="w-4 h-4"></i>${busy ? 'Läuft …' : 'Jetzt umwandeln'}</button>
    <p class="text-xs text-muted mt-2">Wandelt das ganze USDC.e in pUSD um (gasfrei, bleibt im selben Wallet). Nur auf Knopfdruck.</p>
    ${q ? `<div class="mt-4"><div class="text-xs text-muted mb-1">Letzter Lauf · ${fmt.dt(q.requested_at)}${q.summary ? ' · ' + esc(q.summary) : ''}</div>
      <pre id="convert-log" class="text-xs bg-page border border-line rounded-lg p-3 max-h-64 overflow-auto whitespace-pre-wrap break-all">${esc(q.log || (busy ? 'warte auf den Worker …' : '—'))}</pre></div>` : ''}`;
  const btn = $('#convert-btn');
  if (btn && can) btn.onclick = async () => {
    if (!confirm(`${fmt.usd(d.usdce)} USDC.e jetzt in pUSD umwandeln?`)) return;
    btn.disabled = true;
    const res = await fetch('api/convert', { method: 'POST', credentials: 'same-origin' });
    const r = await res.json().catch(() => ({}));
    if (!res.ok || !r.ok) alert(r.message || 'Fehler beim Starten');
    loadConvert();
  };
  const pre = $('#convert-log'); if (pre) pre.scrollTop = pre.scrollHeight;
  icons();
  clearTimeout(convertPoll);
  if (busy) convertPoll = setTimeout(loadConvert, 2000);
}

async function uploadRankings(inp) {
  const file = inp.files?.[0], tour = inp.dataset.rankUpload, msg = $('#rank-msg');
  if (!file) return;
  msg.className = 'text-sm mt-2 text-ink-2'; msg.textContent = `${tour.toUpperCase()}-Rangliste wird gelesen…`;
  try {
    const res = await fetch(`api/rankings/upload?tour=${tour}&name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/pdf' }, credentials: 'same-origin' });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.ok) throw new Error(d.message || d.error || res.statusText);
    msg.className = 'text-sm mt-2 text-pos';
    msg.textContent = `${tour.toUpperCase()}: ${fmt.num(d.count)} Spieler übernommen (${d.top.join(', ')})`;
    setTimeout(() => load('status'), 2500);
  } catch (e) {
    msg.className = 'text-sm mt-2 text-neg'; msg.textContent = `Fehler: ${e.message}`;
  }
  inp.value = '';
}

// Manual rank page: one delegated handler (the tables are re-rendered on refresh).
function rankMsg(text, cls) { const m = $('#rank-manual-msg'); if (m) { m.className = cls; m.textContent = text; } }
async function saveManualRank(key) {
  const [tour, ...rest] = key.split('|'), name = rest.join('|');
  const inp = $$('[data-rank-input]').find(x => x.dataset.rankInput === key), sel = $$('[data-rank-scale]').find(x => x.dataset.rankScale === key);
  const rank = Number(inp?.value);
  if (inp?.value === '' || !Number.isInteger(rank) || rank < 0 || rank > 9999) { rankMsg('Bitte einen Rang eingeben: 1–9999, oder 0 = kein Ranking.', 'text-neg'); inp?.focus(); return; }
  try {
    await api('api/rankings/manual', { method: 'POST', body: JSON.stringify({ tour, name, rank, scale: sel?.value || 'itf' }) });
    rankMsg(`${name}: ${rank ? `Rang ${rank}` : 'kein Ranking'} gespeichert (gilt 60 Tage).`, 'text-pos');
    inp.value = ''; inp.blur();
    load('rankings');
  } catch (e) { rankMsg(`Fehler: ${e.message}`, 'text-neg'); }
}
document.addEventListener('click', async e => {
  const save = e.target.closest?.('[data-rank-save]');
  if (save) return saveManualRank(save.dataset.rankSave);
  const del = e.target.closest?.('[data-rank-del]');
  if (del) {
    if (!confirm('Eintrag löschen?')) return;
    try { await api('api/rankings/manual/delete', { method: 'POST', body: JSON.stringify({ id: Number(del.dataset.rankDel) }) }); load('rankings'); }
    catch (err) { rankMsg(`Fehler: ${err.message}`, 'text-neg'); }
  }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches?.('[data-rank-input]')) saveManualRank(e.target.dataset.rankInput);
});

// ── Tennis players: links, form chips, Steckbrief panel ──────────────────────
fmt.day = v => v ? new Date(v).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: '2-digit' }) : '—';
const SURFACES = ['Hart', 'Hart (Halle)', 'Sand', 'Sand (Halle)', 'Rasen', 'Teppich'];   // = lib/tennis-players.mjs
// Land (ps_tennis_player_info.country, englische Namen aus Wikidata) → Flaggen-Emoji. Unbekanntes Land = kein Symbol.
const COUNTRY_ISO = {
  USA: 'US', 'United States': 'US', 'Vereinigte Staaten': 'US', 'United Kingdom': 'GB', 'Great Britain': 'GB', 'Vereinigtes Königreich': 'GB',
  'Czech Republic': 'CZ', Tschechien: 'CZ', Russia: 'RU', Russland: 'RU', Spain: 'ES', Spanien: 'ES', France: 'FR', Frankreich: 'FR',
  China: 'CN', Italy: 'IT', Italia: 'IT', Italien: 'IT', Japan: 'JP', Australia: 'AU', Australien: 'AU', Poland: 'PL', Polen: 'PL',
  Ukraine: 'UA', Argentina: 'AR', Argentinien: 'AR', Germany: 'DE', Deutschland: 'DE', Belarus: 'BY', Weißrussland: 'BY',
  Turkey: 'TR', Türkei: 'TR', Türkiye: 'TR', Turkiye: 'TR', Austria: 'AT', Österreich: 'AT', Switzerland: 'CH', Schweiz: 'CH',
  Slovenia: 'SI', Slowenien: 'SI', Slovakia: 'SK', Slowakei: 'SK', Belgium: 'BE', Belgien: 'BE', Canada: 'CA', Kanada: 'CA',
  Hungary: 'HU', Ungarn: 'HU', Serbia: 'RS', Serbien: 'RS', Greece: 'GR', Griechenland: 'GR', Croatia: 'HR', Kroatien: 'HR',
  Kazakhstan: 'KZ', Kasachstan: 'KZ', Latvia: 'LV', Lettland: 'LV', Thailand: 'TH', Bulgaria: 'BG', Bulgarien: 'BG',
  Colombia: 'CO', Kolumbien: 'CO', Indonesia: 'ID', Indonesien: 'ID', Mexico: 'MX', Mexiko: 'MX', Brazil: 'BR', Brasil: 'BR', Brasilien: 'BR',
  Netherlands: 'NL', Niederlande: 'NL', Georgia: 'GE', Georgien: 'GE', Portugal: 'PT', Philippines: 'PH', Philippinen: 'PH',
  Taiwan: 'TW', India: 'IN', Indien: 'IN', Morocco: 'MA', Marokko: 'MA', 'South Korea': 'KR', Südkorea: 'KR', Sweden: 'SE', Schweden: 'SE',
  Egypt: 'EG', Ägypten: 'EG', Chile: 'CL', Malta: 'MT', Andorra: 'AD', Denmark: 'DK', Dänemark: 'DK', 'Kingdom of Denmark': 'DK',
  Algeria: 'DZ', Algerien: 'DZ',
  Lithuania: 'LT', Litauen: 'LT', 'North Macedonia': 'MK', Nordmazedonien: 'MK', Estonia: 'EE', Estland: 'EE',
  'Chinese Taipei': 'TW', 'Hong Kong': 'HK', Hongkong: 'HK', Cyprus: 'CY', Zypern: 'CY', Finland: 'FI', Finnland: 'FI', Norway: 'NO', Norwegen: 'NO',
  'Bosnia and Herzegovina': 'BA', 'Bosnien und Herzegowina': 'BA', Bosnien: 'BA', Burundi: 'BI', Ecuador: 'EC', Kenya: 'KE', Kenia: 'KE',
  Montenegro: 'ME', Romania: 'RO', Rumänien: 'RO', Bolivia: 'BO', Bolivien: 'BO', 'Antigua and Barbuda': 'AG', Armenia: 'AM', Armenien: 'AM',
  Barbados: 'BB', Botswana: 'BW', 'Dominican Republic': 'DO', 'Dominikanische Republik': 'DO', Ghana: 'GH',
  Iran: 'IR', Ireland: 'IE', Irland: 'IE', Israel: 'IL', 'Ivory Coast': 'CI', Elfenbeinküste: 'CI', Jamaica: 'JM', Jamaika: 'JM',
  Jordan: 'JO', Jordanien: 'JO', Kuwait: 'KW', Luxembourg: 'LU', Luxemburg: 'LU', Moldova: 'MD', Moldau: 'MD', 'Republik Moldau': 'MD',
  Monaco: 'MC', Namibia: 'NA', Nepal: 'NP', 'New Zealand': 'NZ', Neuseeland: 'NZ', Pakistan: 'PK', 'Papua New Guinea': 'PG', 'Papua-Neuguinea': 'PG',
  Paraguay: 'PY', Peru: 'PE', Qatar: 'QA', Katar: 'QA', Singapore: 'SG', Singapur: 'SG', 'South Africa': 'ZA', Südafrika: 'ZA',
  'The Bahamas': 'BS', Bahamas: 'BS', Tunisia: 'TN', Tunesien: 'TN', Uruguay: 'UY', Uzbekistan: 'UZ', Usbekistan: 'UZ',
  Venezuela: 'VE', Zimbabwe: 'ZW', Simbabwe: 'ZW',
  'Saudi Arabia': 'SA', 'Saudi-Arabien': 'SA', Azerbaijan: 'AZ', Aserbaidschan: 'AZ',
};
const countryFlag = country => {
  const iso = COUNTRY_ISO[country];
  return iso ? [...iso].map(c => String.fromCodePoint(127397 + c.charCodeAt(0))).join('') : '';
};
const playerLink = (name, key) => `<button class="text-ink hover:text-accent underline decoration-dotted underline-offset-2" data-player="${esc(key || '')}" data-player-name="${esc(name)}">${esc(name)}</button>`;
function tennisMatchCell(r) {
  if (!r.player_a || !r.player_b) return `<span class="text-ink">${esc(r.match)}</span>`;
  const t = String(r.match).split(':')[0];
  return `<span class="text-muted">${esc(t)}:</span> ${playerLink(r.player_a)} <span class="text-muted">vs</span> ${playerLink(r.player_b)}`;
}
const formChips = f => f ? `<span class="inline-flex gap-0.5 font-mono text-xs">${[...f].map(c => `<span class="w-5 h-5 inline-flex items-center justify-center rounded ${c === 'S' ? 'bg-pos-soft text-pos' : c === 'N' ? 'bg-neg-soft text-neg' : c === 'R' ? 'bg-warn-soft text-warn' : c === 'W' ? 'bg-accent-soft text-accent' : 'bg-elevated text-muted'}" title="${({ S: 'Sieg', N: 'Niederlage', R: 'trat nicht an (gab w.o.)', W: 'kampflos weiter (Gegner gab w.o.)', A: 'abgesagt (Grund unbekannt)' })[c] ?? c}">${c}</span>`).join('')}</span>` : '—';
// Wins against the market: actual wins minus Σ pre-game price (what the market expected).
function vsMarket(wins, exp, priced, matches) {
  if (!priced || !isNum(exp)) return '—';
  let d = wins - exp * (matches / priced);
  if (Math.abs(d) < 0.05) d = 0;
  return `<span class="${tone(d)}" title="${wins} Siege, Markt erwartete ${nf(1).format(exp * (matches / priced))}">${d > 0 ? '+' : ''}${nf(1).format(d)}</span>`;
}
const surfaceSelect = (t, cur) => `<select class="input py-1" data-surface="${esc(t)}" aria-label="Belag ${esc(t)}"><option value="">– Belag –</option>${SURFACES.map(x => `<option${x === cur ? ' selected' : ''}>${x}</option>`).join('')}</select>`;

let playerOpen = null;                       // { key, name } of the open panel
async function openPlayer(key, name) {
  playerOpen = { key, name };
  $('#player-panel').classList.remove('hidden'); $('#player-backdrop').classList.remove('hidden');
  $('#player-name').textContent = name || 'Spieler'; $('#player-sub').textContent = 'lädt …';
  $('#player-body').html = tableSkeleton();
  try { renderPlayer(await api(`api/player?${key ? `key=${encodeURIComponent(key)}` : `name=${encodeURIComponent(name)}`}`)); }
  catch (e) { $('#player-body').html = `<div class="card">${errorState(e)}</div>`; }
  icons();
}
// After a save: fetch the profile again in the background and patch it in place (no "lädt …", scroll and focus stay).
async function refreshPlayer() {
  if (!playerOpen) return;
  const d = await api(`api/player?key=${encodeURIComponent(playerOpen.key)}`);
  if (playerOpen?.key === d.key) renderPlayer(d);
}
// Small "✓ gespeichert" next to a control, gone after 2 s.
function savedMark(el) {
  el.parentElement?.querySelector('[data-saved]')?.remove();
  el.insertAdjacentHTML('afterend', '<span data-saved class="text-pos text-xs ml-2 whitespace-nowrap">✓ gespeichert</span>');
  const m = el.nextElementSibling; setTimeout(() => m?.remove(), 2000);
}
function closePlayer() {
  playerOpen = null;
  $('#player-panel').classList.add('hidden'); $('#player-backdrop').classList.add('hidden');
}
function renderPlayer(d) {
  playerOpen = { key: d.key, name: d.name, data: d };
  const p = d.stats, i = d.info || {};
  $('#player-name').textContent = (countryFlag(i.country) ? countryFlag(i.country) + ' ' : '') + d.name;
  $('#player-sub').textContent = [p?.gender === 'w' ? 'Damen' : p?.gender === 'm' ? 'Herren' : null, p?.rank ? `Rang ${p.rank} (${p.rank_source})` : 'kein Ranking',
    i.country, i.born ? `Jg. ${i.born}` : null].filter(Boolean).join(' · ');
  const mini = (label, value, sub, cls = 'text-ink') => `<div class="card p-4"><div class="text-xs text-muted">${label}</div><div class="mt-1 text-xl font-bold num ${cls}">${value}</div><div class="text-xs text-muted mt-1">${sub}</div></div>`;
  const kpis = p ? `<div class="grid grid-cols-2 xl:grid-cols-4 gap-3">
    ${mini('Bilanz', `${p.wins}–${p.losses}`, `${fmt.pct(p.matches ? p.wins / p.matches : null)} Siege${p.voids ? ` · ${p.voids} abgesagt` : ''}${p.withdrawals ? ` · ${p.withdrawals}× w.o. gegeben` : ''}`)}
    ${mini('vs. Markt', vsMarket(p.wins, p.exp_wins, p.priced, p.matches), 'Siege minus Erwartung (Preis)')}
    ${mini('Serie', p.streak > 0 ? `${p.streak} S` : p.streak < 0 ? `${-p.streak} N` : '—', `letztes Spiel ${fmt.day(p.last_match)}`, p.streak > 0 ? 'text-pos' : p.streak < 0 ? 'text-neg' : 'text-ink')}
    <div class="card p-4 min-w-0"><div class="text-xs text-muted">Form (letzte 10, neueste links)</div><div class="mt-2 [&>span]:flex-wrap">${formChips(p.form)}</div></div>
  </div>` : `<div class="card p-4 text-sm text-muted">Noch keine abgeschlossenen Spiele in unseren Daten (seit Ende August). Den Steckbrief kannst du trotzdem schon ausfüllen.</div>`;
  const splitTable = (title, rows) => rows.length ? `<div class="card overflow-hidden"><h3 class="font-semibold px-4 pt-4">${title}</h3><div class="overflow-x-auto"><table class="w-full text-sm mt-2">
    <thead><tr><th class="th"></th><th class="th text-right">Spiele</th><th class="th text-right">Siege</th><th class="th text-right">Quote</th><th class="th text-right">Markt erwartete</th></tr></thead>
    <tbody class="divide-y divide-line/60">${rows.map(r => `<tr><td class="td ${r.key === 'unbekannt' ? 'text-muted' : 'text-ink'}">${esc(r.key)}</td><td class="td text-right num">${r.n}</td><td class="td text-right num">${r.w}</td>
      <td class="td text-right num">${fmt.pct(r.w / r.n)}</td><td class="td text-right num">${r.priced ? fmt.pct(r.exp / r.priced) : '—'}</td></tr>`).join('')}</tbody></table></div></div>` : '';
  const up = d.upcoming.length ? `<div class="card p-4"><h3 class="font-semibold mb-2">Nächste Spiele</h3>${d.upcoming.map(u => `<div class="flex flex-wrap justify-between gap-2 text-sm py-1">
    <span>${fmt.dt(u.start)} · ${esc(u.tournament)} · gegen ${playerLink(u.opponent)}</span><span class="num">${fmt.price(u.price)} ${decisionBadge(u.decision)}${u.strategy ? ` <span class="text-muted">${esc(u.strategy)}</span>` : ''}</span></div>`).join('')}</div>` : '';
  const field = (k, label, v, attrs = '') => `<label class="text-sm space-y-1 block"><span class="text-muted">${label}</span><input class="input w-full" data-info="${k}" value="${esc(v ?? '')}" ${attrs}></label>`;
  const choice = (k, label, v, opts) => `<label class="text-sm space-y-1 block"><span class="text-muted">${label}</span><select class="input w-full" data-info="${k}"><option value="">–</option>${opts.map(o => `<option${o === v ? ' selected' : ''}>${o}</option>`).join('')}</select></label>`;
  const extra = (i.extra?.length ? i.extra : []).map(e => extraRow(e.k, e.v)).join('');
  const brief = `<div class="card p-4 space-y-4"><div class="flex items-center justify-between gap-2"><h3 class="font-semibold">Steckbrief</h3>
      <span class="text-xs text-muted">${i.updated_at ? `zuletzt geändert ${fmt.dt(i.updated_at)}` : 'noch leer'}</span></div>
    <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
      ${field('country', 'Land', i.country, 'maxlength="60"')}${field('born', 'Jahrgang', i.born, 'inputmode="numeric" maxlength="4" placeholder="z. B. 2004"')}
      ${choice('hand', 'Spielhand', i.hand, ['rechts', 'links'])}${choice('backhand', 'Rückhand', i.backhand, ['beidhändig', 'einhändig'])}
      ${choice('surface', 'Lieblingsbelag', i.surface, SURFACES)}${field('status', 'Status / Verletzung', i.status, 'maxlength="200" placeholder="z. B. Knie, seit 11/2026"')}
    </div>
    <div class="flex flex-wrap items-center gap-3 text-sm">
      <label class="inline-flex items-center gap-2"><input type="checkbox" data-info-blacklist${i.blacklisted ? ' checked' : ''}><span class="text-muted">Gesperrt für den Scanner (Blacklist)</span></label>
      <input class="input flex-1 min-w-48" data-info="blacklist_reason" value="${esc(i.blacklist_reason ?? '')}" maxlength="300" placeholder="Grund, z. B. zu alt, zu viele Walkover">
    </div>
    ${rankBlock(p, d)}
    <label class="text-sm space-y-1 block"><span class="text-muted">Notizen</span><textarea class="input w-full" rows="3" data-info="notes" maxlength="4000">${esc(i.notes ?? '')}</textarea></label>
    <div class="space-y-2"><div class="text-sm text-muted">Eigene Felder</div><div id="player-extra" class="space-y-2">${extra}</div>
      <button class="btn" data-extra-add><i data-lucide="plus" class="w-4 h-4"></i>Feld hinzufügen</button></div>
    <div class="flex items-center gap-3"><button class="btn btn-primary" data-info-save><i data-lucide="save" class="w-4 h-4"></i>Speichern</button><span id="player-msg" class="text-sm"></span></div>
  </div>`;
  const res = r => r === 'win' ? badge('badge-pos', 'Sieg') : r === 'loss' ? badge('badge-neg', 'Niederlage') : badge('badge-neutral', 'abgesagt');
  const games = d.matches.length ? `<div class="card overflow-hidden"><h3 class="font-semibold px-4 pt-4">Alle Spiele (${d.matches.length})</h3>
    <p class="text-xs text-muted px-4">Belag fehlt? Direkt wählen – gilt für alle Spiele des Turniers. Notiz z. B. Grund eines Walkovers oder einer Aufgabe; Enter speichert.</p>
    <div class="overflow-x-auto"><table class="w-full text-sm mt-2"><thead><tr><th class="th">Datum</th><th class="th">Turnier</th><th class="th">Belag</th><th class="th text-right">Rang</th><th class="th">Gegner</th><th class="th">Ergebnis</th><th class="th text-right">Preis</th><th class="th">Notiz</th></tr></thead>
    <tbody class="divide-y divide-line/60">${d.matches.map(m => `<tr><td class="td num">${fmt.day(m.start_time)}</td>
      <td class="td"><span class="text-ink">${esc(m.tournament || m.level || '—')}</span></td>
      <td class="td">${m.surface ? esc(m.surface) : m.tournament ? surfaceSelect(m.tournament, null) : '—'}</td>
      <td class="td text-right num">${m.rank ? `#${m.rank}` : '—'}</td>
      <td class="td">${playerLink(m.opponent, m.opp_key)}${m.opp_rank ? ` <span class="text-muted">#${m.opp_rank}</span>` : ''}</td>
      <td class="td">${m.result === 'void' ? woSelect(m) : res(m.result)}</td><td class="td text-right num">${fmt.price(m.price)}</td>
      <td class="td"><input class="input py-1 w-full min-w-64" data-note="${esc(m.slug)}" value="${esc(m.note ?? '')}" maxlength="300" placeholder="${m.result === 'void' ? 'Grund recherchieren …' : ''}"></td></tr>`).join('')}</tbody></table></div></div>` : '';
  $('#player-body').html = kpis + up + `<div class="grid grid-cols-1 gap-3">${splitTable('Siegquote nach Belag', d.by_surface)}${splitTable('nach Turnierstufe', d.by_level)}</div>` + brief + games;
  icons();
}
// Rank in the Steckbrief: shows the current rank and its source; a manual entry goes to the same table as the
// Ranglisten page (ps_tennis_manual_ranks, valid 60 days), so the scanner uses it as well. Not for players in the PDF lists.
function rankBlock(p, d) {
  const tour = p?.gender === 'w' ? 'wta' : p?.gender === 'm' ? 'atp' : null;
  const cur = p?.rank ? `<span class="text-ink font-medium">#${p.rank}</span> <span class="text-muted">(${esc(p.rank_source)})</span>` : '<span class="text-muted">kein Ranking bekannt</span>';
  const fromList = /Liste/.test(p?.rank_source ?? '');
  const form = !tour ? '<span class="text-xs text-muted">Herren/Damen unbekannt – Eintrag über die Seite Ranglisten.</span>'
    : fromList ? '<span class="text-xs text-muted">kommt aus der offiziellen Liste (wöchentlicher PDF-Upload)</span>'
    : `<span class="inline-flex flex-wrap items-center gap-2"><input type="number" min="0" max="9999" class="input w-24 py-1" data-prank placeholder="Rang" aria-label="Rang eintragen">
       <select class="input py-1" data-prank-scale><option value="itf">ITF</option><option value="atp_wta">ATP/WTA</option><option value="junior">Junior</option></select>
       <button class="btn py-1" data-prank-save="${tour}"><i data-lucide="check" class="w-4 h-4"></i>Rang speichern</button>
       <span class="text-xs text-muted">0 = kein Ranking · gilt 60 Tage · wird auch vom Scanner genutzt</span></span>`;
  // ITF acceptance lists (job itf-entries): WTN and all ranks as of the entry deadline.
  const x = d?.itf;
  const itfLine = x ? `<div class="text-xs text-muted">ITF-Zulassungslisten: <span class="text-ink">WTN ${x.wtn ? nf(2).format(x.wtn) : '—'}</span>
    · ITF ${x.itf_rank ? '#' + x.itf_rank : '—'} · ${tour === 'atp' ? 'ATP' : tour === 'wta' ? 'WTA' : 'ATP/WTA'} ${x.wta_atp_rank ? '#' + x.wta_atp_rank : '—'}${x.junior_rank ? ` · Junior #${x.junior_rank}` : ''}
    ${x.birth_year ? ` · Jg. ${x.birth_year}` : ''}${x.nation ? ` · ${esc(x.nation)}` : ''}${x.entered?.length ? `<br>gemeldet: ${x.entered.map(esc).join(', ')}` : ''}
    <br><span>WTN: 40 = Einsteiger … 1 = Weltspitze (niedriger = stärker); Stand Meldeschluss</span></div>` : '';
  return `<div class="text-sm space-y-1"><div class="text-muted">Ranking</div><div class="flex flex-wrap items-center gap-3">${cur}${form}</div>${itfLine}</div>`;
}
async function savePlayerRank(tour) {
  const inp = $('#player-body [data-prank]'), rank = Number(inp?.value);
  if (inp?.value === '' || !Number.isInteger(rank) || rank < 0 || rank > 9999) { playerMsg('Rang: 1–9999, oder 0 = kein Ranking.', 'text-neg'); inp?.focus(); return; }
  try {
    await api('api/rankings/manual', { method: 'POST', body: JSON.stringify({ tour, name: playerOpen.name, rank, scale: $('#player-body [data-prank-scale]').value }) });
    await api('api/player/rank-refresh', { method: 'POST', body: JSON.stringify({ key: playerOpen.key }) }).catch(() => {});
    await refreshPlayer();
  } catch (e) { playerMsg(`Fehler: ${e.message}`, 'text-neg'); }
}
// Cancelled match: pick who withdrew (Polymarket settles every walkover 50/50 and does not say).
const woSelect = m => `<select class="input py-1" data-wo="${esc(m.slug)}" aria-label="Walkover"><option value=""${!m.wo ? ' selected' : ''}>abgesagt – wer, unbekannt</option>
  <option value="self"${m.wo === 'gave' ? ' selected' : ''}>Spieler trat nicht an (gab w.o.)</option><option value="opp"${m.wo === 'got' ? ' selected' : ''}>Gegner trat nicht an (kampflos weiter)</option></select>`;
const extraRow = (k = '', v = '') => `<div class="flex gap-2" data-extra-row><input class="input w-1/3" data-extra-k value="${esc(k)}" placeholder="Feld, z. B. Trainer" maxlength="40"><input class="input flex-1" data-extra-v value="${esc(v)}" placeholder="Wert" maxlength="300"><button class="btn" data-extra-del title="Feld entfernen"><i data-lucide="trash-2" class="w-4 h-4"></i></button></div>`;
function playerMsg(text, cls) { const m = $('#player-msg'); if (m) { m.className = `text-sm ${cls}`; m.textContent = text; } }
async function savePlayerInfo() {
  const v = k => $(`#player-body [data-info="${k}"]`)?.value ?? '';
  const body = { key: playerOpen.key, name: playerOpen.name, country: v('country'), born: v('born').trim(), hand: v('hand'), backhand: v('backhand'),
    surface: v('surface'), status: v('status'), notes: v('notes'),
    blacklisted: $('#player-body [data-info-blacklist]')?.checked ?? false, blacklist_reason: v('blacklist_reason'),
    extra: $$('#player-extra [data-extra-row]').map(r => ({ k: $('[data-extra-k]', r).value, v: $('[data-extra-v]', r).value })) };
  playerMsg('Speichert …', 'text-muted');
  try {
    await api('api/player/info', { method: 'POST', body: JSON.stringify(body) });
    await refreshPlayer();
    playerMsg(`Gespeichert ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}.`, 'text-pos');
  }
  catch (e) { playerMsg(`Fehler: ${e.message}`, 'text-neg'); }
}
async function saveMatchNote(inp) {
  if (inp.value === inp.defaultValue) return;
  try {
    await api('api/player/match-note', { method: 'POST', body: JSON.stringify({ key: playerOpen.key, slug: inp.dataset.note, note: inp.value }) });
    inp.defaultValue = inp.value;
    inp.classList.add('border-pos'); setTimeout(() => inp.classList.remove('border-pos'), 1200);
  } catch (e) { alert(`Notiz nicht gespeichert: ${e.message}`); }
}
document.addEventListener('click', e => {
  const pl = e.target.closest?.('[data-player-name]');
  if (pl) { e.preventDefault(); return openPlayer(pl.dataset.player, pl.dataset.playerName); }
  if (e.target.closest?.('#player-close') || e.target.id === 'player-backdrop') return closePlayer();
  if (e.target.closest?.('[data-info-save]')) return savePlayerInfo();
  const pr = e.target.closest?.('[data-prank-save]');
  if (pr) return savePlayerRank(pr.dataset.prankSave);
  if (e.target.closest?.('[data-extra-add]')) { $('#player-extra').insertAdjacentHTML('beforeend', extraRow()); icons(); return; }
  const del = e.target.closest?.('[data-extra-del]');
  if (del) return del.closest('[data-extra-row]').remove();
});
document.addEventListener('change', async e => {
  const wo = e.target.closest?.('[data-wo]');
  if (wo && playerOpen) {
    wo.blur();
    try { await api('api/player/walkover', { method: 'POST', body: JSON.stringify({ key: playerOpen.key, slug: wo.dataset.wo, who: wo.value }) }); savedMark(wo); await refreshPlayer(); }
    catch (err) { alert(`Walkover nicht gespeichert: ${err.message}`); }
    return;
  }
  const sel = e.target.closest?.('[data-surface]');
  if (!sel) return;
  sel.blur();                                  // so the re-render may reset it (rows shift in the filtered list)
  try {
    await api('api/surface', { method: 'POST', body: JSON.stringify({ tournament: sel.dataset.surface, surface: sel.value }) });
    // No reload: mark the row; the list drops it at the next regular refresh. An open profile updates quietly.
    savedMark(sel);
    // In the list "ohne Belag" the row is done: fade it out (user: "wo ich was eingab kann dann ausblenden").
    const row = sel.closest('#surfaces-table tr, #surfaces-table .p-4');
    if (row && sel.value && tables['surfaces-table']?.filter === 'OPEN') {
      row.style.transition = 'opacity .4s'; setTimeout(() => { row.style.opacity = '0'; }, 800); setTimeout(() => row.remove(), 1250);
    }
    if (playerOpen) await refreshPlayer();
  } catch (err) { alert(`Belag nicht gespeichert: ${err.message}`); }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && playerOpen) return closePlayer();
  if (e.key === 'Enter' && e.target.matches?.('[data-note]')) { e.preventDefault(); saveMatchNote(e.target); }
});
document.addEventListener('focusout', e => { if (e.target.matches?.('[data-note]') && playerOpen) saveMatchNote(e.target); });
let playersQTimer;
$('#players-q').addEventListener('input', () => { clearTimeout(playersQTimer); playersQTimer = setTimeout(() => load('players'), 350); });

// ── Navigation & refresh ─────────────────────────────────────────────────────
async function load(page = currentPage) {
  const btn = $('#refresh-btn');
  btn.classList.add('animate-spin');
  try {
    await pages[page]();
    lastUpdate = Date.now();
  } catch (e) {
    if (e.message !== 'unauthorized') {
      const target = $(`#page-${page} > div:last-child`) || $(`#page-${page}`);
      target.html = `<div class="card">${errorState(e)}</div>`;
    }
  } finally {
    btn.classList.remove('animate-spin');
    icons();
  }
}

function route() {
  let page = location.hash.slice(1) || 'overview';
  if (page === 'tennis') page = 'tennis-herren';   // old link (single Tennis tab until 2026-12-07)
  if (!pages[page] || (page === 'politics' && !config.politicsActive)) page = 'overview';
  currentPage = page;
  $$('.page').forEach(p => p.classList.toggle('hidden', p.id !== `page-${page}`));
  $$('#nav .nav-item').forEach(a => { a.classList.toggle('active', a.dataset.page === page); a.toggleAttribute('aria-current', a.dataset.page === page); });
  $('#page-title').textContent = $(`#page-${page}`).dataset.title;
  document.title = `${$(`#page-${page}`).dataset.title} · poly-sports`;
  closeSidebar();
  load(page);
}

function tickUpdated() {
  const el = $('#updated');
  if (!lastUpdate) { el.html = ''; return; }
  const s = Math.round((Date.now() - lastUpdate) / 1000);
  el.html = `<span class="relative flex h-2 w-2"><span class="animate-ping absolute inline-flex h-full w-full rounded-full bg-pos opacity-60"></span><span class="relative inline-flex rounded-full h-2 w-2 bg-pos"></span></span>
    <span class="hidden sm:inline">Aktualisiert vor ${s} s</span>`;
}

const openSidebar = () => { $('#sidebar').classList.remove('-translate-x-full'); $('#backdrop').classList.remove('hidden'); };
const closeSidebar = () => { $('#sidebar').classList.add('-translate-x-full'); $('#backdrop').classList.add('hidden'); };

// ── Login ────────────────────────────────────────────────────────────────────
function showLogin() {
  $('#app').classList.add('hidden');
  $('#login').classList.remove('hidden');
  $('#login-pw').focus();
}

async function start() {
  config = await api('api/config');
  $('[data-page="politics"]').classList.toggle('hidden', !config.politicsActive);
  $('#login').classList.add('hidden');
  $('#app').classList.remove('hidden');
  route();
}

$('#login-form').onsubmit = async (e) => {
  e.preventDefault();
  const msg = $('#login-msg');
  msg.classList.add('hidden');
  try {
    await api('api/login', { method: 'POST', body: JSON.stringify({ password: $('#login-pw').value }) });
    $('#login-pw').value = '';
    await start();
  } catch (err) {
    msg.textContent = err.message || 'Anmeldung fehlgeschlagen.';
    msg.classList.remove('hidden');
  }
};

$('#logout-btn').onclick = async () => { await api('api/logout', { method: 'POST' }).catch(() => {}); showLogin(); };
$('#theme-btn').onclick = () => {
  const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
  localStorage.setItem('ps-theme', t);
  load();  // redraw charts with new colours
};
$('#refresh-btn').onclick = () => load();
$('#menu-btn').onclick = openSidebar;
$('#backdrop').onclick = closeSidebar;
$$('#page-logs .pill').forEach(b => b.onclick = () => {
  $$('#page-logs .pill').forEach(x => x.classList.toggle('active', x === b));
  load('logs');
});
window.addEventListener('hashchange', route);
setInterval(tickUpdated, 1000);
// Auto refresh — not while the user is selecting text or typing (it would get in the way of reading).
const userBusy = () => String(window.getSelection?.() ?? '').length > 0 || ['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.nodeName);
setInterval(() => { if (!document.hidden && !$('#app').classList.contains('hidden') && !userBusy()) load(); }, REFRESH_MS);

icons();
(async () => {
  try {
    const { ok } = await api('api/auth');
    ok ? start() : showLogin();
  } catch { showLogin(); }
})();
