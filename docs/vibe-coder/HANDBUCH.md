# Vibe-Coder – Handbuch

Der Vibe-Coder ist ein AI-Chat im WordPress-Dashboard. Er legt Seiten und Beiträge an, ändert
sie mit den Blöcken der Website und macht aus hochgeladenen React-Komponenten neue Blöcke.
Technische Details stehen in `ARCHITECTURE.md`, der Projektverlauf in `PROTOKOLL.md`.

Inhalt:
1. [Für alle: den Chat benutzen](#1-für-alle-den-chat-benutzen)
2. [Für Vibe-Coder-Admins: Komponenten und npm-Pakete](#2-für-vibe-coder-admins-komponenten-und-npm-pakete)
3. [Für Administratoren: Einrichtung und Betrieb](#3-für-administratoren-einrichtung-und-betrieb)
4. [Fehlerfälle und was dann passiert](#4-fehlerfälle-und-was-dann-passiert)

---

## 1. Für alle: den Chat benutzen

**Wo:** Nach dem Login landen Vibe-Coder direkt im Chat (*Vibe-Coder → Chat*). Andere Bereiche
des Dashboards sind für diese Rollen gesperrt.

**Was der Chat kann**
- Seiten und Blog-Beiträge anlegen, mit den Komponenten der Website (Hero, Timeline, Carousel …)
  sowie Absatz, Überschrift und Bild.
- Bestehende Seiten ändern: Blöcke einfügen, ändern, verschieben, entfernen.
- SEO-Titel und -Beschreibung, Alt-Texte von Bildern, Menüeinträge, eigenes CSS und die
  Design-Tokens der Website (Farben, Schriftgrößen).
- Bilder verarbeiten: hochgeladene Bilder einsetzen oder einen Screenshot als Vorlage nachbauen
  (braucht ein Modell mit Bildverarbeitung).

**Was er nicht kann:** Medien löschen, Plugins oder Code der Website ändern, Benutzer verwalten.
Er arbeitet immer mit Ihren Rechten; was Sie selbst nicht dürfen, darf er auch nicht.

**So läuft eine Änderung ab**
1. Schreiben Sie, was Sie möchten, z. B. „Leg eine Seite ‚Über uns‘ mit Hero und einer Timeline
   mit drei Stationen an“. Bilder ziehen Sie einfach ins Eingabefeld.
2. Der Chat zeigt seine Arbeitsschritte. Am Ende erscheint eine **Karte** mit allen Änderungen.
   Die Zusammenfassung auf der Karte erzeugt WordPress selbst, nicht die AI. Sie zeigt also
   verlässlich, was passieren wird.
3. Bis hierhin ist **nichts live**. Mit **Übernehmen** gehen die Änderungen online, mit
   **Verwerfen** werden sie gelöscht. Neue Seiten lassen sich vorher in der Vorschau ansehen.
4. Übernommene Änderungen lassen sich mit **Rückgängig** zurücknehmen. Hat jemand die Seite
   inzwischen anders geändert, lehnt WordPress das ab, statt fremde Änderungen zu überschreiben.

**Tipps**
- Konkret sein: welche Seite, welcher Block, welcher Text. Bei unklaren Wünschen fragt der Chat nach.
- Ein laufender Auftrag lässt sich mit dem Stopp-Knopf abbrechen. Was bis dahin vorbereitet
  wurde, bleibt als Entwurf auf der Karte.
- Der Chat antwortet in der Sprache, in der Sie schreiben.

---

## 2. Für Vibe-Coder-Admins: Komponenten und npm-Pakete

Diese Funktionen haben nur die Rolle **Vibe-Coder-Admin** und **Administratoren**.

### 2.1 Neue Komponente hochladen

1. Im Chat auf **Komponente** klicken und eine `.tsx`-Datei oder ein `.zip` mit mehreren Dateien
   wählen (z. B. ein Export aus Stitch). Erlaubt sind `.tsx/.ts/.jsx/.js/.css/.scss`, Bilder,
   Schriften und `.json`, zusammen höchstens 5 MB. `.scss` geht nur im Gutenberg-Block-Code
   (siehe 2.4), Next-Komponenten nutzen CSS oder Tailwind.
2. Abschicken (ein kurzer Text reicht, z. B. „Bitte als Block bereitstellen“). Die AI prüft den
   Code, schlägt Namen, Beschreibung und Felder vor und legt eine Karte **Komponenten** an.
3. **Übernehmen** startet den Build (einige Minuten). Die Karte zeigt den Fortschritt.
   Danach steht der Block im Editor zur Verfügung und die AI kann ihn auf Seiten einsetzen.
4. Schlägt der Build fehl, bleibt die Website unverändert. Die Karte zeigt das Protokoll und
   bietet **Erneut bauen** an. Die AI kann den Code korrigieren, wenn Sie sie darum bitten.

Die AI kann Komponenten auch selbst schreiben („Bau mir eine Preistabelle wie auf dem Screenshot“).
Sie laufen durch dieselben Prüfungen und denselben Build.

**Was eine Komponente erfüllen muss**
- Eine React-Komponente mit `export default` und typisierten Props (aus den Props werden die
  Felder im Editor).
- Keine Netzwerkzugriffe (`fetch` …), kein `process`, `eval`, `dangerouslySetInnerHTML`, keine
  Node-Module. Inhalte kommen über die Felder.
- Nur freigegebene npm-Pakete (siehe 2.3). Interne Importe nur `@/lib/utils` und
  `@/components/ui/*`.
- Typfehler fallen erst im Build auf; die Website bleibt dabei unverändert.

### 2.2 Seite „Komponenten“

*Vibe-Coder → Komponenten* zeigt:
- **Build-Status** und die letzten Builds mit Protokoll. Der jeweils **letzte** erfolgreiche Build
  lässt sich hier rückgängig machen (schaltet auf den vorherigen Stand um, ohne neuen Build).
- **Alle Komponenten** mit Herkunft (mitgeliefert oder hochgeladen) und den Seiten, Beiträgen
  und Entwürfen, die sie verwenden.
- **Entfernen** für hochgeladene Komponenten. Das geht erst, wenn der Block nirgends mehr
  vorkommt (auch nicht in Entwürfen). Die Website wird dann ohne die Komponente neu gebaut;
  gespeicherte Block-Daten bleiben erhalten. Das Entfernen lässt sich rückgängig machen.
  Im Chat geht das ebenso („Entferne die Komponente Datumskarte“), dort mit Karte und
  **Übernehmen**. Mitgelieferte Komponenten lassen sich nicht entfernen.

### 2.3 npm-Pakete freigeben

Komponenten dürfen nur Pakete importieren, die freigegeben sind:
- **Basisliste:** Pakete, die Next.js schon mitbringt (React, framer-motion, lucide-react,
  Radix-UI …). Die Liste steht aufklappbar auf der Seite.
- **Zusätzliche Pakete:** Unter *npm-Pakete → Paket freigeben* Name und **exakte Version**
  eintragen (z. B. `dayjs` / `1.11.13`, kein `^1.11` und kein `latest`).

Der Build-Dienst prüft das Paket vor der Freigabe in der npm-Registry: Gibt es die Version, welche
Lizenz hat es, ist es als veraltet markiert, braucht es Peer-Pakete, die fehlen? Pakete, die
Next.js schon in einer Version installiert hat, lassen sich nur in genau dieser Version freigeben,
damit nichts Vorhandenes ersetzt wird. Next.js selbst (`next`) ist nicht freigebbar.

Installiert wird beim **nächsten Build**, in genau der Version und ohne Installations-Skripte.
Eine Freigabe lässt sich entziehen, solange keine aktive Komponente das Paket importiert; beim
nächsten Build wird es dann wieder entfernt.

> **Vertrauen:** Der Code eines Pakets läuft beim Build und im Browser der Besucher. Die
> Code-Prüfung gilt nur für Ihre Komponenten, nicht für den Inhalt freigegebener Pakete.
> Geben Sie nur Pakete frei, denen Sie vertrauen.

### 2.4 Komponenten-Pakete (auch mit eigenem Gutenberg-Block)

Fertige Komponenten, z. B. von einer externen KI gebaut, lädst du als **Paket** hoch. Verbindlich ist
`docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md`; eine Vorlage für den Auftrag an die KI steht in
`docs/vibe-coder/PROMPT-TEMPLATE.md`, Beispiele in `examples/component-packages/`.

```
feature-liste/
  component.manifest.json     ← Felder, Name, Darstellung (Pflicht)
  src/FeatureListe.tsx        ← Next-Komponente
  src/editor/…                ← nur bei eigenem Editor: block.json, index.js, edit.js, save.js, editor.scss
```

- **Drei Varianten:**
  - A: nur Next-Komponente, der Editor wird erzeugt.
  - B: nur ein eigener Editor für eine schon hochgeladene Komponente.
  - C: beides.
- **Vorher prüfen:**
  1. Unter *Vibe-Coder → Komponenten* den Snapshot herunterladen.
  2. Im Repo einmal `npm run vibe:setup` ausführen.
  3. Danach `npm run vibe:validate -- paket.zip --snapshot nextpress-snapshot.json` ausführen.

  Grün heißt: Das Paket geht ohne Nacharbeit durch.
- **Hochladen** im Chat über „Komponente“. Das System prüft das Paket selbst, mit denselben Prüfungen.
  - **Fehler:** Der Chat zeigt eine Liste mit Datei, Zeile und Regel. Es wird nichts übernommen.
  - **Gültig:** Es erscheint direkt die Änderungskarte; **Übernehmen** startet den Build.
- **Eigener Editor (B, C):** Hochladen und übernehmen dürfen nur **Administratoren** (Recht
  `unfiltered_html`), denn der Code läuft im WP-Admin im Browser aller Redakteure.
- **Was die Prüfung verlangt:**
  - `save.js` schreibt nur das Token.
  - Der Editor nutzt `useCptSync` aus `@nextpress/editor`, keine eigene Kopie.
  - Keine fremden URLs, kein `fetch`, kein `eval`.
  - Zusätzliche npm-Pakete sind mit exakter Version freigegeben.
- Die AI ändert hochgeladene Pakete nicht. Sie erklärt auf Nachfrage die Fehler.
- **Rückgängig** stellt bei B den vorherigen Editor wieder her; gespeicherte Inhalte bleiben gültig.

---

## 3. Für Administratoren: Einrichtung und Betrieb

### 3.1 Start

`./build.sh` richtet alles ein: Container, Secrets (`openssl rand`, landen in `.env`, nie im
Repo), WordPress-Konfiguration, Rollen und Plugins. Danach laufen sechs Container: MariaDB,
WordPress, Next.js (mit Release-Runner), `vibe-agent`, `vibe-builder` und der einmalige
Setup-Container.

### 3.2 AI-Provider einrichten

*Vibe-Coder → Einstellungen*:
- **Provider:** OpenAI-kompatibel (OpenAI, OpenRouter, vLLM, LM Studio, Ollama) oder Anthropic.
- **Basis-URL** (nur OpenAI-kompatibel), **Modell**, optional ein separates **Vision-Modell**
  (leer = Bilder gehen an das Hauptmodell) und **Thinking** (Standard/An/Aus).
- **API-Key:** wird verschlüsselt gespeichert (`NEXTPRESS_VIBE_ENC_KEY`), nie an den Browser
  geschickt und nie geloggt. Leer lassen, um den gespeicherten zu behalten.
- **Verbindung testen** prüft Erreichbarkeit, Tool-Calling und Bildverarbeitung und erkennt bei
  lokalen Modellen einen Kaltstart.

**Lokales Modell (Ollama):** Basis-URL `http://host.docker.internal:11434/v1`. Ollama muss auf
allen Schnittstellen lauschen (`OLLAMA_HOST=0.0.0.0:11434`), die Firewall muss das Docker-Netz
durchlassen (z. B. `sudo ufw allow in on br-+ to any port 11434`), und der Kontext sollte
mindestens 32 768 Token haben (`OLLAMA_CONTEXT_LENGTH=32768`). Getestet: `qwen3.5:9b`
(23 von 26 Testaufgaben, siehe ARCHITECTURE §16.1).

### 3.3 Benutzer und Rollen

| Rolle | Chat, Seiten/Beiträge | Übernehmen | Komponenten, npm-Pakete | übriges Dashboard |
|---|---|---|---|---|
| Vibe-Coder | ja | ja | nein | gesperrt |
| Vibe-Coder-Admin | ja | ja | ja | gesperrt (außer *Komponenten*) |
| Administrator | ja | ja | ja | ja |

Die Rolle *NextPress Frontend (technisch)* gehört dem App-User von Next.js (nur Lesen). Sie ist
keinem Menschen zuzuweisen.

### 3.4 Nachvollziehen

- *Vibe-Coder → Verlauf*: alle Änderungen aller Benutzer (wer, wann, was) mit Rückgängig.
- *Vibe-Coder → Block-Daten*: die Daten-Einträge der Blöcke, mit Verwendung und Waisen-Filter.
- Spalte *Vibe-Coder* in den Seiten- und Beitragslisten.
- *Vibe-Coder → Komponenten*: Builds, Komponenten, npm-Pakete.
- Das Git-Repo der hochgeladenen Komponenten liegt im Volume `vibe_builder_data` (`/data/repo`);
  jeder Build ist dort ein Commit.

### 3.5 Updates und Neustarts

Nach einem Image-Update startet Next.js zuerst mit dem Basis-Release. Der Build-Dienst merkt das
und baut die hochgeladenen Komponenten automatisch neu (*Neuaufbau* auf der Seite Komponenten).
Bis das fertig ist (wenige Minuten), fehlen diese Komponenten im Frontend.

`./build.sh cleanup` entfernt **alle** Daten (Datenbank, Uploads, Releases, Komponenten-Repo).

### 3.6 Tests

Live-Tests gegen den laufenden Stack: `scripts/test-roundtrip.sh`, `scripts/test-vibe-coder.sh`,
`scripts/test-vibe-coder-m3.sh`, `scripts/test-vibe-coder-m4.sh`, `scripts/test-vibe-coder-m5.sh`,
`scripts/test-vibe-coder-m7.sh` (Komponenten-Pakete A/B/C, Ablehnung, Rollback), `scripts/test-vibe-coder-page-render.sh`.
Sie legen Testbenutzer an, stellen den Provider vorübergehend auf einen Mock um und räumen danach
auf. Der M5-Test hält den `vibe-agent` kurz an (Fehlerfall „AI-Dienst nicht erreichbar“).

---

## 4. Fehlerfälle und was dann passiert

| Situation | Was der Benutzer sieht | Was passiert |
|---|---|---|
| AI-Provider nicht erreichbar / falscher Key / Modell fehlt | Meldung im Chat, z. B. „Der AI-Provider ist nicht erreichbar“ | Run endet als Fehler, nichts wird geändert |
| Modell liefert ungültige Werkzeug-Aufrufe (kaputtes JSON, unbekanntes Werkzeug, falsche IDs) | fehlgeschlagener Schritt im Verlauf | Fehler mit Hinweisen geht zurück ans Modell, es korrigiert sich; nichts wird geändert |
| Modell hängt oder antwortet zu lange | Abbruch-Meldung | Zeitlimit und Rundenlimit pro Run; Stopp-Knopf jederzeit |
| AI-Dienst (`vibe-agent`) nicht erreichbar | „Der AI-Dienst ist gerade nicht erreichbar“ | Run startet nicht |
| Komponenten-Build schlägt fehl | Karte „fehlgeschlagen“ mit Protokoll | Website unverändert; schlug der Fehler erst nach dem Umschalten zu, wird automatisch zurückgeschaltet |
| Build-Dienst (`vibe-builder`) läuft nicht | nach 15 Minuten: „Der Build-Dienst hat den Auftrag nicht abgeholt“ | Auftrag endet als Fehler, kein Build blockiert dauerhaft |
| Build-Dienst stürzt während eines Builds ab | „Der Build-Dienst wurde während des Builds neu gestartet“ bzw. nach 60 Minuten Zeitüberschreitung | Website bleibt auf dem letzten funktionierenden Stand |
| npm-Registry nicht erreichbar | Freigabe: „Die npm-Registry ist nicht erreichbar“, Build: Fehler im Schritt Pakete | keine Änderung |
| Komponente oder Paket wird noch verwendet | Meldung mit den Seiten bzw. Komponenten | Entfernen bzw. Entzug wird abgelehnt |
