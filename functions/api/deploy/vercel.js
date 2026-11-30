// Cloudflare Pages Function — POST /api/deploy/vercel
// Production counterpart of the local server.mjs proxy. Forwards a deployment
// to Vercel using the USER's token (from the request body). No secret stored.
//
// Deploys with the app automatically when hosted on Cloudflare Pages.

export async function onRequestPost({ request }) {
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

    // Make the site PUBLIC: disable Vercel's deployment protection (the login wall).
    if (data.projectId) {
      try {
        await fetch(`https://api.vercel.com/v9/projects/${data.projectId}`, {
          method: 'PATCH', headers: auth, body: JSON.stringify({ ssoProtection: null, passwordProtection: null }),
        });
      } catch (_) { /* best effort */ }
    }

    const aliases = Array.isArray(data.alias) ? data.alias : [];
    const clean = aliases.find(a => !/-[a-z0-9]{9,}\.vercel\.app$/.test(a)) || aliases[0] || data.url;
    return json({ url: 'https://' + clean, deploymentUrl: 'https://' + data.url, id: data.id });
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json' } });
