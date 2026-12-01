'use strict';

// Pons Pays extension: toolbar popup.
// Total paid to creators, top earners, search, and the token in the current tab.

const SITE = 'https://www.ponspays.xyz';
const API = SITE + '/api/pons';
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const PAGE = /^https:\/\/(?:[a-z0-9-]+\.)?ponsfamily\.com\/launchpad\/(0x[0-9a-fA-F]{40})/i;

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
  if (n >= 1e6) return '$' + nf2.format(n / 1e6) + 'M';
  if (n >= 1e4) return '$' + nf1.format(n / 1e3) + 'K';
  return '$' + nfInt.format(n);
};
const usdExact = (n) => '$' + nfInt.format(Math.round(n || 0));
const num = (n) => (isFinite(n) ? nfInt.format(Math.round(n)) : '—');

const $ = (id) => document.getElementById(id);

/* ---------- tiny DOM helper (textContent only) ---------- */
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
  const img = h('img', { class: 'av', src: url, alt: '', loading: 'lazy' });
  img.addEventListener('error', () => img.replaceWith(fallback()));
  return img;
}

const open = (path) => chrome.tabs.create({ url: SITE + path });

function tokenRow(r, right) {
  return h('div', { class: 'row', role: 'link', tabindex: '0', onclick: () => open('/t/' + r.address),
    onkeydown: (e) => { if (e.key === 'Enter') open('/t/' + r.address); } },
    avatar(r.symbol, r.artwork),
    h('div', { class: 'nm' }, h('b', null, r.symbol || '?'), h('span', null, (r.name || '') + (r.quoteSymbol ? ' · ' + r.quoteSymbol : ''))),
    right);
}

/* ---------- home: total + top earners ---------- */
async function loadTotal() {
  try {
    const d = await api({ r: 'analytics' });
    const total = d.earnings && d.earnings.creatorUsd;
    $('total').textContent = usd(total);
    const launched = d.indexer && d.indexer.launchedTokens;
    $('total-sub').textContent = 'All time' + (launched ? ' · ' + num(launched) + ' tokens launched' : '');
  } catch (_) {
    $('total').textContent = '—';
    $('total-sub').textContent = "Couldn't load right now.";
  }
}

async function loadTop() {
  const box = $('top');
  try {
    const d = await api({ r: 'leaderboard', n: 10 });
    box.replaceChildren(...d.rows.map((r) =>
      tokenRow(r, r.earningsKnown === false
        ? h('span', { class: 'pill n' }, 'No data')
        : h('span', { class: 'pill' }, usdK(r.earnedUsd)))));
  } catch (_) {
    box.replaceChildren(h('div', { class: 'muted' }, "Couldn't load top earners."));
  }
}

/* ---------- token in the current tab ---------- */
async function loadHere() {
  let tab;
  try { [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); } catch (_) { return; }
  const m = tab && tab.url && tab.url.match(PAGE);
  if (!m) return;
  const box = $('here');
  box.hidden = false;
  box.replaceChildren(h('div', { class: 'label' }, 'This token'), h('div', { class: 'skel big' }));
  try {
    const d = await api({ r: 'token', a: m[1] });
    const t = d.token;
    const known = t.earningsKnown !== false;
    box.replaceChildren(
      h('div', { class: 'top' }, avatar(t.symbol, t.artwork),
        h('div', { class: 'nm' }, h('b', null, t.symbol || '?'), h('span', null, t.name || ''))),
      h('div', { class: 'label' }, t.feeRecipient === 'holders' ? 'Paid to holders' : 'The creator made'),
      h('div', { class: 'big' + (known ? '' : ' nodata') }, known ? usdExact(t.earnedUsd) : 'No data'),
      h('div', { class: 'sub' }, known
        ? (t.volumeKnown === false
            ? 'v1 · no creator tax · ' + (t.payouts ? num(t.payouts) + ' payouts' : num(t.trades) + ' trades')
            : 'From ' + usd(t.volumeUsd) + ' of trading · ' + num(t.trades) + ' trades')
        : 'Pons has no creator earnings for this token yet.'),
      h('a', { class: 'cta', href: SITE + '/t/' + t.address, target: '_blank' }, 'Full breakdown →'));
  } catch (_) {
    box.replaceChildren(h('div', { class: 'muted', style: 'padding:0' }, "Couldn't load this token."));
  }
}

/* ---------- search ---------- */
let timer = null;
let searchSeq = 0;

function showResults(on) {
  $('results').hidden = !on;
  $('home').hidden = on;
}

async function search(term) {
  const my = ++searchSeq;
  const list = $('results-list');
  showResults(true);
  list.replaceChildren(h('div', { class: 'skel' }), h('div', { class: 'skel' }));

  try {
    let rows;
    if (ADDR.test(term)) {
      const d = await api({ r: 'token', a: term });
      rows = [Object.assign({}, d.token, { _earn: true })];
    } else {
      rows = (await api({ r: 'search', q: term })).rows;
    }
    if (my !== searchSeq) return;
    if (!rows.length) return list.replaceChildren(h('div', { class: 'muted' }, 'No tokens found.'));
    list.replaceChildren(...rows.map((r) =>
      tokenRow(r, r._earn
        ? h('span', { class: 'pill' + (r.earningsKnown === false ? ' n' : '') }, r.earningsKnown === false ? 'No data' : usdK(r.earnedUsd))
        : h('span', { class: 'pill mc', title: 'Market cap' }, usd(r.marketCapUsd) + ' mcap'))));
  } catch (_) {
    if (my === searchSeq) list.replaceChildren(h('div', { class: 'muted' }, 'Search failed. Try again.'));
  }
}

$('q').addEventListener('input', (e) => {
  const term = e.target.value.trim();
  clearTimeout(timer);
  if (!term) { searchSeq++; return showResults(false); }
  timer = setTimeout(() => search(term), ADDR.test(term) ? 0 : 250);
});
$('q').addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && e.target.value) { e.preventDefault(); e.target.value = ''; searchSeq++; showResults(false); }
});

loadHere();
loadTotal();
loadTop();
