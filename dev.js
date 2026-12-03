'use strict';

/**
 * Servidor de desarrollo: sirve index.html y monta api/pons.js igual que Vercel.
 *   node dev.js  ->  http://localhost:8787
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

// .env.local (opcional): ANTHROPIC_API_KEY=... para probar el chat en local.
// Vercel no lo usa: allí la clave va en Settings → Environment Variables.
try {
  fs.readFileSync(path.join(__dirname, '.env.local'), 'utf8').split(/\r?\n/).forEach((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  });
} catch (_) { /* sin .env.local */ }

const handler = require('./api/pons.js');
const shareHandler = require('./api/share.js');
const chatHandler = require('./api/chat.js');
const ogHandler = require('./api/og.js');
const seoHandler = require('./api/seo.js');
const xpHandler = require('./api/xp.js');
const bondedHandler = require('./api/bonded.js');
const PORT = process.env.PORT || 8787;

function makeShim(req, res, query) {
  return {
    query,
    headers: req.headers,
    status(code) { res.statusCode = code; return this; },
    setHeader(k, v) { res.setHeader(k, v); },
    json(obj) {
      if (!res.getHeader('content-type')) res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(obj));
    },
    send(body) { res.end(body); },
    write(chunk) { return res.write(chunk); },
    end(chunk) { res.end(chunk); },
  };
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/robots.txt' || url.pathname === '/sitemap.xml') {
    const shim = makeShim(req, res, { f: url.pathname === '/robots.txt' ? 'robots' : 'sitemap' });
    try { await seoHandler(shim, shim); } catch (err) { res.statusCode = 500; res.end(String(err && err.message)); }
    return;
  }

  if (url.pathname === '/api/og') {
    const query = {};
    url.searchParams.forEach((v, k) => (query[k] = v));
    const shim = makeShim(req, res, query);
    try { await ogHandler(shim, shim); } catch (err) { res.statusCode = 500; res.end(String(err && err.message)); }
    return;
  }

  if (url.pathname === '/api/pons') {
    const query = {};
    url.searchParams.forEach((v, k) => (query[k] = v));
    const shim = makeShim(req, res, query);
    try {
      await handler(shim, shim);
    } catch (err) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: String(err && err.message) }));
    }
    return;
  }

  if (url.pathname === '/api/bonded') {
    const query = {};
    url.searchParams.forEach((v, k) => (query[k] = v));
    const shim = makeShim(req, res, query);
    try { await bondedHandler(shim, shim); } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: String(err && err.message) })); }
    return;
  }

  if (url.pathname === '/api/xp') {
    const query = {};
    url.searchParams.forEach((v, k) => (query[k] = v));
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 16e3) req.destroy(); });
    req.on('end', async () => {
      const shim = makeShim(req, res, query);
      shim.method = req.method;
      try { shim.body = raw ? JSON.parse(raw) : null; } catch (_) { shim.body = null; }
      try { await xpHandler(shim, shim); } catch (err) { res.statusCode = 500; res.end(JSON.stringify({ error: String(err && err.message) })); }
    });
    return;
  }

  if (url.pathname === '/api/chat') {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 64e3) req.destroy(); });
    req.on('end', async () => {
      const shim = makeShim(req, res, {});
      shim.method = req.method;
      try { shim.body = raw ? JSON.parse(raw) : null; } catch (_) { shim.body = null; }
      try {
        await chatHandler(shim, shim);
      } catch (err) {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: String(err && err.message) }));
      }
    });
    return;
  }

  // espejo de los rewrites de vercel.json: /t/0x… y /c/0x… -> api/share
  if (/^\/[tc]\/0x[0-9a-fA-F]{40}$/.test(url.pathname)) {
    const [, kind, addr] = url.pathname.match(/^\/([tc])\/(0x[0-9a-fA-F]{40})$/);
    const shim = makeShim(req, res, kind === 't' ? { t: addr } : { c: addr });
    try {
      await shareHandler(shim, shim);
    } catch (err) {
      res.statusCode = 500;
      res.end('share error: ' + String(err && err.message));
    }
    return;
  }

  // espejo del rewrite /simulator -> index.html
  const page = ['/', '/simulator', '/docs', '/how-it-works', '/methodology', '/explore', '/extension', '/privacy', '/xp', '/changes', '/bonded'].includes(url.pathname) || /^\/changes\/0x[0-9a-fA-F]{40}$/.test(url.pathname) ? 'index.html' : url.pathname;
  const file = path.join(__dirname, page);
  fs.readFile(file, (err, data) => {
    if (err) {
      res.statusCode = 404;
      return res.end('not found');
    }
    const ext = path.extname(file).toLowerCase();
    const types = {
      '.html': 'text/html; charset=utf-8',
      '.js': 'text/javascript; charset=utf-8',
      '.css': 'text/css; charset=utf-8',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.webp': 'image/webp',
      '.ico': 'image/x-icon',
      '.json': 'application/json',
      '.webmanifest': 'application/manifest+json',
      '.txt': 'text/plain; charset=utf-8',
      '.md': 'text/plain; charset=utf-8',
      '.zip': 'application/zip',
    };
    res.setHeader('content-type', types[ext] || 'application/octet-stream');
    res.end(data);
  });
});

server.listen(PORT, () => {
  console.log('pons-pays dev  ->  http://localhost:' + PORT);
});
