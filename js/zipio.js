// zipio.js — export a project as a .zip and import a .zip back into a project.
// JSZip is loaded lazily from a CDN only when needed (cached by the SW offline).

let _jszip = null;
async function getJSZip() {
  if (_jszip) return _jszip;
  // ESM build of JSZip
  const mod = await import('https://esm.sh/jszip@3.10.1');
  _jszip = mod.default || mod;
  return _jszip;
}

export async function exportZip(project) {
  const JSZip = await getJSZip();
  const zip = new JSZip();
  for (const [name, content] of Object.entries(project.files)) {
    if (typeof content === 'string' && content.startsWith('data:')) {
      // data URL → write as a real binary (or text) file
      const comma = content.indexOf(',');
      const meta = content.slice(5, comma);
      const payload = content.slice(comma + 1);
      if (/;base64/i.test(meta)) zip.file(name, payload, { base64: true });
      else zip.file(name, decodeURIComponent(payload));
    } else {
      zip.file(name, content);
    }
  }
  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  downloadBlob(blob, safeName(project.name) + '.zip');
}

export async function importZip(file) {
  const JSZip = await getJSZip();
  const zip = await JSZip.loadAsync(file);
  const files = {};
  const entries = [];
  zip.forEach((path, entry) => { if (!entry.dir) entries.push({ path, entry }); });

  const TEXT = /\.(html?|css|js|mjs|json|txt|svg|md|xml)$/i;
  for (const { path, entry } of entries) {
    // Skip junk and nested folders' leading segment if it's a single wrapper dir
    const clean = path.replace(/^\/+/, '');
    if (/(^|\/)(__MACOSX|\.DS_Store)/.test(clean)) continue;
    if (TEXT.test(clean)) {
      files[clean] = await entry.async('string');
    } else {
      // binary asset → data URL so it survives in the single-document preview
      const b64 = await entry.async('base64');
      const type = guessType(clean);
      files[clean] = `data:${type};base64,${b64}`;
    }
  }

  // If everything sits under one top-level folder, strip it for a clean root.
  const roots = new Set(Object.keys(files).map(p => p.split('/')[0]));
  if (roots.size === 1 && Object.keys(files).some(p => p.includes('/'))) {
    const prefix = [...roots][0] + '/';
    const flat = {};
    for (const [p, c] of Object.entries(files)) flat[p.startsWith(prefix) ? p.slice(prefix.length) : p] = c;
    return normalize(flat);
  }
  return normalize(files);
}

function normalize(files) {
  // Ensure there's at least an index.html to preview.
  if (!files['index.html']) {
    const anyHtml = Object.keys(files).find(f => /\.html?$/i.test(f));
    if (anyHtml) { files['index.html'] = files[anyHtml]; }
  }
  return files;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(text, filename, type = 'application/json') {
  downloadBlob(new Blob([text], { type }), filename);
}

function safeName(name) {
  return (name || 'project').replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'project';
}

function guessType(path) {
  const ext = path.split('.').pop().toLowerCase();
  return {
    png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    webp: 'image/webp', svg: 'image/svg+xml', ico: 'image/x-icon',
    woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf',
  }[ext] || 'application/octet-stream';
}
