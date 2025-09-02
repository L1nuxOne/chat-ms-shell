// preload.js - runs in page world (contextIsolation: false)
// Guarded async bootstrap, settings persistence, runtime throttling, and safer observers.

// --- robust singleton guard ---
(() => {
  const CMS_GUARD = Symbol.for('chatms.preload.guard.v1');
  if (globalThis[CMS_GUARD]) {
    try { console.debug('[cms] guard: already loaded'); } catch {}
    return; // don’t double-mount
  }
  globalThis[CMS_GUARD] = true;

  // Ensure we are in a renderer (window/document must exist)
  if (typeof window === 'undefined' || !window.document) {
    try { console.debug('[cms] not in renderer; abort preload'); } catch {}
    return;
  }
})();
try { console.debug('[cms] bootstrap'); } catch {}

// ===== RAW TRANSPORT HOOKS (install ASAP) =====
const { ipcRenderer } = require('electron');

let __cmsGen = 0;
let __cmsInStream = false;
let __cmsLastRawTs = 0;
let __cmsSeen = { es: false, ws: false, fetch: false };
function cmsSeen(src) { if (!__cmsSeen[src]) { __cmsSeen[src] = true; try { console.debug('[cms] raw first token via', src); } catch {} } }

function cmsSendRaw(text, done, src) {
  const now = Date.now();
  if (!done) {
    if (!__cmsInStream) { __cmsInStream = true; __cmsGen++; }
    if (now - __cmsLastRawTs < 16) return; // ~60fps
  }
  __cmsLastRawTs = now;
  try { ipcRenderer.send('cms:raw', { text: String(text||''), done: !!done, ts: now, gen: __cmsGen, src }); } catch {}
  if (done) __cmsInStream = false;
}

function cmsLooksDone(data) {
  if (data === '[DONE]' || data === '"[DONE]"') return true;
  try {
    const j = JSON.parse(data);
    if (j.done === true) return true;
    if (j.finish_reason) return true;
    if (j.choices && j.choices[0] && j.choices[0].finish_reason) return true;
    if (j.delta === null && (j.role || j.message)) return true;
  } catch {}
  return false;
}

function cmsExtractToken(data) {
  try {
    const j = JSON.parse(data);
    return j.delta ?? j.text ?? j.token ?? j.content?.[0]?.text?.value ?? j.choices?.[0]?.delta?.content ?? '';
  } catch { return String(data || ''); }
}

// ---- EventSource hook
(() => {
  const RealES = window.EventSource;
  if (!RealES) return;
  window.EventSource = function(url, init) {
    const es = new RealES(url, init);
    const rawListener = (ev) => {
      const d = ev?.data;
      if (d == null) return;
      if (cmsLooksDone(d)) { cmsSendRaw('', true, 'es'); return; }
      const tok = cmsExtractToken(d);
      if (tok) { cmsSeen('es'); cmsSendRaw(tok, false, 'es'); }
    };
    try { es.addEventListener('message', rawListener); } catch {}
    return es;
  };
  window.EventSource.prototype = RealES.prototype;
  Object.defineProperties(window.EventSource, {
    CONNECTING: { get: ()=> RealES.CONNECTING },
    OPEN: { get: ()=> RealES.OPEN },
    CLOSED: { get: ()=> RealES.CLOSED },
  });
  try { console.debug('[cms] hook: EventSource ready'); } catch {}
})();

// ---- WebSocket hook
(() => {
  const RealWS = window.WebSocket;
  if (!RealWS) return;
  window.WebSocket = new Proxy(RealWS, {
    construct(target, args) {
      const ws = new target(...args);
      ws.addEventListener?.('message', (ev) => {
        const data = typeof ev.data === 'string' ? ev.data : '';
        if (!data) return;
        if (cmsLooksDone(data)) { cmsSendRaw('', true, 'ws'); return; }
        const tok = cmsExtractToken(data);
        if (tok) { cmsSeen('ws'); cmsSendRaw(tok, false, 'ws'); }
      });
      return ws;
    }
  });
  try { console.debug('[cms] hook: WebSocket ready'); } catch {}
})();

// ---- fetch() hook with tee for text/event-stream or known stream URLs
(() => {
  const RealFetch = window.fetch;
  if (!RealFetch) return;

  function looksStreamUrl(input) {
    try {
      const u = typeof input === 'string' ? new URL(input, location.href) : (input && input.url ? new URL(input.url) : null);
      if (!u) return false;
      const p = u.pathname;
      return p.includes('/chat/completions') || p.includes('/backend-api') || p.includes('/conversation') || p.includes('/stream');
    } catch { return false; }
  }

  window.fetch = async function(...args) {
    const res = await RealFetch.apply(this, args);
    try {
      const ct = (res.headers && res.headers.get && res.headers.get('content-type')) || '';
      const isSSE = ct.includes('text/event-stream');
      const isMaybeStream = isSSE || looksStreamUrl(args[0]);
      if (!isMaybeStream || !res.body) return res;

      const reader = res.body.getReader();
      const textDecoder = new TextDecoder();
      let buf = '';

      const teed = new ReadableStream({
        start(controller) {
          (function pump() {
            reader.read().then(({ done, value }) => {
              if (done) {
                if (buf) {
                  buf.split(/\n\n+/).forEach(frame => {
                    const m = frame.match(/^\s*data:\s*([\s\S]*)$/m);
                    const payload = m ? m[1] : frame;
                    if (cmsLooksDone(payload)) cmsSendRaw('', true, 'fetch');
                    else {
                      const tok = cmsExtractToken(payload);
                      if (tok) { cmsSeen('fetch'); cmsSendRaw(tok, false, 'fetch'); }
                    }
                  });
                  buf = '';
                }
                cmsSendRaw('', true, 'fetch');
                try { controller.close(); } catch {}
                return;
              }
              try { controller.enqueue(value); } catch {}
              const chunk = textDecoder.decode(value, { stream: true });
              buf += chunk;
              let parts = buf.split('\n\n');
              buf = parts.pop();
              for (const frame of parts) {
                const m = frame.match(/^\s*data:\s*([\s\S]*)$/m);
                const payload = m ? m[1] : frame;
                if (cmsLooksDone(payload)) cmsSendRaw('', true, 'fetch');
                else {
                  const tok = cmsExtractToken(payload);
                  if (tok) { cmsSeen('fetch'); cmsSendRaw(tok, false, 'fetch'); }
                }
              }
              pump();
            }).catch(() => { try { controller.close(); } catch {} });
          })();
        }
      });

      const init = { headers: new Headers(res.headers), status: res.status, statusText: res.statusText };
      const cloned = new Response(teed, init);
      Object.defineProperty(cloned, 'url', { value: res.url });
      return cloned;
    } catch {
      return res;
    }
  };
  try { console.debug('[cms] hook: fetch tee ready'); } catch {}
})();

// mark hooks so later wrappers can avoid double raw taps
window.__CMS_RAW_HOOKS = true;

async function waitForBody(timeoutMs = 30000) {
  if (document.body) return;
  await new Promise((resolve, reject) => {
    const t = setTimeout(() => { mo.disconnect(); reject(new Error('waitForBody timeout')); }, timeoutMs);
    const mo = new MutationObserver(() => {
      if (document.body) { clearTimeout(t); mo.disconnect(); resolve(); }
    });
    try {
      const tgt = document && document.documentElement;
      if (tgt && (typeof Node === 'undefined' || tgt instanceof Node)) {
        mo.observe(tgt, { childList: true, subtree: true });
      }
    } catch {}
    document.addEventListener('DOMContentLoaded', () => {
      if (document.body) { clearTimeout(t); mo.disconnect(); resolve(); }
    }, { once: true });
  });
}

// expose a debug API so we can call from renderer DevTools
if (!window.CMS) window.CMS = {};
window.CMS.state = () => ({
  hasPanel: !!document.querySelector('.cms-panel'),
  hasBody: !!document.body,
  hasHead: !!document.head
});
window.CMS.version = '0.2.0';

(async () => {
  try {
    console.debug('[cms] start');
    await waitForBody();
    await window.CMS.start();
  } catch (e) {
    console.debug('[cms] start failed', e);
  } finally {
    // If the panel didn’t mount within 2s, try again once
    setTimeout(async () => {
      if (!document.querySelector('.cms-panel')) {
        console.debug('[cms] retrying start() after delay');
        try { await window.CMS.start(); } catch (e) { console.debug('[cms] retry failed', e); }
      }
    }, 2000);
  }
})();

async function start() {
  // ---- Settings ----
  const SETTINGS_KEY = 'cms:settings';
  const DEFAULTS = {
    overlayEnabled: false,
    hideWhileStreaming: true,
    keepHiddenAfter: true,
    visibleN: 20,
    throttleHz: 30,
  };
  /** @type {typeof DEFAULTS} */
  let settings = loadSettings();
  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return { ...DEFAULTS };
      const obj = JSON.parse(raw);
      return { ...DEFAULTS, ...(obj || {}) };
    } catch {
      return { ...DEFAULTS };
    }
  }
  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
  }

  // ---- State ----
  let lastText = '';
  let streaming = false;
  let idleTimer = null;
  let revealInFlight = false;

  // ---- Styles ----
  const style = document.createElement('style');
  style.textContent = `
    .cms-panel{position:fixed;right:16px;bottom:16px;z-index:2147483647;display:flex;gap:8px;flex-wrap:wrap;align-items:center;background:#fff;color:#111;border:1px solid rgba(0,0,0,.15);border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.1);padding:10px 12px;font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
    .cms-dark .cms-panel{background:#0f1115;color:#e6e6e6;border-color:rgba(255,255,255,.16);box-shadow:0 10px 36px rgba(0,0,0,.45)}
    .cms-btn,.cms-toggle{padding:6px 8px;border-radius:8px;border:1px solid rgba(0,0,0,.15);background:#fff;color:inherit;cursor:pointer}
    .cms-dark .cms-btn,.cms-dark .cms-toggle{background:#161a22;border-color:rgba(255,255,255,.16)}
    .cms-input{padding:6px 8px;border-radius:8px;border:1px solid rgba(0,0,0,.15);background:#fff;color:inherit}
    .cms-dark .cms-input{background:#161a22;border-color:rgba(255,255,255,.16)}
    .cms-overlay{position:fixed;right:16px;bottom:72px;z-index:2147483647;max-width:min(32vw,580px);max-height:min(40vh,420px);overflow:auto;white-space:pre-wrap;word-break:break-word;background:#fff;color:#111;border:1px solid rgba(0,0,0,.15);border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.1);padding:8px 10px;font:13px/1.5 ui-monospace,Menlo,Consolas,monospace;display:none}
    .cms-dark .cms-overlay{background:#0f1115;color:#e6e6e6;border-color:rgba(255,255,255,.16);box-shadow:0 10px 36px rgba(0,0,0,.45)}
    .cms-collapsed{display:none!important}
    .cms-hidden{display:none!important}
    .cms-cv{content-visibility:auto;contain-intrinsic-size:800px 1000px}
  `;
  const styleTarget = document.head || document.documentElement;
  styleTarget.appendChild(style);

  // ---- Theme detection ----
  const applyTheme = () => {
    let dark = false;
    try {
      dark = !!(
        (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ||
        document.documentElement.classList.contains('dark') ||
        (document.body && document.body.classList.contains('dark')) ||
        document.documentElement.getAttribute('data-theme') === 'dark' ||
        (document.body && document.body.getAttribute('data-theme') === 'dark')
      );
    } catch {}
    document.documentElement.classList.toggle('cms-dark', !!dark);
  };
  applyTheme();
  function safeObserve(target, opts, cb) {
    if (!target || !(target instanceof Node)) return false;
    try { new MutationObserver(cb).observe(target, opts); return true; } catch { return false; }
  }
  safeObserve(document.documentElement, { attributes: true, attributeFilter: ['class','data-theme'] }, applyTheme);
  if (document.body) safeObserve(document.body, { attributes: true, attributeFilter: ['class','data-theme'] }, applyTheme);

  // ---- Panel ----
  const panel = document.createElement('div');
  panel.className = 'cms-panel';
  panel.innerHTML = `
    <label class=\"cms-toggle\"><input type=\"checkbox\" id=\"cms-overlay\"> Overlay</label>
    <label class=\"cms-toggle\"><input type=\"checkbox\" id=\"cms-hide\"> Hide while streaming</label>
    <label class=\"cms-toggle\"><input type=\"checkbox\" id=\"cms-keephidden\"> Keep hidden after</label>
    <label class=\"cms-toggle\">N <input class=\"cms-input\" type=\"number\" id=\"cms-n\" min=\"1\" value=\"20\" style=\"width:64px;margin-left:6px\"></label>
    <label class=\"cms-toggle\">Throttle <button class=\"cms-btn\" id=\"cms-throttle-minus\" title=\"Decrease\">–</button> <input class=\"cms-input\" type=\"number\" id=\"cms-throttle\" min=\"5\" max=\"60\" value=\"30\" style=\"width:64px;text-align:center\"> <button class=\"cms-btn\" id=\"cms-throttle-plus\" title=\"Increase\">+</button></label>
    <button class=\"cms-btn\" id=\"cms-reveal\">Reveal now</button>
  `;
  document.body.appendChild(panel);
  const overlay = document.createElement('div');
  overlay.className = 'cms-overlay';
  document.body.appendChild(overlay);

  // ---- Helpers ----
  const getTranscript = () => document.querySelector('[data-testid="conversation-turns"]') || document.querySelector('main') || document.body;
  const blocks = () => {
    const t = getTranscript();
    if (!t) return [];
    return Array.from(t.querySelectorAll('[data-message-id],[data-testid="message"],[data-message-author-role]'));
  };
  const showOfficial = (show) => {
    const t = getTranscript(); if (!t) return;
    if (show) t.classList.remove('cms-hidden'); else t.classList.add('cms-hidden');
  };
  const markCV = () => { blocks().forEach(el => el.classList.add('cms-cv')); };
  const idle = (fn) => (window.requestIdleCallback||((cb)=>setTimeout(()=>cb({timeRemaining:()=>16,didTimeout:false}),50)))(fn);
  const trimVisible = () => {
    const b = blocks(); const cut = Math.max(0, b.length - (settings.visibleN||DEFAULTS.visibleN));
    b.forEach((el, i) => { if (i < cut) el.classList.add('cms-collapsed'); else el.classList.remove('cms-collapsed'); });
  };

  // Coalesced sender to Now window (~20 fps)
  let __cms_now_timer = null;
  function sendToNow(text, done = false) {
    try {
      if (__cms_now_timer) return;
      __cms_now_timer = setTimeout(() => { __cms_now_timer = null; }, 50);
      if (ipcRenderer && ipcRenderer.send) {
        ipcRenderer.send('cms:stream', { text: String(text || ''), done: !!done, ts: Date.now() });
      }
    } catch {}
  }

  // Raw token forwarding (unthrottled tap) ------------------------------
  function extractToken(data) {
    try {
      const j = JSON.parse(data);
      return (
        j.delta ?? j.text ?? j.token ??
        (j.content && j.content[0] && j.content[0].text && j.content[0].text.value) ??
        (j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content) ??
        ''
      );
    } catch {
      return String(data || '');
    }
  }
  function looksDone(data) {
    if (data === '[DONE]' || data === '"[DONE]"') return true;
    try {
      const j = JSON.parse(data);
      if (j.done === true) return true;
      if (j.finish_reason) return true;
      if (j.choices && j.choices[0] && j.choices[0].finish_reason) return true;
      if (j.delta === null && (j.role || j.message)) return true;
    } catch {}
    return false;
  }
  let __rawLastTs = 0;
  let __cmsGeneration = 0;
  let inStream = false;
  function sendRawWithGen(text, done = false) {
    if (!inStream) { inStream = true; __cmsGeneration++; }
    const now = Date.now();
    if (!done && now - __rawLastTs < 16) return;
    __rawLastTs = now;
    try { if (ipcRenderer && ipcRenderer.send) ipcRenderer.send('cms:raw', { text: String(text || ''), done: !!done, ts: now, gen: __cmsGeneration }); } catch {}
    if (done) inStream = false;
  }

  // ---- Debounced update (≤ 30 Hz) ----
  const MAX_HZ = 30; const MIN_INTERVAL_MS = Math.floor(1000 / MAX_HZ);
  let queued = false, lastRun = 0;
  const scheduleUpdate = () => {
    const now = Date.now();
    const elapsed = now - lastRun;
    if (queued) return; // already scheduled
    if (elapsed >= MIN_INTERVAL_MS) {
      queued = true;
      setTimeout(runUpdate, 0);
    } else {
      queued = true;
      setTimeout(runUpdate, MIN_INTERVAL_MS - elapsed);
    }
  };
  const runUpdate = () => {
    queued = false; lastRun = Date.now();
    try { trimVisible(); mirror(); } catch {}
  };

  // Observe overall DOM to drive trim/mirror at a safe rate
  const rootForObs = getTranscript() || document.body || document.documentElement;
  if (!safeObserve(rootForObs, { childList: true, characterData: true, subtree: true }, () => { try { scheduleUpdate(); } catch {} })) {
    setTimeout(() => {
      const r = getTranscript() || document.body || document.documentElement;
      safeObserve(r, { childList: true, characterData: true, subtree: true }, () => { try { scheduleUpdate(); } catch {} });
    }, 1000);
  }

  // ---- Mirror overlay / streaming detection ----
  function mirror() {
    const b = blocks(); if (!b.length) return;
    for (let i=b.length-1;i>=0;i--) {
      const el = b[i]; const role = (el.getAttribute('data-message-author-role')||'').toLowerCase();
      const isAssistant = role.includes('assistant') || role === '';
      if (isAssistant) {
        const txt = el.innerText || el.textContent || '';
        if (txt !== lastText) {
          lastText = txt;
          streaming = true;
          overlay.textContent = txt;
          console.debug('[cms] overlay tick', lastText.length);
          if (settings.overlayEnabled) overlay.style.display = 'block';
          if (settings.hideWhileStreaming) showOfficial(false);
          sendToNow(lastText, false);
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(() => {
            streaming = false;
            if (!settings.keepHiddenAfter) showOfficial(true);
            markCV();
            progressiveReveal();
            sendToNow(lastText, true);
          }, 1100);
        }
        break;
      }
    }
  }

  function progressiveReveal() {
    if (revealInFlight) return; revealInFlight = true;
    const items = Array.from((getTranscript()||document).querySelectorAll('.cms-cv'));
    console.debug('[cms] reveal start', items.length|0);
    let idx = Math.max(0, items.length - (settings.visibleN||DEFAULTS.visibleN)*2); const STEP = 6;
    const step = (deadline) => {
      let c = 0;
      while ((deadline.timeRemaining()>4 || deadline.didTimeout) && idx < items.length && c < STEP) { items[idx++].classList.remove('cms-cv'); c++; }
      if (idx < items.length) idle(step); else { revealInFlight = false; console.debug('[cms] reveal done'); }
    };
    idle(step);
  }

  // ---- Observers ----
  try {
    new MutationObserver(() => scheduleUpdate()).observe(document.documentElement, { childList: true, characterData: true, subtree: true });
  } catch {}
  // initial kick
  scheduleUpdate();

  // ---- EventSource throttling (runtime adjustable) ----
  const RealES = window.EventSource;
  const controllers = new Set();
  let CMS_FORWARD_MS = Math.max(10, Math.floor(1000 / (settings.throttleHz || DEFAULTS.throttleHz)));
  function cmsUpdateThrottleHz(hz) {
    const hzClamped = Math.max(5, Math.min(60, Math.floor(hz||DEFAULTS.throttleHz)));
    settings.throttleHz = hzClamped;
    saveSettings();
    CMS_FORWARD_MS = Math.max(10, Math.floor(1000 / hzClamped));
    // Reconfigure active controllers cleanly: clear and reschedule
    controllers.forEach(c => {
      if (c.timer) { try { clearTimeout(c.timer); } catch {} c.timer = null; }
      if (c.lastEvent) {
        // schedule a flush with the new interval; this keeps semantics simple.
        c.timer = setTimeout(c.flush, CMS_FORWARD_MS);
      }
    });
    console.debug('[cms] throttleHz', hzClamped|0);
  }
  if (RealES) {
    window.EventSource = function(url, init) {
      const es = new RealES(url, init);
      const listeners = new Set();
      const controller = { lastEvent: null, timer: null, flush: null };
      // ---- RAW TAP: forward immediate chunks to Now window (unthrottled) ----
      if (!window.__CMS_RAW_HOOKS) {
        const rawListener = (ev) => {
          const d = ev && ev.data;
          if (d == null) return;
          if (looksDone(d)) { sendRawWithGen('', true); return; }
          const tok = extractToken(d);
          if (tok) sendRawWithGen(tok, false);
        };
        try { es.addEventListener('message', rawListener); } catch {}
      }
      controller.flush = () => {
        if (controller.lastEvent) {
          listeners.forEach(fn => { try { fn(controller.lastEvent); } catch {} });
          controller.lastEvent = null;
        }
        controller.timer = null;
      };
      const onMsg = (ev) => {
        controller.lastEvent = ev;
        if (!controller.timer) controller.timer = setTimeout(controller.flush, CMS_FORWARD_MS);
      };
      es.addEventListener('message', onMsg);
      controllers.add(controller);

      const proxy = new Proxy(es, {
        get(target, prop) {
          if (prop === 'addEventListener') {
            return function(type, listener, options) {
              if (type === 'message') { listeners.add(listener); return; }
              return target.addEventListener(type, listener, options);
            };
          }
          if (prop === 'removeEventListener') {
            return function(type, listener, options) {
              if (type === 'message') { listeners.delete(listener); return; }
              return target.removeEventListener(type, listener, options);
            };
          }
          if (prop === 'onmessage') { return undefined; }
          return typeof target[prop] === 'function' ? target[prop].bind(target) : target[prop];
        },
        set(target, prop, value) {
          if (prop === 'onmessage') { if (value) listeners.add(value); return true; }
          target[prop] = value; return true;
        }
      });
      return proxy;
    };
    window.EventSource.prototype = RealES.prototype;
    Object.defineProperties(window.EventSource, {
      CONNECTING: { get: () => RealES.CONNECTING },
      OPEN: { get: () => RealES.OPEN },
      CLOSED: { get: () => RealES.CLOSED },
    });
  }

  // ---- WebSocket raw tap (optional fallback) ----
  const RealWS = window.WebSocket;
  if (RealWS) {
    try {
      window.WebSocket = new Proxy(RealWS, {
        construct(target, args) {
          const ws = new target(...args);
          try {
            ws.addEventListener?.('message', (ev) => {
              try {
                const data = typeof ev.data === 'string' ? ev.data : '';
                if (!data) return;
                if (looksDone(data)) { sendRawWithGen('', true); return; }
                const tok = extractToken(data);
                if (tok) sendRawWithGen(tok, false);
              } catch {}
            });
          } catch {}
          return ws;
        }
      });
    } catch {}
  }

  // ---- Wire UI <-> settings ----
  const ui = {
    overlay: /** @type {HTMLInputElement} */(document.getElementById('cms-overlay')),
    hide: /** @type {HTMLInputElement} */(document.getElementById('cms-hide')),
    keepHidden: /** @type {HTMLInputElement} */(document.getElementById('cms-keephidden')),
    n: /** @type {HTMLInputElement} */(document.getElementById('cms-n')),
    throttle: /** @type {HTMLInputElement} */(document.getElementById('cms-throttle')),
    minus: /** @type {HTMLButtonElement} */(document.getElementById('cms-throttle-minus')),
    plus: /** @type {HTMLButtonElement} */(document.getElementById('cms-throttle-plus')),
    reveal: /** @type {HTMLButtonElement} */(document.getElementById('cms-reveal')),
  };

  function applySettingsToUI() {
    ui.overlay.checked = !!settings.overlayEnabled;
    ui.hide.checked = !!settings.hideWhileStreaming;
    ui.keepHidden.checked = !!settings.keepHiddenAfter;
    ui.n.value = String(settings.visibleN|0 || DEFAULTS.visibleN);
    ui.throttle.value = String(settings.throttleHz|0 || DEFAULTS.throttleHz);
    overlay.style.display = settings.overlayEnabled ? 'block' : 'none';
  }
  applySettingsToUI();
  console.debug('[cms] panel mounted');

  ui.overlay.onchange = () => { settings.overlayEnabled = !!ui.overlay.checked; saveSettings(); if (!settings.overlayEnabled) overlay.style.display='none'; };
  ui.hide.onchange = () => { settings.hideWhileStreaming = !!ui.hide.checked; saveSettings(); if (!streaming) showOfficial(true); };
  ui.keepHidden.onchange = () => { settings.keepHiddenAfter = !!ui.keepHidden.checked; saveSettings(); };
  ui.n.onchange = () => { const v = Math.max(1, parseInt(ui.n.value||String(DEFAULTS.visibleN),10)); settings.visibleN = v; saveSettings(); scheduleUpdate(); };
  ui.throttle.onchange = () => { const v = Math.max(5, Math.min(60, parseInt(ui.throttle.value||String(DEFAULTS.throttleHz),10))); ui.throttle.value = String(v); cmsUpdateThrottleHz(v); };
  ui.minus.onclick = () => { const v = Math.max(5, Math.min(60, (parseInt(ui.throttle.value||'0',10)||DEFAULTS.throttleHz)-1)); ui.throttle.value = String(v); cmsUpdateThrottleHz(v); };
  ui.plus.onclick = () => { const v = Math.max(5, Math.min(60, (parseInt(ui.throttle.value||'0',10)||DEFAULTS.throttleHz)+1)); ui.throttle.value = String(v); cmsUpdateThrottleHz(v); };
  ui.reveal.onclick = () => { showOfficial(true); markCV(); progressiveReveal(); };
  return true;
}

// Debug API
try {
  if (!window.CMS) window.CMS = {};
  window.CMS.start = start;
  window.CMS.state = () => ({ hasPanel: !!document.querySelector('.cms-panel'), hasBody: !!document.body, hasHead: !!document.head });
  window.CMS.version = '0.2.0';
} catch {}

// ---- Now prompt IPC: receive text and submit to page composer ----
function findComposer() {
  let el = document.querySelector('textarea');
  if (el && el.offsetParent !== null) return { el, type: 'textarea' };
  el = document.querySelector('[contenteditable="true"][data-gramm="false"]') ||
       document.querySelector('[contenteditable="true"][data-slate-editor="true"]') ||
       document.querySelector('[contenteditable="true"]');
  if (el && el.offsetParent !== null) return { el, type: 'ce' };
  return null;
}
function setValueAndInput(el, text, type) {
  if (type === 'textarea') {
    el.focus();
    el.value = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    el.focus();
    el.textContent = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
}
function clickSendButton() {
  const btn = document.querySelector('[data-testid="send-button"]') ||
              document.querySelector('button[type="submit"]') ||
              document.querySelector('form button:not([disabled])');
  if (btn) { btn.click(); return true; }
  return false;
}
function pressEnter(el) {
  const opts = { bubbles: true, cancelable: true, key: 'Enter', code: 'Enter', which: 13, keyCode: 13 };
  el.dispatchEvent(new KeyboardEvent('keydown', opts));
  el.dispatchEvent(new KeyboardEvent('keypress', opts));
  el.dispatchEvent(new KeyboardEvent('keyup', opts));
}
function sendPromptToPage(text) {
  const found = findComposer();
  if (!found) return false;
  setValueAndInput(found.el, text, found.type);
  if (!clickSendButton()) pressEnter(found.el);
  return true;
}
try {
  if (ipcRenderer && ipcRenderer.on) {
    ipcRenderer.on('cms:prompt', (_evt, text) => { try { sendPromptToPage(String(text || '')); } catch {} });
  }
} catch {}
