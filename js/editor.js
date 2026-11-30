// editor.js — lightweight, dependency-free code editor.
// File tabs + a touch-friendly <textarea> bound to the active file.
// Chosen for v1 reliability (no CDN needed); can be swapped for CodeMirror later
// without changing how the rest of the app reads/writes files.

import { state, getFile, setFile, fileNames, setActiveFile, onChange } from './store.js';
import { $, el } from './ui.js';

let tabsEl, host, textarea, lineInfo, assetView;

export function initEditor({ tabs, mount }) {
  tabsEl = tabs;
  host = mount;

  host.innerHTML = '';
  textarea = el('textarea', {
    class: 'code-area',
    spellcheck: 'false',
    autocapitalize: 'off',
    autocorrect: 'off',
    autocomplete: 'off',
    wrap: 'off',
    'aria-label': 'Code editor',
  });
  host.append(textarea);
  assetView = el('div', { class: 'asset-view' });
  assetView.style.display = 'none';
  host.append(assetView);
  lineInfo = el('div', { class: 'code-info' });
  host.append(lineInfo);

  textarea.addEventListener('input', () => {
    setFile(state.activeFile, textarea.value, { silent: true });
    updateInfo();
  });

  // Tab key inserts two spaces instead of moving focus.
  textarea.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      insertAtCursor('  ');
    }
  });

  textarea.addEventListener('keyup', updateInfo);
  textarea.addEventListener('click', updateInfo);

  onChange((kind) => {
    // 'files' = bulk replace (AI apply / import / add / rename / delete) → reload content.
    // 'open'  = project opened → reload. 'active' = switched file → reload.
    // 'file'  = single edit from typing → keep cursor, don't reload.
    if (kind === 'open' || kind === 'files' || kind === 'active') { renderTabs(); loadActive(); }
    else if (kind === 'file') { renderTabs(); }
  });

  renderTabs();
  loadActive();
}

function renderTabs() {
  if (!tabsEl || !state.project) return;
  tabsEl.innerHTML = '';
  for (const name of fileNames()) {
    const btn = el('button', {
      class: 'ed-tab' + (name === state.activeFile ? ' active' : ''),
      onClick: () => setActiveFile(name),
    }, [name]);
    tabsEl.append(btn);
  }
}

function loadActive() {
  if (!textarea || !state.project) return;
  const content = getFile(state.activeFile);
  if (content.startsWith('data:')) {
    // Image/binary asset — show a preview, not the huge data URL.
    textarea.style.display = 'none';
    lineInfo.style.display = 'none';
    assetView.style.display = 'flex';
    assetView.innerHTML =
      `<img src="${content}" alt="${state.activeFile}" />
       <div class="asset-meta">🖼 <b>${state.activeFile}</b><br>
       <span class="tiny muted">Use it in HTML: &lt;img src="${state.activeFile}"&gt;</span></div>`;
  } else {
    assetView.style.display = 'none';
    textarea.style.display = '';
    lineInfo.style.display = '';
    textarea.value = content;
    updateInfo();
  }
}

// Insert text used by the mobile key-accessory bar and Tab handling.
export function insertAtCursor(text) {
  if (!textarea) return;
  const s = textarea.selectionStart, e = textarea.selectionEnd;
  textarea.value = textarea.value.slice(0, s) + text + textarea.value.slice(e);
  textarea.selectionStart = textarea.selectionEnd = s + text.length;
  textarea.focus();
  setFile(state.activeFile, textarea.value, { silent: true });
  updateInfo();
}

export function focusEditor() { textarea?.focus(); }

export function refreshFromStore() { loadActive(); renderTabs(); }

function updateInfo() {
  if (!textarea || !lineInfo) return;
  const upto = textarea.value.slice(0, textarea.selectionStart);
  const line = upto.split('\n').length;
  const col = upto.length - upto.lastIndexOf('\n');
  const total = textarea.value.split('\n').length;
  lineInfo.textContent = `${state.activeFile} · Ln ${line}, Col ${col} · ${total} lines`;
}
