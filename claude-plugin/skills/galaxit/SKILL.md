---
name: galaxit
description: PDFs in Galaxit bearbeiten – lesen, durchsuchen, Textstellen markieren, Notizen und Text einfügen, Formulare ausfüllen, Seiten drehen/löschen/verschieben/extrahieren, Texterkennung, Schwärzen. Verwenden, wenn der Benutzer mit einer PDF arbeiten will (zusammenfassen, prüfen, markieren, ausfüllen, umbauen) oder "in Galaxit" arbeiten möchte.
---

# In Galaxit arbeiten

Galaxit ist der PDF-Reader des Benutzers. Die Werkzeuge `mcp__plugin_galaxit_galaxit__*` steuern das laufende Programm; der Benutzer sieht jede Änderung live. Galaxit speichert ~1,5 s nach jeder Änderung automatisch in die PDF (vorher einmal eine Sicherung des Originals). Alles lässt sich mit `undo` oder Strg+Z zurücknehmen.

## Ablauf
1. `status` – welche PDFs sind offen? Sonst `open_pdf`.
2. `read_text` (bei großen PDFs mit `pages`, z. B. "1-5"). Seiten ohne Text sind Scans → `run_ocr`, dann erneut lesen.
3. Arbeiten:
   - Wichtiges hervorheben → `highlight_text` (Suchtext, optional `comment` als Notiz daneben, `color`).
   - Kommentieren → `add_note` mit `near` (Textstelle) oder `page`.
   - Formular → `form_fields`, dann `fill_form`. Hat die PDF keine Felder: `add_text` mit `near` (z. B. near "Name:" position "right").
   - Seiten → `rotate_pages`, `delete_pages`, `move_pages`, `extract_pages`.
   - Schwärzen (`redact`) ist endgültig – nur auf ausdrücklichen Wunsch.
4. Prüfen → `screenshot` (Galaxit zeigt dabei die betroffene Seite). `list_annotations` zeigt alles mit IDs, `delete_annotation` entfernt einzelne.
5. `save` ist optional (Autosave). Für eine Kopie `save` mit `path`.

## Hinweise
- Seiten 1-basiert. Koordinaten in PDF-Punkten (1/72 Zoll), Ursprung unten links; die Seitengröße steht in `read_text`.
- Markierungen und Notizen sind echte PDF-Anmerkungen und erscheinen auch in Acrobat, Edge und Chrome.
- Antwortet ein Werkzeug mit „nicht installiert“, auf https://github.com/davidkreidl123-tech/galaxit/releases/latest verweisen.
