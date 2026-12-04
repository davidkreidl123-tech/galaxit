// Galaxit – Hauptprozess (Fenster, Dateizugriff, Autosave-Backend)
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, Menu } = require('electron');
const IS_MAC = process.platform === 'darwin';
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

// Testläufe (GALAXIT_SCREENSHOT) bekommen ein eigenes Profil, damit sie eine laufende Galaxit-Instanz nicht stören
if (process.env.GALAXIT_SCREENSHOT) {
  app.setPath('userData', process.env.GALAXIT_PROFILE || path.join(app.getPath('temp'), 'galaxit-test-profile'));
  // Messläufe: Chromium-Schalter testweise setzen (z. B. "disable-gpu" oder "a=b,c")
  if (process.env.GALAXIT_NOGPU) app.disableHardwareAcceleration();
  for (const s of (process.env.GALAXIT_SWITCHES || '').split(',').filter(Boolean)) {
    const [k, v] = s.split('=');
    app.commandLine.appendSwitch(k, v);
  }
}

const USER = app.getPath('userData');

// ---------------------------------------------------------------- Startsicherheit
// Startprotokoll: hilft, wenn Galaxit auf einem PC „gar nicht startet“
const STARTLOG = path.join(USER, 'startup.log');
function slog(msg) {
  try {
    fs.mkdirSync(USER, { recursive: true });
    fs.appendFileSync(STARTLOG, `${new Date().toISOString()} ${msg}\n`);
  } catch { /* egal */ }
}
try { if (fs.statSync(STARTLOG).size > 200000) fs.unlinkSync(STARTLOG); } catch { /* */ }
slog(`start v${app.getVersion()} ${process.platform}-${process.arch} exe=${process.execPath}`);

// Fehler nie verschlucken: Meldung anzeigen statt still zu verschwinden
process.on('uncaughtException', (err) => {
  slog(`FEHLER ${err && err.stack}`);
  try { dialog.showErrorBox('Galaxit – unerwarteter Fehler', `${err && err.message}\n\nDetails stehen in:\n${STARTLOG}`); } catch { /* */ }
});

// Grafiktreiber-Probleme: nach einem GPU-Absturz beim nächsten Start ohne Grafikbeschleunigung
const NOGPU_FLAG = path.join(USER, 'disable-gpu');
if (fs.existsSync(NOGPU_FLAG)) { app.disableHardwareAcceleration(); slog('Grafikbeschleunigung aus (nach früherem GPU-Absturz)'); }
let gpuCrashes = 0;
app.on('child-process-gone', (_e, d) => {
  slog(`Prozess beendet: ${d.type} ${d.reason} ${d.exitCode}`);
  if (d.type === 'GPU' && d.reason !== 'clean-exit' && !fs.existsSync(NOGPU_FLAG) && ++gpuCrashes >= 2) {
    try { fs.writeFileSync(NOGPU_FLAG, new Date().toISOString()); } catch { /* */ }
    slog('GPU mehrfach abgestürzt -> Neustart ohne Grafikbeschleunigung');
    app.relaunch();
    app.exit(0);
  }
});

const BACKUP_DIR = path.join(USER, 'backups');
const SETTINGS = path.join(USER, 'settings.json');
const MAX_BACKUPS = 30;

let win = null;
let pendingFile = null;
const bridge = require('./agent-bridge').create({ app, getWindow: () => win, userDir: USER });

function fileFromArgv(argv) {
  const f = argv.slice(1).find((a) => /\.(pdf|jpe?g|png)$/i.test(a) && fs.existsSync(a));
  return f ? path.resolve(f) : null;
}

// macOS: Dateien aus dem Finder kommen als Ereignis, nicht als Kommandozeile
app.on('open-file', (e, file) => {
  e.preventDefault();
  if (win && !win.isDestroyed()) {
    win.webContents.send('open-path', file);
    win.show();
  } else pendingFile = file;
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const f = fileFromArgv(argv);
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show(); // falls das Fenster (noch) unsichtbar ist
      win.focus();
      if (f) win.webContents.send('open-path', f);
    }
  });
}

function createWindow() {
  nativeTheme.themeSource = 'dark';
  win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 860,
    minHeight: 560,
    backgroundColor: '#05030f',
    title: 'Galaxit',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    // Windows/Linux: eigene Leiste mit eingeblendeten Fensterknöpfen rechts; macOS: Ampel links im Inhalt
    ...(IS_MAC
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 15 } }
      : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#00000000', symbolColor: '#cfc8ff', height: 44 } }),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });
  // macOS braucht ein Programmmenü, sonst gehen Cmd+Q, Cmd+C/V/X/A in Textfeldern nicht
  if (IS_MAC) {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' },
    ]));
  } else win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => { slog('Fenster bereit'); win.show(); });
  // Sicherheitsnetz: auf manchen PCs (Grafiktreiber, Remote-Desktop) kommt „ready-to-show“ nie –
  // dann das Fenster trotzdem zeigen, statt unsichtbar im Hintergrund zu laufen
  setTimeout(() => { if (win && !win.isDestroyed() && !win.isVisible()) { slog('Fenster per Zeitlimit angezeigt'); win.show(); } }, 4000);
  win.webContents.on('render-process-gone', (_e, d) => {
    slog(`Oberfläche abgestürzt: ${d.reason}`);
    if (d.reason === 'clean-exit') return;
    const r = dialog.showMessageBoxSync(win, {
      type: 'error', title: 'Galaxit', buttons: ['Neu laden', 'Beenden'],
      message: 'Die Galaxit-Oberfläche ist abgestürzt.', detail: 'Deine Dokumente wurden automatisch gespeichert.',
    });
    if (r === 0) win.reload(); else { allowClose = true; app.quit(); }
  });

  // Schließen erst, wenn der Renderer ungespeicherte Änderungen gesichert hat
  let allowClose = false;
  win.on('close', (e) => {
    if (allowClose) return;
    e.preventDefault();
    win.webContents.send('before-close');
    setTimeout(() => { allowClose = true; win && win.close(); }, 4000); // Notbremse
  });
  ipcMain.removeAllListeners('close-ok');
  ipcMain.once('close-ok', () => { allowClose = true; win.close(); });

  // Test-Hook: GALAXIT_SCREENSHOT=pfad.png -> Screenshot & beenden
  if (process.env.GALAXIT_SCREENSHOT) {
    win.webContents.on('console-message', (_e, level, msg) => console.log(`[renderer:${level}] ${msg}`));
    win.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const code = process.env.GALAXIT_EVAL
          || (process.env.GALAXIT_EVAL_FILE ? fs.readFileSync(process.env.GALAXIT_EVAL_FILE, 'utf8') : '');
        if (code) {
          try { await win.webContents.executeJavaScript(code); } catch (err) { console.error(err); }
          await new Promise((r) => setTimeout(r, Number(process.env.GALAXIT_WAIT || 3500)));
        }
        const img = await win.webContents.capturePage();
        fs.writeFileSync(process.env.GALAXIT_SCREENSHOT, img.toPNG());
        allowClose = true;
        app.quit();
      }, Number(process.env.GALAXIT_DELAY || 2500));
    });
  }
}

// ---------------------------------------------------------------- IPC
ipcMain.handle('get-pending-file', () => { const f = pendingFile; pendingFile = null; return f; });

ipcMain.handle('open-dialog', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: 'PDF oder Bilder öffnen',
    filters: [
      { name: 'PDF und Bilder', extensions: ['pdf', 'jpg', 'jpeg', 'png'] },
      { name: 'PDF', extensions: ['pdf'] },
      { name: 'Bilder', extensions: ['jpg', 'jpeg', 'png'] },
    ],
    properties: ['openFile', 'multiSelections'],
  });
  return r.canceled ? null : r.filePaths;
});

ipcMain.handle('save-dialog', async (_e, defaultPath) => {
  const r = await dialog.showSaveDialog(win, {
    title: 'Speichern unter',
    defaultPath,
    filters: [{ name: 'PDF', extensions: ['pdf'] }],
  });
  return r.canceled ? null : r.filePath;
});

ipcMain.handle('read-file', async (_e, p) => {
  const buf = await fsp.readFile(p);
  let writable = true;
  try { await fsp.access(p, fs.constants.W_OK); } catch { writable = false; }
  return { data: new Uint8Array(buf), writable, name: path.basename(p), size: buf.length };
});

// Atomares Schreiben: tmp-Datei -> fsync -> rename über Original
ipcMain.handle('write-file', async (_e, p, data) => {
  const tmp = p + '.galaxit-tmp';
  const fh = await fsp.open(tmp, 'w');
  try {
    await fh.writeFile(Buffer.from(data));
    await fh.sync();
  } finally {
    await fh.close();
  }
  for (let i = 0; ; i++) {
    try { await fsp.rename(tmp, p); break; } catch (err) {
      // Windows: Datei kurz von Virenscanner/Indexer gesperrt -> erneut versuchen
      if (i >= 8) { await fsp.unlink(tmp).catch(() => {}); throw err; }
      await new Promise((r) => setTimeout(r, 150 * (i + 1)));
    }
  }
  return { savedAt: Date.now() };
});

ipcMain.handle('backup-file', async (_e, p) => {
  await fsp.mkdir(BACKUP_DIR, { recursive: true });
  const base = path.basename(p, path.extname(p));
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
  const dst = path.join(BACKUP_DIR, `${base}_${stamp}.pdf`);
  await fsp.copyFile(p, dst);
  const files = await Promise.all((await fsp.readdir(BACKUP_DIR)).map(async (f) => {
    const full = path.join(BACKUP_DIR, f);
    return { full, t: (await fsp.stat(full)).mtimeMs };
  }));
  files.sort((a, b) => a.t - b.t);
  for (const f of files.slice(0, Math.max(0, files.length - MAX_BACKUPS))) await fsp.unlink(f.full).catch(() => {});
  return dst;
});

ipcMain.handle('rescue-file', async (_e, p, data) => {
  await fsp.mkdir(BACKUP_DIR, { recursive: true });
  const dst = path.join(BACKUP_DIR, `${path.basename(p, path.extname(p))}_WIEDERHERSTELLUNG.pdf`);
  await fsp.writeFile(dst, Buffer.from(data));
  return dst;
});

ipcMain.handle('load-settings', async () => {
  try { return JSON.parse(await fsp.readFile(SETTINGS, 'utf8')); } catch { return {}; }
});
ipcMain.handle('save-settings', async (_e, s) => {
  await fsp.mkdir(USER, { recursive: true });
  await fsp.writeFile(SETTINGS, JSON.stringify(s, null, 2));
});
ipcMain.handle('exists', (_e, p) => fs.existsSync(p));
ipcMain.handle('open-backups', async () => { await fsp.mkdir(BACKUP_DIR, { recursive: true }); shell.openPath(BACKUP_DIR); });
ipcMain.handle('set-title', (_e, t) => { if (win) win.setTitle(t); });

// ---------------------------------------------------------------- Updater
const updater = require('./updater');
let lastUpdate = null;
let downloaded = null;

async function checkForUpdates(manual = false) {
  try {
    const info = await updater.check();
    lastUpdate = info;
    if ((info.available || manual) && win) win.webContents.send('update-status', { type: 'checked', ...info, manual });
    return info;
  } catch (err) {
    if (manual && win) win.webContents.send('update-status', { type: 'error', message: err.message, manual });
    return { available: false, error: err.message };
  }
}

ipcMain.handle('app-info', () => ({
  version: app.getVersion(), repo: updater.REPO, packaged: app.isPackaged, platform: process.platform,
  canAutoUpdate: updater.canAutoUpdate(),
  justUpdated: process.argv.includes('--updated'),
}));
// Testmodus: echte Maus-/Tastatureingaben einspeisen – nur wenn GALAXIT_SCREENSHOT gesetzt ist
ipcMain.handle('test-input', async (_e, steps) => {
  if (!process.env.GALAXIT_SCREENSHOT || !win) return false;
  const wc = win.webContents;
  const pause = (ms = 25) => new Promise((r) => setTimeout(r, ms));
  for (const s of steps) {
    if (s.click) {
      const [x, y] = s.click;
      wc.sendInputEvent({ type: 'mouseMove', x, y });
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      await pause(s.hold || 60);
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    } else if (s.text) {
      for (const ch of s.text) {
        wc.sendInputEvent({ type: 'keyDown', keyCode: ch }); wc.sendInputEvent({ type: 'char', keyCode: ch }); wc.sendInputEvent({ type: 'keyUp', keyCode: ch });
        await pause();
      }
    } else if (s.wait) await pause(s.wait);
    await pause();
  }
  await pause(150);
  return true;
});

// Claude-Plugin: lokale Agent-Brücke an/aus
ipcMain.handle('agent-bridge', (_e, on) => { if (on === true) bridge.start(); else if (on === false) bridge.stop(); return bridge.running(); });
ipcMain.handle('update-check', () => checkForUpdates(true));
ipcMain.handle('update-download', async () => {
  const info = lastUpdate && lastUpdate.available ? lastUpdate : await updater.check();
  if (!info.available) throw new Error('Kein Update verfügbar');
  downloaded = await updater.download(info, (p) => win && win.webContents.send('update-status', { type: 'progress', progress: p }));
  return true;
});
ipcMain.handle('update-install', async () => {
  if (!downloaded) throw new Error('Update noch nicht heruntergeladen');
  await updater.installAndRestart(downloaded);
  // Renderer speichert offene Änderungen über den normalen Schließen-Weg
  setTimeout(() => win && win.close(), 200);
  return true;
});
// Nur Web- und Mail-Links nach außen öffnen (Links aus PDFs könnten sonst z. B. lokale Programme starten)
ipcMain.handle('open-external', (_e, url) => {
  if (/^(https?:|mailto:)/i.test(String(url))) shell.openExternal(url);
});

// Testläufe: Dialoge liefern feste Ziele im Testordner statt auf Eingaben zu warten
const TEST_OUT = process.env.GALAXIT_SCREENSHOT ? process.env.GALAXIT_TEST_OUT : null;
ipcMain.handle('choose-folder', async () => {
  if (TEST_OUT) return TEST_OUT;
  const r = await dialog.showOpenDialog(win, { title: 'Zielordner wählen', properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('save-dialog-ext', async (_e, defaultPath, name, ext) => {
  if (TEST_OUT) return path.join(TEST_OUT, path.basename(defaultPath));
  const r = await dialog.showSaveDialog(win, { defaultPath, filters: [{ name, extensions: [ext] }] });
  return r.canceled ? null : r.filePath;
});
ipcMain.handle('join-path', (_e, ...parts) => path.join(...parts));

// Drucken: Seitenbilder in ein verstecktes Fenster laden und den Windows-Druckdialog öffnen
ipcMain.handle('print-pages', async (_e, pages) => {
  const dir = path.join(app.getPath('temp'), 'galaxit-print');
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  let html = '<!doctype html><meta charset="utf-8"><style>@page{margin:0}html,body{margin:0;background:#fff}'
    + 'img{display:block;width:100%;height:100vh;object-fit:contain;page-break-after:always;break-after:page}'
    + 'img:last-child{page-break-after:auto;break-after:auto}</style>';
  for (let i = 0; i < pages.length; i++) {
    const f = `p${String(i + 1).padStart(4, '0')}.jpg`;
    await fsp.writeFile(path.join(dir, f), Buffer.from(pages[i]));
    html += `<img src="${f}">`;
  }
  await fsp.writeFile(path.join(dir, 'print.html'), html);
  const pw = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await pw.loadFile(path.join(dir, 'print.html'));
  return new Promise((resolve) => {
    pw.webContents.print({ silent: false, printBackground: true }, (ok, reason) => {
      pw.destroy();
      resolve({ ok, reason });
    });
  });
});

app.whenReady().then(() => {
  pendingFile = pendingFile || fileFromArgv(process.argv); // macOS: evtl. schon per open-file gesetzt
  createWindow();
  let st = {};
  try { st = JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { /* erste Ausführung */ }
  if (st.agentBridge !== false) bridge.start();
  if (app.isPackaged && !process.env.GALAXIT_SCREENSHOT) {
    setTimeout(() => checkForUpdates(false), 6000);
    setInterval(() => checkForUpdates(false), 6 * 60 * 60 * 1000);
  }
});
app.on('window-all-closed', () => app.quit());
