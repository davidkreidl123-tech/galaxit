// ============================================================
//  GALAXIT – PDF-Reader mit Autosave
// ============================================================
import * as pdfjsLib from '../node_modules/pdfjs-dist/build/pdf.mjs';
import { installAgent } from './agent.js';
import { hydrateIcons, icon } from './icons.js';
import { startStars, setStarsEnabled, setStarsDim } from './stars.js';
import { extractGalaxit, buildPdf } from './pdfio.js';
import { reorganize, imagesToPdf as imagesToPdfBytes, replacePagesWithImages, addInvisibleText } from './docops.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = '../node_modules/pdfjs-dist/build/pdf.worker.mjs';

const api = window.galaxit;
const $ = (s) => document.querySelector(s);
const SVGNS = 'http://www.w3.org/2000/svg';

const COLORS = ['#ffe14d', '#3ef0ff', '#ff5fd2', '#7dff8a', '#9b7bff', '#ff3b5c', '#1d2b8f', '#111111'];
const COLORED_TOOLS = ['highlight', 'pen', 'text', 'note'];

const S = {
  settings: {
    autosave: true, delay: 1.5, backup: true, stars: true,
    recent: [], lastPage: {}, zoom: null, penWidth: 3,
    colors: { highlight: '#ffe14d', pen: '#ff3b5c', text: '#1d2b8f', note: '#9b7bff' },
  },
  path: null, name: '', baseBytes: null, pdf: null, readOnly: false, readOnlyReason: '',
  pages: [], zoom: 1, tool: 'select', current: 0,
  annots: [], undo: [], redo: [],
  dirty: false, dirtySince: 0, saving: false, saveAgain: false, saveTimer: 0, savingPromise: null,
  backupPromise: null, lastSaved: null, rescueWarned: false,
  textCache: new Map(),
  search: { term: '', hits: [], idx: -1 },
  sidebar: false,
  host: null, // Seiten-Container des aktiven Dokuments
  tabs: [], active: -1,
};
window.__galaxit = S; // für Tests/Debug

// Alles, was zu EINEM Dokument gehört. Beim Tab-Wechsel wird dieser Teil von S ein-/ausgelagert.
const DOC_KEYS = ['path', 'name', 'baseBytes', 'pdf', 'readOnly', 'readOnlyReason', 'pages', 'zoom', 'current',
  'annots', 'undo', 'redo', 'dirty', 'dirtySince', 'saveAgain', 'backupPromise', 'lastSaved', 'rescueWarned',
  'textCache', 'search', 'ready', 'host', 'formValues', 'isNew', 'redactions', 'fieldObjects', 'fieldById', 'hasForms', 'sel'];
const emptyDoc = () => ({
  path: null, name: '', baseBytes: null, pdf: null, readOnly: false, readOnlyReason: '', pages: [], zoom: 1,
  current: 0, annots: [], undo: [], redo: [], dirty: false, dirtySince: 0, saveAgain: false, backupPromise: null,
  lastSaved: null, rescueWarned: false, textCache: new Map(), search: { term: '', hits: [], idx: -1 }, ready: false,
  host: null, formValues: {}, isNew: false, redactions: [], fieldObjects: null, fieldById: {}, hasForms: false,
  sel: new Set(),
});

// ------------------------------------------------------------ Hilfen
const uid = () => 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmtTime = (d) => d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

function toast(msg, kind = '') {
  const el = document.createElement('div');
  el.className = 'toast ' + kind;
  el.textContent = msg;
  $('#toasts').append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, kind === 'err' ? 6000 : 2800);
}

function persistSettings() { api.saveSettings(S.settings).catch(() => {}); }

// Während Claude (Plugin) einen Befehl ausführt, gelten Rückfragen als bestätigt – Claude hat sie ausdrücklich angefordert
let agentAuto = 0;
function modal({ title, text = '', input = false, password = false, ok = 'OK', cancel = 'Abbrechen' }) {
  if (agentAuto > 0) return Promise.resolve(input ? '' : true);
  return new Promise((resolve) => {
    const back = document.createElement('div');
    back.className = 'modal-backdrop';
    back.innerHTML = `<div class="modal glass">
      <div class="modal-head"><img src="../assets/logo.svg" class="modal-logo" alt=""><div><div class="modal-title"></div><div class="muted"></div></div></div>
      ${input ? `<div class="page-box" style="padding:4px 0 8px"><input class="mi" style="width:100%;height:38px;text-align:left;padding:0 12px" type="${password ? 'password' : 'text'}"></div>` : ''}
      <div class="modal-foot">${cancel ? `<button class="pill-btn ghost" data-r="0">${cancel}</button>` : '<span></span>'}<button class="pill-btn" data-r="1">${ok}</button></div></div>`;
    back.querySelector('.modal-title').textContent = title;
    back.querySelector('.muted').textContent = text;
    const inp = back.querySelector('.mi');
    const done = (v) => { back.remove(); resolve(v); };
    back.addEventListener('click', (e) => {
      const r = e.target.closest('[data-r]');
      if (r) done(r.dataset.r === '1' ? (input ? inp.value : true) : (input ? null : false));
    });
    back.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') done(input ? inp.value : true);
      if (e.key === 'Escape') done(input ? null : false);
      e.stopPropagation();
    });
    document.body.append(back);
    (inp || back.querySelector('[data-r="1"]')).focus();
  });
}

// ------------------------------------------------------------ Autosave-Anzeige
function setSync(state, text) {
  const el = $('#sync');
  el.dataset.state = state;
  const t = {
    idle: 'Bereit',
    saved: S.lastSaved ? `Gespeichert · ${fmtTime(S.lastSaved)}` : 'Alles gespeichert',
    pending: 'Änderungen…',
    saving: 'Speichert…',
    error: 'Speichern fehlgeschlagen',
    off: S.dirty ? 'Nicht gespeichert · Autosave aus' : 'Autosave aus',
    readonly: S.readOnlyReason === 'encrypted' ? 'Geschützt · nur lesen' : 'Nur lesen',
    unsaved: 'Neu · Strg+S zum Speichern',
  }[state];
  const tabEl = document.querySelectorAll('#tabs .tab')[S.active];
  if (tabEl) tabEl.classList.toggle('dirty', !!S.dirty);
  $('#syncText').textContent = text || t;
  el.title = state === 'readonly'
    ? 'Diese Datei kann nicht direkt beschrieben werden. „Speichern unter…“ legt eine bearbeitbare Kopie an.'
    : `Autosave ${S.settings.autosave ? 'an' : 'aus'} · Verzögerung ${S.settings.delay}s`;
}

function refreshSync() {
  if (!S.pdf) return setSync('idle');
  if (!S.path) return setSync('unsaved');
  if (S.readOnly) return setSync('readonly');
  if (S.saving) return setSync('saving');
  if (!S.settings.autosave) return setSync('off');
  if (S.dirty) return setSync('pending');
  setSync('saved');
}

// ------------------------------------------------------------ Autosave
function markDirty() {
  if (!S.pdf) return;
  if (S.readOnly) { refreshSync(); return; }
  S.dirty = true;
  if (!S.path) { refreshSync(); return; } // neues Dokument: wartet auf „Speichern unter“
  if (!S.dirtySince) S.dirtySince = Date.now();
  if (S.settings.backup && !S.backupPromise) {
    S.backupPromise = api.backupFile(S.path).catch(() => null);
  }
  clearTimeout(S.saveTimer);
  if (S.settings.autosave) S.saveTimer = setTimeout(() => save(), S.settings.delay * 1000);
  refreshSync();
}

// Sicherheitsnetz: bei Dauer-Bearbeitung spätestens alle 20 s speichern
setInterval(() => {
  if (S.dirty && S.path && S.settings.autosave && !S.saving && Date.now() - S.dirtySince > 20000) save();
}, 2000);

async function save({ manual = false } = {}) {
  clearTimeout(S.saveTimer);
  if (!S.pdf) return true;
  if (!S.path) return manual ? saveAs() : false;
  if (S.readOnly) {
    if (manual) toast('Diese PDF kann nicht überschrieben werden. Nutze „Speichern unter…“.', 'warn');
    return false;
  }
  if (!S.dirty && !manual) return true;
  if (S.saving) { S.saveAgain = true; return S.savingPromise; }

  S.saving = true;
  setSync('saving');
  const path = S.path, base = S.baseBytes, forms = { ...S.formValues };
  const snapshot = JSON.parse(JSON.stringify(S.annots));
  const since = S.dirtySince;
  S.dirty = false; S.dirtySince = 0;

  S.savingPromise = (async () => {
    let bytes, ok = false;
    try {
      if (S.backupPromise) await S.backupPromise;
      bytes = await buildPdf(base, snapshot, forms);
      await api.writeFile(path, bytes);
      if (path === S.path) S.lastSaved = new Date();
      if (manual) toast('Gespeichert ✦');
      ok = true;
    } catch (err) {
      if (path === S.path) { S.dirty = true; S.dirtySince = since || Date.now(); }
      if (bytes && !S.rescueWarned) {
        try {
          const r = await api.rescueFile(path, bytes);
          S.rescueWarned = true;
          toast(`Datei gesperrt – Sicherheitskopie: ${r}`, 'warn');
        } catch { /* egal */ }
      }
      if (manual) toast(`Speichern fehlgeschlagen: ${err.message}`, 'err');
      console.error(err);
    }
    S.saving = false;
    const again = S.saveAgain;
    S.saveAgain = false;
    if (!ok && path === S.path) {
      setSync('error');
      if (S.settings.autosave) { clearTimeout(S.saveTimer); S.saveTimer = setTimeout(() => save(), 5000); }
    } else {
      refreshSync();
      if (again && S.dirty) save();
    }
    return ok;
  })();
  return S.savingPromise;
}

async function flush() {
  if (S.saving) await S.savingPromise;
  if (S.dirty && !S.readOnly && S.settings.autosave) await save();
}

async function saveAs() {
  if (!S.pdf) return;
  if (S.readOnlyReason === 'encrypted') return toast('Passwortgeschützte PDFs können nicht neu gespeichert werden.', 'warn');
  const p = await api.saveDialog(S.path || S.name);
  if (!p) return false;
  return saveTo(p);
}
/** Aktives Dokument als neue Datei speichern und ab jetzt mit ihr weiterarbeiten */
async function saveTo(p) {
  try {
    const bytes = await buildPdf(S.baseBytes, S.annots, S.formValues);
    await api.writeFile(p, bytes);
  } catch (e) { toast(`Speichern fehlgeschlagen: ${e.message}`, 'err'); return false; }
  S.path = p; S.name = p.split(/[\\/]/).pop(); S.isNew = false;
  S.readOnly = false; S.readOnlyReason = ''; S.dirty = false; S.dirtySince = 0;
  S.backupPromise = Promise.resolve(); S.lastSaved = new Date();
  addRecent(p);
  updateTitle(); refreshSync(); renderTabs(); persistSession();
  toast(`Gespeichert als ${S.name}`);
  return true;
}

// ------------------------------------------------------------ Öffnen
const IMAGE_RE = /\.(jpe?g|png)$/i;

async function openPath(p, { activate = true } = {}) {
  if (!p) return;
  // schon offen? -> nur hinwechseln
  const open = S.tabs.findIndex((t) => (t === S.tabs[S.active] ? S.path : t.state.path) === p);
  if (open >= 0) { if (activate) await activateTab(open); return; }
  if (IMAGE_RE.test(p)) return imagesToPdf([p]);
  let file;
  try { file = await api.readFile(p); } catch (e) { return toast(`Datei konnte nicht gelesen werden: ${e.message}`, 'err'); }
  const head = new TextDecoder('latin1').decode(file.data.slice(0, 1024));
  if (!head.includes('%PDF')) return toast('Das ist keine PDF-Datei.', 'err');
  return loadDocument({ path: p, name: file.name, bytes: file.data, writable: file.writable });
}

async function openPdfJs(bytes) {
  const task = pdfjsLib.getDocument({
    data: bytes.slice(),
    cMapUrl: '../node_modules/pdfjs-dist/cmaps/', cMapPacked: true,
    standardFontDataUrl: '../node_modules/pdfjs-dist/standard_fonts/',
    isEvalSupported: false,
  });
  task.onPassword = async (update, reason) => {
    const pw = await modal({
      title: reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD ? 'Falsches Passwort' : 'Geschützte PDF',
      text: 'Bitte das Passwort eingeben.', input: true, password: true, ok: 'Entsperren',
    });
    if (pw == null) task.destroy(); else update(pw);
  };
  return task.promise;
}

/** Lädt PDF-Bytes in einen NEUEN Tab. path=null -> neues, noch ungespeichertes Dokument. */
async function loadDocument({ path, name, bytes, writable = true, isNew = false }) {
  const ext = await extractGalaxit(bytes);
  let pdf;
  try { pdf = await openPdfJs(ext.baseBytes); } catch (e) {
    if (!/destroy/i.test(e.message)) toast(`PDF konnte nicht geöffnet werden: ${e.message}`, 'err');
    return;
  }
  await stashActive();
  const host = document.createElement('div');
  host.className = 'pages';
  $('#viewer').append(host);
  Object.assign(S, emptyDoc(), {
    path, name, pdf, baseBytes: ext.baseBytes, host, isNew,
    readOnly: ext.readOnly || !writable,
    readOnlyReason: ext.reason || (writable ? '' : 'readonly'),
    annots: ext.annots,
  });
  S.tabs.push({ id: uid(), state: null });
  S.active = S.tabs.length - 1;
  document.body.classList.add('has-doc');
  setStarsDim(true);
  if (path) addRecent(path);
  await loadFormInfo();
  await buildPages();
  const z = S.settings.zoom;
  if (z) setZoom(z, false); else fitWidth();
  const last = path ? clamp(S.settings.lastPage[path] || 0, 0, S.pages.length - 1) : 0;
  $('#viewer').scrollTop = 0;
  requestAnimationFrame(() => {
    if (last > 0) gotoPage(last, false);
    setCurrent(last);
    S.ready = true; // erst ab jetzt Seitenwechsel merken
  });
  afterSwitch();
  if (isNew) { S.dirty = true; refreshSync(); toast(`${name} erstellt – Strg+S zum Speichern`); }
  else if (S.readOnly) toast(S.readOnlyReason === 'encrypted' ? 'Geschützte PDF – nur lesen. „Speichern unter…“ ist gesperrt.' : 'Datei ist schreibgeschützt – nutze „Speichern unter…“.', 'warn');
  else toast(`${name} geöffnet${ext.annots.length ? ` · ${ext.annots.length} Anmerkungen` : ''}`);
  persistSession();
  $('#viewer').focus();
}

// ------------------------------------------------------------ Tabs
/** Aktives Dokument sichern und auslagern (Seiten-Bitmaps werden freigegeben). */
async function stashActive() {
  if (S.active < 0 || !S.tabs[S.active]) return;
  finishTextEditor();
  hideNotePop(true);
  if (S.saving) await S.savingPromise;
  if (S.dirty && S.path && !S.readOnly && S.settings.autosave) await save();
  clearTimeout(S.saveTimer);
  const tab = S.tabs[S.active];
  const v = $('#viewer');
  tab.scroll = [v.scrollTop, v.scrollLeft];
  tab.state = {};
  for (const k of DOC_KEYS) tab.state[k] = S[k];
  for (const p of S.pages) unloadPage(p);
  if (S.host) S.host.hidden = true;
}

async function activateTab(i) {
  if (i === S.active || !S.tabs[i]) return;
  await stashActive();
  S.active = i;
  const tab = S.tabs[i];
  Object.assign(S, tab.state);
  tab.state = null;
  S.host.hidden = false;
  layout();
  const v = $('#viewer');
  [v.scrollTop, v.scrollLeft] = tab.scroll || [0, 0];
  afterSwitch();
  if (S.dirty && S.path && S.settings.autosave) markDirty();
  persistSession();
}

function afterSwitch() {
  updateTitle();
  refreshSync();
  updateUndoButtons();
  $('#pageCount').textContent = `/ ${S.pages.length}`;
  $('#zoomLabel').textContent = `${Math.round(S.zoom * 100)}%`;
  $('#pageInput').value = S.current + 1;
  $('#searchInput').value = S.search.term || '';
  $('#searchCount').textContent = '';
  if (S.sidebar) buildThumbs();
  updateRedactBar();
  renderTabs();
}

async function closeTab(i) {
  if (!S.tabs[i]) return;
  if (i !== S.active) await activateTab(i);
  finishTextEditor();
  hideNotePop(true);
  if (S.saving) await S.savingPromise;
  if (S.dirty && !S.readOnly) {
    if (S.path && S.settings.autosave) await save();
    else {
      const ok = await modal({ title: 'Änderungen speichern?', text: `${S.name} hat ungespeicherte Änderungen.`, ok: 'Speichern', cancel: 'Verwerfen' });
      if (ok && !(await save({ manual: true }))) return;
    }
  }
  clearTimeout(S.saveTimer);
  if (S.path) { S.settings.lastPage[S.path] = S.current; }
  for (const p of S.pages) { try { p.task?.cancel(); } catch { /* */ } unloadPage(p); io.unobserve(p.el); }
  S.host?.remove();
  S.pdf?.destroy();
  S.tabs.splice(i, 1);
  S.active = -1;
  Object.assign(S, emptyDoc());
  $('#thumbs').innerHTML = '';
  if (S.tabs.length) {
    const next = Math.min(i, S.tabs.length - 1);
    const tab = S.tabs[next];
    S.active = next;
    Object.assign(S, tab.state);
    tab.state = null;
    S.host.hidden = false;
    layout();
    const v = $('#viewer');
    [v.scrollTop, v.scrollLeft] = tab.scroll || [0, 0];
    afterSwitch();
  } else {
    document.body.classList.remove('has-doc');
    setStarsDim(false);
    closeSearch();
    afterSwitch();
    renderRecent();
  }
  persistSession();
}

function tabName(t, i) { return i === S.active ? S.name : t.state.name; }
function tabDirty(t, i) { return i === S.active ? S.dirty : t.state.dirty; }

function renderTabs() {
  const host = $('#tabs');
  host.innerHTML = '';
  S.tabs.forEach((t, i) => {
    const b = document.createElement('div');
    b.className = 'tab' + (i === S.active ? ' active' : '') + (tabDirty(t, i) ? ' dirty' : '');
    b.title = (i === S.active ? S.path : t.state.path) || 'Neues Dokument (noch nicht gespeichert)';
    b.innerHTML = '<span class="tab-dot"></span><span class="tab-name"></span><button class="tab-x" data-tip="Schließen  Strg+W">×</button>';
    b.querySelector('.tab-name').textContent = tabName(t, i);
    b.addEventListener('mousedown', (e) => {
      if (e.button === 1) { e.preventDefault(); closeTab(i); }
    });
    b.addEventListener('click', (e) => {
      if (e.target.closest('.tab-x')) closeTab(i); else activateTab(i);
    });
    host.append(b);
  });
  const add = document.createElement('button');
  add.className = 'tab-add';
  add.dataset.tip = 'PDF in neuem Tab öffnen  Strg+T';
  add.textContent = '+';
  add.onclick = () => CMD.open();
  host.append(add);
  host.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function persistSession() {
  const paths = S.tabs.map((t, i) => (i === S.active ? S.path : t.state.path));
  S.settings.session = { paths: paths.filter(Boolean), active: Math.max(0, paths.filter(Boolean).indexOf(S.path)) };
  persistSettingsSoon();
}

function updateTitle() {
  api.setTitle(S.pdf ? `${S.name} – Galaxit` : 'Galaxit');
}

function addRecent(p) {
  const name = p.split(/[\\/]/).pop();
  S.settings.recent = [{ path: p, name, t: Date.now() }, ...S.settings.recent.filter((r) => r.path !== p)].slice(0, 8);
  persistSettings();
}

async function renderRecent() {
  const list = $('#recentList');
  list.innerHTML = '';
  const items = [];
  for (const r of S.settings.recent) if (await api.exists(r.path)) items.push(r);
  $('#recent').hidden = !items.length;
  for (const r of items) {
    const b = document.createElement('button');
    b.className = 'recent-item';
    b.innerHTML = '<div class="recent-icon">PDF</div><div class="recent-meta"><div class="recent-name"></div><div class="recent-path"></div></div><div class="recent-time"></div>';
    b.querySelector('.recent-name').textContent = r.name;
    b.querySelector('.recent-path').textContent = r.path.replace(/[\\/][^\\/]*$/, '');
    b.querySelector('.recent-time').textContent = relTime(r.t);
    b.onclick = () => openPath(r.path);
    list.append(b);
  }
}

function relTime(t) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'gerade eben';
  if (s < 3600) return `vor ${Math.round(s / 60)} Min.`;
  if (s < 86400) return `vor ${Math.round(s / 3600)} Std.`;
  return new Date(t).toLocaleDateString('de-DE');
}

// ------------------------------------------------------------ Seiten
const io = new IntersectionObserver((entries) => {
  for (const e of entries) {
    const p = e.target._page; // Seite direkt am Element – Einträge können aus verborgenen Tabs kommen
    if (!p) continue;
    p.near = e.isIntersecting;
    if (p.near) queueRender(p); else unloadPage(p);
  }
}, { root: $('#viewer'), rootMargin: '500px 0px' });

async function buildPages() {
  const host = S.host;
  host.innerHTML = '';
  const proxies = await Promise.all(Array.from({ length: S.pdf.numPages }, (_, i) => S.pdf.getPage(i + 1)));
  S.pages = proxies.map((page, i) => {
    const el = document.createElement('div');
    el.className = 'page';
    el.dataset.index = i;
    // nur die ersten Seiten gleiten herein – 60 gleichzeitige Animationen kosteten unnötig GPU-Speicher
    if (i < 4) { el.classList.add('rise'); el.style.animationDelay = `${i * 60}ms`; }
    el.innerHTML = '<div class="loading">✦</div><span class="num"></span>';
    el.querySelector('.num').textContent = `${i + 1}`;
    const hl = document.createElementNS(SVGNS, 'svg');
    hl.setAttribute('class', 'ink hl');
    hl.style.mixBlendMode = 'multiply';
    const svg = document.createElementNS(SVGNS, 'svg');
    svg.setAttribute('class', 'ink');
    const catcher = document.createElement('div');
    catcher.className = 'catcher';
    el.append(hl, svg, catcher);
    host.append(el);
    const p = { index: i, page, vp1: page.getViewport({ scale: 1 }), el, hl, svg, catcher, canvas: null, textDiv: null, renderedZoom: 0, task: null, near: false };
    el._page = p;
    bindPageEvents(p);
    io.observe(el);
    return p;
  });
  $('#pageCount').textContent = `/ ${S.pages.length}`;
  if (S.sidebar) buildThumbs();
}

function layout() {
  for (const p of S.pages) {
    p.vp = p.page.getViewport({ scale: S.zoom });
    p.el.style.width = `${Math.floor(p.vp.width)}px`;
    p.el.style.height = `${Math.floor(p.vp.height)}px`;
    p.el.style.setProperty('--scale-factor', S.zoom);
    drawAnnots(p);
  }
  // Beim Zoomen zeigt die vorhandene Seite sofort skaliert an; scharf neu gerendert wird erst,
  // wenn der Zoom zur Ruhe kommt (statt bei jedem Mausrad-Schritt alles neu zu rendern).
  clearTimeout(rerenderTimer);
  const settle = () => { for (const p of S.pages) if (p.near) queueRender(p); };
  if (S.pages.some((p) => p.renderedZoom)) rerenderTimer = setTimeout(settle, 180);
  else settle();
}
let rerenderTimer = 0;

let renderQueue = [];
let rendering = 0;
function queueRender(p) {
  if (p.renderedZoom === S.zoom || renderQueue.includes(p)) return;
  renderQueue.push(p);
  pump();
}
function pump() {
  while (rendering < 2 && renderQueue.length) {
    // sichtbare Seiten zuerst
    renderQueue.sort((a, b) => Math.abs(a.index - S.current) - Math.abs(b.index - S.current));
    const p = renderQueue.shift();
    if (!p.near || p.renderedZoom === S.zoom || !S.pdf) continue;
    rendering++;
    renderPage(p).finally(() => { rendering--; pump(); });
  }
}

async function renderPage(p) {
  const zoom = S.zoom;
  const vp = p.page.getViewport({ scale: zoom });
  // Schärfe bis 2x, aber höchstens ~8 Mio. Pixel pro Seite (≈32 MB statt bis zu 100 MB bei hohem Zoom)
  const dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(8e6 / (vp.width * vp.height)));
  const canvas = document.createElement('canvas');
  canvas.className = 'render';
  canvas.width = Math.floor(vp.width * dpr);
  canvas.height = Math.floor(vp.height * dpr);
  try { p.task?.cancel(); } catch { /* */ }
  p.task = p.page.render({
    canvasContext: canvas.getContext('2d', { alpha: false }),
    viewport: vp,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
    // Bei Formularen zeichnet PDF.js die Felder nicht ins Bild, sondern als echte Eingabefelder darüber
    annotationMode: S.hasForms ? pdfjsLib.AnnotationMode.ENABLE_FORMS : pdfjsLib.AnnotationMode.ENABLE,
    annotationStorage: S.hasForms ? S.pdf.annotationStorage : undefined,
  });
  try { await p.task.promise; } catch { return; }
  if (zoom !== S.zoom || !p.near) { canvas.width = 0; canvas.height = 0; return; }
  freeSurface(p.canvas);
  p.el.querySelector('.loading')?.remove();
  p.el.prepend(canvas);
  p.canvas = canvas;

  const div = document.createElement('div');
  div.className = 'textLayer';
  try {
    const tl = new pdfjsLib.TextLayer({ textContentSource: await getText(p.index), container: div, viewport: vp });
    await tl.render();
    p.textDiv?.remove();
    p.el.insertBefore(div, p.hl);
    p.textDiv = div;
  } catch { /* Textlayer optional */ }
  try { await renderAnnotationLayer(p, vp); } catch (e) { console.warn('AnnotationLayer', e); }
  p.renderedZoom = zoom;
}

/** Links und Formularfelder der PDF als bedienbare HTML-Ebene. */
async function renderAnnotationLayer(p, vp) {
  p.annDiv?.remove(); p.annDiv = null;
  const annotations = (await p.page.getAnnotations({ intent: 'display' }))
    .filter((a) => a.subtype === 'Link' || a.subtype === 'Widget');
  if (!annotations.length) return;
  const div = document.createElement('div');
  div.className = 'annotationLayer';
  const viewport = vp.clone({ dontFlip: true });
  const layer = new pdfjsLib.AnnotationLayer({
    div, accessibilityManager: null, annotationCanvasMap: null, annotationEditorUIManager: null,
    page: p.page, viewport, structTreeLayer: null,
  });
  await layer.render({
    viewport, div, annotations, page: p.page, linkService, renderForms: true,
    annotationStorage: S.pdf.annotationStorage, imageResourcesPath: '', downloadManager: null,
    enableScripting: false, hasJSActions: false, fieldObjects: S.fieldObjects,
  });
  p.el.insertBefore(div, p.catcher);
  p.annDiv = div;
}

// Minimaler Link-Dienst für PDF.js: interne Sprünge im Dokument, externe Links nur http(s)/mailto
const linkService = {
  externalLinkEnabled: true, isInPresentationMode: false, eventBus: null,
  get pagesCount() { return S.pages.length; },
  get page() { return S.current + 1; }, set page(v) { gotoPage(v - 1); },
  get rotation() { return 0; }, set rotation(_v) { /* */ },
  addLinkAttributes(link, url) {
    link.href = url; link.title = url; link.rel = 'noopener';
    link.onclick = (e) => { e.preventDefault(); api.openExternal(url); return false; };
  },
  getDestinationHash: () => '#', getAnchorUrl: () => '#',
  async goToDestination(dest) {
    const d = typeof dest === 'string' ? await S.pdf.getDestination(dest) : dest;
    if (!Array.isArray(d)) return;
    const idx = typeof d[0] === 'object' ? await S.pdf.getPageIndex(d[0]) : d[0];
    gotoPage(idx);
  },
  goToPage(n) { gotoPage(n - 1); },
  setHash() {}, executeNamedAction(a) { if (a === 'NextPage') gotoPage(S.current + 1); else if (a === 'PrevPage') gotoPage(S.current - 1); },
  executeSetOCGState() {}, cachePageRef() {}, isPageVisible: () => true, isPageCached: () => true,
};

/** Formularfelder des Dokuments einlesen (Name ↔ Widget-ID). */
async function loadFormInfo() {
  S.fieldObjects = null; S.fieldById = {}; S.hasForms = false;
  try {
    const fo = await S.pdf.getFieldObjects();
    if (!fo || !Object.keys(fo).length) return;
    S.fieldObjects = fo;
    for (const [name, list] of Object.entries(fo)) for (const o of list) S.fieldById[o.id] = { name, type: o.type, exportValues: o.exportValues };
    S.hasForms = true;
  } catch { /* keine Formulare */ }
}

// Eingaben in Formularfeldern -> Werte merken -> Autosave
document.addEventListener('input', onFormInput, true);
document.addEventListener('change', onFormInput, true);
function onFormInput(e) {
  const t = e.target;
  if (!t.closest?.('.annotationLayer')) return;
  const id = t.getAttribute('data-element-id') || t.closest('[data-annotation-id]')?.dataset.annotationId;
  const f = S.fieldById[id];
  if (!f) return;
  let v;
  if (t.type === 'checkbox') v = t.checked;
  else if (t.type === 'radio') { if (!t.checked) return; v = f.exportValues; }
  else v = t.value;
  if (S.formValues[f.name] === v) return;
  S.formValues = { ...S.formValues, [f.name]: v };
  markDirty();
}

// Seiten-Oberfläche (Canvas oder Bild) sofort freigeben statt auf die Garbage-Collection zu warten
function freeSurface(el) {
  if (!el) return;
  if (el.tagName === 'IMG') URL.revokeObjectURL(el.src);
  else { el.width = 0; el.height = 0; }
  el.remove();
}

function unloadPage(p) {
  try { p.task?.cancel(); } catch { /* */ }
  renderQueue = renderQueue.filter((q) => q !== p);
  if (!p.canvas) return;
  freeSurface(p.canvas); p.canvas = null;
  try { p.page.cleanup(); } catch { /* läuft gerade noch */ }
  p.textDiv?.remove(); p.textDiv = null;
  p.annDiv?.remove(); p.annDiv = null;
  p.renderedZoom = 0;
  if (!p.el.querySelector('.loading')) {
    const l = document.createElement('div'); l.className = 'loading'; l.textContent = '✦'; p.el.prepend(l);
  }
}

function getText(i) {
  if (!S.textCache.has(i)) S.textCache.set(i, S.pdf.getPage(i + 1).then((pg) => pg.getTextContent()));
  return S.textCache.get(i);
}

// ------------------------------------------------------------ Zoom & Navigation
function setZoom(z, keep = true) {
  z = clamp(z, 0.25, 5);
  const v = $('#viewer');
  const ry = (v.scrollTop + v.clientHeight / 2) / Math.max(1, v.scrollHeight);
  const rx = (v.scrollLeft + v.clientWidth / 2) / Math.max(1, v.scrollWidth);
  S.zoom = z;
  layout();
  if (keep) {
    v.scrollTop = ry * v.scrollHeight - v.clientHeight / 2;
    v.scrollLeft = rx * v.scrollWidth - v.clientWidth / 2;
  }
  $('#zoomLabel').textContent = `${Math.round(z * 100)}%`;
  S.settings.zoom = z;
  persistSettings();
}

function fitWidth() {
  if (!S.pages.length) return;
  const w = Math.max(...S.pages.slice(0, 5).map((p) => p.vp1.width));
  setZoom(Math.min(1.6, ($('#viewer').clientWidth - 90) / w));
}

function gotoPage(i, smooth = true) {
  const p = S.pages[clamp(i, 0, S.pages.length - 1)];
  if (!p) return;
  $('#viewer').scrollTo({ top: p.el.offsetTop - 20, behavior: smooth ? 'smooth' : 'auto' });
}

let scrollRaf = 0;
$('#viewer').addEventListener('scroll', () => {
  if (scrollRaf || !S.ready) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    const v = $('#viewer');
    const line = v.scrollTop + v.clientHeight * 0.35;
    let cur = 0;
    for (const p of S.pages) { if (p.el.offsetTop <= line) cur = p.index; else break; }
    if (cur !== S.current) setCurrent(cur);
  });
});

function setCurrent(i) {
  S.current = i;
  $('#pageInput').value = i + 1;
  document.querySelectorAll('.thumb.active').forEach((t) => t.classList.remove('active'));
  const t = document.querySelector(`.thumb[data-index="${i}"]`);
  if (t) { t.classList.add('active'); t.scrollIntoView({ block: 'nearest' }); }
  if (S.path && S.ready) { S.settings.lastPage[S.path] = i; persistSettingsSoon(); }
}
let settingsTimer = 0;
function persistSettingsSoon() { clearTimeout(settingsTimer); settingsTimer = setTimeout(persistSettings, 1500); }

// ------------------------------------------------------------ Miniaturen
const thumbIo = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const el = e.target;
    thumbIo.unobserve(el);
    const p = S.pages[+el.dataset.index];
    if (!p) continue;
    const scale = 130 / p.vp1.width;
    const vp = p.page.getViewport({ scale });
    const c = document.createElement('canvas');
    c.width = Math.floor(vp.width * 1.5); c.height = Math.floor(vp.height * 1.5);
    c.style.width = `${Math.floor(vp.width)}px`; c.style.height = `${Math.floor(vp.height)}px`;
    p.page.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp, transform: [1.5, 0, 0, 1.5, 0, 0] }).promise
      .then(() => el.querySelector('.ph')?.replaceWith(c)).catch(() => {});
  }
}, { root: $('#thumbs'), rootMargin: '400px 0px' });

function buildThumbs() {
  const host = $('#thumbs');
  host.innerHTML = '';
  S.sel = S.sel || new Set();
  for (const p of S.pages) {
    const t = document.createElement('div');
    t.className = 'thumb' + (p.index === S.current ? ' active' : '') + (S.sel.has(p.index) ? ' selected' : '');
    t.dataset.index = p.index;
    t.draggable = true;
    const ph = document.createElement('div');
    ph.className = 'ph';
    ph.style.width = '130px';
    ph.style.height = `${Math.round((130 * p.vp1.height) / p.vp1.width)}px`;
    const label = document.createElement('span');
    label.textContent = p.index + 1;
    const tools = document.createElement('div');
    tools.className = 'thumb-tools';
    tools.innerHTML = `<button data-op="rotL" data-tip="Nach links drehen">⟲</button><button data-op="rotR" data-tip="Nach rechts drehen">⟳</button><button data-op="del" data-tip="Seite löschen">✕</button>`;
    t.append(ph, label, tools);
    t.addEventListener('click', (e) => {
      const op = e.target.closest('[data-op]')?.dataset.op;
      if (op) {
        if (!S.sel.has(p.index)) S.sel = new Set([p.index]);
        if (op === 'rotL') rotatePages(-90); else if (op === 'rotR') rotatePages(90); else deletePages();
        return;
      }
      if (e.ctrlKey || e.metaKey) {
        S.sel.has(p.index) ? S.sel.delete(p.index) : S.sel.add(p.index);
      } else if (e.shiftKey && S.selAnchor != null) {
        const [a, b] = [Math.min(S.selAnchor, p.index), Math.max(S.selAnchor, p.index)];
        S.sel = new Set(Array.from({ length: b - a + 1 }, (_, k) => a + k));
      } else {
        S.sel = new Set([p.index]);
        gotoPage(p.index);
      }
      if (!e.shiftKey) S.selAnchor = p.index;
      updateThumbSelection();
    });
    t.addEventListener('dragstart', (e) => {
      if (!S.sel.has(p.index)) { S.sel = new Set([p.index]); updateThumbSelection(); }
      e.dataTransfer.setData('text/galaxit-pages', JSON.stringify([...S.sel]));
      e.dataTransfer.effectAllowed = 'move';
    });
    t.addEventListener('dragover', (e) => {
      if (!e.dataTransfer.types.includes('text/galaxit-pages')) return;
      e.preventDefault();
      e.stopPropagation();
      const r = t.getBoundingClientRect();
      const after = e.clientY > r.top + r.height / 2;
      t.classList.toggle('drop-before', !after);
      t.classList.toggle('drop-after', after);
    });
    t.addEventListener('dragleave', () => t.classList.remove('drop-before', 'drop-after'));
    t.addEventListener('drop', (e) => {
      const data = e.dataTransfer.getData('text/galaxit-pages');
      if (!data) return;
      e.preventDefault();
      e.stopPropagation();
      const after = t.classList.contains('drop-after');
      t.classList.remove('drop-before', 'drop-after');
      movePages(JSON.parse(data), after ? p.index + 1 : p.index);
    });
    host.append(t);
    thumbIo.observe(t);
  }
  updateThumbSelection();
}

function updateThumbSelection() {
  document.querySelectorAll('#thumbs .thumb').forEach((t) => t.classList.toggle('selected', S.sel.has(+t.dataset.index)));
  const n = S.sel.size;
  $('#selInfo').textContent = n > 1 ? `${n} ausgewählt` : '';
}

function toggleSidebar() {
  S.sidebar = !S.sidebar;
  $('#sidebar').hidden = !S.sidebar;
  if (S.sidebar && S.pdf) buildThumbs();
  // passt die Seite neben der Seitenleiste nicht mehr in die Breite, neu einpassen
  requestAnimationFrame(() => {
    const v = $('#viewer');
    if (S.pdf && S.pages[0] && S.pages[0].el.offsetWidth + 60 > v.clientWidth) fitWidth();
  });
}

// ------------------------------------------------------------ Anmerkungen zeichnen
function vpPt(p, x, y) { return p.vp.convertToViewportPoint(x, y); }
function pdfPt(p, x, y) { return p.vp.convertToPdfPoint(x, y); }
function vpRect(p, [x0, y0, x1, y1]) {
  const [a, b] = vpPt(p, x0, y0), [c, d] = vpPt(p, x1, y1);
  return { x: Math.min(a, c), y: Math.min(b, d), w: Math.abs(c - a), h: Math.abs(d - b) };
}
function smoothD(pts) {
  const f = (v) => v.toFixed(1);
  if (pts.length === 1) return `M${f(pts[0][0])} ${f(pts[0][1])}L${f(pts[0][0])} ${f(pts[0][1])}`;
  let d = `M${f(pts[0][0])} ${f(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += `Q${f(pts[i][0])} ${f(pts[i][1])} ${f(mx)} ${f(my)}`;
  }
  const l = pts[pts.length - 1];
  return d + `L${f(l[0])} ${f(l[1])}`;
}
function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(SVGNS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent?.append(e);
  return e;
}

function drawAnnots(p) {
  if (!p.vp) return;
  const w = p.vp.width, h = p.vp.height;
  for (const s of [p.hl, p.svg]) { s.setAttribute('viewBox', `0 0 ${w} ${h}`); s.innerHTML = ''; }
  const z = S.zoom;
  for (const a of S.annots) {
    if (a.page !== p.index) continue;
    if (a.type === 'highlight') {
      const g = el('g', { class: 'ann', 'data-id': a.id, fill: a.color, 'fill-opacity': a.opacity ?? 0.45 }, p.hl);
      for (const r of a.rects) { const v = vpRect(p, r); el('rect', { x: v.x, y: v.y, width: v.w, height: v.h, rx: 1.5 }, g); }
      // Klickfläche für Radierer (die hl-Ebene ist multiply und liegt unter der Ink-Ebene)
      const hit = el('g', { class: 'ann', 'data-id': a.id, fill: 'transparent' }, p.svg);
      for (const r of a.rects) { const v = vpRect(p, r); el('rect', { x: v.x, y: v.y, width: v.w, height: v.h }, hit); }
    } else if (a.type === 'ink') {
      const g = el('g', { class: 'ann', 'data-id': a.id }, p.svg);
      for (const path of a.paths) {
        el('path', {
          d: smoothD(path.map(([x, y]) => vpPt(p, x, y))), fill: 'none', stroke: a.color, 'stroke-width': a.width * z,
          'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-opacity': a.opacity ?? 1,
        }, g);
      }
    } else if (a.type === 'text') {
      const v = vpRect(p, a.rect);
      const g = el('g', { class: 'ann text', 'data-id': a.id }, p.svg);
      el('rect', { x: v.x, y: v.y, width: v.w, height: v.h, fill: 'transparent' }, g);
      const t = el('text', { fill: a.color, 'font-size': a.size * z, 'font-family': 'Helvetica, Arial, sans-serif' }, g);
      a.text.split('\n').forEach((ln, i) => {
        const ts = el('tspan', { x: v.x + 2 * z, y: v.y + a.size * z * (0.93 + i * 1.25) }, t);
        ts.textContent = ln || ' ';
      });
    } else if (a.type === 'note') {
      const [x, y] = vpPt(p, a.x, a.y);
      const s = clamp(z, 0.8, 1.6);
      const g = el('g', { class: 'ann note', 'data-id': a.id, transform: `translate(${x} ${y}) scale(${s})`, style: `filter: drop-shadow(0 0 4px ${a.color})` }, p.svg);
      el('rect', { x: 1, y: 1, width: 20, height: 15, rx: 4, fill: a.color }, g);
      el('path', { d: 'M5 15.5 5 21 10.5 15.5Z', fill: a.color }, g);
      el('path', { d: 'M5 6h12M5 10.5h8', stroke: '#fff', 'stroke-width': 1.7, 'stroke-linecap': 'round' }, g);
    }
  }
  for (const r of S.redactions || []) {
    if (r.page !== p.index) continue;
    const v = vpRect(p, r.rect);
    el('rect', { class: 'redact-box', x: v.x, y: v.y, width: v.w, height: v.h }, p.svg);
  }
  drawHits(p);
}

function drawHits(p) {
  p.svg.querySelectorAll('.hit').forEach((h) => h.remove());
  const { hits, idx } = S.search;
  hits.forEach((hit, i) => {
    if (hit.page !== p.index || !hit.rect) return;
    const v = vpRect(p, hit.rect);
    el('rect', { class: 'hit' + (i === idx ? ' current' : ''), x: v.x - 1, y: v.y - 1, width: v.w + 2, height: v.h + 2, rx: 2 }, p.svg);
  });
}

function redraw(pageIdx) {
  if (pageIdx == null) S.pages.forEach(drawAnnots);
  else if (S.pages[pageIdx]) drawAnnots(S.pages[pageIdx]);
}

// ------------------------------------------------------------ Änderungen + Undo
function mutate(fn, pageIdx) {
  S.undo.push(JSON.stringify(S.annots));
  if (S.undo.length > 300) S.undo.shift();
  S.redo.length = 0;
  fn();
  redraw(pageIdx);
  markDirty();
  updateUndoButtons();
}
// Undo-Einträge: String = nur Anmerkungen; Objekt {base, annots} = Seitenumbau (ganze Basis-PDF)
async function restoreEntry(entry, pushTo) {
  if (typeof entry === 'string') {
    pushTo.push(JSON.stringify(S.annots));
    S.annots = JSON.parse(entry);
    redraw();
  } else {
    pushTo.push({ base: S.baseBytes, annots: JSON.stringify(S.annots) });
    await loadBase(entry.base, JSON.parse(entry.annots));
  }
  markDirty(); updateUndoButtons();
}
function undo() { if (S.undo.length) return restoreEntry(S.undo.pop(), S.redo); }
function redo() { if (S.redo.length) return restoreEntry(S.redo.pop(), S.undo); }

// ------------------------------------------------------------ Seitenumbau
/** Neue Basis-PDF übernehmen (mit Undo) und Ansicht neu aufbauen. */
async function replaceBase(newBase, newAnnots, msg) {
  S.undo.push({ base: S.baseBytes, annots: JSON.stringify(S.annots) });
  // ganze PDFs im Verlauf kosten Speicher: höchstens 12 Seitenumbau-Schritte behalten
  const big = S.undo.map((e, i) => (typeof e === 'string' ? -1 : i)).filter((i) => i >= 0);
  if (big.length > 12) S.undo.splice(big[0], 1);
  S.redo.length = 0;
  await loadBase(newBase, newAnnots);
  markDirty(); updateUndoButtons();
  if (msg) toast(msg);
}

async function loadBase(base, annots) {
  const keep = S.current;
  for (const p of S.pages) { unloadPage(p); io.unobserve(p.el); }
  S.pdf?.destroy();
  Object.assign(S, { baseBytes: base, annots, textCache: new Map(), search: { term: '', hits: [], idx: -1 }, ready: false });
  S.pdf = await openPdfJs(base);
  await loadFormInfo();
  // bereits eingetragene Formularwerte in die neue PDF.js-Instanz übernehmen
  for (const [id, f] of Object.entries(S.fieldById)) {
    if (!(f.name in S.formValues)) continue;
    const v = S.formValues[f.name];
    S.pdf.annotationStorage.setValue(id, typeof v === 'boolean' ? { value: v } : f.type === 'radiobutton' ? { value: v === f.exportValues } : { value: v });
  }
  await buildPages();
  layout();
  const target = clamp(keep, 0, S.pages.length - 1);
  requestAnimationFrame(() => { gotoPage(target, false); setCurrent(target); S.ready = true; });
  if (S.sidebar) buildThumbs();
}

const basePlan = () => S.pages.map((p) => ({ src: -1, index: p.index, rotate: 0 }));

// Seitenoperationen strikt nacheinander: jede rechnet mit dem Ergebnis der vorigen
// (sonst überschreibt z. B. ein schnelles „Verschieben“ ein gerade laufendes „Drehen“)
let opChain = Promise.resolve();
function queueOp(fn) {
  const run = opChain.then(fn, fn);
  opChain = run.catch(() => {});
  return run;
}
const selected = () => (S.sel?.size ? [...S.sel].sort((a, b) => a - b) : [S.current]);

/** Plan anwenden; Anmerkungen wandern mit ihrer Seite mit, gelöschte Seiten verlieren sie. */
async function applyPlan(plan, externals, msg) {
  if (S.readOnlyReason === 'encrypted') return toast('Geschützte PDFs können nicht umgebaut werden.', 'warn');
  const newIndex = new Map();
  plan.forEach((s, i) => { if (s.src === -1 && !newIndex.has(s.index)) newIndex.set(s.index, i); });
  const annots = S.annots.filter((a) => newIndex.has(a.page)).map((a) => ({ ...a, page: newIndex.get(a.page) }));
  const busy = toastBusy('Seiten werden umgebaut…');
  try {
    const bytes = await reorganize(S.baseBytes, plan, externals);
    S.sel = new Set();
    await replaceBase(bytes, annots, msg);
  } catch (e) { toast(`Seitenumbau fehlgeschlagen: ${e.message}`, 'err'); } finally { busy(); }
}

function rotatePages(delta) {
  const sel = new Set(selected());
  return queueOp(() => applyPlan(basePlan().map((s) => (sel.has(s.index) ? { ...s, rotate: delta } : s)), [], `${sel.size} Seite(n) gedreht`));
}
async function deletePages() {
  const sel = new Set(selected());
  if (sel.size >= S.pages.length) return toast('Mindestens eine Seite muss bleiben.', 'warn');
  if (!(await modal({ title: `${sel.size} Seite(n) löschen?`, text: 'Mit Strg+Z kannst du das rückgängig machen.', ok: 'Löschen' }))) return;
  return queueOp(() => applyPlan(basePlan().filter((s) => !sel.has(s.index)), [], `${sel.size} Seite(n) gelöscht`));
}
function movePages(indices, before) {
  return queueOp(() => {
    const set = new Set(indices);
    const rest = basePlan().filter((s) => !set.has(s.index));
    const moving = basePlan().filter((s) => set.has(s.index));
    const at = rest.findIndex((s) => s.index >= before);
    rest.splice(at < 0 ? rest.length : at, 0, ...moving);
    if (rest.every((s, i) => s.index === i)) return;
    return applyPlan(rest, [], 'Seiten verschoben');
  });
}
async function insertPdf() {
  const files = await api.openDialog();
  const pdfs = (files || []).filter((p) => /\.pdf$/i.test(p));
  if (!pdfs.length) return;
  const externals = [], extPlan = [];
  for (const p of pdfs) {
    try {
      const f = await api.readFile(p);
      const tmp = await window.PDFLib.PDFDocument.load(f.data, { ignoreEncryption: true });
      const k = externals.push(f.data) - 1;
      for (let i = 0; i < tmp.getPageCount(); i++) extPlan.push({ src: k, index: i, rotate: 0 });
    } catch (e) { toast(`${p.split(/[\\/]/).pop()}: ${e.message}`, 'err'); }
  }
  if (!extPlan.length) return;
  return queueOp(() => {
    const plan = basePlan();
    plan.splice(S.current + 1, 0, ...extPlan);
    return applyPlan(plan, externals, `${extPlan.length} Seite(n) nach Seite ${S.current + 1} eingefügt`);
  });
}
async function extractPages() {
  const idx = selected();
  const busy = toastBusy('Seiten werden extrahiert…');
  try {
    const plan = idx.map((i) => ({ src: -1, index: i, rotate: 0 }));
    const base = await reorganize(S.baseBytes, plan);
    const map = new Map(idx.map((v, i) => [v, i]));
    const annots = S.annots.filter((a) => map.has(a.page)).map((a) => ({ ...a, page: map.get(a.page) }));
    const bytes = await buildPdf(base, annots, S.formValues);
    const stem = S.name.replace(/\.pdf$/i, '');
    await loadDocument({ path: null, name: `${stem} – Seiten ${compactRanges(idx)}.pdf`, bytes, isNew: true });
  } catch (e) { toast(`Extrahieren fehlgeschlagen: ${e.message}`, 'err'); } finally { busy(); }
}
function compactRanges(idx) {
  const out = [];
  for (let i = 0; i < idx.length; i++) {
    let j = i;
    while (j + 1 < idx.length && idx[j + 1] === idx[j] + 1) j++;
    out.push(i === j ? `${idx[i] + 1}` : `${idx[i] + 1}-${idx[j] + 1}`);
    i = j;
  }
  return out.join(',');
}

async function imagesToPdf(paths) {
  const busy = toastBusy('Bilder werden zu PDF…');
  try {
    const images = [];
    for (const p of paths) {
      const f = await api.readFile(p);
      images.push({ bytes: f.data, type: /\.png$/i.test(p) ? 'png' : 'jpg' });
    }
    const bytes = await imagesToPdfBytes(images);
    const name = paths.length === 1 ? paths[0].split(/[\\/]/).pop().replace(/\.\w+$/, '.pdf') : `Bilder (${paths.length}).pdf`;
    await loadDocument({ path: null, name, bytes, isNew: true });
  } catch (e) { toast(`Bilder konnten nicht umgewandelt werden: ${e.message}`, 'err'); } finally { busy(); }
}

/** Dauer-Hinweis für längere Aktionen; Rückgabe schließt ihn. */
function toastBusy(msg) {
  const el = document.createElement('div');
  el.className = 'toast busy';
  el.textContent = msg;
  $('#toasts').append(el);
  return () => { el.classList.add('out'); setTimeout(() => el.remove(), 320); };
}
function updateUndoButtons() {
  document.querySelector('[data-cmd="undo"]').disabled = !S.undo.length;
  document.querySelector('[data-cmd="redo"]').disabled = !S.redo.length;
}
function addAnnot(a) {
  a.id = a.id || uid();
  a.modified = Date.now();
  mutate(() => S.annots.push(a), a.page);
  return a;
}
function removeAnnot(id) {
  const a = S.annots.find((x) => x.id === id);
  if (!a) return;
  mutate(() => { S.annots = S.annots.filter((x) => x.id !== id); }, a.page);
}

// ------------------------------------------------------------ Werkzeuge
function setTool(t) {
  if (t === 'sign' && !S.settings.signature) { openSignDialog(); return; }
  S.tool = t;
  document.body.dataset.tool = t;
  document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
  $('#swatches').hidden = !COLORED_TOOLS.includes(t);
  $('#widths').hidden = t !== 'pen';
  renderSwatches();
  if (t !== 'select') window.getSelection()?.removeAllRanges();
}

function renderSwatches() {
  const host = $('#swatches');
  host.innerHTML = '';
  const cur = S.settings.colors[S.tool];
  for (const c of COLORS) {
    const b = document.createElement('button');
    b.className = 'swatch' + (c === cur ? ' active' : '');
    b.style.setProperty('--c', c);
    b.dataset.tip = 'Farbe';
    b.onclick = () => { S.settings.colors[S.tool] = c; persistSettings(); renderSwatches(); };
    host.append(b);
  }
  document.querySelectorAll('.wbtn').forEach((b) => b.classList.toggle('active', +b.dataset.width === S.settings.penWidth));
}

function localXY(p, e) {
  const r = p.el.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
}

function bindPageEvents(p) {
  let drag = null;
  p.catcher.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const [x, y] = localXY(p, e);
    if (S.tool === 'highlight') {
      p.catcher.setPointerCapture(e.pointerId);
      drag = { x0: x, y0: y, rect: el('rect', { x, y, width: 0, height: 0, fill: S.settings.colors.highlight, 'fill-opacity': 0.25, stroke: S.settings.colors.highlight, 'stroke-dasharray': '4 3' }, p.svg) };
    } else if (S.tool === 'redact') {
      // Klick auf einen markierten Bereich entfernt ihn wieder
      const [px, py] = pdfPt(p, x, y);
      const hit = S.redactions.findIndex((r) => r.page === p.index && px >= Math.min(r.rect[0], r.rect[2]) && px <= Math.max(r.rect[0], r.rect[2]) && py >= Math.min(r.rect[1], r.rect[3]) && py <= Math.max(r.rect[1], r.rect[3]));
      if (hit >= 0) { S.redactions.splice(hit, 1); redraw(p.index); updateRedactBar(); return; }
      p.catcher.setPointerCapture(e.pointerId);
      drag = { redact: true, x0: x, y0: y, rect: el('rect', { class: 'redact-box', x, y, width: 0, height: 0 }, p.svg) };
    } else if (S.tool === 'sign') {
      placeSignature(p, x, y);
    } else if (S.tool === 'pen') {
      p.catcher.setPointerCapture(e.pointerId);
      const c = S.settings.colors.pen;
      drag = { pts: [[x, y]], path: el('path', { fill: 'none', stroke: c, 'stroke-width': S.settings.penWidth * S.zoom, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', style: `filter: drop-shadow(0 0 3px ${c})` }, p.svg) };
      drag.path.setAttribute('d', smoothD(drag.pts));
    } else if (S.tool === 'text') {
      // Textfeld erst nach dem Loslassen öffnen: während die Maus gedrückt ist, verliert Chromium sonst den Eingabefokus
      e.preventDefault();
      drag = { textAt: [x, y] };
    } else if (S.tool === 'note') {
      e.preventDefault();
      drag = { noteAt: [x, y] }; // Notiz erst beim Loslassen öffnen (sonst geht der Tastaturfokus verloren)
    }
  });
  p.catcher.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const [x, y] = localXY(p, e);
    if (drag.rect) {
      drag.rect.setAttribute('x', Math.min(x, drag.x0)); drag.rect.setAttribute('y', Math.min(y, drag.y0));
      drag.rect.setAttribute('width', Math.abs(x - drag.x0)); drag.rect.setAttribute('height', Math.abs(y - drag.y0));
    } else if (drag.pts) {
      const l = drag.pts[drag.pts.length - 1];
      if (Math.hypot(x - l[0], y - l[1]) < 1.5) return;
      drag.pts.push([x, y]);
      drag.path.setAttribute('d', smoothD(drag.pts));
    }
  });
  const end = async (e) => {
    if (!drag) return;
    const d = drag; drag = null;
    const [x, y] = localXY(p, e);
    if (d.textAt) {
      openTextEditor(p, d.textAt[0], d.textAt[1]);
    } else if (d.noteAt) {
      const [px, py] = pdfPt(p, d.noteAt[0] - 4, d.noteAt[1] - 4);
      const a = addAnnot({ type: 'note', page: p.index, x: px, y: py, text: '', color: S.settings.colors.note });
      showNotePop(a, true);
    } else if (d.redact) {
      d.rect.remove();
      if (Math.abs(x - d.x0) < 4 || Math.abs(y - d.y0) < 4) return;
      const [ax, ay] = pdfPt(p, d.x0, d.y0), [bx, by] = pdfPt(p, x, y);
      S.redactions.push({ page: p.index, rect: [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)] });
      redraw(p.index);
      updateRedactBar();
    } else if (d.rect) {
      d.rect.remove();
      if (Math.abs(x - d.x0) < 3 && Math.abs(y - d.y0) < 3) return;
      await highlightArea(p, d.x0, d.y0, x, y);
    } else if (d.pts) {
      d.path.remove();
      addAnnot({
        type: 'ink', page: p.index, color: S.settings.colors.pen, width: S.settings.penWidth,
        paths: [d.pts.map(([vx, vy]) => pdfPt(p, vx, vy).map((v) => +v.toFixed(2)))],
      });
    }
  };
  p.catcher.addEventListener('pointerup', end);
  p.catcher.addEventListener('pointercancel', () => { drag?.rect?.remove(); drag?.path?.remove(); drag = null; });

  // Radierer / Notiz öffnen / Text bearbeiten
  let erasing = false;
  p.svg.addEventListener('pointerdown', (e) => {
    const g = e.target.closest('.ann');
    if (!g) return;
    const a = S.annots.find((x) => x.id === g.dataset.id);
    if (!a) return;
    if (S.tool === 'eraser') { erasing = true; removeAnnot(a.id); }
    else if (S.tool === 'select' && a.type === 'note') showNotePop(a, false);
  });
  p.svg.addEventListener('dblclick', (e) => {
    const g = e.target.closest('.ann.text');
    if (!g || S.tool !== 'select') return;
    const a = S.annots.find((x) => x.id === g.dataset.id);
    if (a) editText(p, a);
  });
  p.svg.addEventListener('pointerover', (e) => {
    if (S.tool !== 'eraser' || !(e.buttons & 1) || !erasing) return;
    const g = e.target.closest('.ann');
    if (g) removeAnnot(g.dataset.id);
  });
  window.addEventListener('pointerup', () => { erasing = false; });
}

async function highlightArea(p, vx0, vy0, vx1, vy1) {
  const [ax, ay] = pdfPt(p, vx0, vy0), [bx, by] = pdfPt(p, vx1, vy1);
  const R = { x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) };
  const tc = await getText(p.index);
  let rects = collectRects(tc, R, 0.35);
  if (!rects.length) rects = collectRects(tc, R, 0.01); // flacher Rahmen: Zeile trotzdem treffen
  // Rechtecke einer Zeile zusammenführen
  rects.sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const merged = [];
  for (const r of rects) {
    const m = merged[merged.length - 1];
    if (m && Math.abs(m[1] - r[1]) < 1.5 && Math.abs(m[3] - r[3]) < 1.5 && r[0] <= m[2] + 3) m[2] = Math.max(m[2], r[2]);
    else merged.push([...r]);
  }
  rects = merged.length ? merged : [[R.x0, R.y0, R.x1, R.y1]];
  addAnnot({ type: 'highlight', page: p.index, color: S.settings.colors.highlight, opacity: 0.45, rects: rects.map((r) => r.map((v) => +v.toFixed(2))) });
}

function collectRects(tc, R, minOverlap) {
  const rects = [];
  for (const it of tc.items) {
    if (!it.str || !it.str.trim() || !it.transform) continue;
    const [, , c, d, e, f] = it.transform;
    const h = it.height || Math.hypot(c, d);
    const x0 = e, x1 = e + it.width, y0 = f - h * 0.22, y1 = f + h * 0.9;
    if (x1 < R.x0 || x0 > R.x1 || y1 < R.y0 || y0 > R.y1) continue;
    const ov = Math.min(y1, R.y1) - Math.max(y0, R.y0);
    if (ov < minOverlap * (y1 - y0)) continue;
    // an Zeichengrenzen einrasten (proportionale Breiten)
    const n = it.str.length;
    let s = 0, t = n;
    while (s < n && x0 + charX(it, s + 1) <= R.x0 + 1) s++;
    while (t > s && x0 + charX(it, t - 1) >= R.x1 - 1) t--;
    if (t <= s) continue;
    rects.push([x0 + charX(it, s), y0, x0 + charX(it, t), y1]);
  }
  return rects;
}

// x-Versatz des k-ten Zeichens eines PDF.js-Textelements, proportional gemessen
function charX(it, k) {
  if (k <= 0) return 0;
  if (k >= it.str.length) return it.width;
  const full = measure(it.str, 100);
  return full > 0 ? (it.width * measure(it.str.slice(0, k), 100)) / full : (it.width * k) / it.str.length;
}

function measure(text, size) {
  const c = measure.c || (measure.c = document.createElement('canvas').getContext('2d'));
  c.font = `${size}px Helvetica, Arial, sans-serif`;
  return Math.max(...text.split('\n').map((l) => c.measureText(l).width));
}

/** offenes Textfeld übernehmen – direkt, nicht über blur (das feuert in einem nicht fokussierten Fenster nicht) */
function finishTextEditor() { document.querySelector('.text-editor')?._commit?.(true); }
function openTextEditor(p, vx, vy, existing) {
  finishTextEditor();
  const size = existing?.size || 14;
  const color = existing?.color || S.settings.colors.text;
  const ta = document.createElement('textarea');
  ta.className = 'text-editor';
  ta.style.left = `${vx}px`; ta.style.top = `${vy}px`;
  ta.style.fontSize = `${size * S.zoom}px`;
  ta.style.color = color;
  ta.value = existing?.text || '';
  ta.placeholder = 'Text…';
  const fit = () => {
    ta.style.height = 'auto'; ta.style.height = `${ta.scrollHeight}px`;
    ta.style.width = `${Math.max(120, measure(ta.value || 'Text…', size * S.zoom) + 24)}px`;
  };
  ta.addEventListener('input', fit);
  let done = false;
  const commit = (keep) => {
    if (done) return; done = true;
    const text = ta.value.replace(/\s+$/, '');
    ta.remove();
    if (!keep) return;
    const [px, py] = pdfPt(p, vx, vy);
    const lines = text.split('\n').length;
    const w = measure(text, size) + 6, h = lines * size * 1.25 + size * 0.3;
    if (existing) {
      mutate(() => {
        S.annots = S.annots.filter((x) => x.id !== existing.id);
        if (text) S.annots.push({ ...existing, text, rect: [px, py - h, px + w, py].map((v) => +v.toFixed(2)), modified: Date.now() });
      }, p.index);
    } else if (text) {
      addAnnot({ type: 'text', page: p.index, text, size, color, rect: [px, py - h, px + w, py].map((v) => +v.toFixed(2)) });
    }
  };
  ta.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { commit(false); redraw(p.index); }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) commit(true);
  });
  ta.addEventListener('blur', () => commit(true));
  ta._commit = commit;
  p.el.append(ta);
  fit();
  setTimeout(() => ta.focus(), 0);
}

function editText(p, a) {
  const [vx, vy] = vpPt(p, a.rect[0], a.rect[3]);
  // Original ausblenden, solange bearbeitet wird
  p.svg.querySelector(`[data-id="${a.id}"]`)?.setAttribute('opacity', '0');
  openTextEditor(p, vx, vy, a);
}

// ------------------------------------------------------------ Notiz-Popover
let noteCtx = null;
function showNotePop(a, isNew) {
  const p = S.pages[a.page];
  const [x, y] = vpPt(p, a.x, a.y);
  const r = p.el.getBoundingClientRect();
  const pop = $('#notePop');
  pop.hidden = false;
  const left = clamp(r.left + x + 34, 10, window.innerWidth - 300);
  const top = clamp(r.top + y - 10, 60, window.innerHeight - 240);
  pop.style.left = `${left}px`; pop.style.top = `${top}px`;
  const ta = $('#noteText');
  ta.value = a.text || '';
  noteCtx = { id: a.id, isNew, orig: a.text || '' };
  setTimeout(() => ta.focus(), 0);
}
function hideNotePop(commit = true) {
  const pop = $('#notePop');
  if (pop.hidden || !noteCtx) { pop.hidden = true; return; }
  const ctx = noteCtx; noteCtx = null;
  pop.hidden = true;
  const text = $('#noteText').value.trim();
  const a = S.annots.find((x) => x.id === ctx.id);
  if (!a || !commit) return;
  if (!text && ctx.isNew) {
    // leere neue Notiz: komplett zurücknehmen (inkl. Undo-Eintrag)
    S.annots = S.annots.filter((x) => x.id !== a.id);
    S.undo.pop(); redraw(a.page); updateUndoButtons(); markDirty();
    return;
  }
  if (text !== ctx.orig) {
    if (ctx.isNew) { a.text = text; a.modified = Date.now(); markDirty(); }
    else mutate(() => { const b = S.annots.find((x) => x.id === a.id); b.text = text; b.modified = Date.now(); }, a.page);
  }
}

// ------------------------------------------------------------ Suche
let searchToken = 0;
async function runSearch(term) {
  const token = ++searchToken;
  term = term.trim();
  S.search = { term, hits: [], idx: -1 };
  if (!term || !S.pdf) { redraw(); $('#searchCount').textContent = ''; return; }
  const q = term.toLocaleLowerCase('de');
  const hits = [];
  for (let i = 0; i < S.pages.length && hits.length < 5000; i++) {
    const tc = await getText(i);
    if (token !== searchToken) return;
    for (const it of tc.items) {
      if (!it.str) continue;
      const s = it.str.toLocaleLowerCase('de');
      let k = s.indexOf(q);
      while (k !== -1) {
        const [, , c, d, e, f] = it.transform;
        const h = it.height || Math.hypot(c, d);
        hits.push({ page: i, rect: [e + charX(it, k), f - h * 0.22, e + charX(it, k + q.length), f + h * 0.9] });
        k = s.indexOf(q, k + q.length);
      }
    }
  }
  S.search.hits = hits;
  const start = hits.findIndex((h) => h.page >= S.current);
  showHit(hits.length ? Math.max(0, start) : -1);
}
function showHit(i) {
  const { hits } = S.search;
  if (!hits.length) { $('#searchCount').textContent = S.search.term ? '0 Treffer' : ''; redraw(); return; }
  i = (i + hits.length) % hits.length;
  S.search.idx = i;
  $('#searchCount').textContent = `${i + 1} / ${hits.length}`;
  redraw();
  const h = hits[i], p = S.pages[h.page];
  const v = vpRect(p, h.rect);
  const viewer = $('#viewer');
  viewer.scrollTo({ top: p.el.offsetTop + v.y - viewer.clientHeight / 3, left: Math.max(0, p.el.offsetLeft + v.x - viewer.clientWidth / 2), behavior: 'smooth' });
}
function openSearch() {
  if (!S.pdf) return;
  $('#searchbar').hidden = false;
  const i = $('#searchInput');
  const sel = window.getSelection()?.toString().trim();
  if (sel && sel.length < 80) i.value = sel;
  i.focus(); i.select();
}
function closeSearch() {
  $('#searchbar').hidden = true;
  S.search = { term: '', hits: [], idx: -1 };
  redraw();
  $('#viewer').focus();
}
let searchDebounce = 0;
$('#searchInput').addEventListener('input', (e) => { clearTimeout(searchDebounce); searchDebounce = setTimeout(() => runSearch(e.target.value), 220); });
$('#searchInput').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') {
    if (S.search.term !== e.target.value.trim()) runSearch(e.target.value);
    else showHit(S.search.idx + (e.shiftKey ? -1 : 1));
  }
  if (e.key === 'Escape') closeSearch();
});

// ------------------------------------------------------------ Einstellungen
function openSettings() {
  const s = S.settings;
  $('#optAutosave').checked = s.autosave;
  $('#optDelay').value = s.delay;
  $('#optDelayLabel').textContent = `${s.delay}s`;
  $('#optBackup').checked = s.backup;
  $('#optStars').checked = s.stars;
  $('#optAgent').checked = s.agentBridge !== false;
  $('#settings').hidden = false;
}
$('#optAutosave').onchange = (e) => { S.settings.autosave = e.target.checked; persistSettings(); if (S.settings.autosave && S.dirty) save(); refreshSync(); };
$('#optDelay').oninput = (e) => { S.settings.delay = +e.target.value; $('#optDelayLabel').textContent = `${S.settings.delay}s`; persistSettings(); };
$('#optBackup').onchange = (e) => { S.settings.backup = e.target.checked; persistSettings(); };
$('#optAgent').onchange = async (e) => { S.settings.agentBridge = e.target.checked; persistSettings(); await api.agentBridge(e.target.checked); };
$('#optStars').onchange = (e) => { S.settings.stars = e.target.checked; setStarsEnabled(S.settings.stars); persistSettings(); };
$('#settings').addEventListener('click', (e) => { if (e.target.id === 'settings') $('#settings').hidden = true; });

// ------------------------------------------------------------ Updates
const U = { info: null, phase: 'idle', skipped: null }; // idle | available | downloading | ready
function showUpdate(info) {
  U.info = info;
  if (U.phase === 'downloading' || U.phase === 'ready') return;
  U.phase = 'available';
  $('#updateTitle').textContent = `Galaxit ${info.latest} ist da ✦`;
  $('#updateSub').textContent = `Du hast ${info.current}${info.size ? ` · ${(info.size / 1048576).toFixed(0)} MB` : ''}`;
  $('#updateNotes').textContent = (info.notes || '').trim().slice(0, 600);
  $('#updateBar').hidden = true;
  $('#updateBtn').textContent = info.canAutoUpdate ? 'Jetzt aktualisieren' : 'Download-Seite öffnen';
  $('#updateBtn').disabled = false;
  $('#updateCard').hidden = false;
  $('#updateState').textContent = `Version ${info.latest} verfügbar`;
}
async function startUpdate() {
  if (U.phase === 'ready') {
    $('#updateBtn').disabled = true;
    $('#updateBtn').textContent = 'Startet neu…';
    finishTextEditor();
    hideNotePop(true);
    await flush();
    try { await api.installUpdate(); } catch (e) { toast(e.message, 'err'); $('#updateBtn').disabled = false; }
    return;
  }
  if (U.phase !== 'available') return;
  if (!U.info.canAutoUpdate) { if (U.info.page) api.openExternal(U.info.page); return; }
  U.phase = 'downloading';
  $('#updateBar').hidden = false;
  $('#updateFill').style.width = '0%';
  $('#updateBtn').disabled = true;
  $('#updateBtn').textContent = 'Lädt…';
  try {
    await api.downloadUpdate();
    U.phase = 'ready';
    $('#updateFill').style.width = '100%';
    $('#updateBtn').disabled = false;
    $('#updateBtn').textContent = 'Neu starten & installieren';
    $('#updateSub').textContent = 'Bereit – deine Arbeit wird vorher gespeichert';
  } catch (e) {
    U.phase = 'available';
    $('#updateBtn').disabled = false;
    $('#updateBtn').textContent = 'Erneut versuchen';
    toast(`Update-Download fehlgeschlagen: ${e.message}`, 'err');
  }
}
api.onUpdateStatus((s) => {
  if (s.type === 'progress') {
    $('#updateFill').style.width = `${Math.round(s.progress * 100)}%`;
    $('#updateBtn').textContent = `Lädt… ${Math.round(s.progress * 100)}%`;
  } else if (s.type === 'checked') {
    $('#updateCheckBtn').disabled = false;
    if (s.available) showUpdate(s);
    else {
      $('#updateState').textContent = s.error ? s.error : `Du hast die neueste Version (${s.current})`;
      if (s.manual) toast(s.error ? s.error : 'Galaxit ist auf dem neuesten Stand ✦');
    }
  } else if (s.type === 'error') {
    $('#updateCheckBtn').disabled = false;
    $('#updateState').textContent = 'Prüfung fehlgeschlagen';
    if (s.manual) toast(`Update-Prüfung fehlgeschlagen: ${s.message}`, 'err');
  }
});

// ------------------------------------------------------------ Unterschrift
let signStrokes = [];
function openSignDialog() {
  const dlg = $('#signDlg');
  dlg.hidden = false;
  const c = $('#signPad');
  const r = c.getBoundingClientRect();
  c.width = r.width * 2; c.height = r.height * 2;
  signStrokes = [];
  drawSignPad();
}
function drawSignPad() {
  const c = $('#signPad'), ctx = c.getContext('2d');
  ctx.setTransform(2, 0, 0, 2, 0, 0);
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.strokeStyle = '#e6e2ff'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(20, c.height / 2 - 40); ctx.lineTo(c.width / 2 - 20, c.height / 2 - 40); ctx.stroke();
  ctx.strokeStyle = '#1d2b8f'; ctx.lineWidth = 2.4; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const s of signStrokes) {
    ctx.beginPath();
    s.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    if (s.length === 1) ctx.lineTo(s[0][0] + 0.1, s[0][1]);
    ctx.stroke();
  }
}
(() => {
  const c = $('#signPad');
  let cur = null;
  const pt = (e) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  c.addEventListener('pointerdown', (e) => { c.setPointerCapture(e.pointerId); cur = [pt(e)]; signStrokes.push(cur); drawSignPad(); });
  c.addEventListener('pointermove', (e) => { if (!cur) return; const p = pt(e); const l = cur[cur.length - 1]; if (Math.hypot(p[0] - l[0], p[1] - l[1]) > 1.2) { cur.push(p); drawSignPad(); } });
  c.addEventListener('pointerup', () => { cur = null; });
})();
function saveSignature() {
  const pts = signStrokes.flat();
  if (pts.length < 4) return toast('Bitte zuerst unterschreiben.', 'warn');
  // auf die Bounding-Box normalisieren
  const minX = Math.min(...pts.map((p) => p[0])), minY = Math.min(...pts.map((p) => p[1]));
  const maxX = Math.max(...pts.map((p) => p[0])), maxY = Math.max(...pts.map((p) => p[1]));
  S.settings.signature = {
    w: maxX - minX || 1, h: maxY - minY || 1,
    paths: signStrokes.map((s) => s.map(([x, y]) => [+(x - minX).toFixed(1), +(y - minY).toFixed(1)])),
  };
  persistSettings();
  $('#signDlg').hidden = true;
  setTool('sign');
  toast('Unterschrift gespeichert – klicke auf die Stelle im Dokument');
}
function placeSignature(p, vx, vy) {
  const sig = S.settings.signature;
  if (!sig) return openSignDialog();
  const [px, py] = pdfPt(p, vx, vy);
  const width = 150; // Punkte
  const k = width / sig.w;
  addAnnot({
    type: 'ink', page: p.index, color: '#1d2b8f', width: 1.6, signature: true,
    paths: sig.paths.map((s) => s.map(([x, y]) => [+(px + x * k).toFixed(2), +(py - y * k).toFixed(2)])),
  });
  setTool('select');
}

// ------------------------------------------------------------ Schwärzen
function updateRedactBar() {
  const n = S.redactions?.length || 0;
  $('#redactBar').hidden = !n;
  $('#redactInfo').textContent = `${n} Bereich${n === 1 ? '' : 'e'} zum Schwärzen markiert`;
}
async function applyRedactions() {
  if (!S.redactions.length) return;
  const pages = [...new Set(S.redactions.map((r) => r.page))].sort((a, b) => a - b);
  const ok = await modal({
    title: 'Endgültig schwärzen?',
    text: `Betroffene Seite(n): ${compactRanges(pages)}. Alles unter den schwarzen Flächen wird dauerhaft entfernt. `
      + 'Diese Seiten werden dafür zu Bildern – ihr Text ist danach nicht mehr markier- oder durchsuchbar. Mit Strg+Z vor dem Schließen rückgängig.',
    ok: 'Schwärzen',
  });
  if (!ok) return;
  const busy = toastBusy('Schwärzen…');
  try {
    const out = new Map();
    for (const i of pages) {
      const page = S.pages[i].page;
      const rotation = page.rotate;
      const vp = page.getViewport({ scale: 200 / 72, rotation: 0 }); // 200 dpi, ungedreht
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      const ctx = c.getContext('2d', { alpha: false });
      await page.render({ canvasContext: ctx, viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
      ctx.fillStyle = '#000';
      for (const r of S.redactions.filter((x) => x.page === i)) {
        const [x0, y0, x1, y1] = vp.convertToViewportRectangle(r.rect);
        ctx.fillRect(Math.min(x0, x1) - 1, Math.min(y0, y1) - 1, Math.abs(x1 - x0) + 2, Math.abs(y1 - y0) + 2);
      }
      const png = new Uint8Array(await (await new Promise((res) => c.toBlob(res, 'image/png'))).arrayBuffer());
      c.width = 0;
      const v1 = page.getViewport({ scale: 1, rotation: 0 });
      out.set(i, { png, width: v1.width, height: v1.height, rotation });
    }
    const bytes = await replacePagesWithImages(S.baseBytes, out);
    S.redactions = [];
    updateRedactBar();
    await replaceBase(bytes, S.annots, `${pages.length} Seite(n) sicher geschwärzt`);
  } catch (e) { toast(`Schwärzen fehlgeschlagen: ${e.message}`, 'err'); } finally { busy(); }
}

// ------------------------------------------------------------ Drucken & Export
/** Fertige PDF (inkl. Anmerkungen) seitenweise rendern. */
async function renderFinalPages(dpi, type, onPage) {
  const bytes = await buildPdf(S.baseBytes, S.annots, S.formValues);
  const doc = await openPdfJs(bytes);
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const vp = page.getViewport({ scale: dpi / 72 });
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      await page.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp, annotationMode: pdfjsLib.AnnotationMode.ENABLE }).promise;
      const blob = await new Promise((res) => c.toBlob(res, type, 0.92));
      c.width = 0;
      page.cleanup();
      await onPage(i, new Uint8Array(await blob.arrayBuffer()), doc.numPages);
    }
  } finally { doc.destroy(); }
}

async function printDoc() {
  if (!S.pdf) return;
  const busy = toastBusy('Druck wird vorbereitet…');
  try {
    const pages = [];
    await renderFinalPages(200, 'image/jpeg', (i, data) => { pages.push(data); });
    busy();
    const r = await api.printPages(pages);
    if (!r.ok && r.reason && r.reason !== 'cancelled') toast(`Drucken fehlgeschlagen: ${r.reason}`, 'err');
  } catch (e) { busy(); toast(`Drucken fehlgeschlagen: ${e.message}`, 'err'); }
}

const stem = () => S.name.replace(/\.pdf$/i, '');

async function exportImages() {
  const dir = await api.chooseFolder();
  if (!dir) return;
  const busy = toastBusy('Seiten werden als Bilder gespeichert…');
  try {
    await renderFinalPages(150, 'image/png', async (i, data, n) => {
      const f = await api.joinPath(dir, `${stem()} - Seite ${String(i).padStart(String(n).length, '0')}.png`);
      await api.writeFile(f, data);
    });
    toast(`${S.pages.length} Bilder gespeichert in ${dir}`);
  } catch (e) { toast(`Export fehlgeschlagen: ${e.message}`, 'err'); } finally { busy(); }
}

/** Text aller Seiten, Zeilen anhand der PDF.js-Zeilenenden. */
async function documentText() {
  const pages = [];
  for (let i = 0; i < S.pages.length; i++) {
    const tc = await getText(i);
    let s = '';
    for (const it of tc.items) { s += it.str || ''; if (it.hasEOL) s += '\n'; }
    pages.push(s.replace(/[ \t]+\n/g, '\n').trim());
  }
  return pages;
}

async function exportText() {
  const p = await api.saveDialogExt(`${stem()}.txt`, 'Textdatei', 'txt');
  if (!p) return;
  const pages = await documentText();
  if (!pages.some(Boolean)) toast('Kein Text gefunden – bei Scans zuerst die Texterkennung (OCR) ausführen.', 'warn');
  await api.writeFile(p, new TextEncoder().encode(pages.map((t, i) => `--- Seite ${i + 1} ---\n${t}`).join('\n\n')));
  toast('Text exportiert');
}

function loadScript(src, globalName) {
  if (window[globalName]) return Promise.resolve(window[globalName]);
  return new Promise((res, rej) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = () => res(window[globalName]);
    s.onerror = () => rej(new Error(`${src} konnte nicht geladen werden`));
    document.head.append(s);
  });
}

async function exportWord() {
  const p = await api.saveDialogExt(`${stem()}.docx`, 'Word-Dokument', 'docx');
  if (!p) return;
  const busy = toastBusy('Word-Datei wird erstellt…');
  try {
    const docx = await loadScript('../node_modules/docx/build/index.iife.js', 'docx');
    const pages = await documentText();
    const children = [];
    pages.forEach((txt, i) => {
      const paras = txt.split(/\n{2,}|\n(?=[A-ZÄÖÜ0-9•\-–])/).map((s) => s.replace(/\n/g, ' ').trim()).filter(Boolean);
      if (!paras.length) paras.push('');
      paras.forEach((para, k) => children.push(new docx.Paragraph({ children: [new docx.TextRun(para)], pageBreakBefore: i > 0 && k === 0 })));
    });
    const d = new docx.Document({ creator: 'Galaxit', title: stem(), sections: [{ children }] });
    const blob = await docx.Packer.toBlob(d);
    await api.writeFile(p, new Uint8Array(await blob.arrayBuffer()));
    toast('Word-Datei gespeichert (Text, ohne Original-Layout)');
  } catch (e) { toast(`Word-Export fehlgeschlagen: ${e.message}`, 'err'); } finally { busy(); }
}

// ------------------------------------------------------------ Texterkennung (OCR)
async function runOcr() {
  if (!S.pdf) return;
  // nur Seiten ohne (nennenswerten) Text – typischerweise Scans
  const todo = [];
  for (let i = 0; i < S.pages.length; i++) {
    const tc = await getText(i);
    const chars = tc.items.reduce((n, it) => n + (it.str || '').trim().length, 0);
    if (chars < 20) todo.push(i);
  }
  if (!todo.length) return toast('Alle Seiten enthalten bereits Text – keine Texterkennung nötig.');
  const ok = await modal({ title: 'Texterkennung starten?', text: `${todo.length} Seite(n) ohne Text gefunden (${compactRanges(todo)}). Die Erkennung läuft lokal auf deinem PC (Deutsch + Englisch).`, ok: 'Erkennen' });
  if (!ok) return;
  const status = document.createElement('div');
  status.className = 'toast busy';
  $('#toasts').append(status);
  let worker;
  try {
    status.textContent = 'Texterkennung wird geladen…';
    const T = await loadScript('../node_modules/tesseract.js/dist/tesseract.min.js', 'Tesseract');
    const abs = (rel) => new URL(rel, location.href).href;
    worker = await T.createWorker(['deu', 'eng'], 1, {
      workerPath: abs('../node_modules/tesseract.js/dist/worker.min.js'),
      corePath: abs('../node_modules/tesseract.js-core/'),
      langPath: abs('../assets/tessdata/'),
      workerBlobURL: false, gzip: true, cacheMethod: 'none',
    });
    const words = new Map();
    let n = 0;
    for (const i of todo) {
      status.textContent = `Texterkennung: Seite ${i + 1} (${++n}/${todo.length})…`;
      const page = S.pages[i].page;
      const vp = page.getViewport({ scale: 250 / 72 }); // 250 dpi
      const c = document.createElement('canvas');
      c.width = Math.ceil(vp.width); c.height = Math.ceil(vp.height);
      await page.render({ canvasContext: c.getContext('2d', { alpha: false }), viewport: vp }).promise;
      const { data } = await worker.recognize(c, {}, { blocks: true });
      c.width = 0;
      const list = [];
      for (const b of data.blocks || []) for (const para of b.paragraphs) for (const line of para.lines) for (const w of line.words) {
        if (w.confidence < 35 || !w.text.trim()) continue;
        const [ax, ay] = vp.convertToPdfPoint(w.bbox.x0, w.bbox.y1);
        const [bx, by] = vp.convertToPdfPoint(w.bbox.x1, w.bbox.y0);
        list.push({ text: w.text, x0: Math.min(ax, bx), y0: Math.min(ay, by), x1: Math.max(ax, bx), y1: Math.max(ay, by) });
      }
      words.set(i, list);
    }
    const total = [...words.values()].reduce((s, l) => s + l.length, 0);
    if (!total) { toast('Kein Text erkannt.', 'warn'); return; }
    status.textContent = 'Textebene wird eingefügt…';
    const bytes = await addInvisibleText(S.baseBytes, words);
    await replaceBase(bytes, S.annots, `Texterkennung fertig: ${total} Wörter – jetzt durchsuchbar und kopierbar`);
  } catch (e) {
    toast(`Texterkennung fehlgeschlagen: ${e.message}`, 'err');
    console.error(e);
  } finally {
    try { await worker?.terminate(); } catch { /* */ }
    status.classList.add('out'); setTimeout(() => status.remove(), 320);
  }
}

// ------------------------------------------------------------ Dokument-Info / Barrierefreiheit
async function docInfo() {
  const meta = await S.pdf.getMetadata().catch(() => ({}));
  const info = meta.info || {};
  const pages = await documentText();
  const textPages = pages.filter((t) => t.length > 20).length;
  const checks = [
    [!!info.Title, 'Titel gesetzt', 'Kein Dokumenttitel – Screenreader zeigen sonst den Dateinamen'],
    [!!info.Language || !!meta.metadata?.get?.('dc:language'), 'Sprache angegeben', 'Keine Dokumentsprache angegeben'],
    [textPages === S.pages.length, 'Alle Seiten haben echten Text', `${S.pages.length - textPages} Seite(n) ohne Text (Scan?) – Texterkennung hilft`],
    [!!(await S.pdf.getMarkInfo().catch(() => null))?.Marked, 'Getaggte PDF (Struktur für Screenreader)', 'Nicht getaggt – Lesereihenfolge für Screenreader fehlt'],
  ];
  const lines = [
    `Seiten: ${S.pages.length} · PDF ${info.PDFFormatVersion || '?'}`,
    info.Title ? `Titel: ${info.Title}` : '', info.Author ? `Autor: ${info.Author}` : '',
    info.Producer ? `Erstellt mit: ${info.Producer}` : '',
    S.hasForms ? `Formularfelder: ${Object.keys(S.fieldObjects).length}` : '',
    '', 'Barrierefreiheits-Check:',
    ...checks.map(([ok, good, bad]) => `${ok ? '✔' : '✖'} ${ok ? good : bad}`),
  ].filter((l, i, a) => l || a[i - 1]);
  await modal({ title: `Dokument-Info · ${S.name}`, text: lines.join('\n'), ok: 'Schließen', cancel: '' });
}

// ------------------------------------------------------------ Funktionsmenü
const MENU = [
  ['label', 'Seiten'],
  ['sidebar', 'Seiten organisieren', 'Seitenleiste'],
  ['insertPdf', 'PDF nach dieser Seite einfügen', ''],
  ['extract', 'Auswahl als neue PDF', ''],
  ['openImages', 'Bilder → neue PDF', ''],
  ['hr'],
  ['label', 'Bearbeiten'],
  ['signDialog', 'Unterschrift neu zeichnen', ''],
  ['tool:redact', 'Bereiche schwärzen', 'R'],
  ['ocr', 'Texterkennung (OCR)', ''],
  ['hr'],
  ['label', 'Ausgeben'],
  ['print', 'Drucken', 'Strg P'],
  ['exportImages', 'Als Bilder (PNG) exportieren', ''],
  ['exportText', 'Als Text (.txt) exportieren', ''],
  ['exportWord', 'Als Word (.docx) exportieren', ''],
  ['hr'],
  ['docInfo', 'Dokument-Info & Barrierefreiheit', ''],
];
const MENU_ICON = { sidebar: 'sidebar', insertPdf: 'insertPdf', extract: 'extract', openImages: 'open', signDialog: 'sign', 'tool:redact': 'redact', ocr: 'ocr', print: 'print', exportImages: 'extract', exportText: 'text', exportWord: 'save', docInfo: 'search' };
function openMenu() {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'menu';
  m.id = 'menu';
  for (const [cmd, label, kbd] of MENU) {
    if (cmd === 'hr') { m.append(document.createElement('hr')); continue; }
    if (cmd === 'label') { const l = document.createElement('div'); l.className = 'menu-label'; l.textContent = label; m.append(l); continue; }
    const b = document.createElement('button');
    b.innerHTML = `${icon(MENU_ICON[cmd] || 'more')}<span></span>${kbd ? `<kbd>${kbd}</kbd>` : ''}`;
    b.querySelector('span').textContent = label;
    b.onclick = (e) => {
      e.stopPropagation();
      closeMenu();
      if (cmd.startsWith('tool:')) setTool(cmd.slice(5)); else CMD[cmd]();
    };
    m.append(b);
  }
  document.body.append(m);
  const r = $('#menuBtn').getBoundingClientRect();
  m.style.top = `${r.bottom + 10}px`;
  m.style.left = `${clamp(r.right - m.offsetWidth, 8, window.innerWidth - m.offsetWidth - 8)}px`;
  setTimeout(() => document.addEventListener('click', closeMenu, { once: true }), 0);
}
function closeMenu() { $('#menu')?.remove(); }

// ------------------------------------------------------------ Befehle
const CMD = {
  menu: openMenu,
  print: printDoc,
  exportImages, exportText, exportWord,
  ocr: () => queueOp(runOcr),
  docInfo,
  openImages: async () => { const f = (await api.openDialog() || []).filter((x) => IMAGE_RE.test(x)); if (f.length) imagesToPdf(f); },
  signDialog: openSignDialog,
  signClear: () => { signStrokes = []; drawSignPad(); },
  signCancel: () => { $('#signDlg').hidden = true; },
  signSave: saveSignature,
  redactClear: () => { S.redactions = []; redraw(); updateRedactBar(); },
  redactApply: () => queueOp(applyRedactions),
  rotL: () => rotatePages(-90),
  rotR: () => rotatePages(90),
  delPages: deletePages,
  extract: extractPages,
  insertPdf,
  updateGo: startUpdate,
  updateDismiss: () => { $('#updateCard').hidden = true; },
  updateNotesLink: () => U.info?.page && api.openExternal(U.info.page),
  updateCheck: () => { $('#updateCheckBtn').disabled = true; $('#updateState').textContent = 'Suche…'; api.checkUpdate(); },
  open: async () => openMany(await api.openDialog()),
  save: () => save({ manual: true }),
  saveAs,
  sidebar: toggleSidebar,
  prev: () => gotoPage(S.current - 1),
  next: () => gotoPage(S.current + 1),
  zoomIn: () => setZoom(S.zoom * 1.15),
  zoomOut: () => setZoom(S.zoom / 1.15),
  fitWidth,
  undo, redo,
  search: () => ($('#searchbar').hidden ? openSearch() : closeSearch()),
  searchNext: () => showHit(S.search.idx + 1),
  searchPrev: () => showHit(S.search.idx - 1),
  searchClose: closeSearch,
  settings: openSettings,
  settingsClose: () => { $('#settings').hidden = true; },
  openBackups: () => api.openBackups(),
  noteDone: () => hideNotePop(true),
  noteDelete: () => { const id = noteCtx?.id; noteCtx = null; $('#notePop').hidden = true; if (id) removeAnnot(id); },
};

document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-cmd]');
  if (b && CMD[b.dataset.cmd]) { CMD[b.dataset.cmd](); return; }
  const t = e.target.closest('[data-tool]');
  if (t) setTool(t.dataset.tool);
  const w = e.target.closest('[data-width]');
  if (w) { S.settings.penWidth = +w.dataset.width; persistSettings(); renderSwatches(); }
  if (!$('#notePop').hidden && !e.target.closest('#notePop') && !e.target.closest('.ann.note') && !e.target.closest('.catcher')) hideNotePop(true);
});

$('#noteText').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) hideNotePop(true);
  if (e.key === 'Escape') hideNotePop(true);
});

$('#pageInput').addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.key === 'Enter') { gotoPage((parseInt(e.target.value, 10) || 1) - 1); $('#viewer').focus(); }
});

document.addEventListener('keydown', (e) => {
  const typing = e.target.matches('input, textarea');
  const k = e.key.toLowerCase();
  if (e.ctrlKey || e.metaKey) {
    if (k === 'o' || k === 't') { e.preventDefault(); CMD.open(); }
    else if (k === 'w') { e.preventDefault(); if (S.active >= 0) closeTab(S.active); }
    else if (e.key === 'Tab') {
      e.preventDefault();
      if (S.tabs.length > 1) activateTab((S.active + (e.shiftKey ? -1 : 1) + S.tabs.length) % S.tabs.length);
    }
    else if (/^[1-9]$/.test(e.key) && !typing) { e.preventDefault(); activateTab(Math.min(+e.key, S.tabs.length) - 1); }
    else if (k === 'p') { e.preventDefault(); CMD.print?.(); }
    else if (k === 's' && e.shiftKey) { e.preventDefault(); saveAs(); }
    else if (k === 's') { e.preventDefault(); save({ manual: true }); }
    else if (k === 'f') { e.preventDefault(); openSearch(); }
    else if (typing) return;
    else if (k === 'z' && e.shiftKey) { e.preventDefault(); redo(); }
    else if (k === 'z') { e.preventDefault(); undo(); }
    else if (k === 'y') { e.preventDefault(); redo(); }
    else if (k === '+' || k === '=') { e.preventDefault(); CMD.zoomIn(); }
    else if (k === '-') { e.preventDefault(); CMD.zoomOut(); }
    else if (k === '0') { e.preventDefault(); fitWidth(); }
    return;
  }
  if (typing || !S.pdf) return;
  const tools = { v: 'select', h: 'highlight', p: 'pen', t: 'text', n: 'note', e: 'eraser', u: 'sign', r: 'redact' };
  if (tools[k]) setTool(tools[k]);
  else if (e.key === 'Escape') { setTool('select'); hideNotePop(true); closeMenu(); }
  else if (e.key === 'Delete' && S.sidebar && S.sel?.size) { e.preventDefault(); deletePages(); }
  else if (e.key === 'PageDown' || (e.key === 'ArrowRight' && !e.shiftKey)) { e.preventDefault(); CMD.next(); }
  else if (e.key === 'PageUp' || (e.key === 'ArrowLeft' && !e.shiftKey)) { e.preventDefault(); CMD.prev(); }
  else if (e.key === 'Home') { e.preventDefault(); gotoPage(0); }
  else if (e.key === 'End') { e.preventDefault(); gotoPage(S.pages.length - 1); }
  else if (e.key === 'F3') { e.preventDefault(); showHit(S.search.idx + (e.shiftKey ? -1 : 1)); }
});

// Strg + Mausrad = Zoom um den Cursor
let wheelZoom = 1, wheelRaf = 0;
$('#viewer').addEventListener('wheel', (e) => {
  if (!e.ctrlKey || !S.pdf) return;
  e.preventDefault();
  wheelZoom *= e.deltaY < 0 ? 1.1 : 1 / 1.1;
  if (wheelRaf) return;
  wheelRaf = requestAnimationFrame(() => { wheelRaf = 0; const f = wheelZoom; wheelZoom = 1; setZoom(S.zoom * f); });
}, { passive: false });

window.addEventListener('resize', () => { if (S.pdf) layout(); });

// Tooltips
const tip = $('#tooltip');
document.addEventListener('mouseover', (e) => {
  const t = e.target.closest('[data-tip]');
  if (!t) { tip.hidden = true; return; }
  tip.textContent = t.dataset.tip;
  tip.hidden = false;
  const r = t.getBoundingClientRect();
  const w = tip.offsetWidth;
  tip.style.left = `${clamp(r.left + r.width / 2 - w / 2, 8, window.innerWidth - w - 8)}px`;
  tip.style.top = `${r.bottom + 8}px`;
});
document.addEventListener('mousedown', () => { tip.hidden = true; });

// Drag & Drop
let dragDepth = 0;
window.addEventListener('dragenter', (e) => { if ([...e.dataTransfer.types].includes('Files')) { dragDepth++; $('#drop').hidden = false; } });
window.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; $('#drop').hidden = true; } });
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0; $('#drop').hidden = true;
  const paths = [...e.dataTransfer.files].map((x) => api.pathForFile(x)).filter((p) => /\.(pdf|jpe?g|png)$/i.test(p));
  if (paths.length) openMany(paths); else toast('Bitte PDF- oder Bilddateien ablegen.', 'warn');
});

/** Mehrere Dateien öffnen: PDFs je in einem Tab, Bilder zusammen als neue PDF. */
async function openMany(paths) {
  if (!paths) return;
  if (!Array.isArray(paths)) paths = [paths];
  const imgs = paths.filter((p) => IMAGE_RE.test(p));
  for (const p of paths.filter((x) => !IMAGE_RE.test(x))) await openPath(p);
  if (imgs.length) await imagesToPdf(imgs);
}

// Schließen: offene Änderungen aller Tabs sichern
api.onBeforeClose(async () => {
  try {
    persistSession();
    for (let i = S.tabs.length - 1; i >= 0; i--) {
      const dirty = i === S.active ? S.dirty : S.tabs[i].state.dirty;
      if (!dirty) continue;
      await activateTab(i);
      finishTextEditor();
      hideNotePop(true);
      if (S.saving) await S.savingPromise;
      if (!S.dirty || S.readOnly) continue;
      if (S.path && S.settings.autosave) await save();
      else if (await modal({ title: 'Änderungen speichern?', text: `${S.name} hat ungespeicherte Änderungen.`, ok: 'Speichern', cancel: 'Verwerfen' })) await save({ manual: true });
    }
    if (S.path) S.settings.lastPage[S.path] = S.current;
    clearTimeout(settingsTimer);
    await api.saveSettings(S.settings);
  } finally { api.closeOk(); }
});
api.onOpenPath((p) => openMany([p]));

// ------------------------------------------------------------ Start
(async () => {
  document.body.classList.add(`platform-${api.platform}`);
  if (api.platform === 'darwin') {
    // Mac-Tastatur: Kürzel als ⌘ statt „Strg“ anzeigen
    document.querySelectorAll('[data-tip]').forEach((el) => { el.dataset.tip = el.dataset.tip.replace(/Strg\s?/g, '⌘'); });
    document.querySelectorAll('kbd').forEach((el) => { el.textContent = el.textContent.replace(/Strg\s?/g, '⌘'); });
  }
  hydrateIcons();
  const saved = await api.loadSettings();
  S.settings = { ...S.settings, ...saved, colors: { ...S.settings.colors, ...(saved.colors || {}) } };
  startStars(S.settings.stars);
  setTool('select');
  updateUndoButtons();
  refreshSync();
  renderRecent();
  const info = await api.appInfo();
  $('#versionLabel').textContent = `Galaxit ${info.version}${info.repo ? ` · github.com/${info.repo}` : ''}`;
  if (info.justUpdated) toast(`Galaxit wurde auf ${info.version} aktualisiert ✦`);
  renderTabs();
  // Tabs der letzten Sitzung wiederherstellen
  const sess = S.settings.session;
  if (sess?.paths?.length) {
    for (const p of sess.paths) if (await api.exists(p)) await openPath(p);
    if (S.tabs.length) await activateTab(Math.min(sess.active || 0, S.tabs.length - 1));
  }
  const pending = await api.getPendingFile();
  if (pending) openMany([pending]);
})();

// Claude-Plugin
installAgent({
  S, api, toast, getText, charX, measure, addAnnot, removeAnnot, undo, redo, queueOp, applyPlan, basePlan,
  extractPages, runOcr, applyRedactions, updateRedactBar, gotoPage, runSearch, openPath, closeTab, activateTab, save, saveTo,
  documentText, markDirty, redraw, renderAnnotationLayer, renderTabs,
  openSearchUi(term) { $('#searchbar').hidden = false; $('#searchInput').value = term; runSearch(term); },
  auto: async (fn) => { agentAuto++; try { return await fn(); } finally { agentAuto--; } },
});

// Test-/Debug-Zugriff (vom Testlauf per GALAXIT_EVAL genutzt)
window.__galaxitApi = {
  openPath, openMany, addAnnot, save, setTool, setZoom, runSearch, highlightArea, undo, redo, toggleSidebar, activateTab, closeTab,
  rotatePages, movePages, deletePages, extractPages, applyPlan, imagesToPdf, applyRedactions, runOcr, exportText, exportWord,
  exportImages, docInfo, placeSignature, renderFinalPages, documentText, openMenu, updateRedactBar,
};
