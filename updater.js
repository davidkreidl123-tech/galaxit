// Galaxit-Updater: prüft GitHub-Releases, lädt das passende Paket und tauscht die App aus.
//   Windows: Galaxit-win-x64-vX.zip        → Ordner ersetzen (Installer via WMI)
//   macOS:   Galaxit-mac-<arm64|x64>-vX.zip → Galaxit.app ersetzen (Shell-Skript)
//   Linux:   Galaxit-linux-x86_64-vX.AppImage → AppImage-Datei ersetzen
const { app, net, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;
const { spawn, execFile } = require('child_process');

const pkg = require('./package.json');
const REPO = pkg.galaxit && pkg.galaxit.repo; // "owner/galaxit"
const ASSET = {
  win32: /^Galaxit-win-x64.*\.zip$/i,
  darwin: new RegExp(`^Galaxit-mac-${process.arch === 'arm64' ? 'arm64' : 'x64'}.*\\.zip$`, 'i'),
  linux: /^Galaxit-linux-x86_64.*\.AppImage$/i,
}[process.platform];

/** .app-Bundle, in dem Galaxit auf dem Mac läuft */
const macAppPath = () => process.execPath.replace(/\/Contents\/MacOS\/[^/]+$/, '');

/** Kann diese Installation sich selbst aktualisieren? (sonst nur Hinweis + Download-Seite) */
function canAutoUpdate() {
  if (!app.isPackaged || !ASSET) return false;
  if (process.platform === 'linux') return !!process.env.APPIMAGE; // nur die AppImage-Version
  if (process.platform === 'darwin') {
    const p = macAppPath();
    if (!p.endsWith('.app') || p.startsWith('/Volumes/')) return false; // läuft direkt aus dem DMG/ZIP-Laufwerk
    try { fs.accessSync(path.dirname(p), fs.constants.W_OK); return true; } catch { return false; }
  }
  return true;
}

function cmpVersion(a, b) {
  const pa = String(a).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).replace(/^v/, '').split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  }
  return 0;
}

async function fetchJson(url) {
  const res = await net.fetch(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Galaxit-Updater' } });
  if (!res.ok) throw new Error(`GitHub antwortet mit ${res.status}`);
  return res.json();
}

/** Liefert {available, current, latest, notes, url, size, page} */
async function check() {
  const current = app.getVersion();
  if (!REPO) return { available: false, current, error: 'Kein Repository konfiguriert' };
  const rel = await fetchJson(`https://api.github.com/repos/${REPO}/releases/latest`);
  const latest = String(rel.tag_name || '').replace(/^v/, '');
  const asset = ASSET && (rel.assets || []).find((a) => ASSET.test(a.name));
  return {
    available: !!asset && cmpVersion(latest, current) > 0,
    canAutoUpdate: canAutoUpdate(),
    current, latest,
    notes: rel.body || '',
    url: asset && asset.browser_download_url,
    size: asset && asset.size,
    page: rel.html_url,
  };
}

/** Lädt das ZIP herunter, meldet Fortschritt (0..1) */
async function download(info, onProgress) {
  const dir = path.join(app.getPath('temp'), 'galaxit-update');
  await fsp.rm(dir, { recursive: true, force: true });
  await fsp.mkdir(dir, { recursive: true });
  const zip = path.join(dir, process.platform === 'linux' ? 'update.AppImage' : 'update.zip');
  const res = await net.fetch(info.url, { headers: { 'User-Agent': 'Galaxit-Updater' } });
  if (!res.ok || !res.body) throw new Error(`Download fehlgeschlagen (${res.status})`);
  const total = Number(res.headers.get('content-length')) || info.size || 0;
  const out = fs.createWriteStream(zip);
  const reader = res.body.getReader();
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    got += value.length;
    if (!out.write(Buffer.from(value))) await new Promise((r) => out.once('drain', r));
    if (total) onProgress(got / total);
  }
  await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
  if (info.size && got !== info.size) throw new Error('Download unvollständig');
  return { dir, zip };
}

/** Neue Version einspielen. Danach schließt main.js das Fenster; Galaxit startet neu. */
async function installAndRestart(dl) {
  if (!canAutoUpdate()) throw new Error('Diese Installation kann sich nicht selbst aktualisieren – bitte die neue Version von der Download-Seite holen.');
  if (process.platform === 'linux') return installLinux(dl);
  if (process.platform === 'darwin') return installMac(dl);
  return installWindows(dl);
}

// Linux (AppImage): Datei atomar ersetzen. Unter Linux darf eine laufende Datei überschrieben
// werden (der laufende Prozess behält die alte). Neustart übernimmt Electron beim Beenden.
async function installLinux({ zip }) {
  const target = process.env.APPIMAGE;
  const tmp = `${target}.galaxit-new`;
  await fsp.copyFile(zip, tmp);
  await fsp.chmod(tmp, 0o755);
  await fsp.rename(tmp, target);
  app.relaunch({ execPath: target, args: ['--updated'] });
  return true;
}

const run = (cmd, args) => new Promise((res, rej) => execFile(cmd, args, (e, out, err) => (e ? rej(new Error(err || e.message)) : res(out))));

// macOS: ZIP mit ditto entpacken (erhält Signatur & Symlinks), dann nach dem Beenden per
// Shell-Skript das .app-Bundle tauschen. Unter macOS überlebt ein detached-Prozess das Beenden.
async function installMac({ dir, zip }) {
  const appPath = macAppPath();
  const x = path.join(dir, 'x');
  await fsp.rm(x, { recursive: true, force: true });
  await run('/usr/bin/ditto', ['-x', '-k', zip, x]);
  const fresh = path.join(x, 'Galaxit.app');
  if (!fs.existsSync(fresh)) throw new Error('Galaxit.app nicht im Update gefunden');
  await run('/usr/bin/xattr', ['-dr', 'com.apple.quarantine', fresh]).catch(() => {});
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const started = path.join(dir, 'started.txt');
  const log = path.join(dir, 'update.log');
  const sh = path.join(dir, 'apply-update.sh');
  await fsp.writeFile(sh, `#!/bin/sh
date > ${q(started)}
exec >> ${q(log)} 2>&1
i=0; while kill -0 ${process.pid} 2>/dev/null && [ $i -lt 60 ]; do sleep 0.5; i=$((i+1)); done
sleep 0.5
rm -rf ${q(appPath + '.old')}
if mv ${q(appPath)} ${q(appPath + '.old')} && mv ${q(fresh)} ${q(appPath)}; then
  rm -rf ${q(appPath + '.old')}; echo "Update erfolgreich"
else
  [ -d ${q(appPath + '.old')} ] && [ ! -d ${q(appPath)} ] && mv ${q(appPath + '.old')} ${q(appPath)}
  echo "FEHLER beim Austausch – alte Version wiederhergestellt"
fi
open -n ${q(appPath)} --args --updated && echo "Galaxit neu gestartet"
`, { mode: 0o755 });
  await fsp.rm(started, { force: true });
  spawn('/bin/sh', [sh], { detached: true, stdio: 'ignore' }).unref();
  for (let i = 0; i < 100; i++) {
    if (fs.existsSync(started)) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('Das Installationsskript ist nicht gestartet. Galaxit bleibt offen.');
}

/** Windows: Hilfsskript, das nach dem Beenden die Dateien ersetzt und Galaxit neu startet. */
async function installWindows({ dir, zip }) {
  const target = path.dirname(process.execPath);
  const exe = process.execPath;
  const log = path.join(dir, 'update.log');
  const ps1 = path.join(dir, 'apply-update.ps1');
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const script = `
Set-Content -LiteralPath ${q(path.join(dir, 'started.txt'))} -Value (Get-Date -Format o)
$ErrorActionPreference = 'Stop'
Start-Transcript -Path ${q(log)} -Force | Out-Null
try {
  # warten, bis Galaxit beendet ist
  for ($i = 0; $i -lt 60; $i++) { if (-not (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 500 }
  Start-Sleep -Milliseconds 500
  $x = Join-Path ${q(dir)} 'x'
  if (Test-Path $x) { Remove-Item $x -Recurse -Force }
  Expand-Archive -LiteralPath ${q(zip)} -DestinationPath $x -Force
  $src = Get-ChildItem $x -Recurse -Filter 'Galaxit.exe' | Select-Object -First 1
  if (-not $src) { throw 'Galaxit.exe nicht im Update gefunden' }
  $from = $src.DirectoryName
  # alte App-Dateien sichern, dann ersetzen (Rollback bei Fehler)
  $bak = ${q(target)} + '.old'
  if (Test-Path $bak) { Remove-Item $bak -Recurse -Force }
  robocopy ${q(target)} $bak /E /NFL /NDL /NJH /NJS /NP | Out-Null
  robocopy $from ${q(target)} /MIR /R:5 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) {
    robocopy $bak ${q(target)} /MIR /R:5 /W:1 /NFL /NDL /NJH /NJS /NP | Out-Null
    throw "Kopieren fehlgeschlagen (robocopy $LASTEXITCODE) - alte Version wiederhergestellt"
  }
  Remove-Item $bak -Recurse -Force -ErrorAction SilentlyContinue
  Write-Output 'Update erfolgreich'
} catch {
  Write-Output "FEHLER: $_"
} finally {
  try { Start-Process -FilePath ${q(exe)} -ArgumentList '--updated'; Write-Output 'Galaxit neu gestartet' }
  catch { Write-Output "Neustart fehlgeschlagen: $_" }
  Stop-Transcript | Out-Null
}
`;
  await fsp.writeFile(ps1, String.fromCharCode(0xFEFF) + script, 'utf8');
  const slog = path.join(dir, 'spawn.log');
  const started = path.join(dir, 'started.txt');
  const note = (m) => { try { fs.appendFileSync(slog, `${new Date().toISOString()} ${m}\n`); } catch { /* */ } };
  await fsp.rm(started, { force: true });
  note(`launch installer via WMI for ${ps1}`);
  // Warum so umständlich:
  //  - Galaxit (Electron/Chromium) läuft in einem Windows-Job-Objekt: alle Kindprozesse werden beim
  //    Beenden mitgerissen – ein normal gestarteter Installer stirbt also genau dann, wenn er loslegen soll.
  //  - Mit detached:true entkommt er zwar, bekommt aber keine Konsole, und Windows PowerShell 5.1
  //    beendet sich dann sofort mit Code 0, ohne das Skript auszuführen.
  // Lösung: Windows selbst (WMI, Win32_Process.Create) startet den Installer. Er gehört dann nicht zu
  // Galaxit, läuft aber in derselben Desktop-Sitzung, sodass das neu gestartete Galaxit sichtbar ist.
  const inner = `powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${ps1}"`;
  const launch = `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = ${q(inner)} } | Out-Null`;
  const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-Command', launch], {
    stdio: 'ignore', windowsHide: true,
  });
  let failed = null;
  child.on('error', (e) => { failed = e; note(`error ${e.message}`); });
  child.on('exit', (code, sig) => note(`exit code=${code} signal=${sig}`));
  note(`pid ${child.pid}`);
  child.unref();
  // erst weitermachen (und Galaxit schließen), wenn das Skript nachweislich läuft
  for (let i = 0; i < 100; i++) {
    if (fs.existsSync(started)) { note('script started'); return true; }
    if (failed) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  note('script did NOT start');
  try { child.kill(); } catch { /* */ }
  throw new Error('Das Installationsprogramm ist nicht gestartet. Galaxit bleibt offen – bitte später erneut versuchen.');
}

function openReleasePage(url) { if (url) shell.openExternal(url); }

module.exports = { check, download, installAndRestart, openReleasePage, cmpVersion, canAutoUpdate, REPO };
