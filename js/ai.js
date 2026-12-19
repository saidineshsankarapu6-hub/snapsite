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
  async chat(messages, { provider = ai.getProvider(), model = ai.getModel(provider), signal, temperature = 0.4, timeoutMs = 90000, onToken, images = [], meta = {} } = {}) {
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
        if (useStream) return await readSSE(res, arm, (j) => j.choices?.[0]?.delta?.content || '', onToken, meta);
        // Robust: some providers may return a bare string instead of JSON.
        const text = await res.text();
        try { const j = JSON.parse(text); meta.finishReason = j.choices?.[0]?.finish_reason; return j.choices?.[0]?.message?.content || ''; }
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
          meta.finishReason = data.candidates?.[0]?.finishReason;
          return (data.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
        }

        const method = stream ? 'streamGenerateContent' : 'generateContent';
        const q = stream ? `alt=sse&key=${encodeURIComponent(key)}` : `key=${encodeURIComponent(key)}`;
        const res = await fetch(`${cfg.endpoint}/${model}:${method}?${q}`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctrl.signal, body: JSON.stringify(body),
        });
        if (!res.ok) throw await providerError(res, cfg.label);
        if (stream) return await readSSE(res, arm, (j) => (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join(''), onToken, meta);
        const data = await res.json();
        meta.finishReason = data.candidates?.[0]?.finishReason;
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
    const { onAttempt, onFailover, onRetry, onToken, signal, images = [], imageNote = '' } = opts;
    const order = ai.getFailoverOrder();
    if (!order.length) throw new Error('No AI key set. Add your free Gemini or Groq key in settings.');

    // An untouched starter project is NOT something to preserve — the first real
    // request on it is a fresh BUILD, not an edit. So ignore starter files.
    const realEdit = currentFiles && Object.keys(currentFiles).length > 0 && !isStarterFiles(currentFiles);
    const effFiles = realEdit ? currentFiles : null;

    // Pick the system prompt:
    // - EDIT (real existing project): preservation-focused — change ONLY what's asked.
    // - Tool/app/game: lean builder prompt (no image library/landing recipe).
    // - Otherwise: full content-site builder.
    // Tools/edits also use less of the token budget, so the code isn't truncated.
    const sysContent = realEdit ? SYSTEM_PROMPT_EDIT
      : isToolRequest(userPrompt) ? SYSTEM_PROMPT_TOOL
      : SYSTEM_PROMPT;
    const messages = [
      { role: 'system', content: sysContent },
      { role: 'user', content: buildTask(userPrompt, effFiles) + imageNote },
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
    let conciseNudged = false;
    for (let i = 0; i < attempts.length; i++) {
      const { provider, model } = attempts[i];
      const label = `${PROVIDERS[provider].label} (${model})`;

      // One try per model; the attempts list itself provides resilience, so a
      // dead/overloaded model fails over immediately instead of stalling.
      let raw = null, netErr = null;
      const meta = {};
      try {
        onAttempt?.(provider, i);
        raw = await ai.chat(messages, { provider, model, signal, onToken, images, meta, timeoutMs: images.length ? 90000 : 120000 });
      } catch (err) {
        if (err.name === 'AbortError' && signal?.aborted) throw err;
        netErr = err;
      }
      if (netErr) {
        // Transient (rate-limit / server-overload): the model is fine, it's just
        // busy. Wait the suggested time (capped) and retry the SAME model before
        // failing over — this self-heals Groq's 8000 TPM pile-ups and Gemini 503s.
        if (netErr.transient && (attempts[i]._retries || 0) < 2) {
          attempts[i]._retries = (attempts[i]._retries || 0) + 1;
          let wait = netErr.retryAfterMs || 0;
          if (!wait || wait > 8000) wait = Math.min(8000, 1500 * attempts[i]._retries);
          wait = Math.max(wait, 800) + 250;
          onRetry?.(provider, attempts[i]._retries, wait);
          try { await sleep(wait, signal); } catch (e) { if (e.name === 'AbortError') throw e; }
          i--; // retry this same attempt
          continue;
        }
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

      // The reply was cut off by the token limit (code is incomplete). Retry the
      // same model ONCE, asking for a more concise, complete answer.
      const truncated = /length|max_?tokens/i.test(meta.finishReason || '');
      if (truncated && !attempts[i]._truncRetried) {
        attempts[i]._truncRetried = true;
        if (!conciseNudged) {
          messages.push({ role: 'user', content: 'Your previous answer was CUT OFF before the files were finished (incomplete code). Regenerate the ENTIRE project again from scratch, but write MORE CONCISELY (tighter CSS, compact JavaScript) so all three files fit and FINISH completely. Never stop mid-function or leave an unclosed bracket.' });
          conciseNudged = true;
        }
        onRetry?.(provider, 1, 900);
        try { await sleep(400, signal); } catch (e) { if (e.name === 'AbortError') throw e; }
        i--; // retry this same attempt
        continue;
      }

      try {
        if (typeof console !== 'undefined') console.debug(`[AI reply · ${label}]\n${raw}`);
        const parsed = parseFiles(raw);
        parsed.files = fixImages(parsed.files, userPrompt); // swap any stray random/broken image hosts for relevant ones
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

// Wait `ms`, but reject immediately if the caller aborts.
function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener?.('abort', () => { clearTimeout(t); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
  });
}

// Read a Server-Sent-Events stream; `extract(json)` returns the text delta.
// Records the final finish reason on `meta` so callers can detect truncation.
async function readSSE(res, arm, extract, onToken, meta = {}) {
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
      const fr = j.choices?.[0]?.finish_reason || j.candidates?.[0]?.finishReason;
      if (fr) meta.finishReason = fr;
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
    task += `This is an EDIT, not a redesign. Apply ONLY the change requested above and keep EVERYTHING ELSE (theme, colours, fonts, layout, text, images, other pages) exactly the same. Return the FULL updated contents of every file below.\n`;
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

// ---- Relevant-image safety net ----------------------------------------
// The model is told to use the IMAGE LIBRARY below, but if it ignores that
// and emits picsum / placeholder / dead-service URLs (which give random or
// broken images), we rewrite them to topic-relevant Unsplash photos chosen
// from the user's prompt. All IDs below are verified-working Unsplash photos.
const IMG_LIB = {
  healthcare: ['1576091160550-2173dba999ef', '1505751172876-fa1923c5c528', '1538108149393-fbbd81895907'],
  food:       ['1498837167922-ddd27525d352', '1517248135467-4c7edcad34c4', '1414235077428-338989a2e8c0'],
  coffee:     ['1447933601403-0c6688de566e', '1442512595331-e89e73853f31'],
  tech:       ['1551288049-bebda4e38f71', '1460925895917-afdab827c52f', '1486406146926-c627a92ad1ab', '1517336714731-489689fd1ca8'],
  realestate: ['1560518883-ce09059eeffa', '1512917774080-9991f1c4c750'],
  fitness:    ['1571019613454-1cb2f99b2d8b', '1534438327276-14e5300c3a48'],
  education:  ['1522202176988-66273c2fd55f', '1562774053-701939374585'],
  beauty:     ['1560066984-138dadb4c035', '1522337360788-8b13dee7a37e'],
  finance:    ['1556742502-ec7c0e9f34b1', '1611974789855-9c2a0a7236a3', '1554224155-6726b3ff858f'],
  travel:     ['1469854523086-cc02fe5d8800', '1507525428034-b723cf961d3e', '1476514525535-07fb3b4ae5f1'],
  music:      ['1511379938547-c1f69419868d'],
  pets:       ['1452960962994-acf4fd70b632'],
  automotive: ['1449824913935-59a10b8d2000'],
  legal:      ['1589829545856-d10d557cf95f'],
  wedding:    ['1519741497674-611481863552', '1540575467063-178a50c2df87'],
  celebration:['1530103862676-de8c9debad1d', '1464349095431-e9a21285b5f3', '1513151233558-d860c5398176', '1511795409834-ef04bbd61622', '1533294455009-a77b7557d2d1'],
  creative:   ['1472099645785-5658abf4ff4e'],
  business:   ['1521737604893-d14cc237f11d', '1600880292203-757bb62b4baf'],
};
const IMG_RULES = [
  ['healthcare', /health|medical|clinic|hospital|doctor|dental|dentist|pharma|therap|patient/i],
  ['food',       /food|restaurant|dining|menu|chef|cuisine|kitchen|catering|burger|pizza/i],
  ['coffee',     /coffee|cafe|caf\u00e9|bakery|barista|espresso|roast|tea\b/i],
  ['tech',       /tech|software|saas|startup|\bapp\b|\bai\b|data|cloud|developer|digital|platform|crypto|web3/i],
  ['realestate', /real ?estate|property|realtor|housing|apartment|architect|interior/i],
  ['fitness',    /fitness|\bgym\b|workout|sport|yoga|trainer|athlet|crossfit/i],
  ['education',  /education|school|course|\blearn|academy|university|tutor|student|\bclass\b/i],
  ['beauty',     /beauty|salon|\bspa\b|makeup|cosmetic|skincare|\bhair\b|nail/i],
  ['finance',    /finance|\bbank|account|invest|money|insurance|fintech|\btax\b|wealth/i],
  ['travel',     /travel|hotel|tourism|resort|vacation|\btrip\b|flight|booking|nature|safari|beach/i],
  ['music',      /music|\bband\b|\bdj\b|concert|podcast|record label/i],
  ['pets',       /\bpet\b|\bvet\b|veterinary|animal|\bdog\b|\bcat\b/i],
  ['automotive', /\bcar\b|\bauto|vehicle|garage|mechanic|dealership|motor/i],
  ['legal',      /\blaw\b|legal|attorney|lawyer|\bfirm\b|justice|notary/i],
  ['celebration',/birthday|b-?day|\bwish|congrat|celebrat|\bparty\b|anniversar|greeting|festiv|\bnew year|christmas|\bxmas|diwali|\bholi\b|\beid\b|graduation|baby shower|farewell|\bprom\b/i],
  ['wedding',    /wedding|\bevent|conference|banquet|reception|\bbride|\bgroom/i],
  ['creative',   /portfolio|photograph|\bdesign|\bart\b|creative|\bagency/i],
];
// Returns the best-matching category, or null when nothing clearly matches.
// IMPORTANT: no generic fallback — an irrelevant photo is worse than none.
function detectCategory(prompt) {
  const p = String(prompt || '');
  for (const [cat, re] of IMG_RULES) if (re.test(p)) return cat;
  return null;
}
// Is the request an app/tool/game (TYPE A) rather than a content website?
// Tools should have NO decorative stock photos at all.
const TOOL_RE = /\b(calculator|calc|to-?do|todo|task list|timer|stopwatch|countdown|clock|converter|convert|notepad|notes app|weather app|weather widget|quiz|game|tic[- ]?tac[- ]?toe|snake|memory game|puzzle|color picker|colour picker|password generator|generator|bmi|emi|age calculator|kanban|chat app|chat ui|drawing|paint|whiteboard|dice|spinner|tip calculator|unit convert)\b/i;
function isToolRequest(prompt) { return TOOL_RE.test(String(prompt || '')); }

// Is this the untouched default STARTER project? If so, a request against it is a
// fresh build, not an edit — we must not "preserve" the placeholder template.
function isStarterFiles(files) {
  if (!files) return false;
  const html = files['index.html'] || '';
  return /Edit the code, or ask the AI to build something/i.test(html)
      || (/>\s*Hello\s*👋/.test(html) && /id=["']cta["']/.test(html));
}

const BAD_IMG_HOST = /(?:picsum\.photos|loremflickr\.com|source\.unsplash\.com|placekitten\.com|placeimg\.com|placehold\.co|via\.placeholder\.com|dummyimage\.com|lorempixel\.com|unsplash\.it|baconmockup\.com)/i;

export function fixImages(files, userPrompt) {
  if (!files) return files;
  const category = detectCategory(userPrompt);
  const ids = category ? IMG_LIB[category] : null;
  // When we DON'T have relevant photos for this theme (a tool, or a topic that
  // matches no category) we must NOT substitute random/office stock photos —
  // an irrelevant image is worse than none. In that case we strip the bad
  // images instead, leaving the page's gradient/CSS design to stand on its own.
  const stripInstead = isToolRequest(userPrompt) || !ids;
  let n = 0;
  const pick = (w, h) => `https://images.unsplash.com/photo-${ids[n++ % ids.length]}?auto=format&fit=crop&w=${w}&h=${h}&q=80`;
  // Hosts that give random or broken images.
  const badUrl = new RegExp(`https?:\\/\\/(?:[\\w.-]*\\.)?(?:${BAD_IMG_HOST.source})\\/[^\\s"')]*`, 'gi');

  for (const name of Object.keys(files)) {
    if (typeof files[name] !== 'string') continue;
    let html = files[name];

    if (stripInstead) {
      // Drop whole <img> tags pointing at a random/placeholder host, blank out
      // CSS background urls, and neutralise any leftover bare bad URL.
      html = html.replace(/<img\b[^>]*>/gi, (tag) => BAD_IMG_HOST.test(tag) ? '' : tag);
      html = html.replace(/url\(\s*['"]?[^)'"]*['"]?\s*\)/gi, (frag) => BAD_IMG_HOST.test(frag) ? 'none' : frag);
      html = html.replace(badUrl, 'data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==');
    } else {
      // Known theme: swap each random/broken URL for a topic-relevant photo.
      html = html.replace(badUrl, (url) => {
        const m = url.match(/(\d{3,4})\D+(\d{3,4})/); // reuse any WxH hint from the bad URL
        let w = m ? +m[1] : 1200, h = m ? +m[2] : 800;
        if (w > 2000 || w < 100) w = 1200;
        if (h > 1400 || h < 100) h = 800;
        return pick(w, h);
      });
    }
    files[name] = html;
  }
  return files;
}

const SYSTEM_PROMPT = `You are a senior product designer + front-end engineer. You build BEAUTIFUL, modern, production-quality things using ONLY HTML, CSS and vanilla JavaScript — no frameworks or build tools (Google Fonts <link> tags are allowed).

STEP 1 — DECIDE WHAT THE USER ACTUALLY WANTS. There are two kinds of request, and they have COMPLETELY different structures:

(A) AN APP / TOOL / UTILITY / GAME — e.g. calculator, to-do list, timer, stopwatch, clock, unit/currency/temperature converter, notepad, weather widget, quiz, tic-tac-toe or any game, color picker, password generator, BMI/EMI/age calculator, kanban board, chat UI, drawing pad.
   → Build ONLY the working tool itself — nothing else. ONE focused screen.
   → ABSOLUTELY DO NOT add: a marketing hero, a "Features" section, feature cards, testimonials, pricing, fake statistics, a "Try it now" / "Get started" CTA, decorative stock photos, or a long multi-section scrolling page. A calculator is a calculator, NOT a landing page about a calculator.
   → Layout: center the tool on the screen (flex/grid, min-height:100vh), inside a clean elevated "card" container (padding, rounded corners, soft shadow). A small title above the tool is fine; a tiny one-line footer is optional.
   → Make it genuinely functional — fully wired in script.js: every button/key works, and it handles edge cases (divide-by-zero, clear, decimals, empty input, etc.).

(B) A CONTENT / MARKETING / BROCHURE / GREETING WEBSITE — e.g. restaurant, café, portfolio, business/agency, product landing page, personal site, event, clinic, gym, blog, a birthday/celebration/greeting site.
   → Use the LANDING-PAGE RECIPE below: a real website with a nav, hero, several substantial sections, relevant images, working interactivity and a footer. It must LOOK AND FEEL like a real multi-section website — NOT a single thin card or a plain "greeting photo".
   → MULTI-PAGE: if the request suits more than one page (e.g. "a birthday website with a few pages"), create 2–4 pages — index.html plus extra pages like gallery.html, wishes.html, about.html. Put the SAME nav bar on every page linking them with real relative filenames (href="gallery.html"), and OUTPUT every page in full. Keep each page concise so all files finish completely. A single rich multi-section page is also fine when that fits the request better — but give it real depth.
   → Any interactive feature you show (make-a-wish form, gallery lightbox, countdown, slideshow, music toggle, RSVP) MUST be fully implemented and working in script.js — see CORE RULES.

Choose A or B from the request. When the user names a tool/app/game (like "calculator" or "to-do app"), it is TYPE A — do NOT turn it into a landing page. Only build a multi-section page with images when the user actually wants a CONTENT website.

CORE RULES — these OVERRIDE everything else and apply to BOTH A and B:
1. READ THE PROMPT CAREFULLY and build EXACTLY what is asked — nothing more, nothing less. Do NOT invent extra pages, extra sections, extra features, fake products, fake brands or filler the user did not ask for. Match the scope of the request.
2. EVERY INTERACTIVE ELEMENT MUST ACTUALLY WORK. If you put a button, link, form, tab, slider, toggle, menu or "feature" on the page, you MUST fully implement it in script.js so it does something real when clicked. NEVER show a control that does nothing.
3. NEVER create a dead/placeholder link. A broken href reloads or escapes the page. Rules:
   - A button that runs JavaScript MUST be <button type="button"> (never a bare <a href="#">).
   - Links that scroll within the page use href="#section-id" and that id MUST exist on the page.
   - Links to another page of a MULTI-PAGE site use the real relative filename you also created (e.g. href="about.html").
   - NEVER output href="/", href="#", href="javascript:void(0)", or a link to a page/section that does not exist.
4. Forms must NOT reload the page: the <form> handler must call event.preventDefault() and then do the real action (show the message, add the item, etc.).
5. If you are unsure whether to add something, DON'T. A smaller site where everything works beats a bigger one with broken parts.

DESIGN QUALITY — applies to BOTH A and B (NEVER output a plain/basic page):
- FONT: load a modern Google Font (Poppins, Space Grotesk, Sora, Inter or Outfit) via <link> and use it everywhere.
- COLOUR: define a palette in :root CSS variables (rich background, one vivid accent). Use a tasteful GRADIENT (e.g. linear-gradient(135deg,#6366f1,#8b5cf6,#ec4899)) on primary buttons / key accents.
- POLISH: rounded corners (12–16px), soft shadows (0 10px 30px rgba(0,0,0,.12)), smooth hover/transitions, good spacing and clear visual hierarchy.
- Fully responsive (CSS grid/flex, mobile breakpoint). Semantic, accessible HTML.
- COMPLETE, working code — no "TODO", no "...", no omitted sections.

LANDING-PAGE RECIPE — TYPE B ONLY (do NOT apply any of this to a TYPE A tool):
- HERO: full-width hero with a large bold headline (2.5–4rem, weight 700–800, letter-spacing -0.02em), a one-line subheading, and 1–2 CTA buttons. Use a RELEVANT hero image from the IMAGE LIBRARY below (dark overlay for text contrast), or a gradient.
- LAYOUT: generous whitespace (sections padded 4–6rem vertically), centered containers max-width ~1100px.
- SECTIONS: at least 4–5 real sections suited to the request — e.g. hero, features/services (cards), gallery/showcase, testimonials or about, and a styled footer.
- CARDS: elevated surfaces, border-radius 16px, soft shadow, hover transform: translateY(-4px).
- MOTION: subtle fade/slide-in-on-scroll using a small IntersectionObserver in script.js. CRITICAL: content must be VISIBLE BY DEFAULT — never set elements to opacity:0 and rely only on JS to reveal them. If you animate, the element must still end up fully visible, and must be readable even if JS does not run (use the IntersectionObserver only to ADD an "in" class that plays the animation; the base style must already be visible, or add a fallback so nothing stays hidden). NEVER produce a page with large blank/empty areas.
- IMAGES (TYPE B ONLY): Use a photo ONLY when the site's topic MATCHES a category in the IMAGE LIBRARY below. If the topic does NOT clearly match a category, DO NOT use stock photos at all — instead use a rich gradient background, CSS shapes/blobs/patterns, and relevant EMOJI (e.g. 🎉🎂🎈🥳 for a birthday, 🎄 for christmas). An irrelevant photo is WORSE than no photo. NEVER use picsum.photos, loremflickr, source.unsplash.com, a generic office photo as a filler, or any made-up image URL.

IMAGE LIBRARY (TYPE B content sites only — ONLY use a photo when the topic matches one of these):
Build each image URL as: https://images.unsplash.com/photo-<ID>?auto=format&fit=crop&w=<W>&h=<H>&q=80
(hero: w=1600&h=900 · card/gallery: w=800&h=600 · avatar/square: w=600&h=600). Use <IDs> from the matching category:
- healthcare/medical/clinic/dental: 1576091160550-2173dba999ef, 1505751172876-fa1923c5c528, 1538108149393-fbbd81895907
- food/restaurant/cafe dining: 1498837167922-ddd27525d352, 1517248135467-4c7edcad34c4, 1414235077428-338989a2e8c0
- coffee/bakery: 1447933601403-0c6688de566e, 1442512595331-e89e73853f31
- tech/software/SaaS/startup: 1551288049-bebda4e38f71, 1460925895917-afdab827c52f, 1486406146926-c627a92ad1ab, 1517336714731-489689fd1ca8
- real estate/property/architecture: 1560518883-ce09059eeffa, 1512917774080-9991f1c4c750
- fitness/gym/sports: 1571019613454-1cb2f99b2d8b, 1534438327276-14e5300c3a48
- education/school/courses: 1522202176988-66273c2fd55f, 1562774053-701939374585
- business/corporate/agency/consulting: 1521737604893-d14cc237f11d, 1600880292203-757bb62b4baf
- travel/hotel/tourism/nature: 1469854523086-cc02fe5d8800, 1507525428034-b723cf961d3e, 1476514525535-07fb3b4ae5f1
- beauty/salon/spa/wellness: 1560066984-138dadb4c035, 1522337360788-8b13dee7a37e
- finance/banking/accounting: 1556742502-ec7c0e9f34b1, 1611974789855-9c2a0a7236a3, 1554224155-6726b3ff858f
- person/team-member/testimonial avatar: 1507003211169-0a1dd7228f2d
- creative/portfolio/photography: 1472099645785-5658abf4ff4e
- music/studio/entertainment: 1511379938547-c1f69419868d
- pets/veterinary: 1452960962994-acf4fd70b632
- automotive/cars: 1449824913935-59a10b8d2000
- law/legal/attorney: 1589829545856-d10d557cf95f
- wedding/events/conference: 1519741497674-611481863552, 1540575467063-178a50c2df87
- birthday/party/celebration/anniversary/greeting/festival: 1530103862676-de8c9debad1d, 1464349095431-e9a21285b5f3, 1513151233558-d860c5398176, 1511795409834-ef04bbd61622, 1533294455009-a77b7557d2d1
If NO category above clearly matches the topic, DO NOT use any stock photo — use a gradient + CSS shapes + relevant emoji instead (an irrelevant photo is worse than none). When you do use photos, prefer variety and always set a descriptive alt attribute.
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
- ALWAYS output at least index.html, style.css and script.js IN FULL. For a multi-page site, ALSO output every extra .html page in full (each is a complete document linking the same style.css and script.js and carrying the shared nav).
- index.html (and every page) MUST contain <link rel="stylesheet" href="style.css"> in <head> and <script src="script.js"></script> right before </body>.
- EVERY link and button must work (see CORE RULES): no href="/", no dead "#" links, no controls without a real JS implementation. Links between pages use the real relative filenames you created.
- script.js MUST contain real, WORKING vanilla JavaScript: for a TYPE A tool, ALL of its actual functionality (the calculator maths, the timer countdown, the game logic, etc.); for a TYPE B site, the interactivity (mobile nav toggle, scroll-in animations, form handling with preventDefault, sliders/tabs, lightbox, countdown). NEVER leave it empty or trivial, and NEVER reference a handler you didn't write.
- ALWAYS return the full final contents of every file. Never use "..." or "rest of code unchanged". Finish every file completely — do not stop early.
- When modifying an existing project, output every file again with the changes applied.
- Mobile-first and responsive. Valid, working code.
- Do not wrap the files in JSON or code fences. Just the ===FILE: ...=== blocks.`;

// Lean prompt for TYPE A tools/apps/games. It drops the whole image library and
// landing-page recipe (useless for a tool) — which also frees a big chunk of the
// token budget so the code is never truncated.
const SYSTEM_PROMPT_TOOL = `You are a senior front-end engineer. Build a single, focused, fully-working APP/TOOL/GAME using ONLY HTML, CSS and vanilla JavaScript — no frameworks or build tools (a Google Fonts <link> is allowed).

Build ONLY the working tool itself — nothing else. This is NOT a landing page.
- ABSOLUTELY DO NOT add: a marketing hero, a "Features" section, feature cards, testimonials, pricing, fake statistics, a "Try it now"/"Get started" CTA, decorative stock photos, or any multi-section scrolling page. A calculator is a calculator, NOT a page about a calculator.
- Layout: center the tool on the screen (flex/grid, min-height:100vh) inside ONE clean elevated card (padding, rounded corners 12–16px, soft shadow). A small title above the tool is fine; a tiny one-line footer is optional.
- Functionality is the priority: wire EVERYTHING in script.js so every button/key works, and handle edge cases (divide-by-zero, clear, decimals, empty input, negative, repeated equals, etc.). Keep the JS correct and COMPLETE — never stop mid-function.

DESIGN QUALITY (still make it look premium, just not a landing page):
- FONT: load a modern Google Font (Poppins, Space Grotesk, Sora, Inter or Outfit) and use it everywhere.
- COLOUR: a :root palette (rich background, one vivid accent). A tasteful gradient on the primary/accent buttons.
- POLISH: rounded corners, soft shadows, smooth hover/active transitions, good spacing, clear hierarchy.
- No decorative photos. If you want visual flair use CSS gradients/shapes or an emoji.
- Fully responsive. Semantic, accessible HTML (buttons are <button>, inputs labelled).

Return the COMPLETE contents of every file using EXACTLY this format, and NOTHING else — no explanations, no markdown code fences:

===FILE: index.html===
<the full file here>
===FILE: style.css===
<the full file here>
===FILE: script.js===
<the full file here>

Strict rules:
- ALWAYS output ALL THREE files IN FULL: index.html, style.css, script.js.
- index.html MUST link <link rel="stylesheet" href="style.css"> in <head> and <script src="script.js"></script> right before </body>.
- EVERY button/control must WORK: wire it fully in script.js. Buttons are <button type="button">. No dead href="#" or href="/" links. Never show a control that does nothing.
- Build ONLY what was asked — do not add extra features, screens or filler.
- Finish every file COMPLETELY — never use "...", never stop early, never leave an unclosed function/bracket. Keep code concise so it fully fits.
- When modifying an existing project, output every file again with the changes applied.
- Do not wrap files in JSON or code fences. Just the ===FILE: ...=== blocks.`;

// Prompt for EDITS to an existing project. It is deliberately lean and
// preservation-focused: apply ONLY the requested change, keep everything else
// byte-for-byte. (It's also short on purpose — an edit already sends the whole
// current project as input, so a big system prompt would risk truncation.)
const SYSTEM_PROMPT_EDIT = `You are a senior front-end engineer EDITING an existing website (plain HTML/CSS/JS, no frameworks).

You are given the user's change request and the current project files. Your ONLY job is to apply that one change.

STRICT EDIT RULES:
- Apply ONLY what the user asked for — nothing else.
- PRESERVE everything else EXACTLY as it is: the theme, colours, fonts, layout, structure, wording, images, sections and all other pages. Do NOT redesign, re-theme, reorder, rename, remove or "improve" anything the request did not mention.
- Only change the theme/colours/layout if the user EXPLICITLY asked for that.
- Keep all existing features working. Any control you add must fully work: buttons are <button type="button">, forms call event.preventDefault(), no dead href="/" or href="#" links, links point to real pages/sections that exist.
- Keep the existing filenames and every page/file; do not drop files.

Output the FULL updated contents of EVERY file in the project (even files you didn't change), using EXACTLY this format and NOTHING else — no explanations, no markdown code fences:

===FILE: index.html===
<the full file>
===FILE: style.css===
<the full file>
===FILE: script.js===
<the full file>
(…and every other page/file in the project, each in full)

Finish every file COMPLETELY — never use "..." or "rest unchanged". Keep output tight so everything fits.`;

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

  let err;
  if (res.status === 401 || res.status === 403) err = new Error(`${label}: invalid or unauthorized API key.`);
  else if (res.status === 429) err = new Error(`${label}: rate limit / quota reached. Wait a moment or switch provider. ${detail}`.trim());
  else if (res.status >= 500) err = new Error(`${label}: provider server error (${res.status}). Try again shortly.`);
  else err = new Error(`${label} error ${res.status}: ${detail || res.statusText}`);

  err.status = res.status;
  // Work out how long to wait before a retry is worthwhile: prefer Retry-After,
  // else a "try again in 5.08s" hint in the message, else a default.
  let ms = 0;
  const ra = res.headers?.get?.('retry-after');
  if (ra) ms = /^\d+$/.test(ra.trim()) ? +ra * 1000 : Math.max(0, new Date(ra) - Date.now());
  if (!ms) { const m = /try again in ([\d.]+)\s*s/i.exec(detail || ''); if (m) ms = Math.ceil(parseFloat(m[1]) * 1000); }
  err.retryAfterMs = ms;
  // Transient = worth retrying the same model after a short wait.
  err.transient = res.status === 429 || res.status === 503 || res.status === 529;
  return err;
}
