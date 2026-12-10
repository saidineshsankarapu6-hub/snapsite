// ai.js — optional AI assistant, Bring-Your-Own-Key (BYOK).
// Supports Groq, Google Gemini, OpenRouter. Keys are the USER's own free keys.
// Keys are kept in sessionStorage by default (cleared when the tab closes);
// the user can opt into localStorage persistence with a clear warning.
// No key is ever hardcoded or sent anywhere except the chosen provider.

const SS = window.sessionStorage;
const LS = window.localStorage;

export const PROVIDERS = {
  groq: {
    label: 'Groq',
    signup: 'https://console.groq.com/keys',
    models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'qwen/qwen3-32b', 'llama-3.1-8b-instant'],
    defaultModel: 'openai/gpt-oss-120b',
    kind: 'openai',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
  },
  gemini: {
    label: 'Google Gemini',
    signup: 'https://aistudio.google.com/apikey',
    // Flash only — pro models have 0 free-tier quota (limit:0), so they always fail.
    models: ['gemini-3.8-flash', 'gemini-flash-latest'],
    defaultModel: 'gemini-3.8-flash',
    kind: 'gemini',
    proxy: true,
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/models',
  },
};

const K_PROVIDER = 'ps.ai.provider';
const K_MODEL = (p) => `ps.ai.model.${p}`;
const K_KEY = (p) => `ps.ai.key.${p}`;
const K_PERSIST = 'ps.ai.persist';

// One-time migration: drop Gemini model selections that don't work on the free
// tier — retired 1.x / 2.x models, and any "pro" model (0 free-tier quota) — so
// the current flash default is used instead.
(function migrateModels() {
  try {
    const m = localStorage.getItem(K_MODEL('gemini'));
    if (m && (/^gemini-(1|2)\./.test(m) || /pro/i.test(m))) localStorage.removeItem(K_MODEL('gemini'));
  } catch { /* ignore */ }
})();

export const ai = {
  getProvider() { const p = LS.getItem(K_PROVIDER) || SS.getItem(K_PROVIDER) || 'groq'; return PROVIDERS[p] ? p : 'groq'; },
  setProvider(p) { LS.setItem(K_PROVIDER, p); },
  getModel(p = ai.getProvider()) { return LS.getItem(K_MODEL(p)) || PROVIDERS[p]?.defaultModel || ''; },
  setModel(p, m) { LS.setItem(K_MODEL(p), m); },

  isPersisted() { return LS.getItem(K_PERSIST) === '1'; },
  setPersist(on) { LS.setItem(K_PERSIST, on ? '1' : '0'); },

  getKey(p = ai.getProvider()) {
    return (ai.isPersisted() ? LS.getItem(K_KEY(p)) : null) || SS.getItem(K_KEY(p)) || '';
  },
  setKey(p, key) {
    const store = ai.isPersisted() ? LS : SS;
    const other = ai.isPersisted() ? SS : LS;
    if (key) store.setItem(K_KEY(p), key); else store.removeItem(K_KEY(p));
    other.removeItem(K_KEY(p)); // avoid stale copy in the other store
  },
  clearKey(p = ai.getProvider()) { SS.removeItem(K_KEY(p)); LS.removeItem(K_KEY(p)); },
  hasKey(p = ai.getProvider()) { return !!ai.getKey(p); },

  // ---- Low level chat call. messages: [{role, content}].
  // Pass onToken(delta, full) to stream the reply (feels much faster). ----
  async chat(messages, { provider = ai.getProvider(), model = ai.getModel(provider), signal, temperature = 0.4, timeoutMs = 90000, onToken, images = [] } = {}) {
    const cfg = PROVIDERS[provider];
    if (!cfg) throw new Error('Unknown provider: ' + provider);
    const key = ai.getKey(provider);
    if (!key) throw new Error('No API key set for ' + cfg.label + '. Open AI settings to add your free key.');
    const stream = !!onToken;

    // Timeout that re-arms on every streamed chunk, so steady streams aren't killed.
    const ctrl = new AbortController();
    let timedOut = false, timer;
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs); };
    arm();
    if (signal) signal.addEventListener('abort', () => ctrl.abort(), { once: true });

    try {
      if (cfg.kind === 'openai') {
        // Attach images to the last user message (OpenAI-style vision).
        let outMessages = messages;
        if (images.length) {
          outMessages = messages.map(m => ({ ...m }));
          for (let i = outMessages.length - 1; i >= 0; i--) {
            if (outMessages[i].role === 'user') {
              outMessages[i].content = [
                { type: 'text', text: outMessages[i].content },
                ...images.map(url => ({ type: 'image_url', image_url: { url } })),
              ];
              break;
            }
          }
        }
        // Streaming through the proxy is unreliable for some providers, so proxied
        // providers (GitHub Models, Mistral) use a normal non-streamed response.
        const useStream = stream && !cfg.proxy;
        // Fit within the provider's per-minute token budget (Groq free = 8000 TPM total).
        const inputEst = Math.ceil(JSON.stringify(outMessages).length / 3.4);
        const tpmBudget = provider === 'groq' ? 7600 : 24000;
        const maxOut = Math.max(1200, Math.min(8000, tpmBudget - inputEst));
        const payload = { model, temperature, messages: outMessages, stream: useStream, max_tokens: maxOut };

        // Some providers (GitHub Models, Mistral) block direct browser calls (CORS),
        // so route them through our serverless proxy. CORS-friendly ones go direct.
        let target, headers, fetchBody;
        if (cfg.proxy) {
          target = '/api/ai-proxy';
          headers = { 'Content-Type': 'application/json' };
          fetchBody = JSON.stringify({ url: cfg.endpoint, key, payload });
        } else {
          target = cfg.endpoint;
          headers = { 'Content-Type': 'application/json', 'Authorization': `Bearer ${key}` };
          if (provider === 'openrouter') { headers['HTTP-Referer'] = location.origin; headers['X-Title'] = 'Snapsite'; }
          fetchBody = JSON.stringify(payload);
        }

        if (cfg.proxy && onToken) onToken('', ''); // keep the "thinking" indicator alive
        const res = await fetch(target, { method: 'POST', headers, signal: ctrl.signal, body: fetchBody });
        if (res.status === 404 && cfg.proxy) throw new Error(`${cfg.label} needs the proxy — run "node server.mjs" (not a plain static server).`);
        if (!res.ok) throw await providerError(res, cfg.label);
        if (useStream) return await readSSE(res, arm, (j) => j.choices?.[0]?.delta?.content || '', onToken);
        // Robust: some providers may return a bare string instead of JSON.
        const text = await res.text();
        try { return JSON.parse(text).choices?.[0]?.message?.content || ''; }
        catch { return text; }
      }

      if (cfg.kind === 'gemini') {
        const sys = messages.filter(m => m.role === 'system').map(m => m.content).join('\n\n');
        const contents = messages.filter(m => m.role !== 'system').map(m => ({
          role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }],
        }));
        // Attach images to the last user turn (Gemini inline_data vision).
        if (images.length && contents.length) {
          const lastUser = [...contents].reverse().find(c => c.role === 'user') || contents[contents.length - 1];
          for (const url of images) {
            const m = /^data:([^;]+);base64,(.*)$/s.exec(url);
            if (m) lastUser.parts.push({ inline_data: { mime_type: m[1], data: m[2] } });
          }
        }
        const body = { contents, generationConfig: { temperature, maxOutputTokens: 8192 } };
        if (sys) body.systemInstruction = { parts: [{ text: sys }] };

        // Some networks/browsers (often on mobile) block the direct call to
        // generativelanguage.googleapis.com. Route through our proxy so the
        // request is made server-side (the key stays in the URL, no CORS).
        if (cfg.proxy) {
          const geminiUrl = `${cfg.endpoint}/${model}:generateContent?key=${encodeURIComponent(key)}`;
          const res = await fetch('/api/ai-proxy', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal,
            body: JSON.stringify({ url: geminiUrl, key: '', payload: body }),
          });
          if (res.status === 404) throw new Error(`${cfg.label} needs the proxy — use the deployed app or run "node server.mjs".`);
          if (!res.ok) throw await providerError(res, cfg.label);
          const data = await res.json();
          return (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
        }

        const method = stream ? 'streamGenerateContent' : 'generateContent';
        const q = stream ? `alt=sse&key=${encodeURIComponent(key)}` : `key=${encodeURIComponent(key)}`;
        const res = await fetch(`${cfg.endpoint}/${model}:${method}?${q}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal, body: JSON.stringify(body),
        });
        if (!res.ok) throw await providerError(res, cfg.label);
        if (stream) return await readSSE(res, arm, (j) => (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join(''), onToken);
        const data = await res.json();
        return (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
      }

      throw new Error('Unsupported provider kind.');
    } catch (err) {
      if (timedOut) throw new Error(`${cfg.label}: timed out.`);
      if (err.name === 'AbortError' && signal?.aborted) throw err;
      if (err.name === 'TypeError') throw new Error(`${cfg.label}: network/CORS error — check your connection or key.`);
      throw err;
    } finally {
      clearTimeout(timer);
    }
  },

  async testConnection(opts = {}) {
    const txt = await ai.chat([{ role: 'user', content: 'Reply with the single word: OK' }], { ...opts, temperature: 0 });
    return /ok/i.test(txt);
  },

  // Ask the provider which models THIS key can use. Returns array of model ids.
  async listModels(provider = ai.getProvider()) {
    const cfg = PROVIDERS[provider];
    const key = ai.getKey(provider);
    if (!key) throw new Error('Add a key for ' + cfg.label + ' first.');
    if (cfg.proxy) return cfg.models.slice(); // CORS-blocked /models; use the built-in list

    if (cfg.kind === 'gemini') {
      const res = await fetch(`${cfg.endpoint}?key=${encodeURIComponent(key)}&pageSize=200`);
      if (!res.ok) throw await providerError(res, cfg.label);
      const d = await res.json();
      return (d.models || [])
        .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => m.name.replace(/^models\//, ''))
        .filter(id => !/embedding|aqa|imagen|veo|tts/i.test(id));
    }
    // OpenAI-compatible (Groq, OpenRouter)
    const base = cfg.endpoint.replace(/\/chat\/completions$/, '/models');
    const res = await fetch(base, { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) throw await providerError(res, cfg.label);
    const d = await res.json();
    return (d.data || []).map(m => m.id).filter(id => !/whisper|tts|guard|embed|vision-?guard/i.test(id)).sort();
  },

  // Preferred order of providers to try, limited to those that have a key.
  // The user's chosen provider goes first; the rest are automatic fallbacks.
  // Only Gemini + Groq participate in failover by default (the two free,
  // generous providers); OpenRouter is still usable if it's the active one.
  getFailoverOrder() {
    const primary = ai.getProvider();
    const pool = ['groq', 'gemini']; // failover pair
    const order = [];
    if (ai.hasKey(primary)) order.push(primary);
    for (const p of pool) if (p !== primary && ai.hasKey(p)) order.push(p);
    // include any other keyed provider last (e.g. openrouter)
    for (const p of Object.keys(PROVIDERS)) if (!order.includes(p) && ai.hasKey(p)) order.push(p);
    return order;
  },

  // ---- High level: generate or edit a whole site, returns {files, provider}.
  // Retries transient 5xx once per provider, then fails over. Streams if onToken set. ----
  async generateSite(userPrompt, currentFiles = null, opts = {}) {
    const { onAttempt, onFailover, onToken, signal, images = [], imageNote = '' } = opts;
    const order = ai.getFailoverOrder();
    if (!order.length) throw new Error('No AI key set. Add your free Gemini or Groq key in settings.');

    const messages = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: buildTask(userPrompt, currentFiles) + imageNote },
    ];

    // Build (provider, model) attempts. Gemini gets alternate models (so an
    // overloaded 503 model falls over to another backend). For image prompts we
    // use vision-capable models: Gemini first, then Groq's Llama-4 vision.
    const attempts = [];
    // Only FLASH models have free quota — pro models are limit:0 on the free tier,
    // so they always fail and just clutter the error list. Flash-only here.
    const addGemini = () => [...new Set([ai.getModel('gemini'), 'gemini-flash-latest', 'gemini-3.8-flash'])]
      .filter(m => /flash/i.test(m))
      .forEach(model => attempts.push({ provider: 'gemini', model }));

    if (images.length) {
      // vision-capable providers, in quality order
      if (ai.hasKey('gemini')) addGemini();
      if (ai.hasKey('groq')) {
        const discovered = await groqVisionModels();
        (discovered.length ? discovered : GROQ_VISION_FALLBACK).forEach(model => attempts.push({ provider: 'groq', model }));
      }
      if (!attempts.length) throw new Error('Attaching an image needs a vision key (Gemini or Groq). Add one in AI settings.');
    } else {
      for (const provider of order) {
        if (provider === 'gemini') addGemini();
        else attempts.push({ provider, model: ai.getModel(provider) });
      }
    }

    const errors = [];
    for (let i = 0; i < attempts.length; i++) {
      const { provider, model } = attempts[i];
      const label = `${PROVIDERS[provider].label} (${model})`;

      // One try per model; the attempts list itself provides resilience, so a
      // dead/overloaded model fails over immediately instead of stalling.
      let raw = null, netErr = null;
      try {
        onAttempt?.(provider, i);
        raw = await ai.chat(messages, { provider, model, signal, onToken, images, timeoutMs: images.length ? 90000 : 120000 });
      } catch (err) {
        if (err.name === 'AbortError' && signal?.aborted) throw err;
        netErr = err;
      }
      if (netErr) {
        // Auto-heal a renamed/removed model: fetch the real list, pick a valid one, retry once.
        const modelGone = /does not exist|no longer available|not found|unknown model|invalid model|\b404\b/i.test(netErr.message);
        if (modelGone && !attempts[i]._fixed) {
          try {
            const fresh = await ai.listModels(provider);
            const good = pickBestModel(fresh, model);
            if (good && good !== model) {
              ai.setModel(provider, good);
              attempts[i] = { provider, model: good, _fixed: true };
              i--; // retry this same attempt with the corrected model
              continue;
            }
          } catch { /* fall through to failover */ }
        }
        errors.push({ label, err: netErr });
        const next = attempts[i + 1]; if (next) onFailover?.(provider, next.provider, netErr);
        continue;
      }

      try {
        if (typeof console !== 'undefined') console.debug(`[AI reply · ${label}]\n${raw}`);
        const parsed = parseFiles(raw);
        return { ...parsed, provider };
      } catch (parseErr) {
        const snippet = (raw || '').trim().slice(0, 140).replace(/\s+/g, ' ') || '(empty reply)';
        errors.push({ label, err: new Error(`${parseErr.message} got: "${snippet}…"`) });
        const next = attempts[i + 1]; if (next) onFailover?.(provider, next.provider, parseErr);
      }
    }

    const summary = errors.map(e => `${e.label} → ${e.err.message}`).join('  |  ');
    throw new Error('All attempts failed. ' + summary);
  },
};

// Read a Server-Sent-Events stream; `extract(json)` returns the text delta.
async function readSSE(res, arm, extract, onToken) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '', full = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    arm();
    buf += dec.decode(value, { stream: true });
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, '').trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      let j; try { j = JSON.parse(payload); } catch { continue; }
      const piece = extract(j) || '';
      if (piece) { full += piece; try { onToken(piece, full); } catch { /* ignore */ } }
    }
  }
  return full;
}

const wait = (ms) => new Promise(r => setTimeout(r, ms));

// Pick a capable model from a provider's real list (prefers good coders).
function pickBestModel(list, avoid) {
  if (!Array.isArray(list) || !list.length) return null;
  const strong = list.find(m => m !== avoid && /versatile|70b|120b|gpt-oss|gpt-4o|gpt-4\.1|large-latest|codestral|maverick|scout|3\.\d-flash|flash-latest/i.test(m));
  return strong || list.find(m => m !== avoid && /flash|instant|mini|lite|8b|large/i.test(m)) || list.find(m => m !== avoid) || list[0];
}

// Discover Groq vision-capable models from the USER's account (cached per session).
// Groq's vision models are often Qwen/Muse/LLaVA — names without "vision" — so we
// match a broad set, strong indicators first, and let failover skip any that error.
const GROQ_VISION_FALLBACK = [
  'qwen/qwen3.8-27b', 'qwen/qwen3.6-27b', 'meta-models/muse-spark-open',
  'llama-3.2-90b-vision-preview', 'llama-3.2-11b-vision-preview',
];
let _groqVisionCache = null;
async function groqVisionModels() {
  if (_groqVisionCache) return _groqVisionCache;
  try {
    const all = await ai.listModels('groq');
    const strong = all.filter(m => /vision|vl\b|llava|pixtral|scout|maverick|llama-4|muse|spark/i.test(m));
    const maybe = all.filter(m => /qwen|gemma-?3|intern|maverick|scout/i.test(m) && !strong.includes(m) && !/gpt-oss|instant|guard|whisper/i.test(m));
    _groqVisionCache = [...strong, ...maybe].slice(0, 5);
  } catch {
    _groqVisionCache = [];
  }
  return _groqVisionCache;
}

function buildTask(userPrompt, currentFiles) {
  let task = `User request:\n${userPrompt}\n\n`;
  if (currentFiles) {
    const images = [];
    const textFiles = {};
    for (const [name, content] of Object.entries(currentFiles)) {
      if (typeof content === 'string' && content.startsWith('data:')) images.push(name);
      else textFiles[name] = content;
    }
    task += `Here are the CURRENT project files. Modify them to satisfy the request and return the FULL updated files:\n`;
    for (const [name, content] of Object.entries(textFiles)) task += `\n=== ${name} ===\n${content}\n`;
    if (images.length) {
      task += `\nThe project also contains these IMAGE files the user uploaded. Reference them by path (e.g. <img src="${images[0]}"> or CSS background url("${images[0]}")). Do NOT output their data, and do NOT create files for them:\n`
        + images.map(n => '- ' + n).join('\n') + '\n';
    }
  } else {
    task += `Create a new website from scratch.`;
  }
  return task;
}

const SYSTEM_PROMPT = `You are a senior product designer + front-end engineer. You build BEAUTIFUL, modern, production-quality websites using ONLY HTML, CSS and vanilla JavaScript — no frameworks or build tools (Google Fonts <link> tags are allowed).

DESIGN RECIPE — follow ALL of this so the result looks premium (NEVER output a plain/basic page):
- FONT: load a modern Google Font (Poppins, Space Grotesk, Sora, Inter or Outfit) via <link> and use it everywhere. Big headings: 2.5–4rem, font-weight 700–800, letter-spacing -0.02em.
- COLOUR: define a palette in :root CSS variables (rich background, one vivid accent). Use a tasteful GRADIENT — e.g. linear-gradient(135deg,#6366f1,#8b5cf6,#ec4899) or a theme-appropriate one — on the hero background, primary buttons, and some headings (background-clip:text for gradient text).
- HERO: full-width hero with a large bold headline, a one-line subheading, and 1–2 CTA buttons (border-radius 12px, padding .9rem 1.6rem, soft shadow, hover lift). Add a background image (https://picsum.photos/seed/UNIQUE/1600/900) with a dark overlay, or a gradient.
- LAYOUT: generous whitespace (sections padded 4–6rem vertically), centered containers max-width ~1100px, clear visual hierarchy.
- SECTIONS: include at least 4–5 real sections suited to the request — e.g. hero, features/services (cards), gallery/showcase, testimonials or about, and a styled footer.
- CARDS: elevated surfaces, border-radius 16px, soft box-shadow (0 10px 30px rgba(0,0,0,.12)), hover transform: translateY(-4px) with a transition.
- MOTION: smooth transitions on hover; add subtle fade/slide-in-on-scroll using a small IntersectionObserver in script.js.
- IMAGES: use https://picsum.photos/seed/<word>/800/600 for realistic photos (unique seed per image).
- Fully responsive (CSS grid/flex, mobile breakpoint). Semantic, accessible HTML.
- COMPLETE, working code — no "TODO", no "...", no omitted sections. Make it genuinely beautiful, like a top agency landing page.

Return the COMPLETE contents of every file using EXACTLY this format, and NOTHING else — no explanations, no markdown code fences:

===FILE: index.html===
<the full file here>
===FILE: style.css===
<the full file here>
===FILE: script.js===
<the full file here>

Strict rules:
- ALWAYS output ALL THREE files IN FULL every time: index.html, style.css, script.js.
- index.html MUST contain <link rel="stylesheet" href="style.css"> in <head> and <script src="script.js"></script> right before </body>.
- script.js MUST contain real, WORKING vanilla JavaScript for the interactivity (mobile nav toggle, IntersectionObserver scroll-in animations, form handling, sliders/tabs, smooth scroll, etc.) — NEVER leave it empty or trivial.
- ALWAYS return the full final contents of every file. Never use "..." or "rest of code unchanged". Finish every file completely — do not stop early.
- When modifying an existing project, output every file again with the changes applied.
- Mobile-first and responsive. Valid, working code.
- Do not wrap the files in JSON or code fences. Just the ===FILE: ...=== blocks.`;

// Robustly pull {files} out of the model's reply. Tries, in order:
// 1) our ===FILE: name=== markers, 2) JSON {files}, 3) ``` fenced blocks,
// 4) a bare HTML document.
export function parseFiles(raw) {
  const text = (raw || '').trim();

  // 1) ===FILE: name=== blocks (our requested format)
  let files = parseFileMarkers(text);
  if (Object.keys(files).length) return { files, notes: '' };

  // 2) JSON { "files": { ... } }
  const json = tryJson(text);
  if (json && json.files && typeof json.files === 'object') {
    const f = {};
    for (const [k, v] of Object.entries(json.files)) f[k] = typeof v === 'string' ? v : String(v);
    if (Object.keys(f).length) return { files: f, notes: json.notes || '' };
  }

  // 3) fenced code blocks labelled by filename/language
  files = extractFromFences(text);
  if (Object.keys(files).length) return { files, notes: '' };

  // 4) the reply is just an HTML document
  if (/^\s*(<!doctype html|<html[\s>]|<body[\s>])/i.test(text)) {
    return { files: { 'index.html': stripFences(text) }, notes: '' };
  }

  throw new Error('The AI reply was not in the expected format. Tap send again to retry.');
}

function parseFileMarkers(text) {
  const files = {};
  const re = /===\s*FILE:\s*([^\n=]+?)\s*===\s*\n?([\s\S]*?)(?=\n===\s*FILE:|\s*$)/g;
  let m;
  while ((m = re.exec(text))) {
    const name = m[1].trim().replace(/^\.?\//, '');
    const code = stripFences(m[2].replace(/\s+$/, ''));
    if (name) files[name] = code;
  }
  return files;
}

function stripFences(s) {
  return s.replace(/^\s*```[\w-]*\s*\n?/, '').replace(/\n?```\s*$/, '').trim();
}

function tryJson(s) {
  const clean = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/i, '').trim();
  try { return JSON.parse(clean); } catch { /* ignore */ }
  const a = clean.indexOf('{'), b = clean.lastIndexOf('}');
  if (a !== -1 && b > a) { try { return JSON.parse(clean.slice(a, b + 1)); } catch { /* ignore */ } }
  return null;
}

function extractFromFences(raw) {
  const files = {};
  const fence = /```(\w+)?\s*(?:\/\/\s*([^\n]+)\n)?([\s\S]*?)```/g;
  let m;
  while ((m = fence.exec(raw))) {
    const lang = (m[1] || '').toLowerCase();
    const label = (m[2] || '').trim().toLowerCase();
    const code = m[3];
    let name = label;
    if (!name) {
      if (lang === 'html') name = 'index.html';
      else if (lang === 'css') name = 'style.css';
      else if (lang === 'js' || lang === 'javascript') name = 'script.js';
    }
    if (name) files[name] = code.trim();
  }
  return files;
}

async function providerError(res, label) {
  let detail = '';
  try {
    const j = await res.json();
    detail = j.error?.message || j.error?.toString?.() || JSON.stringify(j.error || j);
  } catch { detail = await res.text().catch(() => ''); }

  if (res.status === 401 || res.status === 403) return new Error(`${label}: invalid or unauthorized API key.`);
  if (res.status === 429) return new Error(`${label}: rate limit / quota reached. Wait a moment or switch provider. ${detail}`.trim());
  if (res.status >= 500) return new Error(`${label}: provider server error (${res.status}). Try again shortly.`);
  return new Error(`${label} error ${res.status}: ${detail || res.statusText}`);
}
