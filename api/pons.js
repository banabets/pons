'use strict';

/**
 * PONS PAYS — proxy de datos
 *
 * La API de ponsfamily.com no manda cabeceras CORS, así que el navegador
 * no puede llamarla desde otro dominio. Esta función reenvía un conjunto
 * cerrado de rutas (allowlist) y calcula agregados que la API no expone.
 *
 * Rutas:
 *   ?r=analytics          -> totales del ecosistema
 *   ?r=token&a=0x...      -> registro completo de un token
 *   ?r=earnings&a=0x...   -> lo que el creador ha ganado de verdad
 *   ?r=candles&a=0x...    -> velas 1h (para el pico)
 *   ?r=identity&q=...     -> buscar creador por @usuario
 *   ?r=profile&a=0x...    -> perfil de un creador (wallet)
 *   ?r=leaderboard        -> ranking por ganancias reales del creador
 */

const BASE = 'https://ponsfamily.com';
const UA = 'Mozilla/5.0 (compatible; PonsPays/1.0; +https://ponsfamily.com)';
const ADDR = /^0x[0-9a-fA-F]{40}$/;

async function up(path) {
  const url = BASE + path;
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json' },
  });
  if (!res.ok) {
    const err = new Error('upstream ' + res.status + ' ' + path);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/** Promise.all con concurrencia acotada (no reventar el upstream). */
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const i = cursor++;
      if (i >= items.length) return;
      try {
        out[i] = await fn(items[i], i);
      } catch (err) {
        out[i] = null;
      }
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * El creador se lleva 0.70% del volumen (su parte del 1% de fee) más el
 * 100% de su creator tax. Si sabemos cuánto ganó y cuánto cobra, el
 * volumen sale despejado:
 *
 *     volumen = ganancias / (0.007 + tax)
 *
 * Es más fiable que el campo `volume` de /api/launches, que no cuadra
 * con las velas ni con las ganancias en tokens graduados.
 */
function deriveVolume(earned, taxBps, quoteUsd) {
  const rate = 0.007 + (Number(taxBps) || 0) / 10000;
  const volumeQuote = rate > 0 && Number.isFinite(earned) ? earned / rate : 0;
  return { volumeQuote, volumeUsd: volumeQuote * (quoteUsd || 1) };
}

/** Tipo de par según la API: equity → stock, stablecoin → stable, native → eth, resto → crypto. */
function pairClass(t) {
  const c = (t.quote && t.quote.assetClass) || '';
  if (c === 'equity') return 'stock';
  if (c === 'stablecoin') return 'stable';
  if (c === 'native') return 'eth';
  return 'crypto';
}

/** Ficha normalizada de un token con las métricas que nos interesan. */
function shape(t, earnings) {
  const earned = Number(earnings && earnings.quote) || 0;
  const quoteUsd = t.quoteUsd || 1;
  const v1 = t.protocol === 'v1';
  // En v1 no hay forma de sacar el volumen total: la fórmula 0.70% + tax es
  // de v2 y el campo volume de Pons ahí es solo de 24h. Mejor 0 + volumeKnown
  // false que un número engañoso.
  const { volumeQuote, volumeUsd } = v1
    ? { volumeQuote: 0, volumeUsd: 0 }
    : deriveVolume(earned, t.creatorTaxBps, quoteUsd);
  const days =
    t.graduatedAt && t.createdAt
      ? (t.graduatedAt - t.createdAt) / 86400
      : null;

  return {
    address: t.address,
    name: t.name,
    symbol: t.symbol,
    stage: t.stage,
    artwork: t.artwork || null,
    quoteSymbol: (t.quote && t.quote.symbol) || '?',
    pairClass: pairClass(t),
    creator: t.deployer,
    feeWallet: (t.fees && t.fees.creatorRecipient) || t.deployer,
    // "holders": el creador mandó sus fees a los holders (Pons: "Community earned"); él no se queda nada.
    feeRecipient: (t.fees && t.fees.recipient) === 'holders' ? 'holders' : 'creator',
    taxPct: (Number(t.creatorTaxBps) || 0) / 100,
    earned,
    // v2 sin registro de ganancias (token recién lanzado) = $0 de verdad, no "sin datos".
    // Solo v1 sin payouts legibles queda como "No data".
    earningsKnown: !!(earnings && earnings.quote != null) || t.protocol !== 'v1',
    protocol: t.protocol || null,
    volumeKnown: !v1,
    earnedUsd: earned * quoteUsd,
    volumeQuote,
    volumeUsd,
    // lo que dice la API, para poder contrastar en la metodología
    reportedVolumeUsd: t.volumeUsd || 0,
    trades: t.tradeCount || 0,
    marketCapUsd: t.marketCapUsd || 0,
    createdAt: t.createdAt || null,
    graduatedAt: t.graduatedAt || null,
    daysToGraduate: days,
    credits: (earnings && earnings.credits) || 0,
    payouts: (earnings && earnings.payouts) || null, // v1: cuántos pagos se sumaron
    socials: t.socials || {},
  };
}

/**
 * Lo que ganó el creador, en el mismo formato que ?view=creator-earnings.
 * Los tokens v1 no tienen esa vista (devuelve null): ahí Pons suma los pagos
 * de ?view=payouts, y hacemos lo mismo para que los números cuadren con su web.
 */
async function earningsFor(t) {
  if (t.protocol === 'v1') {
    try {
      const p = await up('/api/launches/' + t.address + '?view=payouts');
      if (!Array.isArray(p) || !p.length) return null;
      const quote = p.reduce((sum, x) => sum + (Number(x.quoteAmount) || 0), 0);
      return { quote, credits: 0, source: 'payouts', payouts: p.length };
    } catch (_) {
      return null;
    }
  }
  return up('/api/launches/' + t.address + '?view=creator-earnings');
}

async function tokenShape(address) {
  const t = await up('/api/launches/' + address);
  return shape(t, await earningsFor(t));
}

async function peakMultiple(address) {
  try {
    const data = await up(
      '/api/launches/' + address + '?view=candles&interval=1h&limit=1000'
    );
    const c = Array.isArray(data) ? data : (data && data.candles) || [];
    if (!c.length) return null;
    const first = Number(c[0].open) || 0;
    const high = Math.max.apply(null, c.map((x) => Number(x.high) || 0));
    if (!first || !high) return null;
    const vol = c.reduce((s, x) => s + (Number(x.volumeQuote) || 0), 0);

    // Serie para dibujar: cierre y volumen por vela.
    const points = c.map((x) => ({
      t: x.time,
      c: Number(Number(x.close).toPrecision(6)) || 0,
      v: Math.round((Number(x.volumeQuote) || 0) * 1000) / 1000,
    }));

    return {
      multiple: high / first,
      from: first,
      high,
      hours: c.length,
      candleVolume: vol,
      coversLaunch: c.length < 1000,
      points,
    };
  } catch (_) {
    return null;
  }
}

let LB_CACHE = { at: 0, data: null, all: null };
const LB_TTL = 5 * 60 * 1000;

async function leaderboard(limit) {
  if (LB_CACHE.data && Date.now() - LB_CACHE.at < LB_TTL) {
    return Object.assign({}, LB_CACHE.data, { rows: LB_CACHE.data.rows.slice(0, limit) });
  }

  const first = await up('/api/launches');
  let items = (first.items || []).slice(0, 40);

  // Una segunda página amplía la muestra: 80 tokens en vez de 40.
  if (first.nextCursor) {
    try {
      const second = await up('/api/launches?cursor=' + first.nextCursor);
      items = items.concat((second.items || []).slice(0, 40));
    } catch (_) {
      /* con una página alcanza */
    }
  }

  const rows = await mapLimit(items, 12, async (t) => {
    try {
      const e = await earningsFor(t);
      const s = shape(t, e);
      return {
        address: s.address,
        symbol: s.symbol,
        name: s.name,
        artwork: s.artwork,
        quoteSymbol: s.quoteSymbol,
        pairClass: s.pairClass,
        marketCapUsd: s.marketCapUsd,
        creator: s.creator,
        taxPct: s.taxPct,
        earned: s.earned,
        earnedUsd: s.earnedUsd,
        earningsKnown: s.earningsKnown,
        volumeUsd: s.volumeUsd,
        volumeKnown: s.volumeKnown,
        protocol: s.protocol,
        feeRecipient: s.feeRecipient,
        payouts: s.payouts,
        trades: s.trades,
        stage: s.stage,
      };
    } catch (_) {
      return null;
    }
  });

  // Top earners = lo que ganaron los creadores: fuera los tokens que pagan a sus holders.
  const clean = rows.filter((r) => r && r.feeRecipient !== 'holders').sort((a, b) => b.earnedUsd - a.earnedUsd);
  const out = {
    count: clean.length,
    totalUsd: clean.reduce((s, r) => s + r.earnedUsd, 0),
    rows: clean,
  };
  // all: la muestra completa (con los que pagan a holders), para "trending" por market cap
  LB_CACHE = { at: Date.now(), data: out, all: rows.filter(Boolean) };
  return Object.assign({}, out, { rows: out.rows.slice(0, limit) });
}

/** Lo más grande en Pons ahora (por market cap), con lo que ganó cada creador. Reusa la muestra del leaderboard. */
async function trending(limit) {
  await leaderboard(1); // llena LB_CACHE si hace falta
  const rows = (LB_CACHE.all || LB_CACHE.data.rows).slice().sort((a, b) => b.marketCapUsd - a.marketCapUsd);
  return { count: rows.length, rows: rows.slice(0, limit) };
}

async function profile(address) {
  const p = await up('/api/profile/' + address);
  // hasta 40 tokens: suficiente para ver el historial de un lanzador en serie
  const launches = (p.launches || []).slice(0, 40);
  const withEarnings = await mapLimit(launches, 6, async (t) => {
    try {
      const e = await earningsFor(t);
      return shape(t, e);
    } catch (_) {
      return shape(t, null);
    }
  });
  const rows = withEarnings.filter(Boolean).sort((a, b) => b.earnedUsd - a.earnedUsd);
  return {
    address: p.address || address,
    identity: p.identity || {},
    stats: p.stats || {},
    launches: rows,
    totalEarnedUsd: rows.reduce((s, r) => s + (r.feeRecipient === 'holders' ? 0 : r.earnedUsd), 0),
  };
}

async function feed(limit) {
  const data = await up('/api/launches?sort=newest');
  const items = (data.items || []).slice(0, limit);

  // Historial del creador: una sola llamada por lote de 20 direcciones.
  const addrs = Array.from(new Set(items.map((t) => t.deployer).filter(Boolean)));
  const dep = {};
  for (let i = 0; i < addrs.length; i += 20) {
    try {
      const d = await up('/api/deployers?addresses=' + addrs.slice(i, i + 20).join(','));
      Object.assign(dep, d.deployers || {});
    } catch (_) {
      /* sin historial: la fila se muestra igual */
    }
  }

  return {
    rows: items.map((t) => {
      const key = String(t.deployer || '').toLowerCase();
      const h = dep[key] || dep[t.deployer] || null;
      return {
        address: t.address,
        symbol: t.symbol,
        name: t.name,
        artwork: t.artwork || null,
        quoteSymbol: (t.quote && t.quote.symbol) || '?',
        pairClass: pairClass(t),
        stage: t.stage,
        taxPct: (Number(t.creatorTaxBps) || 0) / 100,
        createdAt: t.createdAt || null,
        progress: t.progress || 0,
        marketCapUsd: t.marketCapUsd || 0,
        trades: t.tradeCount || 0,
        volumeUsd: t.volumeUsd || 0,
        creator: t.deployer,
        launches: h ? h.launches : null,
        graduated: h ? h.graduated : null,
      };
    }),
  };
}

/**
 * "What changed": qué se movió en un token en 1h / 24h / 7d contra el
 * período anterior. Pons no tiene agregados por ventana, así que se
 * calculan con los trades (50 por página, paginando hacia atrás hasta
 * ~8 días o hasta agotar el tiempo). coverH dice cuánto historial hay.
 */
async function changes(address) {
  const t = await up('/api/launches/' + address);
  const [earn, candles] = await Promise.all([
    earningsFor(t).catch(() => null),
    up('/api/launches/' + address + '?view=candles').catch(() => []),
  ]);
  const s = shape(t, earn);
  const q = Number(t.quoteUsd) || 0;
  const now = Math.floor(Date.now() / 1000);
  const WANT = now - 8 * 86400; // 7d + las 24h previas
  const t0 = Date.now();
  const trades = [];
  let cursor = null;
  for (let i = 0; i < 60 && Date.now() - t0 < 9000; i++) {
    const d = await up('/api/launches/' + address + '?view=trades' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    const items = (d && d.items) || [];
    trades.push(...items);
    cursor = d && d.nextCursor;
    if (!cursor || !items.length || items[items.length - 1].timestamp < WANT) break;
  }
  const exhausted = !cursor; // llegamos al primer trade del token
  const oldest = trades.length ? trades[trades.length - 1].timestamp : now;
  const coverH = exhausted ? Infinity : (now - oldest) / 3600;

  const usdOf = (x) => (Number(x.quoteAmount) || 0) * q;
  const inWin = (a, b) => trades.filter((x) => x.timestamp < now - a * 3600 && x.timestamp >= now - b * 3600);
  const stats = (w) => {
    let buyv = 0, sellv = 0, nb = 0, ns = 0;
    const who = new Set();
    for (const x of w) {
      who.add(x.trader);
      if (x.side === 'buy') { buyv += usdOf(x); nb++; } else { sellv += usdOf(x); ns++; }
    }
    return { n: w.length, vol: buyv + sellv, buyv, sellv, nb, ns, wallets: who.size };
  };
  const priceNow = trades.length ? trades[0].price * q : Number(t.priceUsd) || 0;
  const priceAt = (h) => {
    const x = trades.find((y) => y.timestamp <= now - h * 3600);
    return x ? x.price * q : exhausted && trades.length ? trades[trades.length - 1].price * q : null;
  };
  const rate = s.protocol === 'v1' ? 0 : 0.007 + s.taxPct / 100;
  const win = {};
  for (const [key, h] of [['1h', 1], ['24h', 24], ['7d', 168]]) {
    const w = inWin(0, h);
    const before = new Set(trades.filter((x) => x.timestamp < now - h * 3600).map((x) => x.trader));
    const net = new Map();
    for (const x of w) net.set(x.trader, (net.get(x.trader) || 0) + usdOf(x) * (x.side === 'buy' ? 1 : -1));
    const ranked = [...net.entries()].sort((a, b) => b[1] - a[1]);
    win[key] = {
      full: coverH >= h,
      cur: stats(w),
      prev: coverH >= 2 * h ? stats(inWin(h, 2 * h)) : null,
      p0: priceAt(h),
      newWallets: [...new Set(w.map((x) => x.trader))].filter((a) => !before.has(a)).length,
      big: [...w].sort((a, b) => usdOf(b) - usdOf(a)).slice(0, 4).map((x) => ({ side: x.side, usd: usdOf(x), who: x.trader, at: x.timestamp })),
      buyers: ranked.filter((r) => r[1] > 0).slice(0, 2).map(([who, usd]) => ({ who, usd })),
      sellers: ranked.filter((r) => r[1] < 0).reverse().slice(0, 2).map(([who, usd]) => ({ who, usd })),
      earned: rate * stats(w).vol,
    };
  }
  const creatorAddrs = new Set([t.deployer, t.fees && t.fees.creatorRecipient].filter(Boolean).map((a) => a.toLowerCase()));
  const ct = trades.filter((x) => creatorAddrs.has(String(x.trader).toLowerCase()));
  const c = Array.isArray(candles) ? candles : [];
  const c7 = c.filter((x) => x.time >= now - 7 * 86400);
  return {
    token: s,
    priceUsd: priceNow,
    quoteUsd: q,
    coverH: Number.isFinite(coverH) ? coverH : null,
    tradesScanned: trades.length,
    creator: {
      address: t.deployer,
      trades: ct.length,
      sold: ct.filter((x) => x.side === 'sell').reduce((a, x) => a + usdOf(x), 0),
      bought: ct.filter((x) => x.side === 'buy').reduce((a, x) => a + usdOf(x), 0),
    },
    hi7: c7.length ? Math.max(...c7.map((x) => x.high)) * q : null,
    lo7: c7.length ? Math.min(...c7.map((x) => x.low)) * q : null,
    candles: c.map((x) => ({ t: x.time, p: Number((x.close * q).toPrecision(6)) })),
    recent: trades.filter((x) => x.timestamp >= now - 3600).map((x) => ({ t: x.timestamp, p: Number((x.price * q).toPrecision(6)) })).reverse(),
    win,
    at: now,
  };
}

module.exports = async function handler(req, res) {
  res.setHeader('access-control-allow-origin', '*');

  const q = req.query || {};
  const route = String(q.r || '');
  const a = String(q.a || '');

  // Cache en el borde: protege al upstream y hace la página instantánea.
  const cacheFor = (s) =>
    res.setHeader('cache-control', 'public, s-maxage=' + s + ', stale-while-revalidate=' + s * 2);

  try {
    switch (route) {
      case 'analytics': {
        cacheFor(120);
        const d = await up('/api/analytics');
        return res.status(200).json({
          earnings: d.earnings,
          indexer: d.indexer,
          today: d.today,
          traders: d.traders && d.traders.windows,
          milestones: d.milestones,
          months: d.months,
          // serie diaria: el histórico que la web no muestra
          series: (d.series || []).map((x) => ({
            t: x.timestamp,
            volume: x.volumeUsd,
            fees: x.feesUsd,
            launches: x.launches,
            trades: x.trades,
          })),
          generatedAt: d.generatedAt,
        });
      }

      case 'token': {
        if (!ADDR.test(a)) return res.status(400).json({ error: 'invalid address' });
        cacheFor(40);
        const s = await tokenShape(a);
        const peak = await peakMultiple(a);
        let history = null;
        try {
          const d = await up('/api/deployers?addresses=' + s.creator);
          history = (d.deployers || {})[String(s.creator).toLowerCase()] || null;
        } catch (_) {
          /* sin historial */
        }
        return res.status(200).json({ token: s, peak, creatorHistory: history });
      }

      case 'changes': {
        if (!ADDR.test(a)) return res.status(400).json({ error: 'invalid address' });
        cacheFor(60);
        return res.status(200).json(await changes(a.toLowerCase()));
      }

      case 'earnings': {
        if (!ADDR.test(a)) return res.status(400).json({ error: 'invalid address' });
        cacheFor(40);
        return res.status(200).json(await up('/api/launches/' + a + '?view=creator-earnings'));
      }

      case 'candles': {
        if (!ADDR.test(a)) return res.status(400).json({ error: 'invalid address' });
        cacheFor(60);
        return res.status(200).json(await peakMultiple(a));
      }

      case 'identity': {
        const term = String(q.q || '').slice(0, 60);
        if (!term) return res.status(400).json({ error: 'missing q' });
        cacheFor(60);
        return res.status(200).json(await up('/api/identities?q=' + encodeURIComponent(term)));
      }

      case 'profile': {
        if (!ADDR.test(a)) return res.status(400).json({ error: 'invalid address' });
        cacheFor(40);
        return res.status(200).json(await profile(a));
      }

      case 'leaderboard': {
        cacheFor(300);
        const n = Math.min(Math.max(parseInt(q.n, 10) || 15, 1), 80); // la muestra es de 80
        return res.status(200).json(await leaderboard(n));
      }

      case 'search': {
        // buscar tokens por nombre o ticker (la API de Pons acepta ?q=)
        const term = String(q.q || '').trim().slice(0, 40);
        if (!term) return res.status(400).json({ error: 'missing q' });
        cacheFor(60);
        const d = await up('/api/launches?q=' + encodeURIComponent(term));
        return res.status(200).json({
          rows: (d.items || []).slice(0, 10).map((t) => ({
            address: t.address,
            symbol: t.symbol,
            name: t.name,
            artwork: t.artwork || null,
            quoteSymbol: (t.quote && t.quote.symbol) || '?',
            pairClass: pairClass(t),
            stage: t.stage,
            marketCapUsd: t.marketCapUsd || 0,
            trades: t.tradeCount || 0,
            createdAt: t.createdAt || null,
            creator: t.deployer,
          })),
        });
      }

      case 'trending': {
        cacheFor(300);
        const n = Math.min(Math.max(parseInt(q.n, 10) || 10, 1), 80);
        return res.status(200).json(await trending(n));
      }

      case 'feed': {
        cacheFor(45);
        const n = Math.min(Math.max(parseInt(q.n, 10) || 20, 1), 40);
        return res.status(200).json(await feed(n));
      }

      case 'art': {
        const src = String(q.src || '').slice(0, 300);
        const m = src.match(/(baf[a-z0-9]{20,})/i) || src.match(/(Qm[1-9A-HJ-NP-Za-km-z]{40,})/);
        if (!m) return res.status(400).json({ error: 'bad artwork' });
        const img = await fetch(
          'https://dbk-vercel.vercel.app/api/ipfs/content/' + m[1] + '?variant=compact',
          { headers: { 'user-agent': UA } }
        );
        if (!img.ok) return res.status(404).json({ error: 'artwork unavailable' });
        const buf = Buffer.from(await img.arrayBuffer());
        res.setHeader('content-type', img.headers.get('content-type') || 'image/webp');
        res.setHeader('cache-control', 'public, s-maxage=604800, stale-while-revalidate=86400, immutable');
        return res.status(200).send(buf);
      }

      default:
        return res.status(404).json({ error: 'unknown route', routes: [
          'analytics', 'token', 'earnings', 'candles', 'identity', 'profile', 'leaderboard', 'trending', 'search', 'feed', 'art',
        ] });
    }
  } catch (err) {
    if (err && err.status === 404) {
      res.setHeader('cache-control', 'public, s-maxage=60');
      return res.status(404).json({ error: 'Pons has nothing at this address.' });
    }
    return res.status(502).json({ error: "Pons isn't responding right now. Try again in a minute.", detail: String(err && err.message) });
  }
};
