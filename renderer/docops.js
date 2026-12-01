// Galaxit – Dokument-Operationen auf der Basis-PDF (pdf-lib)
// Alle Funktionen sind rein: Bytes rein, neue Bytes raus. Die App kümmert sich um Undo und Neuladen.
const { PDFDocument, degrees, StandardFonts, rgb } = window.PDFLib;

const SAVE = { useObjectStreams: false, updateFieldAppearances: false };

/**
 * Baut das Dokument neu zusammen.
 * plan: [{ src: -1 | k, index, rotate }]  src -1 = Basis-PDF, k = externes Dokument externals[k]
 */
export async function reorganize(baseBytes, plan, externals = []) {
  const base = await PDFDocument.load(baseBytes, { updateMetadata: false });
  const exts = await Promise.all(externals.map((b) => PDFDocument.load(b, { updateMetadata: false, ignoreEncryption: true })));
  const out = await PDFDocument.create({ updateMetadata: false });
  // Metadaten der Basis übernehmen
  try {
    const t = base.getTitle(); if (t) out.setTitle(t);
    const a = base.getAuthor(); if (a) out.setAuthor(a);
  } catch { /* egal */ }
  for (const step of plan) {
    const srcDoc = step.src === -1 ? base : exts[step.src];
    const [page] = await out.copyPages(srcDoc, [step.index]);
    if (step.rotate) page.setRotation(degrees(((page.getRotation().angle + step.rotate) % 360 + 360) % 360));
    out.addPage(page);
  }
  return out.save(SAVE);
}

/** Bilder (JPG/PNG) → neue PDF, je Bild eine Seite in Bildgröße (max. A4-Breite bei 150 dpi skaliert). */
export async function imagesToPdf(images) {
  const doc = await PDFDocument.create();
  for (const { bytes, type } of images) {
    const img = type === 'png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    // Bildpixel → Punkte bei 150 dpi, damit Fotos nicht riesig werden
    let w = (img.width * 72) / 150, h = (img.height * 72) / 150;
    const maxW = 842; // nicht größer als A4 quer
    if (w > maxW) { h *= maxW / w; w = maxW; }
    const page = doc.addPage([w, h]);
    page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  }
  return doc.save(SAVE);
}

/**
 * Sichere Schwärzung: betroffene Seiten werden durch ein Bild der Seite ersetzt, auf dem die
 * Bereiche schwarz übermalt sind. Text, Vektoren und Bilder darunter existieren danach nicht mehr.
 * pages: Map(index -> { png: Uint8Array, width, height })  (width/height = Seitengröße in Punkten, ungedreht)
 */
export async function replacePagesWithImages(baseBytes, pages) {
  const doc = await PDFDocument.load(baseBytes, { updateMetadata: false });
  for (const [index, { png, width, height, rotation }] of pages) {
    const img = await doc.embedPng(png);
    const fresh = doc.insertPage(index, [width, height]);
    fresh.drawImage(img, { x: 0, y: 0, width, height });
    if (rotation) fresh.setRotation(degrees(rotation));
    doc.removePage(index + 1);
  }
  return doc.save(SAVE);
}

/**
 * Unsichtbare Textebene aus OCR-Ergebnissen: Text ist durchsuchbar und kopierbar, aber nicht sichtbar.
 * words: [{ text, x0, y0, x1, y1 }] in PDF-Punkten (Ursprung unten links)
 */
export async function addInvisibleText(baseBytes, pageWords) {
  const doc = await PDFDocument.load(baseBytes, { updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  for (const [index, words] of pageWords) {
    const page = pages[index];
    for (const w of words) {
      const text = toWinAnsi(w.text);
      if (!text.trim()) continue;
      const h = Math.max(4, w.y1 - w.y0);
      let size = h * 0.92;
      // Schriftgröße so wählen, dass das Wort ungefähr seine echte Breite einnimmt (Markieren liegt dann passend)
      const natural = font.widthOfTextAtSize(text + ' ', size) || 1;
      size = Math.max(size * 0.5, Math.min(size * 1.6, size * ((w.x1 - w.x0) / natural)));
      page.drawText(text + ' ', { x: w.x0, y: w.y0 + h * 0.18, size, font, opacity: 0, color: rgb(0, 0, 0) });
    }
  }
  return doc.save(SAVE);
}

const WIN = new Set([...'€‚„…†‰‹‘’“”•–—™›']);
function toWinAnsi(s) {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0);
    out += (c >= 32 && c < 127) || (c >= 160 && c <= 255) || WIN.has(ch) ? ch : '?';
  }
  return out;
}

/** Trägt Formularwerte ein: values = { feldname: string | boolean } */
export function applyFormValues(doc, values) {
  const names = Object.keys(values || {});
  if (!names.length) return false;
  const form = doc.getForm();
  let changed = false;
  for (const name of names) {
    let field;
    try { field = form.getField(name); } catch { continue; }
    const v = values[name];
    const L = window.PDFLib; // instanceof statt Klassennamen: die minifizierte pdf-lib benennt Klassen um
    try {
      if (field instanceof L.PDFTextField) field.setText(v == null ? '' : String(v));
      else if (field instanceof L.PDFCheckBox) (v === true || v === 'Yes' || v === 'On' ? field.check() : field.uncheck());
      else if (field instanceof L.PDFRadioGroup) {
        if (!v) continue;
        // PDF.js meldet bei pdf-lib-Formularen den Index ("0","1"…) statt des Optionsnamens
        const opts = field.getOptions();
        const name = opts.includes(String(v)) ? String(v) : /^\d+$/.test(String(v)) && opts[+v] != null ? opts[+v] : String(v);
        field.select(name);
      }
      else if (field instanceof L.PDFDropdown || field instanceof L.PDFOptionList) { if (v) field.select(Array.isArray(v) ? v : String(v)); }
      else continue;
      changed = true;
    } catch { /* ungültiger Wert für dieses Feld */ }
  }
  return changed;
}
