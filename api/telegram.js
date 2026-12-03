'use strict';

/**
 * PONS PAYS — bot de Telegram (webhook)
 *
 *   TELEGRAM_BOT_TOKEN  token del bot (de @BotFather). Es la única variable que hace falta.
 *   SITE_URL            https://www.ponspays.xyz (para los enlaces)
 *
 * Activarlo una vez (o tras cambiar el token): abrir  https://www.ponspays.xyz/api/telegram?setup=1
 * Eso registra el webhook en Telegram (apuntando siempre a este mismo sitio) y la lista de comandos.
 *
 * Qué hace:
 *   /top              top earners
 *   /token <nombre|0x> lo que ganó el creador de un token
 *   /creator <0x>     historial de un creador
 *   /ponspays (/ca, /tokenomics)  nuestro token: contrato, tax, tokenomics
 *   texto libre       en privado: responde la IA de la web (mismos datos)
 *   0x… en un grupo   si alguien pega la dirección de un token o creador, responde con la ficha (sin IA)
 */

const crypto = require('crypto');
const chat = require('./chat.js');

const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
const SITE = (process.env.SITE_URL || 'https://www.ponspays.xyz').trim().replace(/\/+$/, '');
// secreto del webhook derivado del token: Telegram lo manda en cada llamada y así nadie más puede llamar al bot
const SECRET = TOKEN ? crypto.createHash('sha256').update('pons-tg:' + TOKEN).digest('hex').slice(0, 48) : '';
const ADDR = /0x[a-fA-F0-9]{40}/;
// nuestro token: la dirección vive en config.json (la misma que usa la web)
let OUR = '';
try { OUR = String(require('../config.json').token || '').toLowerCase(); } catch (_) { /* sin config */ }
if (!/^0x[0-9a-f]{40}$/.test(OUR)) OUR = '';

/* ---------------- Telegram ---------------- */

async function tg(method, body) {
  const r = await fetch('https://api.telegram.org/bot' + TOKEN + '/' + method, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  return r.json().catch(() => ({}));
}

function reply(msg, html, extra) {
  return tg('sendMessage', Object.assign({
    chat_id: msg.chat.id,
    text: html.slice(0, 4000),
    parse_mode: 'HTML',
    link_preview_options: { is_disabled: true },
    reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true },
  }, extra || {}));
}

/* ---------------- formato ---------------- */

const esc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const usd = (n) => {
  n = Number(n) || 0;
  if (n >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
  if (n >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
  return '$' + n.toFixed(0);
};
const num = (n) => (Number(n) || 0).toLocaleString('en-US');
const short = (a) => String(a).slice(0, 6) + '…' + String(a).slice(-4);
const link = (path) => SITE + path;

/** Markdown sencillo de la IA (negritas, enlaces, listas) -> HTML de Telegram */
function mdToHtml(md) {
  const links = [];
  let s = String(md || '').replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => {
    if (u.startsWith('/')) u = SITE + u;
    if (!/^https?:\/\//.test(u)) return t;
    links.push('<a href="' + esc(u) + '">' + esc(t) + '</a>');
    return '\u0000' + (links.length - 1) + '\u0000';
  });
  s = esc(s)
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$|[.,;:!?])/g, '$1<i>$2</i>')
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/^#{1,6}\s*(.+)$/gm, '<b>$1</b>')
    .replace(/^\s*[-*]\s+/gm, '• ');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => links[Number(i)]);
}

function tokenCard(t) {
  const lines = [
    '<b>' + esc(t.symbol) + '</b> · ' + esc(t.pair) + ' pair · ' + esc(t.stage),
    '',
    t.earningsKnown === false ? 'Creator earnings: unknown' : '💰 Creator made <b>' + usd(t.earnedUsd) + '</b>',
    'Volume ' + usd(t.realVolumeUsd) + ' · ' + num(t.trades) + ' trades · tax ' + (t.creatorTaxPct || 0) + '%',
  ];
  if (t.feesGoTo && t.feesGoTo !== 'creator') lines.push('Fees go to: ' + esc(t.feesGoTo));
  if (t.creatorHistory) lines.push('Creator launched ' + num(t.creatorHistory.launched) + ' token(s), ' + num(t.creatorHistory.graduated) + ' graduated');
  lines.push('', '<a href="' + esc(link(t.page)) + '">Full breakdown on Pons Pays →</a>');
  return lines.join('\n');
}

/** /ponspays: nuestro token, con números en vivo */
async function ourTokenCard() {
  if (!OUR) return 'The Pons Pays token isn\'t live yet. Follow <a href="https://x.com/payponseth">@payponseth</a> for the launch.';
  let t = null;
  try { t = await chat._runTool('get_token', { address: OUR }); } catch (_) { /* sin datos en vivo */ }
  const lines = [
    '<b>$' + esc((t && t.symbol) || 'PONSPAYS') + '</b> · the Pons Pays token',
    '',
    '<code>' + OUR + '</code>',
    '<i>Tap the address to copy. This is the only real one.</i>',
    '',
    '🧾 <b>Tax: 3% buy · 3% sell</b>, goes to Pons Pays',
    '   (plus Pons\'s standard 1% fee, same on every Pons token)',
    '🪙 Supply 1,000,000,000 · no team allocation · no presale',
    '🔒 Liquidity locked by Pons · tax fixed forever',
    '👤 Creator wallet made one opening buy: 2.43%',
    '',
    '⚙️ The 3.70% pays for servers and data: hosting, the XP database and the Pons data behind the site, this bot and the extension.',
    '⚡ <b>Holders get 2x XP</b> on ponspays.xyz: hold 1M+ $PONSPAYS and every question and daily visit counts double.',
  ];
  if (t && t.symbol) {
    lines.push('', '📊 Mcap <b>' + usd(t.marketCapUsd) + '</b> · ' + num(t.trades) + ' trades · we\'ve made ' + usd(t.earnedUsd));
  }
  lines.push('',
    '<a href="https://ponsfamily.com/launchpad/' + OUR + '">Buy on Pons</a> · ' +
    '<a href="' + esc(link('/t/' + OUR)) + '">Chart</a> · ' +
    '<a href="' + esc(link('/docs#d-token')) + '">Tokenomics</a>',
    '', '<i>Not financial advice.</i>');
  return lines.join('\n');
}

function creatorCard(c) {
  const name = c.username ? '@' + esc(c.username) : '<code>' + short(c.wallet) + '</code>';
  const lines = [
    'Creator ' + name,
    '',
    '💰 Made <b>' + usd(c.totalEarnedUsd) + '</b> across ' + num(c.launched) + ' token(s) · ' + num(c.graduated) + ' graduated',
  ];
  (c.tokens || []).slice(0, 8).forEach((t) => {
    lines.push('• <a href="' + esc(link('/t/' + t.address)) + '">' + esc(t.symbol) + '</a> ' + usd(t.earnedUsd) + ' · ' + esc(t.stage));
  });
  lines.push('', '<a href="' + esc(link(c.page)) + '">Full history on Pons Pays →</a>');
  return lines.join('\n');
}

function topCard(top) {
  const rows = (top.rows || []).slice(0, 10).map((r) =>
    r.rank + '. <a href="' + esc(link('/t/' + r.address)) + '">' + esc(r.symbol) + '</a> · <b>' + usd(r.earnedUsd) + '</b> · ' + esc(r.pair));
  return '<b>Top earners on Pons</b>\n\n' + rows.join('\n') + '\n\n<a href="' + esc(link('/explore?tab=top')) + '">See all →</a>';
}

const HELP = [
  '👋 <b>Welcome to Pons Pays</b>',
  '',
  'Know the creator before you trust the project. I show what any Pons creator <b>actually made</b>, and what else they launched before.',
  '',
  '<b>Try it:</b>',
  '/top · the creators who made the most',
  '/token <i>UBIK</i> · what a token\'s creator made',
  '/creator <i>0x…</i> · a creator\'s full track record',
  '/ponspays · our token: contract, 3% tax, tokenomics',
  '',
  '💬 Or just ask: <i>"Who created ORBIO and what else did they launch?"</i>',
  '📋 Paste any token address and I\'ll pull up the numbers.',
  '',
  '👥 Add me to your group: when someone drops a contract, I reply with what its creator made.',
  '',
  'Independent, not affiliated with Pons. Data from Pons\'s own public numbers.',
  '<a href="' + SITE + '">ponspays.xyz</a> · <a href="https://x.com/payponseth">X</a>',
].join('\n');

// chat vacío, antes de pulsar Start (máx. 512)
const DESCRIPTION = [
  'Know the creator before you trust the project.',
  '',
  'Pons Pays shows what any Pons creator actually made, and what else they launched before.',
  '',
  '• /top: the creators who made the most',
  '• /token: what a token\'s creator made',
  '• /ponspays: our token, $PONSPAYS',
  '• Paste a contract address for instant numbers',
  '• Ask anything about Pons tokens and creators',
  '',
  'Free. Independent, not affiliated with Pons.',
].join('\n');
// perfil del bot y al compartirlo (máx. 120)
const SHORT_DESCRIPTION = 'What any Pons creator actually made. Check a token before you buy it. ponspays.xyz';

/* ---------------- lógica ---------------- */

/** Dirección 0x: primero como token, si no como creador */
async function lookupAddress(addr) {
  try {
    const t = await chat._runTool('get_token', { address: addr });
    if (t && t.symbol) return tokenCard(t);
  } catch (_) { /* no es un token */ }
  try {
    const c = await chat._runTool('get_creator', { wallet: addr });
    if (c && c.wallet && c.launched) return creatorCard(c);
  } catch (_) { /* tampoco */ }
  return null;
}

async function lookupToken(q) {
  const m = q.match(ADDR);
  if (m) return (await lookupAddress(m[0])) || 'Nothing on Pons at that address.';
  const found = await chat._runTool('search_tokens', { query: q });
  const list = (found && (found.tokens || found.rows || found.results)) || (Array.isArray(found) ? found : []);
  if (!list.length) return 'No Pons token called <b>' + esc(q) + '</b>.';
  const t = await chat._runTool('get_token', { address: list[0].address });
  let out = tokenCard(t);
  if (list.length > 1) out += '\n\n<i>' + (list.length - 1) + ' other token(s) share that name. This is the largest.</i>';
  return out;
}

/** La IA de la web, llamando al mismo handler (mismos límites por persona) */
function askAI(msg, text) {
  return new Promise((resolve) => {
    let status = 200;
    const res = {
      status(c) { status = c; return res; },
      setHeader() {},
      json(o) { resolve(status >= 400 || !o.reply ? esc((o && o.error) || 'Something went wrong.') : mdToHtml(o.reply)); },
      write() {}, end() {},
    };
    const req = {
      method: 'POST',
      headers: { 'x-forwarded-for': 'tg-' + (msg.from && msg.from.id) },
      body: { messages: [{ role: 'user', content: text.slice(0, 600) }] },
    };
    Promise.resolve(chat(req, res)).catch(() => resolve('Something went wrong.'));
  });
}

const seen = new Set(); // Telegram reintenta si tardamos: no contestar dos veces

async function handle(update) {
  if (seen.has(update.update_id)) return;
  seen.add(update.update_id);
  if (seen.size > 2000) seen.clear();

  const msg = update.message;
  if (!msg || !msg.text || (msg.from && msg.from.is_bot)) return;
  const text = msg.text.trim();
  const isPrivate = msg.chat.type === 'private';
  const [cmdRaw, ...rest] = text.split(/\s+/);
  const cmd = cmdRaw.startsWith('/') ? cmdRaw.slice(1).split('@')[0].toLowerCase() : '';
  const arg = rest.join(' ').trim();

  const typing = () => tg('sendChatAction', { chat_id: msg.chat.id, action: 'typing' }).catch(() => {});

  if (cmd === 'start' || cmd === 'help') return reply(msg, HELP);
  if (cmd === 'ponspays' || cmd === 'ca' || cmd === 'tokenomics') { typing(); return reply(msg, await ourTokenCard()); }
  if (cmd === 'top') { typing(); return reply(msg, topCard(await chat._runTool('top_earners', { limit: 10 }))); }
  if (cmd === 'token') {
    if (!arg) return reply(msg, 'Send a name or address, e.g. <code>/token UBIK</code>');
    typing(); return reply(msg, await lookupToken(arg));
  }
  if (cmd === 'creator') {
    const m = arg.match(ADDR);
    if (!m) return reply(msg, 'Send a wallet address, e.g. <code>/creator 0x…</code>');
    typing(); return reply(msg, (await lookupAddress(m[0])) || 'That wallet hasn\'t launched anything on Pons.');
  }
  if (cmd) return isPrivate ? reply(msg, HELP) : null;

  // dirección pegada (en grupos y en privado): ficha directa, sin gastar IA
  const addr = text.match(ADDR);
  if (addr) {
    typing();
    const card = await lookupAddress(addr[0]);
    if (card) return reply(msg, card);
    if (!isPrivate) return null;
  }

  // texto libre: en privado siempre; en grupos solo si mencionan al bot o le responden
  const me = update.__me || '';
  const mentioned = me && text.toLowerCase().includes('@' + me.toLowerCase());
  const repliedToBot = msg.reply_to_message && msg.reply_to_message.from && msg.reply_to_message.from.username === me;
  if (!isPrivate && !mentioned && !repliedToBot) return null;
  typing();
  const q = me ? text.replace(new RegExp('@' + me, 'ig'), '').trim() : text;
  return reply(msg, await askAI(msg, q || 'What can you do?'));
}

let meCache = null;
async function botUsername() {
  if (meCache) return meCache;
  const r = await tg('getMe', {});
  meCache = (r && r.result && r.result.username) || '';
  return meCache;
}

module.exports = async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (!TOKEN) return res.status(503).json({ error: 'TELEGRAM_BOT_TOKEN is not set.' });

  // registrar el webhook y los comandos (siempre apunta a este sitio, así que no hace falta clave)
  if (req.method === 'GET') {
    const q = req.query || {};
    if (!q.setup) return res.status(200).json({ ok: true });
    const hook = await tg('setWebhook', {
      url: SITE + '/api/telegram',
      secret_token: SECRET,
      allowed_updates: ['message'],
      drop_pending_updates: true,
    });
    await tg('setMyCommands', {
      commands: [
        { command: 'top', description: 'Top earners on Pons' },
        { command: 'token', description: 'What a token\'s creator made' },
        { command: 'creator', description: 'A creator\'s track record' },
        { command: 'ponspays', description: 'Our token: contract, 3% tax, tokenomics' },
        { command: 'help', description: 'How to use the bot' },
      ],
    });
    await tg('setMyDescription', { description: DESCRIPTION });
    await tg('setMyShortDescription', { short_description: SHORT_DESCRIPTION });
    const me = await botUsername();
    return res.status(200).json({ ok: Boolean(hook && hook.ok), webhook: hook && hook.description, bot: me ? '@' + me : null });
  }

  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  if ((req.headers['x-telegram-bot-api-secret-token'] || '') !== SECRET) return res.status(401).json({ error: 'bad secret' });

  let update = req.body;
  if (typeof update === 'string') { try { update = JSON.parse(update); } catch (_) { update = null; } }
  if (update) {
    try {
      update.__me = await botUsername();
      await handle(update);
    } catch (err) {
      console.error('telegram', err && err.message);
    }
  }
  return res.status(200).json({ ok: true });
};

module.exports._mdToHtml = mdToHtml;
module.exports._lookupToken = lookupToken;
module.exports._lookupAddress = lookupAddress;
module.exports._topCard = topCard;
module.exports._ourTokenCard = ourTokenCard;
