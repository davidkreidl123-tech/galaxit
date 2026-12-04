#!/usr/bin/env node
// MCP-Server (stdio) für das Claude-Plugin. Ohne Abhängigkeiten – nur Node.
// Spricht über die lokale Agent-Brücke mit der laufenden App und startet sie bei Bedarf.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, execFileSync } = require('child_process');

const APP = require('./app.json');
const TOOLS = require('./tools.js');

// ------------------------------------------------------------ App finden & verbinden
function userDirs() {
  const names = [APP.productName, APP.id];
  const home = os.homedir();
  let base;
  if (process.platform === 'win32') base = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  else if (process.platform === 'darwin') base = path.join(home, 'Library', 'Application Support');
  else base = process.env.XDG_CONFIG_HOME || path.join(home, '.config');
  const dirs = names.map((n) => path.join(base, n));
  const custom = process.env[`${APP.id.toUpperCase()}_USERDATA`]; // eigenes Profil (Tests)
  return custom ? [custom] : dirs;
}
function readBridge() {
  for (const dir of userDirs()) {
    try { return JSON.parse(fs.readFileSync(path.join(dir, 'agent-bridge.json'), 'utf8')); } catch { /* nächster */ }
  }
  return null;
}

function post(info, method, params, timeout) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ method, params });
    const req = http.request({
      host: '127.0.0.1', port: info.port, path: '/rpc', method: 'POST', timeout,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'x-agent-token': info.token },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const msg = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (msg.error) reject(Object.assign(new Error(msg.error), { app: true })); else resolve(msg.result);
        } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => req.destroy(new Error('Zeitüberschreitung')));
    req.on('error', reject);
    req.end(body);
  });
}

function findExecutable() {
  const env = process.env[`${APP.id.toUpperCase()}_EXE`];
  if (env && fs.existsSync(env)) return env;
  const home = os.homedir();
  const P = APP.productName;
  let list = [];
  if (process.platform === 'win32') {
    const la = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    list = [path.join(la, 'Programs', P, `${P}.exe`), path.join(process.env.ProgramFiles || 'C:\\Program Files', P, `${P}.exe`)];
  } else if (process.platform === 'darwin') {
    list = [`/Applications/${P}.app`, path.join(home, 'Applications', `${P}.app`)];
  } else {
    for (const dir of [path.join(home, 'Applications'), path.join(home, 'Downloads'), home, '/opt']) {
      try {
        for (const f of fs.readdirSync(dir)) if (f.toLowerCase().startsWith(APP.id) && f.endsWith('.AppImage')) list.push(path.join(dir, f));
      } catch { /* fehlt */ }
    }
  }
  return list.find((p) => fs.existsSync(p)) || null;
}

function launch() {
  const exe = findExecutable();
  if (!exe) {
    throw new Error(`${APP.productName} ist nicht installiert (oder nicht gefunden). Download: https://github.com/${APP.repo}/releases/latest`
      + ` – oder Pfad per Umgebungsvariable ${APP.id.toUpperCase()}_EXE angeben.`);
  }
  if (process.platform === 'win32') {
    // über WMI starten: so hängt die App nicht am Prozessbaum von Claude und bleibt offen
    const cmd = `"${exe}"`.replace(/'/g, "''");
    try {
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${cmd}' } | Out-Null`],
      { stdio: 'ignore', windowsHide: true, timeout: 20000 });
      return;
    } catch { /* Fallback unten */ }
    spawn(exe, [], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
  } else if (process.platform === 'darwin') {
    spawn('open', ['-a', exe], { detached: true, stdio: 'ignore' }).unref();
  } else {
    spawn(exe, [], { detached: true, stdio: 'ignore' }).unref();
  }
}

let launching = null;
async function connect() {
  let info = readBridge();
  if (info) {
    try { await post(info, 'ping', {}, 3000); return info; } catch (e) { if (e.app) return info; }
  }
  if (!launching) {
    launching = (async () => {
      launch();
      const until = Date.now() + 40000;
      while (Date.now() < until) {
        await new Promise((r) => setTimeout(r, 700));
        info = readBridge();
        if (!info) continue;
        try { await post(info, 'ping', {}, 2000); return info; } catch { /* startet noch */ }
      }
      throw new Error(`${APP.productName} wurde gestartet, meldet sich aber nicht. Ist in den Einstellungen „Claude-Zugriff“ ausgeschaltet?`);
    })().finally(() => { launching = null; });
  }
  return launching;
}

async function call(method, params, timeout = 120000) {
  const info = await connect();
  try {
    return await post(info, method, params, timeout);
  } catch (e) {
    // nur bei Verbindungsfehlern (App zwischendurch geschlossen) neu verbinden – nie bei Zeitüberschreitung
    if (e.app || !/ECONNREFUSED|ECONNRESET|socket hang up/.test(e.code || e.message)) throw e;
    const again = await connect();
    return post(again, method, params, timeout);
  }
}

// ------------------------------------------------------------ MCP (JSON-RPC über stdio)
function resolvePaths(args) {
  const out = { ...args };
  for (const k of ['path']) if (typeof out[k] === 'string' && out[k]) out[k] = path.resolve(out[k].replace(/^~(?=$|[\\/])/, os.homedir()));
  return out;
}

async function runTool(name, args) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) throw new Error(`Unbekanntes Werkzeug: ${name}`);
  const params = resolvePaths(args || {});
  if (t.method === 'screenshot') {
    await call('focus', {});
    const r = await call('screenshot', { maxWidth: params.maxWidth });
    return [{ type: 'image', data: r.png, mimeType: 'image/png' }, { type: 'text', text: `Screenshot ${r.size.width}×${r.size.height}` }];
  }
  if (t.method === 'focus') { await call('focus', {}); return [{ type: 'text', text: `${APP.productName} ist im Vordergrund.` }]; }
  const result = await call(t.method, params, t.timeout);
  const text = t.format ? t.format(result, params) : JSON.stringify(result, null, 2);
  return [{ type: 'text', text }];
}

function send(msg) { process.stdout.write(`${JSON.stringify(msg)}\n`); }

async function onMessage(msg) {
  const { id, method, params } = msg;
  if (id === undefined) return; // Benachrichtigung
  try {
    let result;
    if (method === 'initialize') {
      result = {
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: APP.id, version: APP.version },
        instructions: APP.instructions,
      };
    } else if (method === 'ping') {
      result = {};
    } else if (method === 'tools/list') {
      result = { tools: TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations ? { annotations } : {}) })) };
    } else if (method === 'tools/call') {
      try {
        result = { content: await runTool(params.name, params.arguments) };
      } catch (e) {
        result = { content: [{ type: 'text', text: `Fehler: ${e.message}` }], isError: true };
      }
    } else if (method === 'resources/list') {
      result = { resources: [] };
    } else if (method === 'prompts/list') {
      result = { prompts: [] };
    } else {
      return send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    }
    send({ jsonrpc: '2.0', id, result });
  } catch (e) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: e.message } });
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); continue; }
    onMessage(msg);
  }
});
process.stdin.on('end', () => process.exit(0));
