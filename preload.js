// preload.js — runs in page world (contextIsolation: false)
// Patches EventSource to throttle 'message' events reaching the page listeners.
// Adds overlay/trim/hide controls (lightweight). No inline <script> injection.

(() => {
  let MAX_VISIBLE_TURNS = 20;
  let THROTTLE_HZ = 30;
  let HIDE_OFFICIAL_DURING_STREAM = true;
  let KEEP_HIDDEN_AFTER_STREAM = true;

  const style = document.createElement('style');
  style.textContent = `
    .cms-panel{position:fixed;right:16px;bottom:16px;z-index:2147483647;display:flex;gap:8px;flex-wrap:wrap;align-items:center;background:#fff;color:#111;border:1px solid rgba(0,0,0,.15);border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.1);padding:10px 12px;font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
    .cms-dark .cms-panel{background:#0f1115;color:#e6e6e6;border-color:rgba(255,255,255,.16);box-shadow:0 10px 36px rgba(0,0,0,.45)}
    .cms-btn,.cms-toggle{padding:6px 8px;border-radius:8px;border:1px solid rgba(0,0,0,.15);background:#fff;color:inherit;cursor:pointer}
    .cms-dark .cms-btn,.cms-dark .cms-toggle{background:#161a22;border-color:rgba(255,255,255,.16)}
    .cms-overlay{position:fixed;right:16px;bottom:72px;z-index:2147483647;max-width:min(32vw,580px);max-height:min(40vh,420px);overflow:auto;white-space:pre-wrap;word-break:break-word;background:#fff;color:#111;border:1px solid rgba(0,0,0,.15);border-radius:12px;box-shadow:0 8px 30px rgba(0,0,0,.1);padding:8px 10px;font:13px/1.5 ui-monospace,Menlo,Consolas,monospace;display:none}
    .cms-dark .cms-overlay{background:#0f1115;color:#e6e6e6;border-color:rgba(255,255,255,.16);box-shadow:0 10px 36px rgba(0,0,0,.45)}
    .cms-collapsed{display:none!important}
    .cms-hidden{display:none!important}
    .cms-cv{content-visibility:auto;contain-intrinsic-size:800px 1000px}
  `;
  document.documentElement.appendChild(style);

  const rootClassApply = () => {
    const dark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ||
      document.documentElement.classList.contains('dark') || document.body.classList.contains('dark') ||
      document.documentElement.dataset.theme === 'dark' || document.body.dataset.theme === 'dark';
    document.documentElement.classList.toggle('cms-dark', !!dark);
  };
  rootClassApply();
  new MutationObserver(rootClassApply).observe(document.documentElement, {attributes:true, attributeFilter:['class','data-theme']});

  const panel = document.createElement('div'); panel.className = 'cms-panel';
  panel.innerHTML = `
    <label class="cms-toggle"><input type="checkbox" id="cms-overlay"> Overlay</label>
    <label class="cms-toggle"><input type="checkbox" id="cms-hide" checked> Hide while streaming</label>
    <label class="cms-toggle"><input type="checkbox" id="cms-keephidden" checked> Keep hidden after</label>
    <label class="cms-toggle">N <input type="number" id="cms-n" min="1" value="20" style="width:64px;margin-left:6px"></label>
    <button class="cms-btn" id="cms-reveal">Reveal now</button>
  `;
  document.body.appendChild(panel);

  const overlay = document.createElement('div'); overlay.className = 'cms-overlay'; document.body.appendChild(overlay);

  document.getElementById('cms-overlay').onchange = e => { overlay.style.display = e.target.checked ? 'block' : 'none'; };
  document.getElementById('cms-hide').onchange = e => { HIDE_OFFICIAL_DURING_STREAM = !!e.target.checked; if (!streaming) showOfficial(true); };
  document.getElementById('cms-keephidden').onchange = e => { KEEP_HIDDEN_AFTER_STREAM = !!e.target.checked; };
  document.getElementById('cms-n').onchange = e => { MAX_VISIBLE_TURNS = Math.max(1, parseInt(e.target.value||'20',10)); trimVisible(); };
  document.getElementById('cms-reveal').onclick = () => { showOfficial(true); markCV(); progressiveReveal(); };

  const getTranscript = () => document.querySelector('[data-testid="conversation-turns"]') || document.querySelector('main') || document.body;
  const blocks = () => Array.from(getTranscript().querySelectorAll('[data-message-id],[data-testid="message"],[data-message-author-role]'));

  const trimVisible = () => {
    const b = blocks(); const cut = Math.max(0, b.length - MAX_VISIBLE_TURNS);
    b.forEach((el, i) => { if (i < cut) el.classList.add('cms-collapsed'); else el.classList.remove('cms-collapsed'); });
  };

  const showOfficial = (show) => {
    const t = getTranscript(); if (!t) return;
    if (show) t.classList.remove('cms-hidden'); else t.classList.add('cms-hidden');
  };

  const markCV = () => { blocks().forEach(el => el.classList.add('cms-cv')); };
  const idle = (fn) => (window.requestIdleCallback||((cb)=>setTimeout(()=>cb({timeRemaining:()=>16,didTimeout:false}),50)))(fn);
  let revealInFlight = false;
  const progressiveReveal = () => {
    if (revealInFlight) return; revealInFlight = true;
    const items = Array.from(getTranscript().querySelectorAll('.cms-cv'));
    let idx = Math.max(0, items.length - MAX_VISIBLE_TURNS*2); const STEP=6;
    const step = (deadline)=>{
      let c=0; while((deadline.timeRemaining()>4||deadline.didTimeout) && idx<items.length && c<STEP){ items[idx++].classList.remove('cms-cv'); c++; }
      if (idx<items.length) idle(step); else revealInFlight=false;
    };
    idle(step);
  };

  let lastText = ''; let streaming = false; let idleTimer = null;
  const mirror = () => {
    const b = blocks(); if (!b.length) return;
    for (let i=b.length-1;i>=0;i--){
      const el=b[i]; const role=(el.getAttribute('data-message-author-role')||'').toLowerCase();
      const isAssistant = role.includes('assistant') || role==='' ;
      if (isAssistant){
        const txt = el.innerText || el.textContent || '';
        if (txt !== lastText){
          lastText = txt;
          streaming = true;
          overlay.textContent = txt;
          if (document.getElementById('cms-overlay').checked) overlay.style.display = 'block';
          if (HIDE_OFFICIAL_DURING_STREAM) showOfficial(false);
          if (idleTimer) clearTimeout(idleTimer);
          idleTimer = setTimeout(()=>{
            streaming = false;
            if (!KEEP_HIDDEN_AFTER_STREAM) showOfficial(true);
            markCV(); progressiveReveal();
          }, 1100);
        }
        break;
      }
    }
  };
  new MutationObserver(()=>{ trimVisible(); mirror(); }).observe(getTranscript(), {childList:true, characterData:true, subtree:true});
  trimVisible();

  // ---- EventSource throttling ----
  const RealES = window.EventSource;
  if (RealES) {
    const FORWARD_MS = Math.max(10, Math.floor(1000/THROTTLE_HZ));
    window.EventSource = function(url, init){
      const es = new RealES(url, init);
      const listeners = new Set();
      let lastEvent = null, timer = null;
      const flush = ()=>{
        if (lastEvent){
          listeners.forEach(fn => { try{ fn(lastEvent); }catch(e){} });
          lastEvent = null;
        }
        timer = null;
      };
      const onMsg = (ev)=>{
        lastEvent = ev;
        if (!timer) timer = setTimeout(flush, FORWARD_MS);
      };
      es.addEventListener('message', onMsg);

      const proxy = new Proxy(es, {
        get(target, prop){
          if (prop === 'addEventListener') {
            return function(type, listener, options){
              if (type === 'message') { listeners.add(listener); return; }
              return target.addEventListener(type, listener, options);
            };
          }
          if (prop === 'removeEventListener') {
            return function(type, listener, options){
              if (type === 'message') { listeners.delete(listener); return; }
              return target.removeEventListener(type, listener, options);
            };
          }
          if (prop === 'onmessage') {
            return undefined;
          }
          return typeof target[prop] === 'function' ? target[prop].bind(target) : target[prop];
        },
        set(target, prop, value){
          if (prop === 'onmessage') { if (value) listeners.add(value); return true; }
          target[prop] = value; return true;
        }
      });
      return proxy;
    };
    window.EventSource.prototype = RealES.prototype;
    Object.defineProperties(window.EventSource, {
      CONNECTING: { get: ()=> RealES.CONNECTING },
      OPEN: { get: ()=> RealES.OPEN },
      CLOSED: { get: ()=> RealES.CLOSED },
    });
  }
})();
