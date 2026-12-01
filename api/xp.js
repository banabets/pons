'use strict';

/**
 * PONS PAYS — XP
 *
 *   GET  /api/xp                         -> { enabled }
 *   GET  /api/xp?nonce=1&address=0x…     -> { nonce, message }   (texto a firmar)
 *   POST /api/xp { action:"verify", nonce, signature }  -> { token, profile, gained }
 *   GET  /api/xp?me=1        (x-xp-token) -> { profile }
 *   POST /api/xp { action:"checkin" }  (x-xp-token)    -> { gained, profile }
 *   GET  /api/xp?board=1                 -> { week, rows }
 *
 * Las preguntas al chat suman XP dentro de api/chat.js (si llega x-xp-token).
 */

const xp = require('./_xp.js');

// límite simple por IP para pedir textos de firma (memoria de cada instancia)
const hits = new Map();
function limited(ip, max) {
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < 600e3);
  if (list.length >= max) return true;
  list.push(now); hits.set(ip, list);
  if (hits.size > 5000) hits.clear();
  return false;
}
const ipOf = (req) => String((req.headers && (req.headers['x-forwarded-for'] || req.headers['x-real-ip'])) || 'local').split(',')[0].trim();
const tokenOf = (req) => String((req.headers && req.headers['x-xp-token']) || '').trim();

module.exports = async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const q = req.query || {};
  if (!xp.enabled()) return res.status(200).json({ enabled: false });

  try {
    if (req.method === 'GET') {
      if (q.nonce) {
        const a = String(q.address || '');
        if (!xp.ADDR.test(a)) return res.status(400).json({ error: 'invalid address' });
        if (limited(ipOf(req), 20)) return res.status(429).json({ error: 'Too many tries. Wait a few minutes.' });
        const host = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '').replace(/:\d+$/, '');
        return res.status(200).json(await xp.makeNonce(a, host));
      }
      if (q.me) {
        const a = await xp.sessionAddress(tokenOf(req));
        if (!a) return res.status(401).json({ error: 'not signed in' });
        return res.status(200).json({ profile: await xp.profile(a) });
      }
      if (q.board) return res.status(200).json(await xp.board(Number(q.n) || 20));
      return res.status(200).json({ enabled: true, rules: xp.RULES, levels: xp.LEVELS });
    }

    if (req.method === 'POST') {
      let body = req.body;
      if (typeof body === 'string') { try { body = JSON.parse(body); } catch (_) { body = {}; } }
      body = body || {};
      if (body.action === 'verify') {
        const out = await xp.verifySignature(String(body.nonce || ''), String(body.signature || ''));
        if (out.error) return res.status(400).json(out);
        return res.status(200).json({ token: out.token, gained: out.gained, profile: await xp.profile(out.address) });
      }
      if (body.action === 'checkin') {
        const a = await xp.sessionAddress(tokenOf(req));
        if (!a) return res.status(401).json({ error: 'not signed in' });
        const c = await xp.checkin(a);
        return res.status(200).json({ gained: c.gained, profile: await xp.profile(a) });
      }
      return res.status(400).json({ error: 'unknown action' });
    }
    return res.status(405).json({ error: 'GET or POST' });
  } catch (err) {
    return res.status(502).json({ error: 'XP is unavailable right now.', detail: String((err && err.message) || err) });
  }
};
