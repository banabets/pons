'use strict';

// Pons Pays extension: toolbar popup (360 × 540, never scrolls).
// Any page: total paid to creators + chart + top 5.
// On a ponsfamily.com token page: that token first, then top 2.
// Search opens from the magnifier.

const SITE = 'https://www.ponspays.xyz';
const API = SITE + '/api/pons';
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const PAGE = /^https:\/\/(?:[a-z0-9-]+\.)?ponsfamily\.com\/launchpad\/(0x[0-9a-fA-F]{40})/i;
const MAX_RESULTS = 8; // caben sin scroll

/* ---------- formatting (same rules as the site) ---------- */
const nfInt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd = (n) => {
  if (!isFinite(n)) return '—';
  if (n === 0) return '$0';
  if (n < 0.01) return '<$0.01';
  if (n >= 1e9) return '$' + nf2.format(n / 1e9) + 'B';
  if (n >= 1e6) return '$' + nf2.format(n / 1e6) + 'M';
  return '$' + nfInt.format(n);
};
const usdK = (n) => {
  if (!isFinite(n) || n <= 0) return '$0';
  if (n < 1) return '<$1';
  if (n >= 1e6) return '$' + nf2.format(n / 1e6) + 'M';
  if (n >= 1e4) return '$' + nf1.format(n / 1e3) + 'K';
  return '$' + nfInt.format(n);
};
// menos de $100 con centavos: unos centavos no deben leerse como "$0"
const usdExact = (n) => { n = n || 0; return n > 0 && n < 100 ? '$' + nf2.format(n) : '$' + nfInt.format(Math.round(n)); };
const num = (n) => (isFinite(n) ? nfInt.format(Math.round(n)) : '—');
const pct = (n) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n || 0) + '%';
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '—');

const $ = (id) => document.getElementById(id);

/* ---------- tiny DOM helper (textContent only, never innerHTML with API data) ---------- */
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const SVGNS = 'http://www.w3.org/2000/svg';
function s(tag, attrs) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

async function api(params) {
  const res = await fetch(API + '?' + new URLSearchParams(params), { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

function artUrl(src) {
  const m = String(src || '').match(/(baf[a-z0-9]{20,}|Qm[1-9A-HJ-NP-Za-km-z]{40,})/i);
  return m ? API + '?r=art&src=' + encodeURIComponent('ipfs://' + m[1]) : null;
}
function avatar(symbol, artwork) {
  const fallback = () => h('div', { class: 'av' }, String(symbol || '?').slice(0, 2).toUpperCase());
  const url = artUrl(artwork);
  if (!url) return fallback();
  const img = h('img', { class: 'av', src: url, alt: '' });
  img.addEventListener('error', () => img.replaceWith(fallback()));
  return img;
}

const open = (path) => chrome.tabs.create({ url: SITE + path });

function earnedPill(r) {
  if (r.earningsKnown === false) return h('span', { class: 'pill n' }, 'No data');
  if (r.feeRecipient === 'holders') return h('span', { class: 'pill n', title: usdK(r.earnedUsd) + ' paid to holders' }, 'To holders');
  return h('span', { class: 'pill' }, usdK(r.earnedUsd));
}
function tokenRow(r, right) {
  const go = () => open('/t/' + r.address);
  return h('div', { class: 'row', role: 'link', tabindex: '0', onclick: go, onkeydown: (e) => { if (e.key === 'Enter') go(); } },
    avatar(r.symbol, r.artwork),
    h('div', { class: 'nm' }, h('b', null, r.symbol || '?'), h('span', null, (r.name || '') + (r.quoteSymbol ? ' · ' + r.quoteSymbol : ''))),
    right || earnedPill(r));
}

/* ---------- line chart (Robinhood style: no axes, a dot at the end) ---------- */
function spark(svg, vals, color) {
  svg.replaceChildren();
  vals = vals.filter((v) => isFinite(v));
  if (vals.length < 3) return;
  const W = Number(svg.getAttribute('width')), H = Number(svg.getAttribute('height'));
  const mn = Math.min(...vals), mx = Math.max(...vals);
  const x = (i) => 8 + (i / (vals.length - 1)) * (W - 22);
  const y = (v) => H - 8 - ((v - mn) / (mx - mn || 1)) * (H - 18);
  const pts = vals.map((v, i) => x(i).toFixed(1) + ',' + y(v).toFixed(1)).join(' ');
  const lx = x(vals.length - 1), ly = y(vals[vals.length - 1]);
  svg.append(
    s('polyline', { points: pts, fill: 'none', stroke: color, 'stroke-width': '2', 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }),
    s('circle', { cx: lx, cy: ly, r: '9', fill: color, opacity: '.18' }),
    s('circle', { cx: lx, cy: ly, r: '4', fill: color }));
}

/* ---------- top earners (shared) ---------- */
let lbPromise = null;
const leaderboard = () => (lbPromise = lbPromise || api({ r: 'leaderboard', n: 6 }));

function fillTop(boxId, from, count) {
  const box = $(boxId);
  leaderboard().then((d) => {
    box.replaceChildren(...d.rows.slice(from, from + count).map((r) => tokenRow(r)));
  }).catch(() => box.replaceChildren(h('div', { class: 'hint' }, "Couldn't load top earners.")));
}

/* ---------- home ---------- */
async function loadHome() {
  fillTop('top5', 0, 5);
  try {
    const d = await api({ r: 'analytics' });
    const total = (d.earnings && d.earnings.creatorUsd) || 0;
    $('total').textContent = usdExact(total);
    // la curva: lo pagado a creadores, acumulado día a día (igual que la web)
    const fees = (d.series || []).map((x) => Number(x.fees) || 0);
    const sum = fees.reduce((a, b) => a + b, 0) || 1;
    const share = total / sum;
    let acc = 0;
    spark($('spark'), fees.map((f) => (acc += f * share)), '#c8f542');
    const today = (d.today && Number(d.today.feesUsd)) || 0;
    $('today').replaceChildren(
      today > 0 ? h('span', { class: 'up' }, '+' + usdExact(today * share)) : '',
      today > 0 ? ' today so far (UTC)' : 'All time');
  } catch (_) {
    $('total').textContent = '—';
    $('today').textContent = "Couldn't load right now.";
  }
}

/* ---------- token in the current tab ---------- */
async function currentToken() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const m = tab && tab.url && tab.url.match(PAGE);
    return m ? m[1] : null;
  } catch (_) {
    return null;
  }
}

async function loadToken(address) {
  $('home').hidden = true;
  $('token').hidden = false;
  fillTop('top2', 0, 2);
  try {
    const d = await api({ r: 'token', a: address });
    const t = d.token;
    const known = t.earningsKnown !== false;
    const holders = t.feeRecipient === 'holders';
    const v1 = t.protocol === 'v1';

    $('tok-head').replaceChildren(
      h('div', { class: 'tk' }, avatar(t.symbol, t.artwork),
        h('div', null, h('b', null, t.symbol || '?'), h('span', null, (t.name || '') + ' · ' + (t.quoteSymbol || '')))),
      h('div', { class: 'label' }, holders ? 'Paid to holders' : 'The creator made'),
      h('div', { class: 'big' + (known ? '' : ' nodata') }, known ? usdExact(t.earnedUsd) : 'No data'),
      h('div', { class: 'sub' }, !known ? 'Pons has no creator earnings for this token yet.'
        : t.volumeKnown === false ? (t.payouts ? num(t.payouts) + ' payouts · ' : '') + num(t.trades) + ' trades'
        : 'from ' + usd(t.volumeUsd) + ' of trading · ' + num(t.trades) + ' trades'));

    const pts = ((d.peak && d.peak.points) || []).map((p) => p.c).filter((v) => v > 0).slice(-300);
    spark($('tok-spark'), pts, pts.length && pts[pts.length - 1] < pts[0] ? '#ff6b5a' : '#c8f542');

    const kv = (k, v) => h('div', { class: 'kv' }, h('span', null, k), h('b', null, v));
    const hist = d.creatorHistory;
    $('tok-kv').replaceChildren(
      v1 ? kv('Creator tax', 'None (v1)')
         : kv(holders ? 'Fees to holders' : 'Creator cut', t.taxPct ? '0.70% + ' + pct(t.taxPct) + ' tax' : '0.70% · no tax'),
      kv('Launched by', short(t.creator)),
      kv('Their launches', hist && hist.launches
        ? hist.launches + (hist.launches === 1 ? ' token' : ' tokens') + (hist.graduated ? ', ' + hist.graduated + ' graduated' : '')
        : '—'));

    // ya estás en Pons: el segundo botón lleva a los tokens del creador
    $('tok-btns').replaceChildren(
      h('a', { class: 'cta', href: SITE + '/t/' + t.address, target: '_blank' }, 'Full breakdown'),
      h('a', { class: 'cta dark', href: SITE + '/c/' + (t.feeWallet || t.creator), target: '_blank' }, 'Their tokens ↗'));
  } catch (_) {
    $('tok-head').replaceChildren(h('div', { class: 'hint', style: 'padding:8px 0' }, "Couldn't load this token."));
  }
}

/* ---------- search ---------- */
let lastView = 'home';
let timer = null;
let seq = 0;

function openSearch() {
  lastView = $('token').hidden ? 'home' : 'token';
  $('home').hidden = true;
  $('token').hidden = true;
  $('find').hidden = false;
  $('q').focus();
}
function closeSearch() {
  seq++;
  clearTimeout(timer);
  $('q').value = '';
  $('results').replaceChildren(h('div', { class: 'hint' }, 'Type a name or ticker, or paste a contract address.'));
  $('find').hidden = true;
  $(lastView).hidden = false;
}

async function search(term) {
  const my = ++seq;
  const box = $('results');
  box.replaceChildren(h('div', { class: 'skel' }), h('div', { class: 'skel' }), h('div', { class: 'skel' }));
  try {
    if (ADDR.test(term)) {
      const t = (await api({ r: 'token', a: term })).token;
      if (my !== seq) return;
      return box.replaceChildren(tokenRow(t));
    }
    const rows = (await api({ r: 'search', q: term })).rows.slice(0, MAX_RESULTS);
    if (my !== seq) return;
    if (!rows.length) return box.replaceChildren(h('div', { class: 'hint' }, 'No tokens found.'));
    box.replaceChildren(...rows.map((r) => tokenRow(r, h('span', { class: 'pill mc', title: 'Market cap' }, usd(r.marketCapUsd) + ' mcap'))));
  } catch (_) {
    if (my === seq) box.replaceChildren(h('div', { class: 'hint' }, ADDR.test(term) ? 'No Pons token at that address.' : 'Search failed. Try again.'));
  }
}

$('search-btn').addEventListener('click', () => ($('find').hidden ? openSearch() : closeSearch()));
$('close-search').addEventListener('click', closeSearch);
$('q').addEventListener('input', (e) => {
  const term = e.target.value.trim();
  clearTimeout(timer);
  if (!term) { seq++; return $('results').replaceChildren(h('div', { class: 'hint' }, 'Type a name or ticker, or paste a contract address.')); }
  timer = setTimeout(() => search(term), ADDR.test(term) ? 0 : 250);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('find').hidden) { e.preventDefault(); closeSearch(); }
  if (e.key === '/' && $('find').hidden) { e.preventDefault(); openSearch(); }
});

/* ---------- start ---------- */
currentToken().then((a) => (a ? loadToken(a) : loadHome()));
