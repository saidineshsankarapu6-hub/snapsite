// app.js — main controller. Wires the dashboard, workspace navigation, AI panel
// (with Gemini↔Groq failover), editor, preview, deploy and settings together.

import { db } from './db.js';
import {
  state, onChange, openProject, createProject, closeProject, saveNow,
  replaceFiles, fileNames, addFile, renameFile, deleteFile, setActiveFile,
  newProject, getSaveError, addImageAsset,
} from './store.js';
import { ai, PROVIDERS } from './ai.js';
import { deploy, vercel } from './deploy.js';
import { initEditor, insertAtCursor } from './editor.js';
import { initPreview, run as runPreview, reset as resetPreview, setViewport, openFullscreen } from './preview.js';
import { exportZip, importZip } from './zipio.js';
import { $, $$, el, toast, escapeHtml, showDialog, confirmDialog, promptDialog } from './ui.js';

const views = ['ai', 'code', 'preview', 'deploy'];

// Selectable brand fonts and logo glyphs (user picks in Settings → Appearance).
const FONT_STACK = {
  grotesk: '"Space Grotesk", system-ui, sans-serif',
  inter: '"Inter", system-ui, sans-serif',
  poppins: '"Poppins", system-ui, sans-serif',
  sora: '"Sora", system-ui, sans-serif',
  outfit: '"Outfit", system-ui, sans-serif',
};
// Wordmark fonts for the "Snapsite" name — the picker shows the real word in each.
const WM_FONTS = {
  grotesk: '"Space Grotesk", sans-serif',
  poppins: '"Poppins", sans-serif',
  sora: '"Sora", sans-serif',
  outfit: '"Outfit", sans-serif',
  syne: '"Syne", sans-serif',
  unbounded: '"Unbounded", sans-serif',
  playfair: '"Playfair Display", serif',
  fraunces: '"Fraunces", serif',
  mono: '"Space Mono", monospace',
};

const GLYPHS = {
  monogram: '<path d="M32 17 C32 12 27 11 23 11 C17 11 15 16 19 19 C23 22 29 21 32 25 C35 29 33 37 25 37 C20 37 16 35 16 31" fill="none" stroke="#fff" stroke-width="5.2" stroke-linecap="round" stroke-linejoin="round"/>',
  bolt: '<path d="M27 7 L14 26 H21 L18 41 L34 20 H27 L30 7 Z" fill="#fff"/>',
  spark: '<path d="M24 8 C24.6 16.4 27.6 19.4 40 24 C27.6 28.6 24.6 31.6 24 40 C23.4 31.6 20.4 28.6 8 24 C20.4 19.4 23.4 16.4 24 8 Z" fill="#fff"/>',
  window: '<rect x="11" y="13" width="26" height="22" rx="4.5" fill="none" stroke="#fff" stroke-width="3"/><path d="M11 20 H37" stroke="#fff" stroke-width="3"/><circle cx="15.5" cy="16.5" r="1.3" fill="#fff"/>',
};

// Brand logo marks for the tools (inline SVG, currentColor).
const BRAND = {
  github: '<svg class="brand-ico" viewBox="0 0 24 24"><path d="M12 .5C5.37.5 0 5.87 0 12.5c0 5.3 3.44 9.8 8.21 11.39.6.11.82-.26.82-.58 0-.29-.01-1.04-.02-2.05-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.83 2.8 1.3 3.49.99.11-.78.42-1.3.76-1.6-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.62-5.49 5.92.43.37.81 1.1.81 2.22 0 1.6-.01 2.9-.01 3.29 0 .32.22.7.83.58A12.01 12.01 0 0 0 24 12.5C24 5.87 18.63.5 12 .5z"/></svg>',
  vercel: '<svg class="brand-ico" viewBox="0 0 24 24"><path d="M12 3 22 20.5H2z"/></svg>',
  gemini: '<svg class="brand-ico" viewBox="0 0 24 24"><path d="M12 2c.35 4.9 3.6 8.15 8.5 8.5v1C15.6 11.85 12.35 15.1 12 20c-.35-4.9-3.6-8.15-8.5-8.5v-1C8.4 10.15 11.65 6.9 12 2z"/></svg>',
  mistral: '<svg class="brand-ico" viewBox="0 0 24 24"><rect x="3" y="4" width="4" height="4"/><rect x="10" y="4" width="4" height="4"/><rect x="17" y="4" width="4" height="4"/><rect x="3" y="10" width="4" height="4"/><rect x="17" y="10" width="4" height="4"/><rect x="3" y="16" width="4" height="4"/><rect x="10" y="16" width="4" height="4"/><rect x="17" y="16" width="4" height="4"/></svg>',
  groq: '<svg class="brand-ico" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7.5a4.5 4.5 0 1 0 4.4 5.5h-2.1a2.4 2.4 0 1 1-2.3-3.1h4.5V12" fill="none" stroke="currentColor" stroke-width="2"/></svg>',
};
let aiThread = [];       // {role, text, files?, applied?}
let currentView = 'ai';
let aborter = null;

// ---------------- Boot ----------------
init();
async function init() {
  applyTheme(await db.kvGet('theme', 'dark'));
  applyAccent(await db.kvGet('accent', 'blue'));
  applyFont(await db.kvGet('font', 'grotesk'));
  applyLogo(await db.kvGet('logo', 'spark'));
  applyWordmarkFont(await db.kvGet('wmfont', 'outfit'));
  wireGlobal();
  initEditor({ tabs: $('#ed-tabs'), mount: $('#ed-host') });
  initPreview({ wrap: $('#preview-frame-wrap'), onConsole: pushConsole });
  buildKeybar();
  onChange(onStoreChange);
  await renderDashboard();
  registerSW();
  showStorageNote();
}

// During active development the service worker causes stale-cache headaches
// (old JS keeps running after edits). So we UNREGISTER any existing worker and
// clear its caches. Re-enable registration once the app is stable for PWA use.
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map(r => r.unregister()));
    if (window.caches) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
  } catch { /* ignore */ }
}

// ---------------- Theme ----------------
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', t === 'light' ? '#f4f6fb' : '#0f1115');
}
async function toggleTheme() {
  const t = document.documentElement.dataset.theme === 'light' ? 'dark' : 'light';
  applyTheme(t); await db.kvSet('theme', t);
}
function applyAccent(a) { document.documentElement.dataset.accent = a || 'indigo'; }
async function setTheme(t) { applyTheme(t); await db.kvSet('theme', t); }
async function setAccent(a) { applyAccent(a); await db.kvSet('accent', a); }
function applyFont(f) { document.documentElement.style.setProperty('--font', FONT_STACK[f] || FONT_STACK.grotesk); document.documentElement.dataset.font = f || 'grotesk'; }
async function setFont(f) { applyFont(f); await db.kvSet('font', f); }
function applyLogo(name) {
  const g = GLYPHS[name] || GLYPHS.monogram;
  const node = document.getElementById('brand-logo');
  if (node) node.innerHTML = `<svg class="logo-glyph" viewBox="0 0 48 48">${g}</svg>`;
  document.documentElement.dataset.logo = name || 'monogram';
}
async function setLogo(name) { applyLogo(name); await db.kvSet('logo', name); }
function applyWordmarkFont(f) { document.documentElement.style.setProperty('--wm-font', WM_FONTS[f] || WM_FONTS.grotesk); document.documentElement.dataset.wmfont = f || 'grotesk'; }
async function setWordmarkFont(f) { applyWordmarkFont(f); await db.kvSet('wmfont', f); }

// ---------------- Global wiring ----------------
function wireGlobal() {
  $('#btn-theme').onclick = toggleTheme;
  $('#btn-ws-theme').onclick = toggleTheme;
  $('#btn-dash-settings').onclick = openSettings;

  // Dashboard actions
  $('#btn-generate-new').onclick = () => createFromPrompt($('#hero-input').value.trim());
  $('#btn-blank').onclick = () => startBlank();
  $('#btn-import').onclick = () => $('#import-input').click();
  $('#import-input').onchange = (e) => handleImport(e.target.files[0]);
  $('#hero-input').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); $('#btn-generate-new').click(); }
  });

  // Workspace header
  $('#btn-home').onclick = goDashboard;
  $('#project-name').addEventListener('change', (e) => {
    if (state.project) { state.project.name = e.target.value.trim() || 'Untitled'; saveNow(); }
  });
  $('#btn-overflow').onclick = toggleOverflow;
  $('#scrim').onclick = closeSheets;
  $$('#overflow-menu .menu-item').forEach(b => b.onclick = () => overflowAction(b.dataset.act));

  // Bottom nav
  $$('.bottom-nav .nav-btn').forEach(b => b.onclick = () => showView(b.dataset.nav));

  // AI
  $('#btn-ai-send').onclick = sendAI;
  $('#btn-ai-attach').onclick = pickAIImage;
  autoGrow($('#ai-input'));
  $('#ai-input').addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); sendAI(); }
  });

  // Code file ops
  $('#btn-new-file').onclick = onNewFile;
  $('#btn-add-image').onclick = pickImage;
  $('#btn-rename-file').onclick = onRenameFile;
  $('#btn-del-file').onclick = onDeleteFile;
  $('#btn-format-hint').onclick = () => toast('Tip: paste your own HTML/CSS/JS into any file, then hit Preview.', { timeout: 4000 });

  // Preview controls
  $('#btn-run').onclick = () => runPreview();
  $('#btn-reset-preview').onclick = () => resetPreview();
  $('#btn-fullscreen').onclick = () => openFullscreen();
  $('#btn-console').onclick = toggleConsole;
  $('#btn-clear-console').onclick = () => { $('#console-log').innerHTML = ''; consoleCount = 0; updateConsoleCount(); };
  $$('#viewport-seg .seg-btn').forEach(b => b.onclick = () => {
    $$('#viewport-seg .seg-btn').forEach(x => x.classList.remove('active'));
    b.classList.add('active'); setViewport(b.dataset.vp);
  });
}

// ---------------- Dashboard ----------------
async function renderDashboard() {
  const grid = $('#project-grid');
  const list = await db.getAllProjects();
  grid.innerHTML = '';
  $('#empty-state').hidden = list.length > 0;
  for (const p of list) {
    const card = el('div', { class: 'project-card', onClick: () => enterProject(p.id) }, [
      el('div', { class: 'pc-thumb', html: thumbFor(p) }),
      el('div', { class: 'pc-body' }, [
        el('div', { class: 'pc-name', text: p.name }),
        el('div', { class: 'pc-meta', text: timeAgo(p.updatedAt) + (p.deploy?.pagesUrl ? ' · 🚀 live' : '') }),
      ]),
      el('button', { class: 'pc-menu icon-btn', title: 'Delete', onClick: (e) => { e.stopPropagation(); deleteProjectFromDash(p); } }, ['🗑']),
    ]);
    grid.append(card);
  }
}

function thumbFor(p) {
  const initial = (p.name || '?').trim().charAt(0).toUpperCase() || '#';
  return escapeHtml(initial);
}

async function deleteProjectFromDash(p) {
  if (!await confirmDialog('Delete project?', `"${p.name}" will be permanently removed from this device. This cannot be undone.`)) return;
  await db.deleteProject(p.id);
  toast('Project deleted');
  renderDashboard();
}

async function startBlank() {
  const name = await promptDialog('New blank project', 'Project name', 'Untitled site');
  if (name === null) return;
  await createProject(name || 'Untitled site');
  enterWorkspace();
}

async function createFromPrompt(prompt) {
  if (!prompt) { $('#hero-input').focus(); toast('Describe the website first.'); return; }
  if (!ai.getFailoverOrder().length) { await openSettings(); return; }

  const hint = $('#hero-hint');
  hint.textContent = '✨ Generating… this uses your free AI key.';
  $('#btn-generate-new').disabled = true;
  try {
    const result = await ai.generateSite(prompt, null, {
      onAttempt: (p) => { hint.textContent = `✨ Asking ${PROVIDERS[p].label}…`; },
      onFailover: (from, to) => { hint.textContent = `${PROVIDERS[from].label} unavailable — switching to ${PROVIDERS[to].label}…`; },
      onRetry: (p, _n, wait) => { hint.textContent = `${PROVIDERS[p].label} busy — retrying in ${Math.ceil(wait / 1000)}s…`; },
      onToken: (_d, full) => { hint.textContent = `✍️ writing code… (${full.length} chars)`; },
    });
    const name = prompt.split('\n')[0].slice(0, 40);
    await createProject(name || 'AI site', result.files);
    aiThread = [
      { role: 'user', text: prompt },
      { role: 'assistant', text: result.notes || `Built your site with ${PROVIDERS[result.provider].label}.`, files: result.files, applied: true },
    ];
    enterWorkspace('preview');
    resetPreview();
    toast(`Site generated with ${PROVIDERS[result.provider].label} 🎉`, { type: 'success' });
  } catch (err) {
    hint.textContent = '';
    toast(err.message, { type: 'error', timeout: 6000 });
  } finally {
    $('#btn-generate-new').disabled = false;
    hint.textContent = '';
  }
}

async function handleImport(file) {
  if (!file) return;
  try {
    const files = await importZip(file);
    if (!Object.keys(files).length) throw new Error('No usable files found in the ZIP.');
    const name = file.name.replace(/\.zip$/i, '');
    await createProject(name, files);
    enterWorkspace('preview');
    resetPreview();
    toast('Project imported', { type: 'success' });
  } catch (err) {
    toast('Import failed: ' + err.message, { type: 'error', timeout: 5000 });
  }
  $('#import-input').value = '';
}

// ---------------- Workspace ----------------
async function enterProject(id) {
  await openProject(id);
  aiThread = [];
  enterWorkspace('preview');
  resetPreview();
}

function enterWorkspace(view = 'ai') {
  $('#dashboard').hidden = true;
  $('#workspace').hidden = false;
  $('#project-name').value = state.project?.name || 'Untitled';
  renderAIThread();
  renderDeploy();
  showView(view);
  runPreview();        // ensure the preview pane is populated (always visible on desktop)
  updateSaveState('saved');
}

async function goDashboard() {
  try { await saveNow(); } catch {}
  closeProject();
  closeSheets();
  $('#workspace').hidden = true;
  $('#dashboard').hidden = false;
  await renderDashboard();
  showStorageNote();
}

function isSplit() { return false; } // full-page-per-function on all sizes (click opens its own page)

function showView(name) {
  if (!views.includes(name)) return;
  // On desktop the preview is always on-screen (right pane), so "preview" just refreshes it.
  if (isSplit() && name === 'preview') { runPreview(); return; }
  currentView = name;
  $$('.panel-main .view').forEach(v => v.classList.toggle('active', v.dataset.view === name));
  if (!isSplit()) $('#view-preview').classList.toggle('active', name === 'preview');
  $$('.bottom-nav .nav-btn').forEach(b => b.classList.toggle('active', b.dataset.nav === name));
  if (name === 'preview') runPreview();
}

function onStoreChange(kind) {
  if (kind === 'saving') updateSaveState('saving');
  if (kind === 'saved') updateSaveState('saved');
  if (kind === 'save-error') { updateSaveState('error'); toast('Could not save: ' + (getSaveError()?.message || 'storage error'), { type: 'error' }); }
}

function updateSaveState(s) {
  const elx = $('#save-state');
  if (!elx) return;
  elx.textContent = s === 'saving' ? 'saving…' : s === 'error' ? '⚠ not saved' : 'saved ✓';
  elx.className = 'save-state ' + s;
}

// ---------------- AI panel ----------------
// ---- Images attached to the AI (vision input) ----
let aiAttachments = []; // [{ dataUrl, name }]

function pickAIImage() {
  const inp = el('input', { type: 'file', accept: 'image/*', multiple: true });
  inp.onchange = async () => {
    for (const file of inp.files) {
      try { aiAttachments.push({ dataUrl: await processImage(file), name: file.name }); }
      catch (e) { toast('Could not read image: ' + e.message, { type: 'error' }); }
    }
    renderAttachments();
  };
  inp.click();
}

function renderAttachments() {
  const box = $('#ai-attachments');
  box.hidden = aiAttachments.length === 0;
  box.innerHTML = '';
  aiAttachments.forEach((a, i) => {
    const chip = el('div', { class: 'attach-chip' }, [
      el('img', { src: a.dataUrl, alt: '' }),
      el('button', { class: 'attach-x', title: 'Remove', onClick: () => { aiAttachments.splice(i, 1); renderAttachments(); } }, ['✕']),
    ]);
    box.append(chip);
  });
}

let aiRenderPending = false;
function scheduleAIRender() {
  if (aiRenderPending) return;
  aiRenderPending = true;
  requestAnimationFrame(() => { aiRenderPending = false; renderAIThread(); });
}

function renderAIThread() {
  const box = $('#ai-thread');
  box.innerHTML = '';
  box.classList.toggle('empty', !aiThread.length);
  renderAIStatus();
  if (!aiThread.length) {
    box.append(el('div', { class: 'ai-empty', html:
      `<div class="ai-empty-icon"><svg class="ico" viewBox="0 0 24 24"><path d="M13 4l2.3 6 6 2.3-6 2.3L13 21l-2.3-6-6-2.3 6-2.3z"/></svg></div>
       <h2>What should we build?</h2>
       <p class="muted">Describe your site or a change, and the AI writes the code. You can also attach an image.</p>
       <div class="ai-examples">
         <button class="example-card">Make it dark mode</button>
         <button class="example-card">Add a contact form</button>
         <button class="example-card">Make the layout responsive</button>
         <button class="example-card">Use a modern font &amp; nicer spacing</button>
       </div>` }));
    box.querySelectorAll('.ai-examples .example-card').forEach(c => c.onclick = () => { $('#ai-input').value = c.textContent; sendAI(); });
    return;
  }
  for (const m of aiThread) box.append(renderMessage(m));
  box.scrollTop = box.scrollHeight;
}

function renderAIStatus() {
  const s = $('#ai-status');
  const order = ai.getFailoverOrder();
  if (!order.length) {
    s.innerHTML = `<span class="pill warn">No AI key</span> <button class="linklike" id="ai-add-key">Add your free Gemini / Groq key →</button>`;
    s.querySelector('#ai-add-key').onclick = openSettings;
  } else {
    const names = order.map(p => PROVIDERS[p].label).join(' → ');
    s.innerHTML = `<span class="pill ok">AI: ${escapeHtml(names)}</span> <button class="linklike" id="ai-settings">settings</button>`;
    s.querySelector('#ai-settings').onclick = openSettings;
  }
}

function renderMessage(m) {
  const wrap = el('div', { class: 'ai-msg ' + m.role });
  wrap.append(el('div', { class: 'ai-bubble' }, [m.text || '']));
  if (m.files && !m.applied && !m.dismissed) {
    const changed = Object.keys(m.files);
    const card = el('div', { class: 'ai-change' }, [
      el('div', { class: 'ai-change-head', text: `Proposed changes to ${changed.length} file(s): ${changed.join(', ')}` }),
      el('div', { class: 'ai-change-actions' }, [
        el('button', { class: 'btn btn-sm btn-primary', onClick: () => applyAIFiles(m) }, ['Apply']),
        el('button', { class: 'btn btn-sm ghost', onClick: () => previewAIFiles(m) }, ['View code']),
        el('button', { class: 'btn btn-sm ghost', onClick: () => { m.dismissed = true; renderAIThread(); } }, ['Discard']),
      ]),
    ]);
    wrap.append(card);
  }
  if (m.applied && m.files) wrap.append(el('div', { class: 'ai-applied', text: '✓ Applied' }));
  return wrap;
}

async function sendAI() {
  const input = $('#ai-input');
  let text = input.value.trim();
  const hasImages = aiAttachments.length > 0;
  if (!text && !hasImages) return;
  if (!ai.getFailoverOrder().length) { await openSettings(); return; }
  if (!state.project) return;
  if (!text && hasImages) text = 'Build/update the site based on the attached image.';

  // Take the attachments: save the full-size version as a project asset (so the
  // AI can place it if asked) and send Gemini a SMALLER copy as vision input
  // (faster to process, avoids timeouts).
  const images = await Promise.all(aiAttachments.map(a => downscaleDataUrl(a.dataUrl, 1024, 0.7)));
  const paths = [];
  if (hasImages) {
    for (const a of aiAttachments) paths.push(addImageAsset('assets/' + sanitizeAsset(a.name), a.dataUrl));
  }
  const imageNote = hasImages
    ? `\n\nThe user attached ${images.length} image(s) (shown to you visually), saved in the project at: ${paths.join(', ')}. If an image should appear ON the site, reference it by that path (e.g. <img src="${paths[0]}">). If it is only a visual reference, recreate the look but don't embed the file.`
    : '';
  aiAttachments = []; renderAttachments();

  input.value = ''; autoGrow(input);
  aiThread.push({ role: 'user', text: (hasImages ? `🖼 ${images.length} image · ` : '') + text });
  const thinking = { role: 'assistant', text: hasImages ? '👀 Looking at your image… (can take ~30s)' : '…thinking', pending: true };
  aiThread.push(thinking);
  renderAIThread();

  try {
    const result = await ai.generateSite(text, state.project.files, {
      images, imageNote,
      onAttempt: (p) => { thinking.text = `Asking ${PROVIDERS[p].label}…`; scheduleAIRender(); },
      onFailover: (from, to) => { thinking.text = `${PROVIDERS[from].label} unavailable — switching to ${PROVIDERS[to].label}…`; toast(`Switched to ${PROVIDERS[to].label}`); scheduleAIRender(); },
      onRetry: (p, _n, wait) => { thinking.text = `${PROVIDERS[p].label} busy — retrying in ${Math.ceil(wait / 1000)}s…`; scheduleAIRender(); },
      onToken: (_d, full) => { thinking.text = `✍️ writing code… (${full.length} chars)`; scheduleAIRender(); },
    });
    Object.assign(thinking, { text: result.notes || `Done (${PROVIDERS[result.provider].label}).`, files: result.files, pending: false });
  } catch (err) {
    Object.assign(thinking, { text: '⚠ ' + err.message, pending: false, error: true });
  }
  renderAIThread();
}

function applyAIFiles(m) {
  replaceFiles(m.files, { merge: true });
  m.applied = true;
  renderAIThread();
  saveNow().catch(() => {});
  showView('preview');   // showView('preview') also rebuilds the preview
  runPreview();
  toast('Changes applied — see Preview', { type: 'success' });
}

function previewAIFiles(m) {
  const dlg = $('#dialog');
  $('#dialog-title').textContent = 'Proposed code';
  $('#dialog-body').innerHTML = Object.keys(m.files)
    .map(n => `<details${n.endsWith('.html') ? ' open' : ''}><summary>${escapeHtml(n)}</summary><pre class="code-preview">${escapeHtml(m.files[n])}</pre></details>`)
    .join('');
  $('#dialog-ok').textContent = 'Close';
  $('#dialog-cancel').style.display = 'none';
  const restore = () => { $('#dialog-cancel').style.display = ''; dlg.removeEventListener('close', restore); };
  dlg.addEventListener('close', restore);
  dlg.showModal();
}

// ---------------- Code file ops ----------------
async function onNewFile() {
  const name = await promptDialog('New file', 'File name (e.g. about.html, theme.css)', '');
  if (!name) return;
  if (!/^[\w./-]+\.\w+$/.test(name)) return toast('Use a simple name with an extension, e.g. page.html');
  if (addFile(name)) setActiveFile(name); else toast('That file already exists.');
}
async function onRenameFile() {
  const cur = state.activeFile;
  const name = await promptDialog('Rename file', 'New name', cur);
  if (!name || name === cur) return;
  if (!renameFile(cur, name)) toast('Could not rename (name in use?).');
}
async function onDeleteFile() {
  const cur = state.activeFile;
  if (fileNames().length <= 1) return toast('A project needs at least one file.');
  if (!await confirmDialog('Delete file?', `Delete "${cur}"? This cannot be undone.`)) return;
  deleteFile(cur);
}

// ---------------- Image assets ----------------
function pickImage() {
  if (!state.project) return;
  const inp = el('input', { type: 'file', accept: 'image/*', multiple: true });
  inp.onchange = async () => {
    for (const file of inp.files) await addImage(file);
  };
  inp.click();
}

async function addImage(file) {
  try {
    const dataUrl = await processImage(file);
    const path = 'assets/' + sanitizeAsset(file.name);
    const name = addImageAsset(path, dataUrl);
    setActiveFile(name);
    toast(`Added ${name} — use <img src="${name}">`, { type: 'success', timeout: 5000 });
  } catch (e) {
    toast('Could not add image: ' + e.message, { type: 'error' });
  }
}

// Read an image; raster images are downscaled to <=1600px and recompressed so
// projects stay small. SVG/GIF are kept as-is (to preserve vector/animation).
function processImage(file, maxDim = 1600) {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) return reject(new Error('not an image'));
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('read failed'));
    reader.onload = () => {
      const dataUrl = reader.result;
      if (/svg|gif/i.test(file.type)) return resolve(dataUrl); // keep as-is
      const img = new Image();
      img.onerror = () => reject(new Error('invalid image'));
      img.onload = () => {
        let { width: w, height: h } = img;
        if (Math.max(w, h) > maxDim) { const s = maxDim / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
        const c = document.createElement('canvas');
        c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        const type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
        resolve(c.toDataURL(type, 0.85));
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  });
}

// Make a smaller JPEG copy of a data URL (used for AI vision input).
function downscaleDataUrl(dataUrl, maxDim = 1024, quality = 0.7) {
  return new Promise((resolve) => {
    if (/^data:image\/svg/i.test(dataUrl)) return resolve(dataUrl);
    const img = new Image();
    img.onerror = () => resolve(dataUrl);
    img.onload = () => {
      let { width: w, height: h } = img;
      if (!w || !h) return resolve(dataUrl);
      if (Math.max(w, h) > maxDim) { const s = maxDim / Math.max(w, h); w = Math.round(w * s); h = Math.round(h * s); }
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      resolve(c.toDataURL('image/jpeg', quality));
    };
    img.src = dataUrl;
  });
}

function sanitizeAsset(name) {
  const dot = name.lastIndexOf('.');
  const base = (dot > 0 ? name.slice(0, dot) : name).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'image';
  const ext = (dot > 0 ? name.slice(dot) : '.png').toLowerCase();
  return base + ext;
}

// Mobile accessory key bar for symbols awkward on phone keyboards.
function buildKeybar() {
  const bar = $('#keybar');
  const keys = ['<', '>', '/', '=', '"', '{', '}', '(', ')', ';', ':', '-', '.', '#'];
  keys.forEach(k => bar.append(el('button', { class: 'keybar-k', onClick: () => insertAtCursor(k) }, [k])));
  bar.append(el('button', { class: 'keybar-k wide', onClick: () => insertAtCursor('  ') }, ['Tab']));
}

// ---------------- Preview console ----------------
let consoleCount = 0;
function pushConsole({ level, text }) {
  const log = $('#console-log');
  log.append(el('div', { class: 'log-line ' + level }, [`${level === 'error' ? '⛔' : level === 'warn' ? '⚠️' : '›'} ${text}`]));
  log.scrollTop = log.scrollHeight;
  consoleCount++; updateConsoleCount();
  if (level === 'error' && $('#console-panel').hidden) $('#console-panel').hidden = false; // surface errors
}
function updateConsoleCount() { $('#console-count').textContent = consoleCount ? `(${consoleCount})` : ''; }
function toggleConsole() { const p = $('#console-panel'); p.hidden = !p.hidden; }

// ---------------- Deploy (Vercel one-click / GitHub Pages) ----------------
let deployTarget = 'vercel';

function renderDeploy() {
  const panel = $('#deploy-panel');
  if (!panel) return;
  panel.innerHTML = `
    <div class="seg deploy-seg" id="deploy-seg">
      <button data-t="vercel" class="${deployTarget === 'vercel' ? 'active' : ''}">${BRAND.vercel} Vercel</button>
      <button data-t="github" class="${deployTarget === 'github' ? 'active' : ''}">${BRAND.github} GitHub Pages</button>
    </div>
    <div id="deploy-body"></div>`;
  $$('#deploy-seg button').forEach(b => b.onclick = () => { deployTarget = b.dataset.t; renderDeploy(); });
  renderDeployBody();
}

function renderDeployBody() {
  const body = $('#deploy-body');
  if (deployTarget === 'vercel') return renderVercel(body);          // Vercel: own token, one-click
  if (!deploy.hasToken()) return needGitHub(body);                  // GitHub Pages needs GitHub token
  return renderGitHubPages(body);
}

function needGitHub(body) {
  body.innerHTML = `
    <div class="deploy-card">
      <h3>Connect GitHub</h3>
      <p class="muted">Every target publishes your code from <b>your own</b> GitHub account — free, unlimited.</p>
      <ol class="steps">
        <li>Open <a href="https://github.com/settings/tokens/new?scopes=repo&description=Pocket%20Studio" target="_blank" rel="noopener">GitHub → New token (classic)</a> — the <b>repo</b> scope is pre-selected.</li>
        <li>Keep <b>repo</b> ✔, pick an expiry, click <b>Generate token</b>.</li>
        <li>Copy it (<code>ghp_…</code>) and paste it here.</li>
      </ol>
      <button class="btn btn-primary" id="dp-add-token">Add GitHub token</button>
      <p class="tiny muted">Use a <b>classic</b> token with the <b>repo</b> scope. Stored only on this device; sent only to GitHub.</p>
    </div>`;
  body.querySelector('#dp-add-token').onclick = addGitHubToken;
}

function renderGitHubPages(body) {
  body.innerHTML = `<div class="deploy-card"><p>Checking GitHub…</p></div>`;
  deploy.whoami().then(u => {
    const repoDefault = (state.project?.deploy?.repo) || sanitize(state.project?.name || 'my-site');
    const live = state.project?.deploy?.provider === 'github-pages' ? state.project?.deploy?.pagesUrl : null;
    body.innerHTML = `
      <div class="deploy-card">
        <h3>GitHub Pages</h3>
        <p class="muted">as <b>@${escapeHtml(u.login)}</b> · <button class="linklike" id="dp-disconnect">disconnect</button></p>
        <label class="field">Repository name<input id="dp-repo" value="${escapeHtml(repoDefault)}" /></label>
        <button class="btn btn-primary" id="dp-publish">🚀 Publish to GitHub Pages</button>
        <div class="deploy-progress" id="dp-progress"></div>
        ${live ? `<p class="deploy-live">Live: <a href="${escapeHtml(live)}" target="_blank" rel="noopener">${escapeHtml(live)}</a></p>` : ''}
      </div>`;
    body.querySelector('#dp-disconnect').onclick = () => { deploy.clearToken(); renderDeploy(); };
    body.querySelector('#dp-publish').onclick = () => doPublish(body.querySelector('#dp-repo').value.trim());
  }).catch(err => showDeployError(body, err));
}

function showDeployError(body, err) {
  body.innerHTML = `<div class="deploy-card"><p class="err">${escapeHtml(err.message)}</p><button class="btn" id="dp-retry">Re-enter token</button></div>`;
  body.querySelector('#dp-retry').onclick = () => { deploy.clearToken(); renderDeploy(); };
}

// ---- Vercel: true one-click deploy (own token, via the serverless proxy) ----
function renderVercel(body) {
  if (!vercel.hasToken()) {
    body.innerHTML = `
      <div class="deploy-card">
        <h3>${BRAND.vercel} Connect Vercel</h3>
        <p class="muted">Paste a Vercel token once. Your site deploys to <b>your own</b> Vercel account in <b>one click</b> — free, no GitHub needed.</p>
        <ol class="steps">
          <li>Open <a href="https://vercel.com/account/tokens" target="_blank" rel="noopener">Vercel → Account → Tokens</a> (sign in free).</li>
          <li>Click <b>Create Token</b>, scope <b>Full Account</b>, copy it.</li>
          <li>Paste it below.</li>
        </ol>
        <button class="btn btn-primary" id="dp-add-vtoken">Add Vercel token</button>
        <p class="tiny muted">Stored only on this device; sent only to Vercel (through this app's deploy function).</p>
      </div>`;
    body.querySelector('#dp-add-vtoken').onclick = addVercelToken;
    return;
  }
  const nameDefault = state.project?.deploy?.vercelName || sanitize(state.project?.name || 'my-site');
  const live = state.project?.deploy?.provider === 'vercel' ? state.project?.deploy?.url : null;
  body.innerHTML = `
    <div class="deploy-card">
      <h3>${BRAND.vercel} Deploy to Vercel</h3>
      <p class="muted">Vercel connected · <button class="linklike" id="dp-vdisc">disconnect</button></p>
      <label class="field">Project name<input id="dp-vname" value="${escapeHtml(nameDefault)}" /></label>
      <button class="btn btn-primary" id="dp-vdeploy">🚀 Deploy to Vercel</button>
      <div class="deploy-progress" id="dp-progress"></div>
      ${live ? `<p class="deploy-live">Live: <a href="${escapeHtml(live)}" target="_blank" rel="noopener">${escapeHtml(live)}</a></p>` : ''}
    </div>`;
  body.querySelector('#dp-vdisc').onclick = () => { vercel.clearToken(); renderDeploy(); };
  body.querySelector('#dp-vdeploy').onclick = () => doVercelDeploy(body.querySelector('#dp-vname').value.trim());
}

async function addVercelToken() {
  const r = await showDialog({
    title: 'Vercel token',
    fields: [
      { name: 'token', label: 'Vercel access token', type: 'password', placeholder: 'paste token' },
      { name: 'persist', label: 'Remember on this device', type: 'select', options: [{ value: 'no', label: 'No — forget when I close the tab' }, { value: 'yes', label: 'Yes — keep it saved' }], value: 'no' },
    ],
    okText: 'Save',
  });
  if (!r || !r.token) return;
  vercel.setPersist(r.persist === 'yes');
  vercel.setToken(r.token.trim());
  renderDeploy();
}

async function doVercelDeploy(name) {
  const prog = $('#dp-progress'); const btn = $('#dp-vdeploy');
  btn.disabled = true; prog.innerHTML = '';
  const line = (t) => { prog.innerHTML = `<div class="spin"></div> ${escapeHtml(t)}`; };
  try {
    await saveNow();
    const res = await vercel.deploy(state.project, { name, onStep: line });
    state.project.deploy = { provider: 'vercel', vercelName: sanitize(name || state.project.name), url: res.url, lastDeployedAt: Date.now() };
    await saveNow();
    prog.innerHTML = `<div class="deploy-done">✅ Deployed to Vercel!<br>
      <a href="${escapeHtml(res.url)}" target="_blank" rel="noopener">${escapeHtml(res.url)}</a> <span class="tiny muted">(opens now)</span>
      ${res.prettyUrl ? `<br><a href="${escapeHtml(res.prettyUrl)}" target="_blank" rel="noopener">${escapeHtml(res.prettyUrl)}</a> <span class="tiny muted">(clean link — live in ~1 min)</span>` : ''}
      <br><span class="tiny muted">Re-deploy anytime to update.</span></div>`;
    toast('Deployed to Vercel 🚀', { type: 'success' });
  } catch (err) {
    prog.innerHTML = `<div class="err">⚠ ${escapeHtml(err.message)}</div>`;
    toast('Vercel deploy failed', { type: 'error' });
  } finally { btn.disabled = false; }
}

async function addGitHubToken() {
  const r = await showDialog({
    title: 'GitHub token',
    fields: [
      { name: 'token', label: 'Personal access token', type: 'password', placeholder: 'github_pat_… or ghp_…' },
      { name: 'persist', label: 'Remember on this device (less secure)', type: 'select', options: [{ value: 'no', label: 'No — forget when I close the tab' }, { value: 'yes', label: 'Yes — keep it saved' }], value: 'no' },
    ],
    okText: 'Save',
  });
  if (!r || !r.token) return;
  deploy.setPersist(r.persist === 'yes');
  deploy.setToken(r.token.trim());
  renderDeploy();
}

async function doPublish(repoName) {
  const prog = $('#dp-progress');
  const btn = $('#dp-publish');
  btn.disabled = true;
  prog.innerHTML = '';
  const line = (t) => { prog.innerHTML = `<div class="spin"></div> ${escapeHtml(t)}`; };
  try {
    await saveNow();
    const res = await deploy.publish(state.project, { repoName, onStep: line });
    state.project.deploy = { provider: 'github-pages', repo: res.repo, owner: res.owner, pagesUrl: res.pagesUrl, repoUrl: res.repoUrl, lastDeployedAt: Date.now() };
    await saveNow();
    prog.innerHTML = `<div class="deploy-done">✅ Published!<br><a href="${escapeHtml(res.pagesUrl)}" target="_blank" rel="noopener">${escapeHtml(res.pagesUrl)}</a><br><span class="tiny muted">GitHub Pages can take ~1 minute to go live the first time.</span></div>`;
    toast('Published to GitHub Pages 🚀', { type: 'success' });
  } catch (err) {
    prog.innerHTML = `<div class="err">⚠ ${escapeHtml(err.message)}</div>`;
    toast('Deploy failed', { type: 'error' });
  } finally {
    btn.disabled = false;
  }
}

// ---------------- Overflow menu ----------------
function toggleOverflow() { const m = $('#overflow-menu'); const show = m.hidden; m.hidden = !show; $('#scrim').hidden = !show; }
function closeSheets() { $('#overflow-menu').hidden = true; $('#scrim').hidden = true; }
async function overflowAction(act) {
  closeSheets();
  if (act === 'settings') return openSettings();
  if (act === 'rename') {
    const n = await promptDialog('Rename project', 'Name', state.project.name);
    if (n) { state.project.name = n; $('#project-name').value = n; saveNow(); }
  }
  if (act === 'duplicate') {
    const copy = newProject(state.project.name + ' copy', state.project.files);
    await db.putProject(copy); toast('Duplicated — find it on your projects screen.');
  }
  if (act === 'export') { try { await exportZip(state.project); } catch (e) { toast('Export failed: ' + e.message, { type: 'error' }); } }
  if (act === 'delete') {
    if (await confirmDialog('Delete project?', `"${state.project.name}" will be permanently removed.`)) {
      await db.deleteProject(state.project.id); goDashboard();
    }
  }
}

// ---------------- Settings (AI keys: Gemini + Groq) ----------------
async function openSettings() {
  closeSheets();
  const dlg = $('#dialog');
  $('#dialog-title').textContent = 'AI & app settings';
  const body = $('#dialog-body');
  const provider = ai.getProvider();

  const curTheme = document.documentElement.dataset.theme || 'dark';
  const curAccent = document.documentElement.dataset.accent || 'blue';
  const curFont = document.documentElement.dataset.font || 'grotesk';
  const curLogo = document.documentElement.dataset.logo || 'monogram';
  const curWm = document.documentElement.dataset.wmfont || 'grotesk';
  body.innerHTML = `
    <div class="appearance">
      <div class="label">Theme</div>
      <div class="appt-row">
        <button type="button" class="appt-theme ${curTheme === 'dark' ? 'active' : ''}" data-th="dark">Dark</button>
        <button type="button" class="appt-theme ${curTheme === 'light' ? 'active' : ''}" data-th="light">Light</button>
      </div>
      <div class="label" style="margin-top:1rem">Colour</div>
      <div class="swatches">
        ${['blue', 'indigo', 'emerald', 'orange', 'rose', 'mono'].map(a => `<button type="button" class="swatch ${a === curAccent ? 'active' : ''}" data-ac="${a}" aria-label="${a}"></button>`).join('')}
      </div>
      <div class="label" style="margin-top:1rem">Font</div>
      <div class="font-row">
        ${['grotesk', 'inter', 'poppins', 'sora', 'outfit'].map(f => `<button type="button" class="font-opt ${f === curFont ? 'active' : ''}" data-f="${f}" style="font-family:${FONT_STACK[f]}">Aa</button>`).join('')}
      </div>
      <div class="label" style="margin-top:1rem">Logo</div>
      <div class="logo-row">
        ${['monogram', 'bolt', 'spark', 'window'].map(l => `<button type="button" class="logo-opt ${l === curLogo ? 'active' : ''}" data-l="${l}"><svg viewBox="0 0 48 48">${GLYPHS[l]}</svg></button>`).join('')}
      </div>
      <div class="label" style="margin-top:1rem">"Snapsite" name font — tap one</div>
      <div class="wmfont-row">
        ${Object.keys(WM_FONTS).map(f => `<button type="button" class="wmfont-opt ${f === curWm ? 'active' : ''}" data-wf="${f}" style="font-family:${WM_FONTS[f]}">Snapsite</button>`).join('')}
      </div>
    </div>
    <p class="muted tiny">Add your free API keys (no card needed). Groq is the recommended main — fast + GPT-class quality. Gemini is great for extra-polished sites (20/day). The app auto-falls back between them.</p>
    ${providerBlock('groq')}
    ${providerBlock('gemini')}
    <label class="field">Primary provider (tried first; the other is the automatic backup)
      <select id="set-primary">
        <option value="groq" ${provider === 'groq' ? 'selected' : ''}>Groq — gpt-oss-120b (recommended)</option>
        <option value="gemini" ${provider === 'gemini' ? 'selected' : ''}>Gemini (20/day, high quality)</option>
      </select>
    </label>
    <label class="field checkbox"><input type="checkbox" id="set-persist" ${ai.isPersisted() ? 'checked' : ''}/> Remember keys on this device (less secure than session-only)</label>
    <div class="set-row">
      <button type="button" class="btn btn-sm" id="set-test">Test connection</button>
      <button type="button" class="btn btn-sm" id="set-load-models">↻ Load models</button>
    </div>
    <div id="set-test-out" class="tiny" style="margin-top:.5rem"></div>
  `;

  function providerBlock(p) {
    const cfg = PROVIDERS[p];
    return `<div class="prov-block">
      <div class="prov-head"><b>${BRAND[p] || ''} ${cfg.label}</b> <a href="${cfg.signup}" target="_blank" rel="noopener" class="tiny">get free key ↗</a></div>
      <input class="prov-key" data-p="${p}" type="password" placeholder="Paste ${cfg.label} API key" value="${escapeAttr(ai.getKey(p))}" />
      <select class="prov-model" data-p="${p}">${cfg.models.map(m => `<option ${m === ai.getModel(p) ? 'selected' : ''}>${m}</option>`).join('')}</select>
    </div>`;
  }

  // live persist toggle affects where keys get written
  const saveKeys = () => {
    ai.setPersist($('#set-persist').checked);
    body.querySelectorAll('.prov-key').forEach(inp => ai.setKey(inp.dataset.p, inp.value.trim()));
    body.querySelectorAll('.prov-model').forEach(sel => ai.setModel(sel.dataset.p, sel.value));
    ai.setProvider($('#set-primary').value);
  };

  // Appearance picker (live)
  body.querySelectorAll('.appt-theme').forEach(b => b.onclick = () => {
    setTheme(b.dataset.th);
    body.querySelectorAll('.appt-theme').forEach(x => x.classList.toggle('active', x === b));
  });
  body.querySelectorAll('.swatch').forEach(b => b.onclick = () => {
    setAccent(b.dataset.ac);
    body.querySelectorAll('.swatch').forEach(x => x.classList.toggle('active', x === b));
  });
  body.querySelectorAll('.font-opt').forEach(b => b.onclick = () => {
    setFont(b.dataset.f);
    body.querySelectorAll('.font-opt').forEach(x => x.classList.toggle('active', x === b));
  });
  body.querySelectorAll('.logo-opt').forEach(b => b.onclick = () => {
    setLogo(b.dataset.l);
    body.querySelectorAll('.logo-opt').forEach(x => x.classList.toggle('active', x === b));
  });
  body.querySelectorAll('.wmfont-opt').forEach(b => b.onclick = () => {
    setWordmarkFont(b.dataset.wf);
    body.querySelectorAll('.wmfont-opt').forEach(x => x.classList.toggle('active', x === b));
  });

  $('#set-test').onclick = async () => {
    saveKeys();
    const out = $('#set-test-out'); out.innerHTML = 'testing each provider…';
    const results = [];
    for (const p of ['groq', 'gemini']) {
      if (!ai.hasKey(p)) continue;
      try {
        await ai.testConnection({ provider: p });
        results.push(`<span class="ok">✓ ${PROVIDERS[p].label}</span>`);
      } catch (e) {
        results.push(`<span class="err">✗ ${PROVIDERS[p].label}: ${escapeHtml(e.message)}</span>`);
      }
      out.innerHTML = results.join('<br>');
    }
    if (!results.length) out.innerHTML = 'Add a key first.';
  };

  // Fetch the real model list each key can use, and rebuild the dropdowns.
  $('#set-load-models').onclick = async () => {
    saveKeys();
    const out = $('#set-test-out'); out.innerHTML = 'loading models…';
    const results = [];
    for (const p of ['groq', 'gemini']) {
      if (!ai.hasKey(p)) continue;
      const sel = body.querySelector(`.prov-model[data-p="${p}"]`);
      try {
        let models = await ai.listModels(p);
        if (!models.length) throw new Error('no models returned');
        // Prefer a capable instruction-following model (needed for the file format),
        // then fall back to a smaller/faster one, then anything.
        const preferred =
          models.find(m => /versatile|70b|120b|gpt-oss|3\.\d-flash|flash-latest|2\.0-flash/i.test(m)) ||
          models.find(m => /flash|instant|mini|lite|8b/i.test(m)) ||
          models[0];
        const current = ai.getModel(p);
        const chosen = models.includes(current) ? current : preferred;
        sel.innerHTML = models.map(m => `<option ${m === chosen ? 'selected' : ''}>${escapeHtml(m)}</option>`).join('');
        ai.setModel(p, chosen);
        results.push(`<span class="ok">✓ ${PROVIDERS[p].label}: ${models.length} models (using ${escapeHtml(chosen)})</span>`);
      } catch (e) {
        results.push(`<span class="err">✗ ${PROVIDERS[p].label}: ${escapeHtml(e.message)}</span>`);
      }
    }
    out.innerHTML = results.join('<br>') || 'Add a key first.';
  };

  const okBtn = $('#dialog-ok'); okBtn.textContent = 'Save';
  const onClose = () => {
    if (dlg.returnValue === 'ok') saveKeys();
    renderAIStatus();
    dlg.removeEventListener('close', onClose);
  };
  dlg.addEventListener('close', onClose);
  dlg.showModal();
}

// ---------------- Storage note ----------------
async function showStorageNote() {
  const note = $('#storage-note');
  if (!note) return;
  await db.persist();
  const est = await db.estimate();
  let txt = 'Projects are saved on this device only. Clearing browser data will delete them — export a ZIP to keep a copy.';
  if (est && est.usage != null && est.quota) {
    txt += ` (Using ${(est.usage / 1048576).toFixed(1)} MB of ~${(est.quota / 1048576).toFixed(0)} MB.)`;
  }
  note.textContent = txt;
}

// ---------------- helpers ----------------
function autoGrow(ta) {
  const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px'; };
  ta.addEventListener('input', grow); grow();
}
function timeAgo(ts) {
  if (!ts) return '';
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago';
  return Math.floor(s / 86400) + 'd ago';
}
function sanitize(n) { return (n || 'site').toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'my-site'; }
function escapeAttr(s) { return escapeHtml(s).replace(/"/g, '&quot;'); }
