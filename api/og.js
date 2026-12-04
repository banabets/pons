'use strict';

/**
 * PONS PAYS — imagen para compartir (og:image), una por token o creador.
 *
 *   /api/og?t=0x…   -> tarjeta del token (logo, lo que ganó el creador, volumen, gráfico)
 *   /api/og?c=0x…   -> tarjeta del creador
 *
 * satori convierte el diseño a SVG (texto como trazos) y resvg lo pasa a PNG.
 * Si algo falla, devolvemos og.png, la imagen genérica.
 */

const fs = require('fs');
const path = require('path');
const pons = require('./pons.js');

const W = 1200, H = 630;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const C = { bg: '#0a0b08', panel: '#11130d', line: '#262b1d', ink: '#e9ecdf', muted: '#8e9583', dim: '#5d6455', accent: '#c8f542', red: '#ff6b5a' };

const FONT_DIR = path.join(path.dirname(require.resolve('@fontsource/inter/package.json')), 'files');
const font = (w) => fs.readFileSync(path.join(FONT_DIR, 'inter-latin-' + w + '-normal.woff'));
let FONTS = null;
function fonts() {
  if (!FONTS) {
    FONTS = [
      { name: 'Inter', data: font(500), weight: 500, style: 'normal' },
      { name: 'Inter', data: font(600), weight: 600, style: 'normal' },
      { name: 'Inter', data: font(700), weight: 700, style: 'normal' },
    ];
  }
  return FONTS;
}

let libs = null;
async function getLibs() {
  if (!libs) {
    const satori = (await import('satori')).default;
    const { Resvg } = require('@resvg/resvg-js');
    libs = { satori, Resvg };
  }
  return libs;
}

/** Llama al proxy en proceso. */
function callPons(query) {
  return new Promise((resolve, reject) => {
    let status = 200;
    const res = {
      status(c) { status = c; return res; },
      setHeader() {},
      json(obj) { status >= 400 ? reject(new Error((obj && obj.error) || 'error ' + status)) : resolve(obj); },
      send() { resolve(null); },
    };
    Promise.resolve(pons({ query, headers: {} }, res)).catch(reject);
  });
}

/** Logo del token como data URL (PNG/JPEG). Si no se puede, null. */
async function artData(artwork) {
  if (!artwork) return null;
  let url = null;
  if (/^https:\/\//i.test(artwork)) url = artwork;
  else {
    const m = String(artwork).match(/(baf[a-z0-9]{20,})/i) || String(artwork).match(/(Qm[1-9A-HJ-NP-Za-km-z]{40,})/);
    if (m) url = 'https://dbk-vercel.vercel.app/api/ipfs/content/' + m[1] + '?variant=compact';
  }
  if (!url) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(6000) });
    if (!r.ok) return null;
    const type = (r.headers.get('content-type') || '').split(';')[0];
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 3e6) return null;
    // resvg no lee WebP: lo pasamos a PNG con el propio resvg dentro de un SVG no sirve,
    // así que solo aceptamos PNG/JPEG/GIF y, si no, mostramos la inicial.
    if (!/^image\/(png|jpe?g|gif)$/.test(type)) {
      if (/variant=compact/.test(url)) return artData(url.replace(/\?variant=compact$/, ''));
      return null;
    }
    return 'data:' + type + ';base64,' + buf.toString('base64');
  } catch (_) {
    return null;
  }
}

const usdExact = (n) => { n = n || 0; return n > 0 && n < 100 ? '$' + n.toFixed(2) : '$' + Math.round(n).toLocaleString('en-US'); };
function usd(n) {
  if (!isFinite(n) || n <= 0) return '$0';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + Math.round(n);
}
const num = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');

// mini-JSX: h('div', {style}, ...hijos)
function h(type, props, ...children) {
  const kids = children.flat().filter((c) => c !== null && c !== undefined && c !== false);
  return { type, props: Object.assign({}, props, kids.length ? { children: kids.length === 1 ? kids[0] : kids } : {}) };
}

function logoMark(size) {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="' + size + '" height="' + size + '"><rect width="64" height="64" rx="15" fill="#c8f542"/><path d="M12 45c11 0 15-1 20-9s9-17 19-18" fill="none" stroke="#0a0b08" stroke-width="6" stroke-linecap="round"/><circle cx="51" cy="18" r="6" fill="#0a0b08"/></svg>';
  return h('img', { src: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'), width: size, height: size });
}

function avatar(symbol, data, size) {
  const base = { width: size, height: size, borderRadius: size, display: 'flex', alignItems: 'center', justifyContent: 'center' };
  if (data) return h('img', { src: data, width: size, height: size, style: { ...base, objectFit: 'cover' } });
  return h('div', { style: { ...base, background: C.accent, color: C.bg, fontSize: size * 0.42, fontWeight: 700 } }, (symbol || '?').slice(0, 1).toUpperCase());
}

function priceChart(points, w, hgt) {
  const vals = (points || []).map((p) => p.c).filter((v) => v > 0);
  if (vals.length < 3) return null;
  const step = Math.max(1, Math.floor(vals.length / 160));
  const v = vals.filter((_, i) => i % step === 0);
  const mn = Math.min(...v), mx = Math.max(...v) || 1;
  const pts = v.map((x, i) => ((i / (v.length - 1)) * w).toFixed(1) + ',' + (hgt - 6 - ((x - mn) / (mx - mn || 1)) * (hgt - 12)).toFixed(1)).join(' ');
  const color = v[v.length - 1] < v[0] ? C.red : C.accent;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + w + ' ' + hgt + '" width="' + w + '" height="' + hgt + '"><polyline fill="none" stroke="' + color + '" stroke-width="4" stroke-linejoin="round" points="' + pts + '"/></svg>';
  return h('img', { src: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64'), width: w, height: hgt });
}

function frame(...body) {
  return h('div', {
    style: { width: W - 128, height: H - 104, display: 'flex', flexDirection: 'column', background: C.bg, color: C.ink, fontFamily: 'Inter', padding: '52px 64px', justifyContent: 'space-between' },
  },
    h('div', { style: { display: 'flex', alignItems: 'center', gap: 14 } }, logoMark(40), h('div', { style: { fontSize: 28, fontWeight: 600 } }, 'Pons Pays')),
    ...body,
    h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 22, color: C.dim, borderTop: '2px solid ' + C.line, paddingTop: 20 } },
      h('div', {}, 'What did the creator make?'),
      h('div', { style: { color: C.accent } }, 'Volume pays, not price')));
}

function stat(k, v, color) {
  return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 6 } },
    h('div', { style: { fontSize: 20, color: C.muted } }, k),
    h('div', { style: { fontSize: 32, fontWeight: 600, color: color || C.ink } }, v));
}

async function tokenCard(a) {
  const d = await callPons({ r: 'token', a });
  const t = d.token || {};
  const art = await artData(t.artwork);
  const chart = priceChart(d.peak && d.peak.points, 340, 180);
  const known = t.earningsKnown !== false;
  return frame(
    h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center' } },
      h('div', { style: { display: 'flex', flexDirection: 'column', gap: 18 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 18 } },
          avatar(t.symbol, art, 84),
          h('div', { style: { display: 'flex', flexDirection: 'column' } },
            h('div', { style: { fontSize: 44, fontWeight: 700 } }, String(t.symbol || 'Token').slice(0, 14)),
            h('div', { style: { fontSize: 22, color: C.muted } }, String(t.name || '').slice(0, 28) + ' · ' + (t.quoteSymbol || '')))),
        h('div', { style: { fontSize: 28, color: C.muted, marginTop: 10 } }, t.feeRecipient === 'holders' ? 'Paid to holders' : 'The creator made'),
        h('div', { style: { fontSize: 104, fontWeight: 600, letterSpacing: -3, lineHeight: 1, color: known ? C.ink : C.muted } }, known ? usdExact(t.earnedUsd) : 'No data')),
      chart),
    h('div', { style: { display: 'flex', gap: 64 } },
      t.protocol === 'v1' ? stat('Payouts', t.payouts ? num(t.payouts) : '—') : stat('Real volume', usd(t.volumeUsd)),
      stat('Trades', num(t.trades)),
      t.protocol === 'v1' ? stat('Creator tax', 'None (v1)') : stat('Creator cut', t.taxPct ? '0.70% + ' + t.taxPct + '%' : '0.70%'),
      stat('Status', t.stage === 'graduated' ? 'Graduated' : 'On curve', t.stage === 'graduated' ? C.accent : C.ink)));
}

async function creatorCard(w) {
  const p = await callPons({ r: 'profile', a: w });
  const st = p.stats || {};
  const name = p.identity && p.identity.username ? '@' + p.identity.username : w.slice(0, 6) + '…' + w.slice(-4);
  const launched = st.launched || (p.launches || []).length, grad = st.graduated || 0;
  const serial = launched >= 20 && grad === 0;
  return frame(
    h('div', { style: { display: 'flex', flexDirection: 'column', gap: 14 } },
      h('div', { style: { fontSize: 44, fontWeight: 700 } }, name.slice(0, 24)),
      h('div', { style: { fontSize: 28, color: C.muted, marginTop: 10 } }, 'This creator has made'),
      h('div', { style: { fontSize: 104, fontWeight: 600, letterSpacing: -3, lineHeight: 1 } }, usdExact(p.totalEarnedUsd))),
    h('div', { style: { display: 'flex', gap: 64 } },
      stat('Launched', num(launched)),
      stat('Graduated', num(grad), grad ? C.accent : C.red),
      serial ? stat('Heads up', 'Serial launcher', C.red) : stat('Success rate', (launched ? Math.round((grad / launched) * 100) : 0) + '%')));
}

function sendFallback(res) {
  try {
    const buf = fs.readFileSync(path.join(__dirname, '..', 'og.png'));
    res.setHeader('content-type', 'image/png');
    res.setHeader('cache-control', 'public, s-maxage=300');
    return res.status(200).send(buf);
  } catch (_) {
    return res.status(404).json({ error: 'no image' });
  }
}

module.exports = async function handler(req, res) {
  const q = req.query || {};
  const t = String(q.t || ''), c = String(q.c || '');
  if (!ADDR.test(t) && !ADDR.test(c)) return sendFallback(res);
  try {
    const { satori, Resvg } = await getLibs();
    const tree = ADDR.test(t) ? await tokenCard(t) : await creatorCard(c);
    const svg = await satori(tree, { width: W, height: H, fonts: fonts() });
    const png = new Resvg(svg, { fitTo: { mode: 'width', value: W } }).render().asPng();
    res.setHeader('content-type', 'image/png');
    // los números cambian poco a poco: una hora en el borde basta
    res.setHeader('cache-control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).send(Buffer.from(png));
  } catch (err) {
    return sendFallback(res);
  }
};
module.exports._debug = { tokenCard, creatorCard, fonts, getLibs }; // para pruebas locales
