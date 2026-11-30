// ui.js — small UI helpers: query, toast, confirm/prompt dialogs, escape.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'html') node.innerHTML = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v !== false && v != null) node.setAttribute(k, v === true ? '' : v);
  }
  (Array.isArray(children) ? children : [children]).forEach(c => {
    if (c == null) return;
    node.append(c.nodeType ? c : document.createTextNode(c));
  });
  return node;
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

// ---- Toast ----
let toastWrap;
export function toast(message, { type = 'info', timeout = 3200 } = {}) {
  toastWrap = toastWrap || document.getElementById('toast-wrap');
  if (!toastWrap) { console.log(message); return; }
  const t = el('div', { class: `toast ${type}`, role: 'status' }, [message]);
  toastWrap.append(t);
  requestAnimationFrame(() => t.classList.add('show'));
  const remove = () => { t.classList.remove('show'); setTimeout(() => t.remove(), 250); };
  if (timeout) setTimeout(remove, timeout);
  t.addEventListener('click', remove);
  return t;
}

// ---- Dialog (promise-based) ----
// fields: array of {name, label, type, value, placeholder, options, hint}
export function showDialog({ title, message, fields = [], okText = 'OK', cancelText = 'Cancel', danger = false }) {
  return new Promise(resolve => {
    const dlg = document.getElementById('dialog');
    const form = document.getElementById('dialog-form');
    document.getElementById('dialog-title').textContent = title || '';
    const body = document.getElementById('dialog-body');
    body.innerHTML = '';
    if (message) body.append(el('p', { class: 'dialog-msg' }, [message]));

    const inputs = {};
    for (const f of fields) {
      const id = 'f_' + f.name;
      const row = el('label', { class: 'field', for: id }, [f.label || f.name]);
      let input;
      if (f.type === 'textarea') {
        input = el('textarea', { id, name: f.name, rows: f.rows || 4, placeholder: f.placeholder || '' });
        input.value = f.value || '';
      } else if (f.type === 'select') {
        input = el('select', { id, name: f.name });
        (f.options || []).forEach(o => input.append(el('option', { value: o.value, selected: o.value === f.value }, [o.label])));
      } else {
        input = el('input', { id, name: f.name, type: f.type || 'text', placeholder: f.placeholder || '', value: f.value || '' });
      }
      row.append(input);
      if (f.hint) row.append(el('small', { class: 'field-hint' }, [f.hint]));
      body.append(row);
      inputs[f.name] = input;
    }

    const okBtn = document.getElementById('dialog-ok');
    okBtn.textContent = okText;
    okBtn.classList.toggle('danger', !!danger);
    document.getElementById('dialog-cancel').textContent = cancelText;

    const onClose = () => {
      form.removeEventListener('submit', onSubmit);
      dlg.removeEventListener('close', onCancel);
      if (dlg.returnValue === 'ok') {
        const values = {};
        for (const k in inputs) values[k] = inputs[k].value;
        resolve(fields.length ? values : true);
      } else {
        resolve(null);
      }
    };
    const onSubmit = () => { /* dialog closes with returnValue=ok via submit button value */ };
    const onCancel = onClose;

    form.addEventListener('submit', onSubmit, { once: true });
    dlg.addEventListener('close', onCancel, { once: true });
    dlg.showModal();
    const first = Object.values(inputs)[0];
    if (first) setTimeout(() => first.focus(), 50);
  });
}

export async function confirmDialog(title, message, { okText = 'Confirm', danger = true } = {}) {
  const r = await showDialog({ title, message, okText, danger });
  return r !== null;
}

export async function promptDialog(title, label, value = '', { placeholder = '', okText = 'OK' } = {}) {
  const r = await showDialog({ title, fields: [{ name: 'value', label, value, placeholder }], okText });
  return r ? r.value : null;
}
