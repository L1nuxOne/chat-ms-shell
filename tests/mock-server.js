const http = require('http');
const path = require('path');

function startMockServer(port = 0) {
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/mock.html')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html>
<html>
  <head>
    <meta charset="utf-8">
    <title>Mock Chat</title>
    <style>
      body{font:14px/1.4 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;padding:20px}
      [data-testid=conversation-turns]{border:1px solid #ddd;padding:10px;border-radius:8px;max-height:60vh;overflow:auto}
      [data-testid=message]{padding:8px;border-bottom:1px solid #eee}
      [data-testid=message].assistant{background:#f8fafc}
    </style>
  </head>
  <body>
    <h1>Mock Chat</h1>
    <div><button id="new">New Turn</button> <button id="start">Start Stream</button></div>
    <div data-testid="conversation-turns" id="turns"></div>
    <script>
      (function(){
        const t = document.getElementById('turns');
        let counter = 0;
        function addTurn(role, text){
          const d = document.createElement('div');
          d.setAttribute('data-testid','message');
          d.setAttribute('data-message-author-role', role);
          d.className = role + ' message';
          d.textContent = text || (role + ' #' + (++counter));
          t.appendChild(d);
          return d;
        }
        // seed a couple of turns
        addTurn('user','Hello'); addTurn('assistant','Hi, how can I help?');

        window.addMockTurns = function(n){ for(let i=0;i<n;i++){ addTurn(i%2?'assistant':'user'); } }

        window.startMockSSE = function(){
          // create a new assistant block for the stream
          const block = addTurn('assistant','');
          block.id = 'assist';
          block.setAttribute('data-message-id','a1');
          let started = Date.now();
          const es = new EventSource('/sse');
          window.es = es;
          const append = (txt)=>{ block.textContent = (block.textContent || '') + txt; };
          es.addEventListener('message', ev => {
            const d = (ev && ev.data) || '';
            if (d === '[DONE]') { es.close(); return; }
            append(d);
          });
          return es;
        };

        document.getElementById('start').addEventListener('click', ()=>window.startMockSSE());
        document.getElementById('new').addEventListener('click', ()=>window.addMockTurns(1));
      })();
    </script>
    <script src="/preload.js"></script>
  </body>
  </html>`);
      return;
    }
    if (req.url.startsWith('/preload.js')) {
      const fs = require('fs');
      const p = path.resolve(__dirname, '..', 'preload.js');
      try {
        const src = fs.readFileSync(p, 'utf8');
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        res.end(src);
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end(String(e));
      }
      return;
    }
    if (req.url.startsWith('/sse')) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.write(': ok\n\n');
      let n = 0;
      const start = Date.now();
      const int = setInterval(() => {
        if (Date.now() - start > 3000) {
          clearInterval(int);
          res.write('data: [DONE]\n\n');
          setTimeout(() => { try { res.end(); } catch {} }, 50);
          return;
        }
        // ~100 Hz
        res.write('data: token' + (n++) + '\n\n');
      }, 10);
      req.on('close', () => { clearInterval(int); try { res.end(); } catch {} });
      return;
    }
    res.statusCode = 404; res.end('Not found');
  });
  return new Promise((resolve) => {
    server.listen({ port }, () => {
      const address = server.address();
      const portActual = typeof address === 'string' ? 0 : address.port;
      resolve({ server, port: portActual, close: () => new Promise(res => server.close(() => res())) });
    });
  });
}

module.exports = { startMockServer };
