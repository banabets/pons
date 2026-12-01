'use strict';

/**
 * Meta tags dinámicos por token (/t/0x…) y por creador (/c/0x…).
 *
 * El sitio es una SPA, así que un link compartido mostraba siempre la misma
 * tarjeta. Esta función sirve el mismo index.html pero con el <title> y las
 * etiquetas og:/twitter: reescritas con los números reales de ese token o
 * de ese creador. Los crawlers ven la ficha; el navegador ve la app.
 */

const BASE = 'https://ponsfamily.com';
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const UA = 'Mozilla/5.0 (compatible; PonsPays/1.0; +https://ponsfamily.com)';

async function up(path) {
  const res = await fetch(BASE + path, {
    headers: { 'user-agent': UA, accept: 'application/json' },
  });
  if (!res.ok) throw new Error('upstream ' + res.status);
  return res.json();
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function money(n) {
  if (!isFinite(n) || n <= 0) return '$0';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return '$' + Math.round(n).toLocaleString('en-US');
  return '$' + n.toFixed(2);
}

function nf(n) {
  return Math.round(Number(n) || 0).toLocaleString('en-US');
}

/** Ganancias del creador en la moneda del par. v1 no tiene creator-earnings: sumamos ?view=payouts (como Pons). */
async function earnedQuote(t) {
  if (t.protocol === 'v1') {
    const p = await up('/api/launches/' + t.address + '?view=payouts');
    return Array.isArray(p) ? p.reduce((s, x) => s + (Number(x.quoteAmount) || 0), 0) : 0;
  }
  const e = await up('/api/launches/' + t.address + '?view=creator-earnings');
  return Number(e && e.quote) || 0;
}

async function tokenMeta(address) {
  const t = await up('/api/launches/' + address);
  const earned = await earnedQuote(t).catch(() => 0);
  const quoteUsd = t.quoteUsd || 1;
  const tax = (Number(t.creatorTaxBps) || 0) / 100;
  // la fórmula 0.70% + tax es de v2; en v1 usamos el volumen de Pons
  const v1 = t.protocol === 'v1';
  const volumeQuote = v1 ? 0 : earned / (0.007 + tax / 100);
  const symbol = t.symbol || 'Token';

  return {
    title: symbol + (((t.fees && t.fees.recipient) === 'holders') ? ': holders got ' : ': the creator made ') + money(earned * quoteUsd),
    desc:
      (v1 ? 'v1 launch · ' : money(volumeQuote * quoteUsd) + ' of real volume · ') + nf(t.tradeCount) +
      ' trades · ' + (v1 ? 'no creator tax' : tax + '% creator tax') + ' · earned ' +
      (earned < 1 ? earned.toFixed(4) : earned.toFixed(3)) + ' ' +
      ((t.quote && t.quote.symbol) || ''),
  };
}

async function creatorMeta(wallet) {
  const p = await up('/api/profile/' + wallet);
  const rows = (p.launches || []).slice(0, 4);
  const earnings = await Promise.all(
    rows.map(async (t) => {
      try {
        if (t.fees && t.fees.recipient === 'holders') return 0; // esos fees no son del creador
        return (await earnedQuote(t)) * (t.quoteUsd || 1);
      } catch (_) {
        return 0;
      }
    })
  );
  const total = earnings.reduce((a, b) => a + b, 0);
  const st = p.stats || {};
  const name = (p.identity && p.identity.username) ? '@' + p.identity.username : 'This creator';

  return {
    title: name + ' has earned ' + money(total) + ' on Pons',
    desc:
      (st.launched || rows.length) + ' launched · ' + (st.graduated || 0) +
      ' graduated · ' + money(total) + ' in creator fees',
  };
}

module.exports = async function handler(req, res) {
  const q = req.query || {};
  const t = String(q.t || '');
  const c = String(q.c || '');
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  let proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (!proto) {
    // local: no hay cabecera de proxy
    proto = /^(localhost|127\.|\[::1\]|0\.0\.0\.0)/.test(host.replace(/:\d+$/, '')) ? 'http' : 'https';
  }

  let title = 'Pons Pays — what the creator actually made';
  let desc =
    'Pons exposes creator earnings in its API and never shows them on the token page. ' +
    'This is that number, for any token.';

  try {
    if (ADDR.test(t)) {
      const m = await tokenMeta(t);
      title = m.title;
      desc = m.desc;
    } else if (ADDR.test(c)) {
      const m = await creatorMeta(c);
      title = m.title;
      desc = m.desc;
    }
  } catch (_) {
    /* si falla, se sirven las etiquetas por defecto */
  }

  let html = '';
  try {
    const r = await fetch(proto + '://' + host + '/index.html', {
      headers: { 'user-agent': UA },
    });
    if (r.ok) html = await r.text();
  } catch (_) {
    /* sin shell */
  }

  if (!html) {
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    return res.status(502).send('could not load the app shell');
  }

  // Todos los patrones tienen exactamente dos grupos (prefijo, sufijo). El valor
  // se escapa antes de entrar en el replacement: los importes llevan "$" y
  // "$1" se interpretaría como grupo de captura.
  const rep = (v) => String(v).replace(/\$/g, '$$$$');
  const set = (re, value) => {
    html = html.replace(re, '$1' + rep(value) + '$2');
  };
  const T = esc(title);
  const D = esc(desc);

  set(/(<title>)[\s\S]*?(<\/title>)/, T);
  set(/(<meta name="description" content=")[^"]*(")/, D);
  set(/(<meta property="og:title" content=")[^"]*(")/, T);
  set(/(<meta property="og:description" content=")[^"]*(")/, D);
  set(/(<meta name="twitter:title" content=")[^"]*(")/, T);
  set(/(<meta name="twitter:description" content=")[^"]*(")/, D);

  // og:image absoluta: los crawlers no resuelven rutas relativas
  if (host) {
    // imagen propia del token o creador (api/og.js); la genérica si no hay ninguno
    const abs = proto + '://' + host + (ADDR.test(t) ? '/api/og?t=' + t : ADDR.test(c) ? '/api/og?c=' + c : '/og.png');
    set(/(<meta property="og:image" content=")[^"]*(")/, abs);
    set(/(<meta name="twitter:image" content=")[^"]*(")/, abs);
  }

  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'public, s-maxage=120, stale-while-revalidate=600');
  return res.status(200).send(html);
};
