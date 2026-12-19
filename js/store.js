// store.js — project model + in-memory state + autosave.
// A "project" is a small bundle of files kept on-device. AI and manual edits
// both read/write the same files, so the two paths join right here.

import { db } from './db.js';

export const STARTER = {
  'index.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>My site</title>
  <link rel="stylesheet" href="style.css" />
</head>
<body>
  <main class="wrap">
    <h1>Hello 👋</h1>
    <p>Edit the code, or ask the AI to build something. Then hit Preview.</p>
    <button id="cta">Click me</button>
  </main>
  <script src="script.js"></script>
</body>
</html>`,
  'style.css': `:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
  display: grid; place-items: center; min-height: 100vh;
  background: #0f1115; color: #e8eaed;
}
.wrap { text-align: center; padding: 2rem; }
h1 { font-size: 2rem; margin: 0 0 .5rem; }
button {
  margin-top: 1rem; padding: .7rem 1.4rem; border: 0; border-radius: 10px;
  background: #4f7cff; color: #fff; font-size: 1rem; cursor: pointer;
}`,
  'script.js': `document.getElementById('cta')?.addEventListener('click', () => {
  alert('It works! 🎉');
});`,
};

const FILE_ORDER = ['index.html', 'style.css', 'script.js'];

function uid() {
  return 'p_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

export function newProject(name = 'Untitled site', files = null) {
  const now = Date.now();
  return {
    id: uid(),
    name,
    files: files ? { ...files } : structuredClone(STARTER),
    createdAt: now,
    updatedAt: now,
    deploy: null, // { provider, repo, url, owner, lastDeployedAt }
  };
}

// ---- Central app state ----
const listeners = new Set();
export const state = {
  project: null,       // the open project (in memory)
  activeFile: 'index.html',
  dirty: false,
};

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(kind) { listeners.forEach(fn => { try { fn(kind, state); } catch (e) { console.error(e); } }); }

let saveTimer = null;
let lastError = null;

export function fileNames(project = state.project) {
  if (!project) return [];
  const names = Object.keys(project.files);
  return names.sort((a, b) => {
    const ia = FILE_ORDER.indexOf(a), ib = FILE_ORDER.indexOf(b);
    if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    return a.localeCompare(b);
  });
}

export function getFile(name) {
  return state.project?.files[name] ?? '';
}

export function setFile(name, content, { silent = false } = {}) {
  if (!state.project) return;
  if (state.project.files[name] === content) return;
  state.project.files[name] = content;
  state.dirty = true;
  if (!silent) emit('file');
  scheduleSave();
}

// Replace several files at once (used by AI apply / ZIP import).
export function replaceFiles(files, { merge = false } = {}) {
  if (!state.project) return;
  state.project.files = merge ? { ...state.project.files, ...files } : { ...files };
  state.dirty = true;
  emit('files');
  scheduleSave();
}

// Store an uploaded image (as a data URL) under a unique path, e.g. assets/photo.jpg.
export function addImageAsset(path, dataUrl) {
  if (!state.project) return null;
  let name = path;
  if (state.project.files[name] != null) {
    const dot = name.lastIndexOf('.');
    const base = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let i = 2;
    while (state.project.files[`${base}-${i}${ext}`] != null) i++;
    name = `${base}-${i}${ext}`;
  }
  state.project.files[name] = dataUrl;
  state.dirty = true;
  emit('files');
  scheduleSave();
  return name;
}

export function isAssetContent(content) {
  return typeof content === 'string' && content.startsWith('data:');
}

export function addFile(name) {
  if (!state.project || state.project.files[name] != null) return false;
  const ext = name.split('.').pop();
  state.project.files[name] = ext === 'html'
    ? '<!doctype html>\n<html><head><meta charset="utf-8"></head>\n<body>\n\n</body></html>'
    : '';
  state.dirty = true;
  emit('files');
  scheduleSave();
  return true;
}

export function renameFile(oldName, newName) {
  if (!state.project || state.project.files[newName] != null || state.project.files[oldName] == null) return false;
  state.project.files[newName] = state.project.files[oldName];
  delete state.project.files[oldName];
  if (state.activeFile === oldName) state.activeFile = newName;
  state.dirty = true;
  emit('files');
  scheduleSave();
  return true;
}

export function deleteFile(name) {
  if (!state.project || state.project.files[name] == null) return false;
  if (Object.keys(state.project.files).length <= 1) return false; // keep at least one
  delete state.project.files[name];
  if (state.activeFile === name) state.activeFile = fileNames()[0];
  state.dirty = true;
  emit('files');
  scheduleSave();
  return true;
}

export function setActiveFile(name) {
  if (state.activeFile === name) return;
  state.activeFile = name;
  emit('active');
}

function scheduleSave() {
  clearTimeout(saveTimer);
  emit('saving');
  saveTimer = setTimeout(saveNow, 600);
}

export async function saveNow() {
  if (!state.project) return;
  clearTimeout(saveTimer);
  state.project.updatedAt = Date.now();
  try {
    await db.putProject(structuredClone(state.project));
    state.dirty = false;
    lastError = null;
    emit('saved');
  } catch (err) {
    lastError = err;
    emit('save-error');
    throw err;
  }
}

export function getSaveError() { return lastError; }

// ---- Open / create / close ----
export async function openProject(id) {
  const p = await db.getProject(id);
  if (!p) throw new Error('Project not found.');
  state.project = p;
  state.activeFile = fileNames(p).includes('index.html') ? 'index.html' : fileNames(p)[0];
  state.dirty = false;
  emit('open');
  return p;
}

export async function createProject(name, files) {
  const p = newProject(name, files);
  await db.putProject(p);
  state.project = p;
  state.activeFile = fileNames(p)[0];
  state.dirty = false;
  emit('open');
  return p;
}

export function closeProject() {
  state.project = null;
  emit('close');
}

export function setDeployInfo(info) {
  if (!state.project) return;
  state.project.deploy = { ...(state.project.deploy || {}), ...info };
  scheduleSave();
  emit('deploy');
}

// Build a single HTML document string for preview/export by inlining local
// style.css and script.js references. Returns the combined HTML.
export function buildPreviewDoc(project = state.project, entry = 'index.html') {
  if (!project) return '';
  const f = project.files;
  let html = f[entry] || f['index.html'] || '<!doctype html><html><body></body></html>';

  // Inline <link rel="stylesheet" href="style.css">
  html = html.replace(/<link[^>]*rel=["']?stylesheet["']?[^>]*>/gi, (tag) => {
    const m = tag.match(/href=["']([^"']+)["']/i);
    if (m && f[m[1].replace(/^\.\//, '')] != null) {
      return `<style>\n${f[m[1].replace(/^\.\//, '')]}\n</style>`;
    }
    return tag; // leave external stylesheets (CDNs) alone
  });

  // Inline <script src="script.js">
  html = html.replace(/<script[^>]*src=["']([^"']+)["'][^>]*><\/script>/gi, (tag, src) => {
    const key = src.replace(/^\.\//, '');
    if (f[key] != null && !isAssetContent(f[key])) return `<script>\n${f[key]}\n</script>`;
    return tag; // leave external scripts alone
  });

  // Inline image/data-url assets referenced by path (src="...", url(...), href="...").
  for (const [name, content] of Object.entries(f)) {
    if (!isAssetContent(content)) continue;
    for (const ref of [name, './' + name]) {
      const esc = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      html = html.replace(new RegExp(`(["'(])${esc}(["')])`, 'g'), `$1${content}$2`);
    }
  }

  return html;
}
