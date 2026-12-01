'use strict';

// Pons Pays extension: service worker.
// Content scripts can't call ponspays.xyz directly (CORS from the page's origin),
// so they ask us and we fetch with the extension's host permission.

const API = 'https://www.ponspays.xyz/api/pons';
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const TTL = 40 * 1000; // same as the site's edge cache
const cache = new Map(); // address -> { at, data }

async function getToken(address) {
  const key = address.toLowerCase();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.data;

  const res = await fetch(API + '?r=token&a=' + key, { headers: { accept: 'application/json' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const data = await res.json();
  cache.set(key, { at: Date.now(), data });
  if (cache.size > 50) cache.delete(cache.keys().next().value);
  return data;
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || msg.type !== 'token' || !ADDR.test(msg.address || '')) return false;
  getToken(msg.address)
    .then((data) => reply({ ok: true, data }))
    .catch((err) => reply({ ok: false, error: String(err && err.message || err) }));
  return true; // async reply
});
