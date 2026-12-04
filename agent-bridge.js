// Agent-Brücke: lokale Schnittstelle, über die das Claude-Plugin (MCP-Server) die laufende App steuert.
//  • lauscht nur auf 127.0.0.1, zufälliger Port, Zugang nur mit zufälligem Schlüssel
//  • Port + Schlüssel stehen in <userData>/agent-bridge.json (nur für den eigenen Benutzer lesbar)
//  • Befehle laufen im Fenster über window.__agent.call(method, params)
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

function create({ app, getWindow, userDir }) {
  const FILE = path.join(userDir, 'agent-bridge.json');
  let server = null;
  let token = '';
  let queue = Promise.resolve(); // Befehle strikt nacheinander

  function writeInfo(port) {
    const info = { port, token, pid: process.pid, version: app.getVersion(), started: new Date().toISOString() };
    fs.mkdirSync(userDir, { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(info, null, 2), { mode: 0o600 });
  }
  function removeInfo() {
    try {
      const cur = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      if (cur.pid === process.pid) fs.unlinkSync(FILE);
    } catch { /* schon weg */ }
  }

  async function inRenderer(method, params) {
    const win = getWindow();
    if (!win || win.isDestroyed()) throw new Error('Kein Fenster offen');
    const code = `window.__agent ? window.__agent.call(${JSON.stringify(method)}, ${JSON.stringify(params || {})}) : '__notready__'`;
    for (let i = 0; i < 60; i++) {
      // Zeitlimit, damit ein hängender Befehl nicht alle folgenden blockiert
      const r = await Promise.race([
        win.webContents.executeJavaScript(code, true),
        new Promise((_, rej) => setTimeout(() => rej(new Error('Zeitüberschreitung in der App')), 170000)),
      ]);
      if (r !== '__notready__') return r;
      await new Promise((res) => setTimeout(res, 250));
    }
    throw new Error('App ist noch nicht bereit');
  }

  async function handle(method, params) {
    const win = getWindow();
    switch (method) {
      case 'ping': return { app: app.getName(), version: app.getVersion() };
      case 'focus':
        if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
        return { ok: true };
      case 'screenshot': {
        if (!win) throw new Error('Kein Fenster offen');
        const wasHidden = win.isMinimized() || !win.isVisible() || !win.isFocused();
        if (win.isMinimized()) win.restore();
        if (wasHidden) { win.show(); win.focus(); }
        await new Promise((r) => setTimeout(r, wasHidden ? 700 : 150)); // Animationen laufen erst im sichtbaren Fenster
        let img = await win.webContents.capturePage();
        const { width } = img.getSize();
        const max = Math.min(params?.maxWidth || 1400, 2400);
        if (width > max) img = img.resize({ width: max, quality: 'good' });
        return { png: img.toPNG().toString('base64'), size: img.getSize() };
      }
      default: {
        const r = await inRenderer(method, params);
        if (r && r.__error) throw new Error(r.__error);
        return r;
      }
    }
  }

  function start() {
    if (server) return;
    token = crypto.randomBytes(24).toString('hex');
    server = http.createServer((req, res) => {
      const send = (code, obj) => {
        const body = JSON.stringify(obj);
        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
        res.end(body);
      };
      const port = server.address().port;
      // Schutz gegen Webseiten (DNS-Rebinding/CSRF): Host muss stimmen, kein Origin, Schlüssel muss passen
      const hostOk = req.headers.host === `127.0.0.1:${port}` || req.headers.host === `localhost:${port}`;
      const given = String(req.headers['x-agent-token'] || '');
      const tokenOk = given.length === token.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token));
      if (req.method !== 'POST' || req.url !== '/rpc' || !hostOk || req.headers.origin || !tokenOk) return send(403, { error: 'forbidden' });
      const chunks = [];
      let size = 0;
      req.on('data', (c) => { size += c.length; if (size > 8 * 1024 * 1024) req.destroy(); else chunks.push(c); });
      req.on('end', () => {
        let msg;
        try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(400, { error: 'invalid json' }); }
        const run = queue.then(() => handle(String(msg.method || ''), msg.params || {}));
        queue = run.catch(() => {});
        run.then((result) => send(200, { result }), (e) => send(200, { error: e?.message || String(e) }));
      });
    });
    server.on('error', () => { server = null; });
    server.listen(0, '127.0.0.1', () => writeInfo(server.address().port));
  }

  function stop() {
    removeInfo();
    if (server) { try { server.close(); } catch { /* */ } server = null; }
  }

  app.on('will-quit', stop);
  process.on('exit', removeInfo);
  return { start, stop, running: () => !!server, file: FILE };
}

module.exports = { create };
