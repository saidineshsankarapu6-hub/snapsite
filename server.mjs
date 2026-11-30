// server.mjs — local dev server WITH the deploy proxy.
// Run:  node server.mjs   → http://localhost:8080
//
// It serves the static app AND exposes POST /api/deploy/vercel, which forwards
// a deployment to Vercel's API using the USER's own token (passed from the
// browser). The proxy exists only because browsers can't call api.vercel.com
// directly (CORS). It stores no secret of its own.
//
// In production the same endpoint is provided by functions/api/deploy/vercel.js
// on Cloudflare Pages, so the app behaves identically once deployed.

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '');
const PORT = process.env.PORT || 8080;

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8',
};

const server = createServer(async (req, res) => {
  try {
    const url = req.url.split('?')[0];

    if (req.method === 'POST' && url === '/api/deploy/vercel') return handleVercel(req, res);
    if (req.method === 'POST' && url === '/api/ai-proxy') return handleAiProxy(req, res);
    if (req.method === 'POST' && url.startsWith('/api/')) return sendJson(res, 404, { error: 'Unknown API route' });

    // static files
    let p = decodeURIComponent(url);
    if (p === '/' || p === '') p = '/index.html';
    const file = normalize(join(ROOT, p));
    if (!file.startsWith(ROOT + sep) && file !== ROOT) { res.writeHead(403); return res.end('Forbidden'); }

    const data = await readFile(file);
    res.writeHead(200, {
      'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
  }
});

async function handleVercel(req, res) {
  try {
    const { token, name, files } = JSON.parse(await readBody(req));
    if (!token || !files) return sendJson(res, 400, { error: 'Missing token or files.' });
    const result = await vercelDeploy(token, name, files);
    return sendJson(res, result.ok ? 200 : (result.status || 502), result.body);
  } catch (e) {
    return sendJson(res, 500, { error: e.message });
  }
}

// Forward an LLM chat request to a provider that blocks browser CORS
// (GitHub Models, Mistral). Streams the response straight back.
async function handleAiProxy(req, res) {
  try {
    const { url, key, payload } = JSON.parse(await readBody(req));
    if (!url || !payload) return sendJson(res, 400, { error: 'Missing url or payload.' });
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers['Authorization'] = `Bearer ${key}`; // Gemini passes key in the URL instead
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
    res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json' });
    if (r.body) {
      const reader = r.body.getReader();
      for (;;) { const { done, value } = await reader.read(); if (done) break; res.write(Buffer.from(value)); }
    }
    res.end();
  } catch (e) {
    sendJson(res, 502, { error: e.message });
  }
}

// Shared Vercel deploy logic (mirrored in the Cloudflare function).
export async function vercelDeploy(token, name, files) {
  const vfiles = toVercelFiles(files);
  const safeName = (name || 'site').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 90) || 'site';
  const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

  const r = await fetch('https://api.vercel.com/v13/deployments', {
    method: 'POST', headers: auth,
    body: JSON.stringify({ name: safeName, files: vfiles, projectSettings: { framework: null }, target: 'production' }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) return { ok: false, status: r.status, body: { error: data.error?.message || `Vercel error ${r.status}` } };

  // Make the site PUBLIC: turn off Vercel's deployment protection (the login wall).
  if (data.projectId) {
    try {
      await fetch(`https://api.vercel.com/v9/projects/${data.projectId}`, {
        method: 'PATCH', headers: auth, body: JSON.stringify({ ssoProtection: null, passwordProtection: null }),
      });
    } catch { /* best effort */ }
  }

  return { ok: true, body: { url: 'https://' + data.url, prettyUrl: publicUrl(data) ? 'https://' + publicUrl(data) : null, id: data.id } };
}

// Convert our file map to Vercel's inline format; data-URL assets go as base64.
function toVercelFiles(files) {
  return Object.entries(files).map(([file, content]) => {
    if (typeof content === 'string' && content.startsWith('data:')) {
      const comma = content.indexOf(',');
      const meta = content.slice(5, comma);
      const payload = content.slice(comma + 1);
      if (/;base64/i.test(meta)) return { file, data: payload, encoding: 'base64' };
      return { file, data: decodeURIComponent(payload) };
    }
    return { file, data: content };
  });
}

// The clean production alias, if present (may take a minute to go live).
function publicUrl(data) {
  const aliases = Array.isArray(data.alias) ? data.alias : [];
  return aliases.find(a => !/-[a-z0-9]{9,}\.vercel\.app$/.test(a)) || null;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
function sendJson(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

server.listen(PORT, () => {
  console.log(`\n  Snapsite  →  http://localhost:${PORT}\n  (Vercel one-click deploy is active on this server.)\n`);
});
