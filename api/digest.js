'use strict';

/**
 * PONS PAYS — resumen diario para Telegram (+ aviso si la API de Pons se cae)
 *
 * Lo llama el cron de Vercel (vercel.json → "crons") una vez al día.
 * Variables de entorno:
 *   TELEGRAM_BOT_TOKEN  token del bot (de @BotFather)
 *   TELEGRAM_CHAT_ID    canal, p. ej. @ponspays o -100123…
 *   CRON_SECRET         Vercel lo manda como "Authorization: Bearer …" en cada cron
 *   SITE_URL            opcional, p. ej. https://ponspays.xyz
 *
 *   GET /api/digest?dry=1  -> devuelve el texto sin enviarlo (también protegido)
 */

const pons = require('./pons.js');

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

const esc = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const usdExact = (n) => '$' + Math.round(n || 0).toLocaleString('en-US');
function usd(n) {
  if (!isFinite(n) || n <= 0) return '$0';
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + Math.round(n);
}
const short = (a) => (a ? a.slice(0, 6) + '…' + a.slice(-4) : '');

function authorized(req) {
  const secret = process.env.CRON_SECRET;
  const auth = String((req.headers && req.headers.authorization) || '');
  if (secret) return auth === 'Bearer ' + secret;
  // sin secreto configurado solo se permite en local
  const host = String((req.headers && req.headers.host) || '');
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
}

async function buildDigest(site) {
  const [a, lb, feed] = await Promise.all([
    callPons({ r: 'analytics' }),
    callPons({ r: 'leaderboard', n: '25' }),
    callPons({ r: 'feed', n: '40' }),
  ]);

  const paid = (a.earnings && a.earnings.creatorUsd) || 0;
  const series = a.series || [];
  const totalFees = series.reduce((s, x) => s + (Number(x.fees) || 0), 0) || 1;
  const share = paid / totalFees;
  const yday = series.length >= 2 ? series[series.length - 2] : null; // último día completo
  const ydayPaid = yday ? (Number(yday.fees) || 0) * share : 0;

  const top = (lb.rows || []).slice(0, 3);

  const by = {};
  (feed.rows || []).forEach((r) => {
    if ((r.launches || 0) >= 20 && (r.graduated || 0) === 0 && r.creator) {
      const k = r.creator.toLowerCase();
      by[k] = by[k] || { wallet: r.creator, launches: r.launches, n: 0 };
      by[k].n++;
    }
  });
  const serial = Object.values(by).sort((x, y) => y.n - x.n).slice(0, 3);
  const first = (feed.rows || []).filter((r) => r.launches === 1).length;

  const L = [];
  L.push('<b>Pons Pays · daily recap</b>');
  L.push('');
  L.push('💰 <b>' + usdExact(paid) + '</b> paid to Pons creators so far');
  if (yday) L.push('   +' + usd(ydayPaid) + ' yesterday · ' + Number(yday.launches || 0).toLocaleString('en-US') + ' launches');
  L.push('');
  L.push('🏆 <b>Top earners</b>');
  top.forEach((r, i) => {
    L.push((i + 1) + '. <a href="' + site + '/t/' + r.address + '">' + esc(r.symbol) + '</a> · ' + usd(r.earnedUsd) + ' (' + esc(r.quoteSymbol) + ' pair)');
  });
  L.push('');
  if (serial.length) {
    L.push('🚩 <b>Serial launchers active</b>');
    serial.forEach((s) => {
      L.push('• <a href="' + site + '/c/' + s.wallet + '">' + short(s.wallet) + '</a> · ' + s.launches + ' launched, 0 graduated · ' + s.n + ' of the last ' + (feed.rows || []).length + ' launches');
    });
  } else {
    L.push('✅ No serial launchers in the last ' + (feed.rows || []).length + ' launches. ' + first + ' are from first-time creators.');
  }
  L.push('');
  L.push('Not financial advice · <a href="' + site + '">' + esc(site.replace(/^https?:\/\//, '')) + '</a>');
  return L.join('\n');
}

async function sendTelegram(text) {
  const token = process.env.TELEGRAM_BOT_TOKEN, chat = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat) throw new Error('TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not set');
  const r = await fetch('https://api.telegram.org/bot' + token + '/sendMessage', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ chat_id: chat, text, parse_mode: 'HTML', disable_web_page_preview: true }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error('telegram ' + r.status + ' ' + (j.description || ''));
}

module.exports = async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (!authorized(req)) return res.status(401).json({ error: 'unauthorized' });

  const q = req.query || {};
  const host = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '');
  const site = (process.env.SITE_URL || (host ? (/^localhost|^127\./.test(host) ? 'http://' : 'https://') + host : '')).replace(/\/$/, '');

  let text, ok = true;
  try {
    text = await buildDigest(site);
  } catch (err) {
    ok = false;
    text = '⚠️ <b>Pons Pays health check</b>\nThe Pons API did not respond as expected: ' + esc(String((err && err.message) || err)) + '\nThe site may show missing data until it recovers.';
  }

  if (q.dry) return res.status(200).json({ ok, text });
  try {
    await sendTelegram(text);
    return res.status(200).json({ ok, sent: true });
  } catch (err) {
    return res.status(500).json({ ok: false, error: String((err && err.message) || err), text });
  }
};
