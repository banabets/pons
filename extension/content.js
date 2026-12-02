'use strict';

// Pons Pays extension: card on ponsfamily.com token pages (/launchpad/0x…).
// Shows what the creator made, who launched it, and links to the full page.

(() => {
  const SITE = 'https://www.ponspays.xyz';
  const PAGE = /^\/launchpad\/(0x[0-9a-fA-F]{40})(?:[/?#]|$)/;

  /* ---------- formatting (same rules as the site) ---------- */
  const nfInt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const nf2 = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const usd = (n) => {
    if (!isFinite(n)) return '—';
    if (n === 0) return '$0';
    if (n < 0.01) return '<$0.01';
    if (n >= 1e9) return '$' + nf2.format(n / 1e9) + 'B';
    if (n >= 1e6) return '$' + nf2.format(n / 1e6) + 'M';
    return '$' + nfInt.format(n);
  };
  // menos de $100 con centavos: unos centavos no deben leerse como "$0"
const usdExact = (n) => { n = n || 0; return n > 0 && n < 100 ? '$' + nf2.format(n) : '$' + nfInt.format(Math.round(n)); };
  const amt = (n) =>
    isFinite(n) ? new Intl.NumberFormat('en-US', { maximumFractionDigits: n < 1 ? 6 : 4 }).format(n) : '—';
  const num = (n) => (isFinite(n) ? nfInt.format(Math.round(n)) : '—');
  const pct = (n) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n || 0) + '%';
  const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '—');

  /* ---------- tiny DOM helper (textContent only, no innerHTML with API data) ---------- */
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

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .wrap {
      --bg:#0a0b08; --panel:#11130d; --line:#1c2016; --line2:#2c3222;
      --ink:#e9ecdf; --muted:#8e9583; --dim:#5d6455; --accent:#c8f542; --red:#ff6b5a;
      position: fixed; left: 76px; bottom: 20px; /* left side: keeps Pons's Buy/Sell panel clear */ z-index: 2147483646;
      font: 14px/1.4 -apple-system,BlinkMacSystemFont,"SF Pro Display","Segoe UI",Inter,Roboto,sans-serif;
      color: var(--ink); -webkit-font-smoothing: antialiased;
    }
    @media (max-width: 760px) { .wrap { left: 12px; bottom: 12px; } }
    .card {
      width: 300px; background: var(--bg); border: 1px solid var(--line2); border-radius: 18px;
      padding: 16px 18px 18px; box-shadow: 0 18px 50px rgba(0,0,0,.45);
      animation: in .22s ease-out;
    }
    @keyframes in { from { opacity: 0; transform: translateY(8px); } }
    .top { display: flex; align-items: center; gap: 8px; margin-bottom: 14px; }
    .mark { width: 20px; height: 20px; flex: none; }
    .brand { font-weight: 600; font-size: 13px; letter-spacing: -.01em; }
    .sym { color: var(--muted); font-size: 13px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .x {
      margin-left: auto; background: none; border: 0; color: var(--dim); cursor: pointer;
      font: 600 18px/1 inherit; padding: 2px 4px; border-radius: 6px;
    }
    .x:hover { color: var(--ink); background: var(--line); }
    .label { color: var(--muted); font-size: 13px; }
    .big { font-size: 34px; font-weight: 700; letter-spacing: -.03em; line-height: 1.1; margin: 2px 0 4px; }
    .big.nodata { color: var(--dim); font-size: 26px; }
    .sub { color: var(--muted); font-size: 12.5px; }
    .rows { margin: 14px 0 16px; border-top: 1px solid var(--line); }
    .row { display: flex; justify-content: space-between; gap: 12px; padding: 9px 0; border-bottom: 1px solid var(--line); font-size: 13px; }
    .row span { color: var(--muted); }
    .row b { font-weight: 600; text-align: right; }
    .row a { color: var(--ink); text-decoration: none; }
    .row a:hover { color: var(--accent); }
    .pill { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 12px; font-weight: 600; }
    .pill.up { background: rgba(200,245,66,.14); color: var(--accent); }
    .note { color: var(--dim); font-weight: 500; font-size: 11.5px; }
    .cta {
      display: block; text-align: center; background: var(--accent); color: var(--bg); text-decoration: none;
      font-weight: 650; font-size: 14px; padding: 11px 14px; border-radius: 999px;
    }
    .cta:hover { filter: brightness(1.06); }
    .muted { color: var(--muted); font-size: 13px; padding: 6px 0 2px; }
    .retry { background: none; border: 1px solid var(--line2); color: var(--ink); border-radius: 999px; padding: 6px 12px; cursor: pointer; font: inherit; font-size: 13px; margin-top: 10px; }
    .skel { height: 38px; width: 70%; border-radius: 8px; background: linear-gradient(90deg,var(--line),var(--line2),var(--line)); background-size: 200% 100%; animation: sh 1.2s infinite linear; margin: 6px 0 8px; }
    @keyframes sh { to { background-position: -200% 0; } }
    .mini {
      display: flex; align-items: center; gap: 8px; cursor: pointer; border: 0;
      background: var(--bg); color: var(--ink); border-radius: 999px; padding: 8px 14px 8px 8px;
      box-shadow: 0 10px 30px rgba(0,0,0,.35); font: 600 14px/1 inherit; border: 1px solid var(--line2);
    }
    .mini b { color: var(--accent); }
  `;

  const MARK =
    '<svg class="mark" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="15" fill="#c8f542"/>' +
    '<path d="M12 45c11 0 15-1 20-9s9-17 19-18" fill="none" stroke="#0a0b08" stroke-width="6" stroke-linecap="round"/><circle cx="51" cy="18" r="6" fill="#0a0b08"/></svg>';
  const mark = () => {
    const t = document.createElement('template');
    t.innerHTML = MARK; // static, ours
    return t.content.firstChild;
  };

  /* ---------- state ---------- */
  let host = null;
  let root = null;
  let current = null; // address on screen
  let data = null;
  let collapsed = false;
  let seq = 0;

  chrome.storage.local.get('collapsed', (v) => {
    collapsed = !!(v && v.collapsed);
    check();
  });

  function mount() {
    if (host && document.documentElement.contains(host)) return;
    host = document.createElement('pons-pays-card');
    root = host.attachShadow({ mode: 'closed' });
    root.append(h('style', null, CSS), h('div', { class: 'wrap' }));
    document.documentElement.append(host);
  }

  function unmount() {
    if (host) host.remove();
    host = root = null;
    current = data = null;
  }

  function setCollapsed(v) {
    collapsed = v;
    try { chrome.storage.local.set({ collapsed: v }); } catch (_) {}
    render();
  }

  function render(state) {
    if (!root) return;
    const wrap = root.querySelector('.wrap');
    wrap.replaceChildren();
    const t = data && data.token;

    if (collapsed) {
      const val = !t ? '…' : t.earningsKnown === false ? 'No data' : usd(t.earnedUsd);
      wrap.append(
        h('button', { class: 'mini', title: 'Show what the creator made', onclick: () => setCollapsed(false) },
          mark(), 'Creator made ', h('b', null, val))
      );
      return;
    }

    const top = h('div', { class: 'top' },
      mark(),
      h('span', { class: 'brand' }, 'Pons Pays'),
      t ? h('span', { class: 'sym' }, '· $' + (t.symbol || '?')) : null,
      h('button', { class: 'x', title: 'Minimize', 'aria-label': 'Minimize', onclick: () => setCollapsed(true) }, '–')
    );
    const card = h('div', { class: 'card' }, top);

    if (state === 'loading' || (!t && state !== 'error')) {
      card.append(h('div', { class: 'label' }, 'The creator made'), h('div', { class: 'skel' }), h('div', { class: 'muted' }, 'Loading…'));
    } else if (state === 'error' || !t) {
      card.append(
        h('div', { class: 'muted' }, "Couldn't load this token right now."),
        h('button', { class: 'retry', onclick: () => load(current, true) }, 'Try again')
      );
    } else {
      card.append(...body(data));
    }
    wrap.append(card);
  }

  function body(d) {
    const t = d.token;
    const holders = t.feeRecipient === 'holders'; // fees van a los holders, no al creador
    const out = [h('div', { class: 'label' }, holders ? 'Paid to holders' : 'The creator made')];

    if (t.earningsKnown === false) {
      out.push(
        h('div', { class: 'big nodata' }, 'No data'),
        h('div', { class: 'sub' }, 'Pons has no creator earnings for this token yet.')
      );
    } else {
      out.push(
        h('div', { class: 'big' }, usdExact(t.earnedUsd)),
        !(t.earnedUsd > 0) ? h('div', { class: 'sub' }, t.trades ? "Nothing yet: its trades haven't paid fees to the creator." : 'Nothing yet: nobody has traded it.') : null,
        h('div', { class: 'sub' },
          amt(t.earned) + ' ' + t.quoteSymbol + (t.protocol === 'v1' && t.payouts
            ? ' · ' + num(t.payouts) + ' payouts'
            : ' · from ' + usd(t.volumeUsd) + ' of trading'))
      );
    }

    const rows = h('div', { class: 'rows' });
    const row = (k, v) => rows.append(h('div', { class: 'row' }, h('span', null, k), h('b', null, v)));

    // v1 no tiene creator tax: Pons manda 0 porque el campo no existe ahí.
    // "Creator cut" deja claro que con 0% de tax igual cobra el 0.70% de cada trade
    if (t.protocol === 'v1') row('Creator tax', 'None (v1)');
    else row(holders ? 'Fees to holders' : 'Creator cut', t.taxPct ? '0.70% + ' + pct(t.taxPct) + ' tax' : '0.70% · no tax');
    if (t.protocol === 'v1') row('Paid from', 'Pool fees');
    row('Trades', num(t.trades));
    // Same rule as the site: only show a real run-up, and flag it when the
    // hourly candles don't reach back to launch.
    if (d.peak && d.peak.multiple > 1.02) {
      row('Peak', h('span', null,
        h('span', { class: 'pill up' }, '×' + nf2.format(d.peak.multiple)),
        d.peak.coversLaunch ? null : h('small', { class: 'note' }, ' partial')));
    }
    row('Launched by', h('a', { href: SITE + '/c/' + t.creator, target: '_blank', rel: 'noopener' }, short(t.creator)));
    const hist = d.creatorHistory;
    if (hist && hist.launches) {
      row('Their launches', hist.launches + (hist.launches === 1 ? ' token' : ' tokens') +
        (hist.graduated ? ', ' + hist.graduated + ' graduated' : ''));
    }
    out.push(rows);
    out.push(h('a', { class: 'cta', href: SITE + '/t/' + t.address, target: '_blank', rel: 'noopener' }, 'Full breakdown on Pons Pays →'));
    return out.filter(Boolean);
  }

  function load(address, force) {
    const my = ++seq;
    current = address;
    if (force || !data || data.token.address.toLowerCase() !== address.toLowerCase()) data = null;
    render('loading');
    chrome.runtime.sendMessage({ type: 'token', address }, (res) => {
      if (my !== seq) return; // user already moved to another token
      if (chrome.runtime.lastError || !res || !res.ok) return render('error');
      data = res.data;
      render();
    });
  }

  function check() {
    const m = location.pathname.match(PAGE);
    if (!m) { if (host) unmount(); return; }
    mount();
    if (!current || current.toLowerCase() !== m[1].toLowerCase()) load(m[1]);
  }

  // ponsfamily.com is a single-page app: watch for URL changes.
  let last = location.href;
  setInterval(() => {
    if (location.href !== last) { last = location.href; check(); }
    else if (current && host && !document.documentElement.contains(host)) { host = null; mount(); render(); }
  }, 600);
  window.addEventListener('popstate', check);
})();
