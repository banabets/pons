'use strict';

/**
 * PONS PAYS — XP: almacenamiento, firmas de wallet y reglas.
 * (El "_" del nombre hace que Vercel no lo publique como ruta; lo usan api/xp.js y api/chat.js.)
 *
 * Almacenamiento: Upstash Redis por REST (Vercel Marketplace pone KV_REST_API_URL / KV_REST_API_TOKEN).
 * Sin Redis: en local usamos memoria; en producción el XP queda apagado.
 *
 * Identidad: la persona firma una vez un mensaje de texto (personal_sign, sin gas ni transacción).
 * Verificamos la firma, y le damos un token de sesión. Sin firma no hay XP: si no, cualquiera
 * sumaría puntos a cualquier dirección.
 */

const crypto = require('crypto');

const R_URL = (process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
const R_TOKEN = (process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
const IS_PROD = process.env.VERCEL_ENV === 'production';

/* ---------------- reglas ---------------- */
const RULES = {
  question: 10, // por pregunta respondida
  questionsPerDay: 20,
  checkin: 25, // primera visita del día
  streakBonusAt: 7, // desde 7 días seguidos, el check-in vale doble
  verify: 100, // una vez, al verificar la wallet
  minQuestionChars: 8,
  holderMin: 1000000, // $PONSPAYS que hay que tener para el bonus
  holderMult: 2, // todo el XP vale el doble para holders
};
const LEVELS = [
  [0, 'Rookie'], [150, 'Scout'], [500, 'Watcher'], [1000, 'Analyst'], [1500, 'Tracker'],
  [2200, 'Hunter'], [3000, 'Oracle'], [4000, 'Whale Watcher'], [5500, 'Legend'], [7500, 'Neural'],
];

function levelOf(xp) {
  let i = 0;
  while (i + 1 < LEVELS.length && xp >= LEVELS[i + 1][0]) i++;
  const next = LEVELS[i + 1];
  return { level: i + 1, name: LEVELS[i][1], floor: LEVELS[i][0], next: next ? next[0] : null };
}

/* ---------------- almacenamiento ---------------- */
const mem = new Map(); // solo local
const memExp = new Map();

function memGet(k) {
  const e = memExp.get(k);
  if (e && e < Date.now()) { mem.delete(k); memExp.delete(k); }
  return mem.get(k);
}

async function memCmd(c) {
  const [op, k, ...a] = c;
  const name = String(op).toUpperCase();
  switch (name) {
    case 'GET': { const v = memGet(k); return v == null ? null : typeof v === 'object' ? null : String(v); }
    case 'SET': {
      const up = a.map((x) => String(x).toUpperCase());
      if (up.includes('NX') && memGet(k) != null) return null;
      mem.set(k, String(a[0]));
      const i = up.indexOf('EX');
      if (i >= 0) memExp.set(k, Date.now() + Number(a[i + 1]) * 1000);
      return 'OK';
    }
    case 'GETDEL': { const v = memGet(k); mem.delete(k); return v == null ? null : String(v); }
    case 'DEL': return mem.delete(k) ? 1 : 0;
    case 'INCRBY': { const v = Number(memGet(k) || 0) + Number(a[0]); mem.set(k, String(v)); return v; }
    case 'EXPIRE': memExp.set(k, Date.now() + Number(a[0]) * 1000); return 1;
    case 'HGETALL': { const h = memGet(k) || {}; return Object.entries(h).flat(); }
    case 'HINCRBY': { const h = memGet(k) || {}; h[a[0]] = Number(h[a[0]] || 0) + Number(a[1]); mem.set(k, h); return h[a[0]]; }
    case 'HSET': { const h = memGet(k) || {}; for (let i = 0; i < a.length; i += 2) h[a[i]] = String(a[i + 1]); mem.set(k, h); return 1; }
    case 'SADD': { const s = memGet(k) || new Set(); const had = s.has(a[0]); s.add(a[0]); mem.set(k, s); return had ? 0 : 1; }
    case 'ZINCRBY': { const z = memGet(k) || new Map(); z.set(a[1], (z.get(a[1]) || 0) + Number(a[0])); mem.set(k, z); return z.get(a[1]); }
    case 'ZREVRANK': { const z = memGet(k) || new Map(); const arr = [...z.entries()].sort((x, y) => y[1] - x[1]); const i = arr.findIndex((e) => e[0] === a[0]); return i < 0 ? null : i; }
    case 'ZSCORE': { const z = memGet(k) || new Map(); return z.has(a[0]) ? String(z.get(a[0])) : null; }
    case 'ZREVRANGE': {
      const z = memGet(k) || new Map(); const arr = [...z.entries()].sort((x, y) => y[1] - x[1]).slice(Number(a[0]), Number(a[1]) + 1);
      return a.includes('WITHSCORES') ? arr.flatMap((e) => [e[0], String(e[1])]) : arr.map((e) => e[0]);
    }
    default: throw new Error('mem: unsupported ' + name);
  }
}

function enabled() { return Boolean(R_URL && R_TOKEN) || !IS_PROD; }

/** Varios comandos en una sola ida y vuelta. */
async function pipe(cmds) {
  if (R_URL && R_TOKEN) {
    const r = await fetch(R_URL + '/pipeline', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + R_TOKEN, 'content-type': 'application/json' },
      body: JSON.stringify(cmds),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw new Error('redis ' + r.status);
    const out = await r.json();
    return out.map((x) => { if (x.error) throw new Error('redis: ' + x.error); return x.result; });
  }
  if (IS_PROD) throw new Error('XP storage not configured');
  const out = [];
  for (const c of cmds) out.push(await memCmd(c));
  return out;
}
const cmd = async (c) => (await pipe([c]))[0];

/* ---------------- firmas (personal_sign / EIP-191) ---------------- */
let noble = null;
async function libs() {
  if (!noble) {
    const [c, h] = await Promise.all([import('@noble/curves/secp256k1.js'), import('@noble/hashes/sha3.js')]);
    noble = { secp: c.secp256k1, keccak: h.keccak_256 };
  }
  return noble;
}
const hex = (b) => Buffer.from(b).toString('hex');

async function addressFromPublicKey(pub) {
  const { keccak } = await libs();
  const raw = pub.length === 65 ? pub.slice(1) : pub; // sin el prefijo 0x04
  return '0x' + hex(keccak(raw)).slice(-40);
}

/** Dirección que firmó `message` (minúsculas), o null. */
async function recoverAddress(message, signature) {
  try {
    const { secp, keccak } = await libs();
    const sig = Buffer.from(String(signature).replace(/^0x/, ''), 'hex');
    if (sig.length !== 65) return null;
    let v = sig[64];
    if (v >= 27) v -= 27;
    if (v !== 0 && v !== 1) return null;
    const msg = Buffer.from(String(message), 'utf8');
    const digest = keccak(Buffer.concat([Buffer.from('\x19Ethereum Signed Message:\n' + msg.length, 'utf8'), msg]));
    // formato "recovered": byte de recuperación + r + s
    const rec = new Uint8Array(65);
    rec[0] = v; rec.set(sig.subarray(0, 64), 1);
    const pub = secp.recoverPublicKey(rec, digest, { prehash: false });
    const point = secp.Point.fromBytes(pub);
    return await addressFromPublicKey(point.toBytes(false));
  } catch (_) {
    return null;
  }
}

/* ---------------- fechas ---------------- */
const day = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
function isoWeek(t = Date.now()) {
  const d = new Date(t); d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7));
  const w1 = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const wk = 1 + Math.round(((d - w1) / 864e5 - 3 + ((w1.getUTCDay() + 6) % 7)) / 7);
  return d.getUTCFullYear() + '-W' + String(wk).padStart(2, '0');
}
const secsToMidnight = () => { const n = new Date(); return Math.max(60, Math.ceil((Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1) - n) / 1000)); };

/* ---------------- sesiones ---------------- */
const ADDR = /^0x[0-9a-fA-F]{40}$/;

async function makeNonce(address, host) {
  const a = String(address).toLowerCase();
  const nonce = crypto.randomBytes(8).toString('hex');
  const message = 'Sign in to Pons Pays to earn XP.\n\n' +
    'Wallet: ' + a + '\n' +
    'Site: ' + (host || 'ponspays.xyz') + '\n' +
    'Nonce: ' + nonce + '\n' +
    'Issued: ' + new Date().toISOString() + '\n\n' +
    'This does not send a transaction or cost gas.';
  await cmd(['SET', 'xp:nonce:' + nonce, JSON.stringify({ a, message }), 'EX', 600]);
  return { nonce, message };
}

async function verifySignature(nonce, signature) {
  const raw = await cmd(['GETDEL', 'xp:nonce:' + String(nonce).replace(/[^0-9a-f]/g, '')]);
  if (!raw) return { error: 'Sign-in expired. Try again.' };
  const { a, message } = JSON.parse(raw);
  const who = await recoverAddress(message, signature);
  if (!who || who !== a) return { error: "That signature doesn't match the wallet." };
  const token = crypto.randomBytes(24).toString('hex');
  const first = await cmd(['SET', 'xp:verified:' + a, '1', 'NX']);
  await pipe([['SET', 'xp:sess:' + token, a, 'EX', 60 * 60 * 24 * 30]]);
  let gained = 0;
  if (first === 'OK') gained = await addXp(a, RULES.verify * (await multOf(a)), 'verify');
  return { token, address: a, gained };
}

async function sessionAddress(token) {
  if (!token || !/^[0-9a-f]{48}$/.test(token)) return null;
  const a = await cmd(['GET', 'xp:sess:' + token]);
  return a && ADDR.test(a) ? a : null;
}

/* ---------------- holders de $PONSPAYS ---------------- */
// La dirección del token vive en config.json (la misma que usa la web). Saldo leído en Robinhood Chain.
let OUR = '';
try { OUR = String(require('../config.json').token || '').toLowerCase(); } catch (_) { /* sin config */ }
if (!/^0x[0-9a-f]{40}$/.test(OUR)) OUR = '';
const RPC = (process.env.ROBINHOOD_RPC_URL || 'https://rpc.mainnet.chain.robinhood.com').trim();

/** Saldo de $PONSPAYS (en tokens), con cache de 10 min. null si no se pudo leer. */
async function holderBalance(a) {
  if (!OUR) return null;
  const key = 'xp:bal:' + a;
  try { const c = await cmd(['GET', key]); if (c != null) return Number(c); } catch (_) { /* sin cache */ }
  try {
    const r = await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: OUR, data: '0x70a08231' + a.slice(2).padStart(64, '0') }, 'latest'] }),
      signal: AbortSignal.timeout(5000),
    });
    const j = await r.json();
    if (!j || typeof j.result !== 'string') return null;
    const bal = Number(BigInt(j.result === '0x' ? '0x0' : j.result) / 10n ** 14n) / 1e4; // 18 decimales
    await cmd(['SET', key, String(bal), 'EX', 600]).catch(() => {});
    return bal;
  } catch (_) { return null; }
}

async function holderInfo(a) {
  const balance = await holderBalance(a);
  const on = balance != null && balance >= RULES.holderMin;
  return { token: OUR || null, balance, min: RULES.holderMin, mult: RULES.holderMult, on };
}
const multOf = async (a) => ((await holderInfo(a)).on ? RULES.holderMult : 1);

/* ---------------- XP ---------------- */
async function addXp(a, n, why) {
  const wk = isoWeek();
  const out = await pipe([
    ['HINCRBY', 'xp:u:' + a, 'xp', n],
    ['HINCRBY', 'xp:u:' + a, 'n_' + why, 1],
    ['ZINCRBY', 'xp:week:' + wk, n, a],
    ['EXPIRE', 'xp:week:' + wk, 60 * 60 * 24 * 21],
    ['ZINCRBY', 'xp:all', n, a],
  ]);
  return n && out ? n : 0;
}

/** +10 por pregunta respondida, con tope diario y sin repetir la misma pregunta en el día. */
async function awardQuestion(a, question) {
  const q = String(question || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const today = day();
  const capKey = 'xp:q:' + a + ':' + today;
  const used = Number(await cmd(['GET', capKey])) || 0;
  if (q.length < RULES.minQuestionChars) return { gained: 0, left: Math.max(0, RULES.questionsPerDay - used), reason: 'short' };
  if (used >= RULES.questionsPerDay) return { gained: 0, left: 0, reason: 'cap' };
  const h = crypto.createHash('sha1').update(q).digest('hex').slice(0, 16);
  const fresh = await cmd(['SADD', 'xp:qs:' + a + ':' + today, h]);
  await cmd(['EXPIRE', 'xp:qs:' + a + ':' + today, secsToMidnight()]);
  if (!fresh) return { gained: 0, left: Math.max(0, RULES.questionsPerDay - used), reason: 'repeat' };
  const n = await cmd(['INCRBY', capKey, 1]);
  await cmd(['EXPIRE', capKey, secsToMidnight()]);
  const g = RULES.question * (await multOf(a));
  await addXp(a, g, 'question');
  return { gained: g, left: Math.max(0, RULES.questionsPerDay - n) };
}

/** +25 la primera visita del día; desde 7 días seguidos, el doble. */
async function checkin(a) {
  const today = day(), yesterday = day(Date.now() - 864e5);
  const first = await cmd(['SET', 'xp:ci:' + a + ':' + today, '1', 'NX', 'EX', 60 * 60 * 48]);
  if (first !== 'OK') return { gained: 0 };
  const u = toObj(await cmd(['HGETALL', 'xp:u:' + a]));
  const streak = u.last === yesterday ? (Number(u.streak) || 0) + 1 : 1;
  const best = Math.max(streak, Number(u.best) || 0);
  await cmd(['HSET', 'xp:u:' + a, 'last', today, 'streak', streak, 'best', best]);
  const n = RULES.checkin * (streak >= RULES.streakBonusAt ? 2 : 1) * (await multOf(a));
  await addXp(a, n, 'checkin');
  return { gained: n, streak };
}

function toObj(arr) {
  if (!Array.isArray(arr)) return arr || {};
  const o = {};
  for (let i = 0; i < arr.length; i += 2) o[arr[i]] = arr[i + 1];
  return o;
}

async function profile(a) {
  const wk = isoWeek();
  const holder = await holderInfo(a);
  const [u, rank, weekXp, used] = await pipe([
    ['HGETALL', 'xp:u:' + a],
    ['ZREVRANK', 'xp:week:' + wk, a],
    ['ZSCORE', 'xp:week:' + wk, a],
    ['GET', 'xp:q:' + a + ':' + day()],
  ]);
  const o = toObj(u);
  const xp = Number(o.xp) || 0;
  const questions = Number(o.n_question) || 0;
  const best = Number(o.best) || 0;
  const streak = o.last === day() || o.last === day(Date.now() - 864e5) ? Number(o.streak) || 0 : 0;
  const lvl = levelOf(xp);
  const weekRank = rank == null ? null : Number(rank) + 1;
  return {
    address: a, xp, ...lvl, questions, streak, bestStreak: best,
    week: { xp: Number(weekXp) || 0, rank: weekRank, id: wk },
    questionsLeftToday: Math.max(0, RULES.questionsPerDay - (Number(used) || 0)),
    holder,
    badges: [
      { id: 'holder', label: '$PONSPAYS holder · 2x XP', on: holder.on },
      { id: 'first', label: 'First question', on: questions >= 1 },
      { id: 'streak7', label: '7-day streak', on: best >= 7 },
      { id: 'q100', label: '100 questions', on: questions >= 100 },
      { id: 'top10', label: 'Weekly top 10', on: weekRank != null && weekRank <= 10 },
    ],
  };
}

async function board(limit) {
  const wk = isoWeek();
  const flat = await cmd(['ZREVRANGE', 'xp:week:' + wk, 0, Math.max(0, Math.min(50, limit) - 1), 'WITHSCORES']);
  const rows = [];
  for (let i = 0; i < (flat || []).length; i += 2) rows.push({ rank: i / 2 + 1, address: flat[i], xp: Number(flat[i + 1]) || 0 });
  return { week: wk, rows };
}

module.exports = { holderInfo, RULES, LEVELS, levelOf, enabled, makeNonce, verifySignature, sessionAddress, awardQuestion, checkin, profile, board, recoverAddress, addressFromPublicKey, libs, ADDR };
