// Galaxit-Werkzeuge für Claude. Seiten 1-basiert; Koordinaten in PDF-Punkten, Ursprung unten links.
'use strict';

const doc = { type: ['string', 'integer'], description: 'Welche offene PDF: Nummer (1, 2, …), Dateiname oder Pfad. Leer = aktive PDF.' };
const pages = { type: ['string', 'array'], description: 'Seiten, z. B. "3", "1-4", "2,5,7-end" oder [1,2]. Leer = alle.' };
const findOpts = {
  matchCase: { type: 'boolean', description: 'Groß-/Kleinschreibung beachten' },
  wholeWord: { type: 'boolean', description: 'Nur ganze Wörter' },
  regex: { type: 'boolean', description: 'query ist ein regulärer Ausdruck (JavaScript)' },
};
const colorProp = { type: 'string', description: 'Farbe: Hex (#ffe14d) oder gelb, cyan, pink, grün, lila, rot, navy, schwarz' };

function docLine(d) {
  return `${d.index}. ${d.name}${d.active ? ' (aktiv)' : ''} – ${d.pages} Seiten, ${d.annotations} Anmerkungen`
    + `${d.forms ? ', Formular' : ''}${d.unsaved ? ', ungespeichert' : ''}${d.readOnly ? ', schreibgeschützt' : ''}\n   ${d.path || '(noch nicht gespeichert)'}`;
}
const annLine = (a) => `${a.id}  S.${a.page} ${a.type}${a.signature ? ' (Unterschrift)' : ''}${a.text ? `: ${a.text.replace(/\n/g, ' ⏎ ')}` : ''}${a.rect ? `  [${a.rect.join(', ')}]` : ''}${a.at ? `  @${a.at.join(',')}` : ''}`;

module.exports = [
  {
    name: 'status', method: 'status',
    description: 'Zeigt die in Galaxit offenen PDFs (Nummer, Name, Pfad, Seiten, Anmerkungen, Formular, ungespeichert?). Startet Galaxit, falls es nicht läuft.',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
    format: (r) => (r.docs.length ? r.docs.map(docLine).join('\n') : 'Keine PDF offen.') + `\nAutosave: ${r.autosave ? `an (${r.delaySeconds}s)` : 'aus'}`,
  },
  {
    name: 'open_pdf', method: 'open',
    description: 'Öffnet eine PDF in Galaxit (neuer Tab, oder wechselt hin, wenn schon offen).',
    inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
    format: (d) => `Geöffnet:\n${docLine(d)}\nSeitengröße S.1: ${d.pageSize.width}×${d.pageSize.height} pt`,
  },
  {
    name: 'switch_document', method: 'switch_document',
    description: 'Macht eine offene PDF zum aktiven Tab.',
    inputSchema: { type: 'object', properties: { doc }, required: ['doc'] },
    format: (d) => `Aktiv:\n${docLine(d)}`,
  },
  {
    name: 'close_document', method: 'close_document',
    description: 'Schließt eine PDF (vorher automatisch gespeichert). Ungespeicherte neue PDFs nur mit discard: true.',
    inputSchema: { type: 'object', properties: { doc, discard: { type: 'boolean' } } },
  },
  {
    name: 'read_text', method: 'read',
    description: 'Liest den Text der PDF seitenweise (mit Seitengröße in pt). Gescannte Seiten ohne Text vorher mit run_ocr erkennen.',
    inputSchema: { type: 'object', properties: { doc, pages, maxChars: { type: 'integer', description: 'Höchstzahl Zeichen (Standard 60000)' } } },
    annotations: { readOnlyHint: true },
    format: (r) => `${r.doc.name} – ${r.total} Seiten${r.truncated ? ' (gekürzt – mit pages weiterlesen)' : ''}\n`
      + r.pages.map((p) => `--- Seite ${p.page} (${p.size.width}×${p.size.height} pt) ---\n${p.text || '(kein Text – Scan? run_ocr)'}`).join('\n'),
  },
  {
    name: 'search', method: 'search',
    description: 'Sucht Text (auch über Zeilen hinweg), zeigt die Treffer in Galaxit an und liefert Seite, Kontext und Position.',
    inputSchema: { type: 'object', properties: { doc, query: { type: 'string' }, pages, ...findOpts }, required: ['query'] },
    annotations: { readOnlyHint: true },
    format: (r) => `${r.count} Treffer\n` + r.hits.map((h) => `#${h.occurrence} S.${h.page} [${h.rect.join(', ')}]: ${h.context}`).join('\n'),
  },
  {
    name: 'go_to_page', method: 'go_to_page',
    description: 'Blättert in Galaxit zu einer Seite.',
    inputSchema: { type: 'object', properties: { doc, page: { type: 'integer' } }, required: ['page'] },
  },
  {
    name: 'highlight_text', method: 'highlight',
    description: 'Markiert Text mit dem Textmarker (als echte PDF-Markierung, sichtbar auch in Acrobat/Edge). Standard: alle Fundstellen. Optional comment: Notiz daneben.',
    inputSchema: { type: 'object', properties: { doc, query: { type: 'string' }, pages, all: { type: 'boolean', description: 'alle Fundstellen (Standard true)' }, occurrence: { type: 'integer', description: 'nur die n-te Fundstelle, wenn all=false' }, ...findOpts, color: colorProp, comment: { type: 'string' } }, required: ['query'] },
    format: (r) => `${r.highlighted} Stelle(n) markiert auf Seite ${r.pages.join(', ')}. IDs: ${r.ids.join(', ')}`,
  },
  {
    name: 'add_note', method: 'add_note',
    description: 'Fügt eine Kommentar-Notiz (Sprechblase) ein – neben einer Textstelle (near) oder an x/y bzw. oben links auf der Seite.',
    inputSchema: { type: 'object', properties: { doc, text: { type: 'string' }, near: { type: 'string', description: 'Text, neben dem die Notiz erscheinen soll' }, occurrence: { type: 'integer' }, page: { type: 'integer' }, x: { type: 'number' }, y: { type: 'number' }, color: colorProp }, required: ['text'] },
    format: (a) => `Notiz ${a.id} auf Seite ${a.page}.`,
  },
  {
    name: 'add_text', method: 'add_text',
    description: 'Schreibt sichtbaren Text auf die Seite (z. B. Formular ohne Felder ausfüllen, Anmerkung). Position: near (Text auf der Seite; position below/right/above) oder x/y (oben links des Textes, PDF-Punkte, Ursprung unten links).',
    inputSchema: { type: 'object', properties: { doc, text: { type: 'string', description: 'mehrzeilig mit \\n' }, page: { type: 'integer' }, x: { type: 'number' }, y: { type: 'number' }, near: { type: 'string' }, occurrence: { type: 'integer' }, position: { type: 'string', enum: ['below', 'right', 'above'] }, size: { type: 'number', description: 'Schriftgröße pt (Standard 14)' }, color: colorProp }, required: ['text'] },
    format: (a) => `Text ${a.id} auf Seite ${a.page} [${a.rect.join(', ')}].`,
  },
  {
    name: 'list_annotations', method: 'list_annotations',
    description: 'Listet die Galaxit-Anmerkungen (Markierungen, Notizen, Texte, Zeichnungen, Unterschriften) mit ID.',
    inputSchema: { type: 'object', properties: { doc, pages } },
    annotations: { readOnlyHint: true },
    format: (r) => (r.annotations.length ? r.annotations.map(annLine).join('\n') : 'Keine Anmerkungen.'),
  },
  {
    name: 'delete_annotation', method: 'delete_annotation',
    description: 'Entfernt Anmerkungen per ID (aus list_annotations).',
    inputSchema: { type: 'object', properties: { doc, id: { type: 'string' }, ids: { type: 'array', items: { type: 'string' } } } },
    format: (r) => `${r.deleted} Anmerkung(en) entfernt.`,
  },
  {
    name: 'undo', method: 'undo',
    description: 'Macht die letzten Änderungen rückgängig (wie Strg+Z) – auch Seitenumbauten.',
    inputSchema: { type: 'object', properties: { doc, steps: { type: 'integer' } } },
  },
  {
    name: 'redo', method: 'redo',
    description: 'Wiederholt rückgängig gemachte Änderungen.',
    inputSchema: { type: 'object', properties: { doc, steps: { type: 'integer' } } },
  },
  {
    name: 'rotate_pages', method: 'rotate_pages', timeout: 300000,
    description: 'Dreht Seiten um 90/180/270 Grad (im Uhrzeigersinn; -90 = gegen).',
    inputSchema: { type: 'object', properties: { doc, pages, degrees: { type: 'integer' } }, required: ['pages'] },
  },
  {
    name: 'delete_pages', method: 'delete_pages', timeout: 300000,
    description: 'Löscht Seiten (rückgängig machbar mit undo).',
    inputSchema: { type: 'object', properties: { doc, pages }, required: ['pages'] },
    annotations: { destructiveHint: true },
  },
  {
    name: 'move_pages', method: 'move_pages', timeout: 300000,
    description: 'Verschiebt Seiten vor die Seite before (oder "end").',
    inputSchema: { type: 'object', properties: { doc, pages, before: { type: ['integer', 'string'] } }, required: ['pages', 'before'] },
  },
  {
    name: 'extract_pages', method: 'extract_pages', timeout: 300000,
    description: 'Kopiert Seiten in eine neue PDF (neuer Tab); mit path direkt dort speichern.',
    inputSchema: { type: 'object', properties: { doc, pages, path: { type: 'string', description: 'Ziel .pdf (optional)' } }, required: ['pages'] },
    format: (d) => `Neue PDF:\n${docLine(d)}`,
  },
  {
    name: 'form_fields', method: 'form_fields',
    description: 'Listet die Formularfelder der PDF mit Typ, aktuellem Wert und Auswahlmöglichkeiten.',
    inputSchema: { type: 'object', properties: { doc } },
    annotations: { readOnlyHint: true },
    format: (r) => (r.fields.length ? r.fields.map((f) => `${f.name} (${f.type}${f.readOnly ? ', schreibgeschützt' : ''}) = ${JSON.stringify(f.value)}${f.options ? `  Optionen: ${f.options.join(' | ')}` : ''}`).join('\n') : 'Keine Formularfelder (Text dann mit add_text eintragen).'),
  },
  {
    name: 'fill_form', method: 'fill_form',
    description: 'Füllt Formularfelder aus: values = {"Feldname": Wert}. Checkboxen true/false, Optionsfelder mit einer der Optionen.',
    inputSchema: { type: 'object', properties: { doc, values: { type: 'object', additionalProperties: true } }, required: ['values'] },
    format: (r) => `Ausgefüllt: ${r.filled.join(', ') || '–'}${r.unknown.length ? `\nUnbekannt: ${r.unknown.join(', ')}` : ''}`,
  },
  {
    name: 'redact', method: 'redact', timeout: 300000,
    description: 'Schwärzt Text (query) oder Bereiche (rects) DAUERHAFT: betroffene Seiten werden zu Bildern, der Inhalt darunter ist weg. Nur auf ausdrücklichen Wunsch verwenden.',
    inputSchema: { type: 'object', properties: { doc, query: { type: 'string' }, pages, ...findOpts, rects: { type: 'array', items: { type: 'object', properties: { page: { type: 'integer' }, x0: { type: 'number' }, y0: { type: 'number' }, x1: { type: 'number' }, y1: { type: 'number' } } } } } },
    annotations: { destructiveHint: true },
    format: (r) => `${r.redacted} Bereich(e) geschwärzt auf Seite ${r.pages.join(', ')}.`,
  },
  {
    name: 'run_ocr', method: 'ocr', timeout: 900000,
    description: 'Texterkennung (Deutsch + Englisch, lokal) für Seiten ohne Text, z. B. Scans. Danach sind sie durchsuchbar und lesbar.',
    inputSchema: { type: 'object', properties: { doc } },
    format: (r) => `Texterkennung fertig: ${r.charsBefore} → ${r.charsAfter} Zeichen Text.`,
  },
  {
    name: 'save', method: 'save',
    description: 'Speichert sofort (Autosave speichert sonst nach 1,5 s von selbst). Mit path: unter neuem Namen speichern – die PDF arbeitet danach mit der neuen Datei weiter.',
    inputSchema: { type: 'object', properties: { doc, path: { type: 'string' } } },
    format: (d) => `Gespeichert:\n${docLine(d)}`,
  },
  {
    name: 'screenshot', method: 'screenshot',
    description: 'Bildschirmfoto des Galaxit-Fensters, um Markierungen und Layout zu prüfen.',
    inputSchema: { type: 'object', properties: { maxWidth: { type: 'integer' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'show_window', method: 'focus',
    description: 'Holt das Galaxit-Fenster in den Vordergrund.',
    inputSchema: { type: 'object', properties: {} },
  },
];
