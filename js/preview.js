// preview.js — sandboxed live preview.
// User code runs inside an <iframe sandbox="allow-scripts"> with a NULL origin,
// so it cannot touch this app's storage, cookies, or DOM. We inject a small
// bridge that forwards console output and errors to the parent via postMessage.

import { buildPreviewDoc, state } from './store.js';

let frameWrap, iframe, onLog, viewport = 'mobile';
let channelId = 0;

const BRIDGE = `<script>
(function(){
  var PID = window.__PS_CH__;
  function send(level, args){
    try {
      parent.postMessage({ __psconsole: true, ch: PID, level: level,
        text: Array.prototype.map.call(args, fmt).join(' ') }, '*');
    } catch(e){}
  }
  function fmt(v){
    if (v instanceof Error) return v.name + ': ' + v.message;
    if (typeof v === 'object') { try { return JSON.stringify(v); } catch(e){ return String(v); } }
    return String(v);
  }
  ['log','info','warn','error','debug'].forEach(function(k){
    var orig = console[k] ? console[k].bind(console) : function(){};
    console[k] = function(){ send(k, arguments); orig.apply(null, arguments); };
  });
  window.addEventListener('error', function(e){
    send('error', [(e.message||'Error') + (e.filename? ' ('+e.lineno+':'+e.colno+')':'')]);
  });
  window.addEventListener('unhandledrejection', function(e){
    send('error', ['Unhandled promise rejection: ' + (e.reason && e.reason.message || e.reason)]);
  });
})();
<\/script>`;

export function initPreview({ wrap, onConsole }) {
  frameWrap = wrap;
  onLog = onConsole;
  window.addEventListener('message', (e) => {
    const d = e.data;
    if (d && d.__psconsole && d.ch === channelId && onLog) {
      onLog({ level: d.level, text: d.text });
    }
  });
}

export function setViewport(vp) {
  viewport = vp;
  if (frameWrap) frameWrap.dataset.vp = vp;
}

export function getViewport() { return viewport; }

// Build the document and (re)create the iframe so each run starts clean.
export function run() {
  if (!frameWrap || !state.project) return;
  channelId++;
  const doc = buildDocument();

  // Recreate iframe every run → guarantees a fresh, isolated JS context.
  if (iframe) iframe.remove();
  iframe = document.createElement('iframe');
  iframe.className = 'preview-frame';
  iframe.setAttribute('sandbox', 'allow-scripts allow-modals allow-forms allow-popups');
  iframe.setAttribute('title', 'Live preview');
  iframe.srcdoc = doc;
  frameWrap.append(iframe);
}

export function reset() {
  if (iframe) { iframe.remove(); iframe = null; }
  run();
}

function buildDocument() {
  let html = buildPreviewDoc(state.project);
  const inject = `<script>window.__PS_CH__=${channelId};<\/script>${BRIDGE}`;
  // Insert the bridge as early as possible so it captures everything.
  if (/<head[^>]*>/i.test(html)) {
    html = html.replace(/<head[^>]*>/i, (m) => m + inject);
  } else if (/<html[^>]*>/i.test(html)) {
    html = html.replace(/<html[^>]*>/i, (m) => m + inject);
  } else {
    html = inject + html;
  }
  return html;
}

export function openFullscreen() {
  if (iframe?.requestFullscreen) iframe.requestFullscreen().catch(() => {});
  else frameWrap?.requestFullscreen?.().catch(() => {});
}
