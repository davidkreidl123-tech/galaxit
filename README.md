# ✦ Galaxit

PDF-Reader im Weltraum-Look, mit Autosave. Geschrieben in **JavaScript** (Electron + PDF.js + pdf-lib).

## Herunterladen
Neueste Version unter **[Releases](https://github.com/davidkreidl123-tech/galaxit/releases/latest)**:

| System | Datei | So geht's |
|---|---|---|
| **Windows** | **`Galaxit-Setup-X.Y.Z.exe`** | doppelklicken – installiert ohne Adminrechte, legt Desktop-Verknüpfung an, startet Galaxit |
| Windows (portabel) | `Galaxit-win-x64-vX.Y.Z.zip` | erst **entpacken** (Rechtsklick → *Alle extrahieren*), dann `Galaxit\Galaxit.exe` – nicht direkt im ZIP starten |
| **macOS** (Apple Silicon M1–M4) | `Galaxit-mac-arm64-vX.Y.Z.zip` | entpacken → `Galaxit.app` in **Programme** ziehen |
| **macOS** (Intel) | `Galaxit-mac-x64-vX.Y.Z.zip` | wie oben |
| **Linux** (x86-64) | `Galaxit-linux-x86_64-vX.Y.Z.AppImage` | `chmod +x Galaxit-*.AppImage` → starten |

**Windows – erster Start:** Galaxit ist nicht digital signiert. Windows zeigt deshalb evtl.
„Der Computer wurde durch Windows geschützt“ → *Weitere Informationen* → *Trotzdem ausführen*.
Startet Galaxit nicht, steht der Grund in `%APPDATA%\galaxit\startup.log`.

**macOS – erster Start:** Galaxit ist nicht bei Apple notariell beglaubigt (das kostet 99 $/Jahr).
macOS warnt deshalb beim ersten Öffnen. Einmalig: *Systemeinstellungen → Datenschutz & Sicherheit →
„Dennoch öffnen“* (ältere macOS: Rechtsklick auf Galaxit → *Öffnen*). Danach startet es normal.

**Linux:** Falls das AppImage nicht startet, fehlt meist FUSE: `sudo apt install libfuse2`
(Ubuntu 22.04) bzw. `libfuse2t64` (Ubuntu 24.04+).

Tipp: Rechtsklick auf eine PDF → *Öffnen mit* → Galaxit.

## Automatische Updates
Funktioniert unter Windows, macOS (wenn `Galaxit.app` in *Programme* liegt) und Linux (AppImage).
Galaxit prüft beim Start und danach alle 6 Stunden das neueste GitHub-Release.
Gibt es eine neuere Version, erscheint unten rechts eine Karte → **Jetzt aktualisieren**
lädt das ZIP mit Fortschrittsbalken → **Neu starten & installieren** speichert deine Arbeit,
beendet Galaxit, tauscht die Dateien aus (mit Rollback bei Fehlern) und startet neu.
Manuell: Einstellungen → *Nach Updates suchen*.

## Claude-Plugin: Claude arbeitet direkt in Galaxit
Mit dem Plugin kann Claude (Claude Code / Claude-Desktop-App) im laufenden Galaxit arbeiten – PDFs öffnen und lesen, Textstellen markieren, Notizen und Text einfügen, Formulare ausfüllen, Seiten drehen/löschen/verschieben/extrahieren, Texterkennung und Schwärzen.
Du siehst jede Änderung live, Autosave speichert sie, und Strg+Z macht sie rückgängig.

**Installieren** (in Claude Code eingeben):
```
/plugin marketplace add davidkreidl123-tech/galaxit
/plugin install galaxit@galaxit
```
Voraussetzungen: Galaxit ist installiert und [Node.js](https://nodejs.org) ist vorhanden. Läuft Galaxit nicht, startet das Plugin es selbst.

**Sicherheit:** Galaxit öffnet dafür nur eine lokale Schnittstelle (127.0.0.1, zufälliger Port, geheimer Schlüssel in
`%APPDATA%\galaxit\agent-bridge.json`). Abschalten: Einstellungen → „Claude-Zugriff“.

## Entwickeln
```powershell
npm install
npm start                 # App aus dem Quellcode starten
npm run build             # Galaxit.exe + ZIP nach dist\ bauen
npm run install-app       # gebaute App nach %LOCALAPPDATA%\Programs\Galaxit + Verknüpfungen
```
Neue Version veröffentlichen (baut, taggt, pusht, legt das GitHub-Release an –
alle installierten Galaxits bekommen das Update automatisch):
```powershell
powershell -ExecutionPolicy Bypass -File scripts\release.ps1 -Version 1.1.0 -Notes "Was ist neu"
```

## Funktionen
- **Tabs**: beliebig viele PDFs gleichzeitig (Strg+T, Strg+W, Strg+Tab, Strg+1…9), Sitzung wird beim Start wiederhergestellt
- Animierter Sternenhimmel, Glas-Oberfläche, Neon-Akzente, eigenes Logo – sparsam: 0 % CPU beim Lesen
- Fortlaufendes Scrollen, Seiten-Miniaturen, Zoom (Strg+Mausrad), Text auswählen & kopieren, klickbare Links
- Werkzeuge: **Markieren** (rastet an Text ein), **Zeichnen**, **Text**, **Notizen**, **Unterschrift**, **Schwärzen**, **Radierer**
- **Seiten organisieren** (Seitenleiste): drehen, löschen, per Ziehen sortieren, Mehrfachauswahl, PDF einfügen, Auswahl als neue PDF
- **Formulare ausfüllen** (Textfelder, Kästchen, Optionen, Listen) – Werte werden in die PDF gespeichert
- **Sicheres Schwärzen**: Inhalte unter der Fläche werden entfernt, nicht nur überdeckt (Seite wird zum Bild)
- **Texterkennung (OCR)** für Scans – lokal, offline, Deutsch + Englisch; danach durchsuch- und kopierbar
- **Bilder → PDF** (JPG/PNG öffnen oder ins Fenster ziehen)
- **Drucken**, **Export** als PNG-Bilder, Text (.txt) und Word (.docx, nur Text)
- **Dokument-Info & Barrierefreiheits-Check** (Titel, Sprache, Text vorhanden, getaggt)
- Volltextsuche mit leuchtenden Treffern, Rückgängig/Wiederholen – auch für Seitenumbau
- Drag & Drop, zuletzt geöffnete Dateien, merkt sich die letzte Seite je Datei

### Bewusst nicht enthalten
Adobe-Cloud/Adobe Sign, Zertifikats-Signaturen, Passwort-Verschlüsselung und PDF/A-Konvertierung –
dafür gibt es keine verlässliche freie Bibliothek; eine halbgare Lösung würde falsche Sicherheit vortäuschen.

## Autosave
- Speichert **1,5 s nach der letzten Änderung** (einstellbar 0,5–10 s), spätestens alle 20 s.
- Atomar: erst Temp-Datei → dann Original ersetzen. Absturz beim Speichern = keine kaputte PDF.
- Vor der ersten Änderung: Sicherung des Originals in `%APPDATA%\galaxit\backups` (letzte 30).
- Datei gesperrt? → Wiederherstellungskopie im Backup-Ordner + erneuter Versuch alle 5 s.
- Beim Schließen wird Offenes sofort gespeichert.
- Anmerkungen sind **echte PDF-Annotationen** → sichtbar in Acrobat, Edge, Chrome … und in Galaxit später wieder bearbeitbar.

## Tastenkürzel
| | |
|---|---|
| Strg+O / Strg+S / Strg+Umschalt+S | Öffnen / Speichern / Speichern unter |
| V H P T N U R E | Auswählen, Markieren, Zeichnen, Text, Notiz, Unterschrift, Schwärzen, Radierer |
| Strg+T / Strg+W / Strg+Tab | Neuer Tab (öffnen) / Tab schließen / Tab wechseln |
| Strg+P | Drucken |
| Entf (Seitenleiste) | Ausgewählte Seiten löschen |
| Strg+Z / Strg+Y | Rückgängig / Wiederholen |
| Strg+F, Enter, Umschalt+Enter, F3 | Suchen |
| Strg + / − / 0 | Zoom / an Breite anpassen |
| Bild↑/↓, Pos1, Ende | Blättern |
| Doppelklick auf Text (Auswahl-Werkzeug) | Text bearbeiten |

## Projektaufbau
```
main.js          Fenster, Dateizugriff, atomares Speichern, Backups
updater.js       Update-Prüfung, Download, Austausch der App-Dateien
preload.js       sichere Brücke Renderer ↔ Hauptprozess
renderer/app.js  Viewer, Werkzeuge, Suche, Autosave-Engine
renderer/pdfio.js  Anmerkungen ↔ PDF (pdf-lib, Appearance-Streams)
renderer/stars.js  Sternenhimmel
assets/          Logo (SVG), Icon (PNG/ICO)
```
Icon neu erzeugen: `node scripts/build-icon.js`
