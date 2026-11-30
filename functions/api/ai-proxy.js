// Cloudflare Pages Function — POST /api/ai-proxy
// Forwards an LLM chat request to a provider that blocks browser CORS
// (GitHub Models, Mistral), using the USER's key. Streams the response back.

export async function onRequestPost({ request }) {
  try {
    const { url, key, payload } = await request.json();
    if (!url || !payload) {
      return new Response(JSON.stringify({ error: 'Missing url or payload.' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    }
    const headers = { 'Content-Type': 'application/json' };
    if (key) headers['Authorization'] = `Bearer ${key}`; // Gemini passes key in the URL instead
    const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(payload) });
    // Pass the (possibly streaming) response straight through.
    return new Response(r.body, {
      status: r.status,
      headers: { 'Content-Type': r.headers.get('content-type') || 'application/json' },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: e.message }), { status: 502, headers: { 'Content-Type': 'application/json' } });
  }
}
