'use strict';

/**
 * PONS PAYS — robots.txt y sitemap.xml con el dominio real.
 *   /robots.txt  -> /api/seo?f=robots
 *   /sitemap.xml -> /api/seo?f=sitemap
 *
 * Importante: /api/og (las imágenes al compartir) tiene que quedar permitido,
 * o X y otros no pueden leer la vista previa.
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

function origin(req) {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/$/, '');
  const host = String((req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || '');
  const local = /^(localhost|127\.)/.test(host);
  return (local ? 'http://' : 'https://') + host;
}

module.exports = async function handler(req, res) {
  const q = req.query || {};
  const site = origin(req);

  if (q.f === 'robots') {
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.setHeader('cache-control', 'public, s-maxage=86400');
    return res.status(200).send([
      'User-agent: *',
      'Allow: /',
      'Allow: /api/og',
      'Disallow: /api/',
      '',
      'Sitemap: ' + site + '/sitemap.xml',
      '',
    ].join('\n'));
  }

  // sitemap: páginas fijas + los tokens que más pagan
  const urls = ['/', '/explore', '/simulator', '/docs', '/extension', '/changes', '/privacy'];
  try {
    const lb = await callPons({ r: 'leaderboard', n: '25' });
    (lb.rows || []).forEach((r) => urls.push('/t/' + r.address));
  } catch (_) { /* solo las páginas fijas */ }
  const today = new Date().toISOString().slice(0, 10);
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((u) => '  <url><loc>' + site + u + '</loc><lastmod>' + today + '</lastmod></url>').join('\n') +
    '\n</urlset>\n';
  res.setHeader('content-type', 'application/xml; charset=utf-8');
  res.setHeader('cache-control', 'public, s-maxage=3600');
  return res.status(200).send(xml);
};
