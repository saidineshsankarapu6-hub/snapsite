// Cloudflare Worker entry — serves the static Snapsite app AND the two API
// endpoints (AI proxy + Vercel deploy). Used when deployed via `wrangler deploy`
// with static assets. Mirrors functions/api/* (which are used on Pages).

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'POST' && url.pathname === '/api/ai-proxy') return aiProxy(request);
    if (request.method === 'POST' && url.pathname === '/api/deploy/vercel') return vercelDeploy(request);
    if (url.pathname.startsWith('/api/')) return json({ error: 'Unknown API route' }, 404);
    // everything else = static files (index.html, css, js, icons, ...)
    return env.ASSETS.fetch(request);
  },
};

// Forward an LLM chat request to a CORS-blocked provider (GitHub Models, Mistral).
async function aiProxy(request) {
  try {
    const { url, key, payload } = await request.json();
    if (!url || !payload) return json({ error: 'Missing url or payload.' }, 400);
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers['Authorization'] = `Bearer ${key}`; // Gemini passes key in the URL instead
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
    return new Response(r.body, { status: r.status, headers: { 'Content-Type': r.headers.get('content-type') || 'application/json' } });
  } catch (e) {
    return json({ error: e.message }, 502);
  }
}

// Deploy a generated site to the user's Vercel (BYO token).
async function vercelDeploy(request) {
  try {
    const { token, name, files } = await request.json();
    if (!token || !files) return json({ error: 'Missing token or files.' }, 400);
    const vfiles = Object.entries(files).map(([file, content]) => {
      if (typeof content === 'string' && content.startsWith('data:')) {
        const comma = content.indexOf(',');
        const meta = content.slice(5, comma);
        const payload = content.slice(comma + 1);
        if (/;base64/i.test(meta)) return { file, data: payload, encoding: 'base64' };
        return { file, data: decodeURIComponent(payload) };
      }
      return { file, data: content };
    });
    const safeName = (name || 'site').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 90) || 'site';
    const auth = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const r = await fetch('https://api.vercel.com/v13/deployments', {
      method: 'POST', headers: auth,
      body: JSON.stringify({ name: safeName, files: vfiles, projectSettings: { framework: null }, target: 'production' }),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return json({ error: data.error?.message || `Vercel error ${r.status}` }, r.status);
    if (data.projectId) {
      try {
        await fetch(`https://api.vercel.com/v9/projects/${data.projectId}`, {
          method: 'PATCH', headers: auth, body: JSON.stringify({ ssoProtection: null, passwordProtection: null }),
        });
      } catch (_) { /* best effort */ }
    }
    // data.url is the deployment URL — it resolves immediately. The production
    // alias can 404 until Vercel finishes building, so we return the reliable one.
    const aliases = Array.isArray(data.alias) ? data.alias : [];
    const pretty = aliases.find(a => !/-[a-z0-9]{9,}\.vercel\.app$/.test(a)) || null;
    return json({ url: 'https://' + data.url, prettyUrl: pretty ? 'https://' + pretty : null, id: data.id });
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
