// Galaxit – Befehle für das Claude-Plugin (über die lokale Agent-Brücke im Hauptprozess).
// Alles läuft über dieselben Wege wie Maus & Tastatur: Rückgängig (Strg+Z) und Autosave funktionieren normal.
// Seitenzahlen sind 1-basiert; Koordinaten in PDF-Punkten (1/72 Zoll), Ursprung unten links.

const COLORS = { gelb: '#ffe14d', yellow: '#ffe14d', cyan: '#3ef0ff', blau: '#3ef0ff', blue: '#3ef0ff', pink: '#ff5fd2', magenta: '#ff5fd2', grün: '#7dff8a', gruen: '#7dff8a', green: '#7dff8a', lila: '#9b7bff', violet: '#9b7bff', purple: '#9b7bff', rot: '#ff3b5c', red: '#ff3b5c', navy: '#1d2b8f', schwarz: '#111111', black: '#111111' };

export function installAgent(ctx) {
  const { S } = ctx;
  let pill = null, pillTimer = 0;
  function activity(msg) {
    if (!pill) { pill = document.createElement('div'); pill.className = 'agent-pill'; document.body.append(pill); }
    pill.textContent = `✦ Claude: ${msg}`;
    pill.classList.add('on');
    clearTimeout(pillTimer);
    pillTimer = setTimeout(() => pill.classList.remove('on'), 2600);
  }

  // ---------------------------------------------------------------- Dokumente
  const stateOf = (i) => (i === S.active ? S : S.tabs[i].state);
  function info(i) {
    const st = stateOf(i);
    return {
      index: i + 1, name: st.name, path: st.path, active: i === S.active, pages: st.pages.length,
      unsaved: !!st.dirty, readOnly: !!st.readOnly, annotations: st.annots.length, forms: !!st.hasForms,
    };
  }
  function findTab(ref) {
    if (ref == null || ref === '') { if (S.active < 0) throw new Error('Keine PDF offen. Erst open_pdf.'); return S.active; }
    if (typeof ref === 'number' || /^\d+$/.test(String(ref))) {
      const i = Number(ref) - 1;
      if (!S.tabs[i]) throw new Error(`Keine PDF Nr. ${ref} (offen: ${S.tabs.length})`);
      return i;
    }
    const r = String(ref).toLowerCase();
    const all = S.tabs.map((_, i) => stateOf(i));
    let i = all.findIndex((st) => (st.path || '').toLowerCase() === r);
    if (i < 0) i = all.findIndex((st) => st.name.toLowerCase() === r);
    if (i < 0) i = all.findIndex((st) => st.name.toLowerCase().includes(r));
    if (i < 0) throw new Error(`PDF „${ref}“ ist nicht offen`);
    return i;
  }
  async function useDoc(ref, write) {
    const i = findTab(ref);
    if (i !== S.active) await ctx.activateTab(i);
    if (write && S.readOnly) throw new Error(S.readOnlyReason === 'encrypted' ? 'Passwortgeschützte PDF – nur lesen' : 'PDF ist schreibgeschützt – erst mit save unter neuem Pfad speichern');
    return i;
  }

  // ---------------------------------------------------------------- Seiten
  function parsePages(spec, { all = true } = {}) {
    const n = S.pages.length;
    if (spec == null || spec === '' || spec === 'all' || spec === 'alle') {
      if (!all) throw new Error('pages fehlt');
      return [...Array(n).keys()];
    }
    const out = new Set();
    const parts = Array.isArray(spec) ? spec.map(String) : String(spec).split(/[,;\s]+/);
    for (const part of parts) {
      if (!part) continue;
      const m = /^(\d+)(?:\s*-\s*(\d+|end|ende))?$/i.exec(part.trim());
      if (!m) throw new Error(`Seitenangabe „${part}“ nicht verstanden (Beispiele: 3, 1-4, 2,5,7-end)`);
      const a = Number(m[1]), b = m[2] ? (/^\d+$/.test(m[2]) ? Number(m[2]) : n) : a;
      if (a < 1 || b > n || b < a) throw new Error(`Seiten ${part} gibt es nicht (1–${n})`);
      for (let k = a; k <= b; k++) out.add(k - 1);
    }
    return [...out].sort((x, y) => x - y);
  }
  const pageIdx = (page) => {
    const i = Number(page) - 1;
    if (!Number.isInteger(i) || i < 0 || i >= S.pages.length) throw new Error(`Seite ${page} gibt es nicht (1–${S.pages.length})`);
    return i;
  };
  const pageBox = (i) => { const [x0, y0, x1, y1] = S.pages[i].page.view; return { x0, y0, x1, y1, width: +(x1 - x0).toFixed(1), height: +(y1 - y0).toFixed(1) }; };
  const color = (c, fallback) => {
    if (!c) return fallback;
    const s = String(c).trim().toLowerCase();
    if (COLORS[s]) return COLORS[s];
    if (/^#?[0-9a-f]{6}$/.test(s)) return s.startsWith('#') ? s : `#${s}`;
    throw new Error(`Farbe „${c}“ unbekannt – Hex (#ffe14d) oder ${Object.keys(COLORS).filter((k) => /^[a-z]+$/.test(k)).join(', ')}`);
  };
  const settle = () => new Promise((r) => setTimeout(r, 30));

  // ---------------------------------------------------------------- Text finden (auch über mehrere Textstücke hinweg)
  async function pageModel(i) {
    const tc = await ctx.getText(i);
    let full = '';
    const spans = [];
    for (const it of tc.items) {
      if (it.str == null) continue;
      const s = full.length;
      full += it.str;
      spans.push({ it, s, e: full.length });
      if (it.hasEOL) full += ' ';
    }
    return { full, spans };
  }
  function makeRegex(q, { matchCase, wholeWord, regex } = {}) {
    if (!q) throw new Error('Suchtext fehlt');
    let src = regex ? q : q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*');
    if (wholeWord) src = `(?<![\\p{L}\\p{N}_])${src}(?![\\p{L}\\p{N}_])`;
    return new RegExp(src, `g${matchCase ? '' : 'i'}u`);
  }
  async function findText(query, opts = {}) {
    const re = makeRegex(query, opts);
    const pages = opts.pages != null ? parsePages(opts.pages) : [...Array(S.pages.length).keys()];
    const hits = [];
    for (const i of pages) {
      const { full, spans } = await pageModel(i);
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(full)) && hits.length < 2000) {
        if (!m[0].length) { re.lastIndex++; continue; }
        const a = m.index, b = a + m[0].length;
        const rects = [];
        for (const sp of spans) {
          if (sp.e <= a || sp.s >= b || !sp.it.transform || !sp.it.str) continue;
          const it = sp.it;
          const [, , c, d, e, f] = it.transform;
          const h = it.height || Math.hypot(c, d);
          const k0 = Math.max(a, sp.s) - sp.s, k1 = Math.min(b, sp.e) - sp.s;
          if (k1 <= k0) continue;
          rects.push([e + ctx.charX(it, k0), f - h * 0.22, e + ctx.charX(it, k1), f + h * 0.9]);
        }
        if (!rects.length) continue;
        rects.sort((r1, r2) => r2[1] - r1[1] || r1[0] - r2[0]);
        const merged = [];
        for (const r of rects) {
          const last = merged[merged.length - 1];
          if (last && Math.abs(last[1] - r[1]) < 1.5 && r[0] <= last[2] + 4) last[2] = Math.max(last[2], r[2]);
          else merged.push([...r]);
        }
        hits.push({
          page: i, text: m[0], rects: merged.map((r) => r.map((v) => +v.toFixed(2))),
          context: (a > 40 ? '…' : '') + full.slice(Math.max(0, a - 40), b + 40).replace(/\s+/g, ' ') + (b + 40 < full.length ? '…' : ''),
        });
      }
    }
    return hits;
  }
  function pick(hits, occurrence, all) {
    if (!hits.length) throw new Error('Text nicht gefunden');
    if (all) return hits;
    const k = Number(occurrence || 1);
    if (k < 1 || k > hits.length) throw new Error(`Nur ${hits.length} Fundstelle(n)`);
    return [hits[k - 1]];
  }
  const bbox = (rects) => [Math.min(...rects.map((r) => r[0])), Math.min(...rects.map((r) => r[1])), Math.max(...rects.map((r) => r[2])), Math.max(...rects.map((r) => r[3]))];

  function annInfo(a) {
    const o = { id: a.id, type: a.type, page: a.page + 1, color: a.color };
    if (a.text) o.text = a.text;
    if (a.rects) o.rect = bbox(a.rects).map((v) => Math.round(v));
    if (a.rect) o.rect = a.rect.map((v) => Math.round(v));
    if (a.type === 'note') o.at = [Math.round(a.x), Math.round(a.y)];
    if (a.signature) o.signature = true;
    if (a.quote) o.quote = a.quote;
    return o;
  }
  function noteNear(rects, text, c) {
    const [, , x1, y1] = bbox(rects);
    return { x: x1 - 4, y: y1 + 18, text, color: c }; // knapp über dem Zeilenende, verdeckt keinen Text
  }

  // Optionsfelder: Exportwerte (oft "0","1") ↔ sichtbare Namen aus /Opt
  const radioCache = new WeakMap();
  async function radioLabels(name, exportValues) {
    if (!exportValues.every((v) => /^[0-9]+$/.test(v))) return exportValues;
    let map = radioCache.get(S.baseBytes);
    if (!map) { map = { doc: null, opts: {} }; radioCache.set(S.baseBytes, map); }
    if (!(name in map.opts)) {
      try {
        map.doc = map.doc || await window.PDFLib.PDFDocument.load(S.baseBytes, { ignoreEncryption: true, updateMetadata: false });
        map.opts[name] = map.doc.getForm().getRadioGroup(name).getOptions();
      } catch { map.opts[name] = null; }
    }
    const opts = map.opts[name];
    return exportValues.map((v) => (opts && opts[Number(v)]) || v);
  }

  // ---------------------------------------------------------------- Befehle
  const M = {
    async status() {
      return { app: 'Galaxit', docs: S.tabs.map((_, i) => info(i)), autosave: S.settings.autosave, delaySeconds: S.settings.delay };
    },

    async open({ path }) {
      if (!path) throw new Error('path fehlt');
      if (!(await ctx.api.exists(path))) throw new Error(`Datei nicht gefunden: ${path}`);
      const before = S.tabs.length;
      await ctx.openPath(path);
      const i = S.tabs.findIndex((_, k) => (stateOf(k).path || '') === path);
      if (i < 0) throw new Error('Datei konnte nicht geöffnet werden (keine gültige PDF?)');
      if (S.tabs.length > before) activity(`${stateOf(i).name} geöffnet`);
      return { ...info(i), pageSize: pageBox(0) };
    },

    async switch_document({ doc }) { const i = await useDoc(doc); return info(i); },

    async close_document({ doc, discard } = {}) {
      const i = await useDoc(doc);
      const inf = info(i);
      if (S.dirty && !S.path) {
        if (!discard) throw new Error('Neue PDF ist noch nicht gespeichert – erst save mit path, oder discard: true');
        S.dirty = false;
      }
      await ctx.closeTab(S.active);
      return { closed: inf.name };
    },

    async read({ doc, pages, maxChars = 60000 } = {}) {
      await useDoc(doc);
      const list = parsePages(pages);
      const all = await ctx.documentText();
      const out = [];
      let chars = 0, truncated = false;
      for (const i of list) {
        const t = all[i] || '';
        if (chars + t.length > maxChars && out.length) { truncated = true; break; }
        chars += t.length;
        out.push({ page: i + 1, text: t, size: pageBox(i) });
      }
      return { doc: info(S.active), total: S.pages.length, truncated, pages: out };
    },

    async search({ doc, query, pages, matchCase, wholeWord, regex }) {
      await useDoc(doc);
      let hits;
      try { hits = await findText(query, { pages, matchCase, wholeWord, regex }); } catch (e) { if (/nicht gefunden/.test(e.message)) hits = []; else throw e; }
      if (!regex) ctx.openSearchUi(query);
      return { count: hits.length, hits: hits.slice(0, 200).map((h, k) => ({ occurrence: k + 1, page: h.page + 1, text: h.text, context: h.context, rect: bbox(h.rects).map(Math.round) })) };
    },

    async go_to_page({ doc, page }) {
      await useDoc(doc);
      const i = pageIdx(page);
      ctx.gotoPage(i, false);
      return { page: i + 1, of: S.pages.length };
    },

    async highlight({ doc, query, pages, all = true, occurrence, matchCase, wholeWord, regex, color: c, comment }) {
      await useDoc(doc, true);
      const hits = pick(await findText(query, { pages, matchCase, wholeWord, regex }), occurrence, all);
      const col = color(c, S.settings.colors.highlight);
      const ids = [];
      for (const h of hits) {
        const a = ctx.addAnnot({ type: 'highlight', page: h.page, color: col, opacity: 0.45, rects: h.rects });
        ids.push(a.id);
        if (comment) ctx.addAnnot({ type: 'note', page: h.page, ...noteNear(h.rects, String(comment), S.settings.colors.note) });
      }
      ctx.gotoPage(hits[0].page, true);
      await settle();
      activity(`${hits.length} Stelle(n) markiert`);
      return { highlighted: hits.length, ids, pages: [...new Set(hits.map((h) => h.page + 1))] };
    },

    async add_note({ doc, text, page, near, occurrence = 1, x, y, color: c }) {
      await useDoc(doc, true);
      if (!text) throw new Error('text fehlt');
      let pg, pos;
      if (near) {
        const h = pick(await findText(near, { pages: page }), occurrence, false)[0];
        pg = h.page; pos = noteNear(h.rects);
      } else {
        pg = pageIdx(page || S.current + 1);
        const b = pageBox(pg);
        pos = { x: x != null ? Number(x) : b.x0 + 24, y: y != null ? Number(y) : b.y1 - 24 };
      }
      const a = ctx.addAnnot({ type: 'note', page: pg, x: +pos.x.toFixed(2), y: +pos.y.toFixed(2), text: String(text), color: color(c, S.settings.colors.note) });
      ctx.gotoPage(pg, true);
      await settle();
      activity('Notiz hinzugefügt');
      return annInfo(a);
    },

    async add_text({ doc, text, page, x, y, size = 14, color: c, near, occurrence = 1, position = 'below' }) {
      await useDoc(doc, true);
      if (!text) throw new Error('text fehlt');
      size = Math.max(4, Math.min(144, Number(size) || 14));
      let pg, px, py;
      if (near) {
        const h = pick(await findText(near, { pages: page }), occurrence, false)[0];
        const [x0, y0, x1, y1] = bbox(h.rects);
        pg = h.page;
        if (position === 'right') { px = x1 + 6; py = y1; } else if (position === 'above') { px = x0; py = y1 + size * 1.4; } else { px = x0; py = y0 - 2; }
      } else {
        pg = pageIdx(page || S.current + 1);
        if (x == null || y == null) throw new Error('x und y (PDF-Punkte, Ursprung unten links) oder near angeben');
        px = Number(x); py = Number(y);
      }
      const t = String(text).replace(/\r\n?/g, '\n');
      const lines = t.split('\n').length;
      const w = ctx.measure(t, size) + 6, h = lines * size * 1.25 + size * 0.3;
      const a = ctx.addAnnot({ type: 'text', page: pg, text: t, size, color: color(c, S.settings.colors.text), rect: [px, py - h, px + w, py].map((v) => +v.toFixed(2)) });
      ctx.gotoPage(pg, true);
      await settle();
      activity('Text eingefügt');
      return annInfo(a);
    },

    async list_annotations({ doc, pages } = {}) {
      await useDoc(doc);
      const set = pages != null ? new Set(parsePages(pages)) : null;
      return { annotations: S.annots.filter((a) => !set || set.has(a.page)).map(annInfo) };
    },

    async delete_annotation({ doc, id, ids }) {
      await useDoc(doc, true);
      const list = ids || (id ? [id] : []);
      if (!list.length) throw new Error('id fehlt');
      let n = 0;
      for (const k of list) { if (S.annots.some((a) => a.id === k)) { ctx.removeAnnot(k); n++; } }
      if (!n) throw new Error('Keine passende Anmerkung (IDs aus list_annotations)');
      activity(`${n} Anmerkung(en) entfernt`);
      return { deleted: n };
    },

    async undo({ doc, steps = 1 } = {}) { await useDoc(doc, true); let n = 0; for (; n < steps && S.undo.length; n++) await ctx.undo(); activity('rückgängig'); return { undone: n }; },
    async redo({ doc, steps = 1 } = {}) { await useDoc(doc, true); let n = 0; for (; n < steps && S.redo.length; n++) await ctx.redo(); return { redone: n }; },

    async rotate_pages({ doc, pages, degrees = 90 }) {
      await useDoc(doc, true);
      const d = ((Math.round(Number(degrees) / 90) * 90) % 360 + 360) % 360;
      if (!d) throw new Error('degrees: 90, 180 oder 270 (bzw. -90)');
      const sel = new Set(parsePages(pages, { all: false }));
      await ctx.queueOp(() => ctx.applyPlan(ctx.basePlan().map((s) => (sel.has(s.index) ? { ...s, rotate: d } : s)), [], `${sel.size} Seite(n) gedreht`));
      activity(`${sel.size} Seite(n) gedreht`);
      return { rotated: sel.size, degrees: d };
    },

    async delete_pages({ doc, pages }) {
      await useDoc(doc, true);
      const sel = new Set(parsePages(pages, { all: false }));
      if (sel.size >= S.pages.length) throw new Error('Mindestens eine Seite muss bleiben');
      await ctx.queueOp(() => ctx.applyPlan(ctx.basePlan().filter((s) => !sel.has(s.index)), [], `${sel.size} Seite(n) gelöscht`));
      activity(`${sel.size} Seite(n) gelöscht`);
      return { deleted: sel.size, pages: S.pages.length };
    },

    async move_pages({ doc, pages, before }) {
      await useDoc(doc, true);
      const set = new Set(parsePages(pages, { all: false }));
      const b = before == null || before === 'end' ? S.pages.length : Number(before) - 1;
      if (!(b >= 0 && b <= S.pages.length)) throw new Error(`before: Seitenzahl 1–${S.pages.length} oder "end"`);
      await ctx.queueOp(() => {
        const plan = ctx.basePlan();
        const rest = plan.filter((s) => !set.has(s.index));
        const moving = plan.filter((s) => set.has(s.index));
        const at = rest.findIndex((s) => s.index >= b);
        rest.splice(at < 0 ? rest.length : at, 0, ...moving);
        if (rest.every((s, i) => s.index === i)) return null;
        return ctx.applyPlan(rest, [], 'Seiten verschoben');
      });
      activity('Seiten verschoben');
      return { moved: set.size };
    },

    async extract_pages({ doc, pages, path }) {
      await useDoc(doc);
      const idx = parsePages(pages, { all: false });
      S.sel = new Set(idx);
      await ctx.extractPages();
      const i = S.active;
      if (path) {
        if (!(await ctx.saveTo(path))) throw new Error('Speichern fehlgeschlagen');
      }
      activity(`${idx.length} Seite(n) extrahiert`);
      return info(i);
    },

    async form_fields({ doc } = {}) {
      await useDoc(doc);
      if (!S.hasForms) return { fields: [] };
      const fields = [];
      for (const [name, list] of Object.entries(S.fieldObjects)) {
        const o = list.find((x) => x.type) || list[0];
        if (!o?.type) continue;
        const f = { name, type: o.type };
        const cur = S.formValues[name];
        if (o.type === 'radiobutton') {
          const ex = list.map((x) => x.exportValues).filter(Boolean);
          const labels = await radioLabels(name, ex);
          f.options = labels;
          const on = list.find((x) => x.value && x.value !== 'Off' && x.value === x.exportValues);
          const v = cur ?? on?.exportValues ?? null;
          f.value = v == null ? null : labels[ex.indexOf(v)] ?? v;
        } else if (o.type === 'checkbox') {
          f.value = cur ?? (o.value && o.value !== 'Off');
        } else {
          f.value = cur ?? o.value ?? '';
          if (Array.isArray(o.items) && o.items.length) f.options = o.items.map((it) => it.exportValue ?? it.displayValue ?? it);
        }
        if (o.readOnly) f.readOnly = true;
        fields.push(f);
      }
      return { fields };
    },

    async fill_form({ doc, values }) {
      await useDoc(doc, true);
      if (!S.hasForms) throw new Error('Diese PDF hat keine Formularfelder');
      if (!values || typeof values !== 'object') throw new Error('values: {"Feldname": Wert, …}');
      const next = { ...S.formValues };
      const done = [], unknown = [], apply = [];
      for (const [name, raw] of Object.entries(values)) {
        const list = S.fieldObjects[name];
        if (!list) { unknown.push(name); continue; }
        const o = list.find((x) => x.type) || list[0];
        let v = raw;
        if (o.type === 'checkbox') v = raw === true || /^(true|ja|yes|on|1|x)$/i.test(String(raw));
        else if (o.type === 'radiobutton') {
          const opts = list.map((x) => x.exportValues).filter(Boolean);
          const labels = await radioLabels(name, opts);
          const want = String(raw).toLowerCase();
          let k = labels.findIndex((l) => l.toLowerCase() === want);
          if (k < 0) k = opts.findIndex((e) => e.toLowerCase() === want);
          if (k < 0) throw new Error(`${name}: erlaubt sind ${labels.join(', ')} – nichts wurde geändert`);
          v = opts[k];
        } else v = String(raw ?? '');
        next[name] = v;
        apply.push([list, o.type, v]);
        done.push(name);
      }
      for (const [list, type, v] of apply) {
        for (const w of list) if (w.id) S.pdf.annotationStorage.setValue(w.id, type === 'radiobutton' ? { value: w.exportValues === v } : { value: v });
      }
      if (unknown.length && !done.length) throw new Error(`Unbekannte Felder: ${unknown.join(', ')} – Namen aus form_fields verwenden`);
      S.formValues = next;
      ctx.markDirty();
      for (const p of S.pages) if (p.annDiv) await ctx.renderAnnotationLayer(p, p.page.getViewport({ scale: S.zoom }));
      activity(`${done.length} Feld(er) ausgefüllt`);
      return { filled: done, unknown };
    },

    async redact({ doc, query, pages, matchCase, wholeWord, regex, rects }) {
      await useDoc(doc, true);
      const list = [];
      if (query) for (const h of await findText(query, { pages, matchCase, wholeWord, regex })) for (const r of h.rects) list.push({ page: h.page, rect: [r[0] - 1, r[1] - 1, r[2] + 1, r[3] + 1] });
      for (const r of rects || []) list.push({ page: pageIdx(r.page), rect: [r.x0, r.y0, r.x1, r.y1].map(Number) });
      if (!list.length) throw new Error(query ? 'Text nicht gefunden' : 'query oder rects angeben');
      S.redactions = list;
      ctx.updateRedactBar();
      await ctx.auto(() => ctx.applyRedactions());
      activity(`${list.length} Bereich(e) geschwärzt`);
      return { redacted: list.length, pages: [...new Set(list.map((r) => r.page + 1))] };
    },

    async ocr({ doc } = {}) {
      await useDoc(doc, true);
      const before = (await ctx.documentText()).join('').length;
      await ctx.auto(() => ctx.runOcr());
      S.textCache.clear();
      const after = (await ctx.documentText()).join('').length;
      activity('Texterkennung fertig');
      return { charsBefore: before, charsAfter: after };
    },

    async save({ doc, path } = {}) {
      await useDoc(doc);
      if (path) {
        if (!/\.pdf$/i.test(path)) throw new Error('path muss auf .pdf enden');
        if (!(await ctx.saveTo(path))) throw new Error('Speichern fehlgeschlagen');
        activity(`gespeichert als ${S.name}`);
        return info(S.active);
      }
      if (!S.path) throw new Error('Neue PDF ohne Datei: path angeben');
      if (S.readOnly) throw new Error('Schreibgeschützt: path für eine Kopie angeben');
      if (!(await ctx.save({ manual: true }))) throw new Error('Speichern fehlgeschlagen (Datei gesperrt?)');
      return info(S.active);
    },
  };

  window.__agent = {
    async call(method, params) {
      const fn = M[method];
      if (!fn) return { __error: `Unbekannter Befehl: ${method}` };
      try { return (await fn(params || {})) ?? { ok: true }; } catch (e) { console.error(e); return { __error: e?.message || String(e) }; } finally {
        // Einblend-Animation weglassen: in einem verdeckten Fenster bliebe sie sonst halb durchsichtig stehen
        document.querySelectorAll('.page.rise').forEach((el) => el.classList.remove('rise'));
      }
    },
  };
}
