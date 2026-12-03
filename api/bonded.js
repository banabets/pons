'use strict';

/**
 * PONS PAYS — Bonded
 *
 * Lee el contrato Bonded directamente de Robinhood Chain y le añade lo que Pons sabe de cada
 * token (nombre, imagen, market cap). Nada aquí firma ni envía transacciones: las firma el
 * usuario en su wallet desde la web.
 *
 * Rutas:
 *   /api/bonded                -> todas las fianzas (activas primero) + resumen
 *   /api/bonded?a=0xTOKEN      -> la fianza activa (o la última) de un token
 *   /api/bonded?w=0xWALLET     -> fianzas de un creador
 */

const config = require('../config.json');

const RPC = (process.env.ROBINHOOD_RPC_URL || 'https://rpc.mainnet.chain.robinhood.com').trim();
const CONTRACT = String(process.env.BONDED_ADDRESS || config.bonded || '').trim();
const STAKE = String(config.token || '').toLowerCase();
const CHAIN_ID = 4663;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const PONS = 'https://ponsfamily.com';
const UA = 'Mozilla/5.0 (compatible; PonsPays/1.0; +https://ponsfamily.com)';

const TIERS = ['bronze', 'silver', 'gold'];
const STATUS = ['none', 'active', 'kept', 'broken']; // Unlocked = "kept", Slashed = "broken"
const SEL = {
  bondCount: '0x8edd4d24',
  getBonds: '0x6408d86b',
  balanceOf: '0x70a08231',
  paused: '0x5c975abb',
  totalSupply: '0x18160ddd',
};

/* ------------------------------------------------------------------ rpc */

const word = (hex, i) => hex.slice(2 + i * 64, 2 + (i + 1) * 64);
const pad = (v) => BigInt(v).toString(16).padStart(64, '0');
const padAddr = (a) => a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const toAddr = (w) => '0x' + w.slice(24);

async function rpcBatch(calls) {
  if (!calls.length) return [];
  const body = calls.map((c, i) => ({
    jsonrpc: '2.0',
    id: i,
    method: 'eth_call',
    params: [{ to: c.to, data: c.data }, 'latest'],
  }));
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error('rpc ' + r.status);
  const j = await r.json();
  const arr = Array.isArray(j) ? j : [j];
  const out = new Array(calls.length).fill(null);
  for (const x of arr) if (x && typeof x.id === 'number' && x.result) out[x.id] = x.result;
  return out;
}

/** Bond struct = 9 words: creator, token, amount, snapshot, start, end, maxDropBps, tier, status */
function decodeBonds(hex, from) {
  if (!hex || hex.length < 130) return [];
  const len = Number(BigInt('0x' + word(hex, 1)));
  const out = [];
  for (let i = 0; i < len; i++) {
    const b = 2 + i * 9;
    out.push({
      id: from + i,
      creator: toAddr(word(hex, b)),
      token: toAddr(word(hex, b + 1)),
      amount: BigInt('0x' + word(hex, b + 2)),
      snapshot: BigInt('0x' + word(hex, b + 3)),
      start: Number(BigInt('0x' + word(hex, b + 4))),
      end: Number(BigInt('0x' + word(hex, b + 5))),
      maxDropBps: Number(BigInt('0x' + word(hex, b + 6))),
      tier: Number(BigInt('0x' + word(hex, b + 7))),
      status: Number(BigInt('0x' + word(hex, b + 8))),
    });
  }
  return out;
}

// Igual que Bonded._limit: redondea hacia arriba.
const limitOf = (b) => (b.snapshot * BigInt(10000 - b.maxDropBps) + 9999n) / 10000n;
const units = (v) => Number(v / 10n ** 12n) / 1e6; // 18 decimales -> número (precisión de sobra para mostrar)

/* ------------------------------------------------------------------ chain read */

async function readAll() {
  const [countHex, pausedHex] = await rpcBatch([
    { to: CONTRACT, data: SEL.bondCount },
    { to: CONTRACT, data: SEL.paused },
  ]);
  if (!countHex) throw new Error('could not read the Bonded contract');
  const count = Number(BigInt(countHex));
  const PAGE = 200;
  const pages = [];
  for (let from = 0; from < count; from += PAGE) pages.push(from);
  const res = await rpcBatch(pages.map((from) => ({ to: CONTRACT, data: SEL.getBonds + pad(from) + pad(PAGE) })));
  const bonds = res.flatMap((hex, i) => decodeBonds(hex, pages[i]));

  // saldo actual del creador solo para las activas (las cerradas ya no importan)
  const active = bonds.filter((b) => b.status === 1);
  const bals = await rpcBatch(active.map((b) => ({ to: b.token, data: SEL.balanceOf + padAddr(b.creator) })));
  active.forEach((b, i) => { b.balance = bals[i] ? BigInt(bals[i]) : null; });
  return { bonds, paused: pausedHex ? BigInt(pausedHex) === 1n : false };
}

/* ------------------------------------------------------------------ pons info */

const infoCache = new Map();
async function tokenInfo(address) {
  const k = address.toLowerCase();
  const hit = infoCache.get(k);
  if (hit && Date.now() - hit.at < 60_000) return hit.v;
  let v = null;
  try {
    const r = await fetch(PONS + '/api/launches/' + address, { headers: { 'user-agent': UA, accept: 'application/json' } });
    if (r.ok) {
      const t = await r.json();
      v = {
        name: t.name || null,
        symbol: t.symbol || null,
        artwork: t.artwork || null,
        marketCapUsd: t.marketCapUsd || 0,
        createdAt: t.createdAt || null,
        stage: t.stage || null,
      };
    }
  } catch (_) { /* sin datos de Pons: mostramos la dirección */ }
  infoCache.set(k, { at: Date.now(), v });
  return v;
}

/* ------------------------------------------------------------------ shape */

function shape(b, info, now) {
  const limit = limitOf(b);
  const active = b.status === 1;
  const bal = active ? b.balance : null;
  const below = active && bal != null && bal < limit;
  const pctHeld = active && bal != null && b.snapshot > 0n ? Number((bal * 10000n) / b.snapshot) / 100 : null;
  return {
    id: b.id,
    creator: b.creator,
    token: b.token,
    tier: TIERS[b.tier] || 'unknown',
    status: STATUS[b.status] || 'unknown',
    amount: units(b.amount),
    snapshot: units(b.snapshot),
    limit: units(limit),
    balance: bal != null ? units(bal) : null,
    pctHeld,
    maxDropPct: b.maxDropBps / 100,
    start: b.start,
    end: b.end,
    secondsLeft: active ? Math.max(0, b.end - now) : 0,
    canSlash: below,
    canUnlock: active && !below && now >= b.end,
    bondedAfterLaunchSec: info && info.createdAt ? Math.max(0, b.start - info.createdAt) : null,
    name: info && info.name,
    symbol: info && info.symbol,
    artwork: info && info.artwork,
    marketCapUsd: info ? info.marketCapUsd : 0,
  };
}

function contractInfo(paused) {
  return {
    enabled: true,
    address: CONTRACT,
    chainId: CHAIN_ID,
    stake: STAKE,
    paused,
    explorer: 'https://robin.etherscan.io',
    tiers: [
      { id: 0, name: 'bronze', amount: 1_000_000, days: 1, maxDropPct: 20 },
      { id: 1, name: 'silver', amount: 5_000_000, days: 7, maxDropPct: 10 },
      { id: 2, name: 'gold', amount: 20_000_000, days: 30, maxDropPct: 5 },
    ],
    selectors: { bond: '0xf3043fc3', unlock: '0x6198e339', slash: '0x45bc4d10', approve: '0x095ea7b3', allowance: '0xdd62ed3e', balanceOf: '0x70a08231' },
  };
}

/* ------------------------------------------------------------------ demo (solo en local) */

// Para ver la página antes de desplegar el contrato. Solo responde fuera de Vercel, así que en
// producción nunca enseña fianzas inventadas.
function demo(q) {
  const now = Math.floor(Date.now() / 1000);
  const mk = (id, token, sym, art, tier, status, snap, bal, startAgo, days) => ({
    id, creator: '0x' + String(id).repeat(40).slice(0, 40), token, tier, status,
    amount: [1e6, 5e6, 20e6][TIERS.indexOf(tier)], snapshot: snap, limit: snap * (1 - [0.2, 0.1, 0.05][TIERS.indexOf(tier)]),
    balance: status === 'active' ? bal : null, pctHeld: status === 'active' ? (bal / snap) * 100 : null,
    maxDropPct: [20, 10, 5][TIERS.indexOf(tier)], start: now - startAgo, end: now - startAgo + days * 86400,
    secondsLeft: status === 'active' ? Math.max(0, now - startAgo + days * 86400 - now) : 0,
    canSlash: status === 'active' && bal < snap * (1 - [0.2, 0.1, 0.05][TIERS.indexOf(tier)]),
    canUnlock: false, bondedAfterLaunchSec: 600 + id * 120, name: 'Demo ' + sym, symbol: 'DEMO' + id, artwork: art, marketCapUsd: 5000 + id * 1300,
  });
  const art = (cid) => 'ipfs://' + cid;
  const bonds = [
    mk(0, '0x0000000000000000000000000000000000000d01', 'A', art('bafkreifti4gmspdclubeqyt76glqwj7harbnoojc2tq2ytakacqf27jcge'), 'gold', 'active', 30e6, 30e6, 3600, 30),
    mk(1, '0x0000000000000000000000000000000000000d02', 'B', art('bafkreia6dnbl7kz5elyopsdc3eyiqed5njcj7otjh3xe7oakxgcxu33da4'), 'silver', 'active', 41.2e6, 40.1e6, 1700, 7),
    mk(2, '0x0000000000000000000000000000000000000d03', 'C', art('bafkreihq2hqpz74kbhzej4mllxrfnvvdllnlrf7cvbr52lkhy3ayjavtci'), 'silver', 'active', 12e6, 9e6, 7200, 7),
    mk(3, '0x0000000000000000000000000000000000000d04', 'D', art('bafkreihts2vkylintwgwjmqykhhbu7f2ujq3lvy5y7zoypth53cgojxbka'), 'bronze', 'kept', 8e6, 0, 200000, 1),
    mk(4, '0x0000000000000000000000000000000000000d05', 'E', art('bafkreidxfn67yt6jmmhbay53xggf2u2bwhmvqqmpwjoj4rn33hf6jthzdy'), 'bronze', 'broken', 20e6, 0, 90000, 1),
  ];
  const c = contractInfo(false);
  c.address = '0x000000000000000000000000000000000000bead';
  c.demo = true;
  return pick(bonds, c, q);
}

/* ------------------------------------------------------------------ handler */

function summary(rows) {
  const by = (s) => rows.filter((r) => r.status === s);
  return {
    active: by('active').length,
    kept: by('kept').length,
    broken: by('broken').length,
    lockedNow: by('active').reduce((s, r) => s + r.amount, 0),
    burned: by('broken').reduce((s, r) => s + r.amount * 0.9, 0),
  };
}

function pick(rows, contract, q) {
  const a = String(q.a || '').toLowerCase();
  const w = String(q.w || '').toLowerCase();
  if (a) {
    const mine = rows.filter((r) => r.token.toLowerCase() === a).sort((x, y) => y.id - x.id);
    const bond = mine.find((r) => r.status === 'active') || mine[0] || null;
    const creatorRows = bond ? rows.filter((r) => r.creator.toLowerCase() === bond.creator.toLowerCase()) : [];
    return { contract, bond, record: bond ? recordOf(creatorRows) : null };
  }
  if (w) {
    const mine = rows.filter((r) => r.creator.toLowerCase() === w);
    return { contract, bonds: mine, record: recordOf(mine) };
  }
  const order = { active: 0, broken: 1, kept: 2 };
  const sorted = rows.slice().sort((x, y) => (order[x.status] - order[y.status]) || (y.start - x.start));
  return { contract, summary: summary(rows), bonds: sorted.slice(0, 100) };
}

function recordOf(rows) {
  return {
    bonds: rows.length,
    kept: rows.filter((r) => r.status === 'kept').length,
    broken: rows.filter((r) => r.status === 'broken').length,
    active: rows.filter((r) => r.status === 'active').length,
  };
}

module.exports = async function handler(req, res) {
  res.setHeader('access-control-allow-origin', '*');
  const q = req.query || {};
  if (q.a && !ADDR.test(String(q.a))) return res.status(400).json({ error: 'invalid token address' });
  if (q.w && !ADDR.test(String(q.w))) return res.status(400).json({ error: 'invalid wallet address' });

  if (!ADDR.test(CONTRACT)) {
    if (q.demo === '1' && !process.env.VERCEL) return res.status(200).json(demo(q));
    res.setHeader('cache-control', 'public, s-maxage=300');
    return res.status(200).json({ contract: { enabled: false } });
  }

  // corto: el estado de una fianza puede cambiar en cualquier bloque
  res.setHeader('cache-control', 'public, s-maxage=15, stale-while-revalidate=30');
  try {
    const { bonds, paused } = await readAll();
    const now = Math.floor(Date.now() / 1000);
    const tokens = [...new Set(bonds.map((b) => b.token.toLowerCase()))].slice(0, 150);
    const infos = new Map();
    // pocas a la vez para no saturar a Pons
    for (let i = 0; i < tokens.length; i += 8) {
      const chunk = tokens.slice(i, i + 8);
      const got = await Promise.all(chunk.map(tokenInfo));
      chunk.forEach((t, j) => infos.set(t, got[j]));
    }
    const rows = bonds.map((b) => shape(b, infos.get(b.token.toLowerCase()), now));
    return res.status(200).json(pick(rows, contractInfo(paused), q));
  } catch (err) {
    return res.status(502).json({ error: String((err && err.message) || err) });
  }
};

module.exports._test = { decodeBonds, limitOf, units };
