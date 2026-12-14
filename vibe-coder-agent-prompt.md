# Auftrag: NextPress „Vibe-Coder“ – AI-Chat-Admin für die Headless-WordPress-Plattform

Du arbeitest im Repo `wp-next-app` (Headless WordPress + Next.js + eigene Gutenberg-Blöcke, Docker-orchestriert).
Ziel dieser Phase: Ein Nutzer mit der neuen WordPress-Rolle **„Vibe-Coder“** bekommt im WP-Admin nur noch ein Chatfenster. Dort sagt er, was er an der Website ändern möchte. Eine konfigurierbare AI setzt das um, und zwar **ausschließlich innerhalb der WordPress-Logik** (Posts, Pages, CPTs, Medien, Menüs, Blöcke). Zusätzlich kann sie neue React-Komponenten als Gutenberg-Blöcke integrieren, egal ob hochgeladen oder selbst generiert.

Arbeite strikt in Meilensteinen (siehe unten). **Starte im Plan-Modus, ändere vor Freigabe von M0 keinen Code.** Wenn etwas unklar ist oder mehrere sinnvolle Wege existieren: frag mich, statt zu raten.

---

## 1. Ist-Zustand (bitte selbst verifizieren, nicht blind übernehmen)

**Infrastruktur**
- `docker-compose.yml`: `mariadb`, `wordpress` (Image aus `WordPress.Dockerfile`), `wordpress-setup` (Init-Container, `scripts/setup-wordpress.sh`), Next.js-Service. Steuerung über `build.sh` / `Makefile`, Secrets werden von `build.sh` generiert, Credentials für Next.js landen in `shared/.env.nextjs`.
- `WordPress.Dockerfile` baut `nextpress_gb_element_plugin` und `nextpress_contact_form_plugin` per `npm ci && npm run build` **zur Image-Build-Zeit**. Danach werden sie über `/docker-entrypoint-initwp.d/` ins `wordpress_data`-Volume kopiert.
- Next.js (`wp-next-app/Dockerfile`): Multi-Stage, `npm run build` inkl. `graphql-codegen` gegen das laufende WPGraphQL-Schema.
- Theme `headless/functions.php`: Preview-Links → Next.js, `transition_post_status` → `PUT {HEADLESS_URL}/api/revalidate/` mit `X-Headless-Secret-Key`.

**Block-Kette (zentral für dieses Feature)**. Eine Komponente berührt heute **6 Stellen**:
1. `wp-next-app/src/components/ui/<X>.tsx`: die eigentliche React-Komponente (Aceternity/shadcn-Stil, Tailwind 4, framer-motion).
2. `wp-next-app/src/queries/CPTs/<x>.ts`: GraphQL-Query auf den CPT per `DATABASE_ID`.
3. `wp-next-app/src/utils/ComponentFactoryMap.tsx`: Eintrag `"<TokenName>": async (id) => JSX` (statische Imports!).
4. `nextpress_gb_element_plugin/CPTs/cpt_dictionary.php`: `'Display Name' => [feld => typ]`. `register_new_CPT()` erzeugt CPT (`show_ui => false`, Slug auf 20 Zeichen gekürzt) und Post-Meta. `register_all_graphql_types()` erzeugt die GraphQL-Felder (camelCase, Typ PascalCase).
5. `nextpress_gb_element_plugin/src/<block>/`: `block.json`, `edit.js`, `save.js`, `index.js`, `editor.scss`. `edit.js` legt **clientseitig** über `saveEntityRecord` einen CPT-Eintrag an und hält ihn per `hooks/useCptSync.js` synchron. Meta: `attributes` (JSON), Kind-Referenzen als JSON-Array von CPT-IDs (z. B. `slide_ids`).
6. `NextPress-GB-Components.php`: `register_block_type(__DIR__ . '/build/<block>')`.

**Rendering**: `save.js` schreibt ein Token wie `[$Carousel:{cptId}]` (+ `InnerBlocks.Content`) in `post_content`. `utils/ParsingHelper.ts::prepareHtmlContent` wandelt das in `<!-- COMPONENT:Carousel:123 -->` um. `utils/ComponentFactory.tsx::parseHtmlWithComponents` ruft dann `componentFactoryMap[Name](id)` auf. Das Kontaktformular-Plugin funktioniert analog (`ContactFormFactoryMap`, CPT `np_contact_form`).

**Bekannte Auffälligkeiten, im M0 prüfen und bewerten:**
- Es existieren `wp-next-app/app/` **und** `wp-next-app/src/app/` mit abweichenden Dateien. Kläre, welches Verzeichnis Next.js tatsächlich nutzt (meines Wissens hat Root-`app/` Vorrang), und ob z. B. `api/revalidate` im aktiven Verzeichnis existiert.
- `useCptSync` initialisiert `hasCreatedCPT` mit `false` und ruft `createCallback` beim Mount auf. Prüfe, ob beim bloßen Öffnen einer Seite im Editor neue/doppelte CPT-Einträge entstehen. Das ist kritisch, weil AI-erstellte Blöcke später von Admins im normalen Editor geöffnet werden.
- `next.config.js` enthält einen hartkodierten Fremd-Hostnamen in `remotePatterns`.

**Konventionen (einhalten)**
- GPL-3.0-Header wie in bestehenden Dateien (Copyright Tarik Khairalla / khairalla-code).
- GraphQL-Typnamen PascalCase, keine PHP-reservierten Namen als Feldnamen, Plugin-Init-Timing beachten (Race Conditions bei Schema-Generierung).
- BEM für CSS, TypeScript-first mit Interfaces + Mapper-Funktionen WP→Next.
- Konfiguration ausschließlich env-getrieben (dev/prod), Secrets werden wie bestehende in `build.sh` generiert.
- Admin-UI-Strings über WP-i18n (Textdomain), Default-Sprache Deutsch.

---

## 2. Zielbild

### 2.1 Rolle „Vibe-Coder“
- Neue Rolle `vibe_coder` mit eigenen Capabilities (z. B. `nextpress_vibe_chat`, `nextpress_vibe_apply`, `nextpress_vibe_components`).
- Im Admin sieht diese Rolle **nur** die Chat-Seite: alle anderen Menüs entfernen, Dashboard → Redirect auf Chat, Admin-Bar reduzieren, und **direkten Aufruf anderer Admin-Seiten serverseitig blockieren** (nicht nur ausblenden).
- Alle anderen Rollen behalten das normale Dashboard und sehen dort, was die AI anlegt (Pages, Posts, Medien). Die Block-CPTs sind heute `show_ui => false`. Schlage vor, wie Admins AI-erzeugte Komponenten/Block-Daten nachvollziehen können (z. B. read-only Übersicht).
- Rechte-Modell: Jede AI-Aktion wird serverseitig mit expliziter Capability-Prüfung im Kontext des auslösenden Users ausgeführt. Keine Rechteausweitung durch die AI.

### 2.2 AI-Provider-Konfiguration
- Settings-Seite (nur `manage_options`): Provider-Typ, Base-URL, Modell, API-Key, optional separates Vision-Modell, Button „Verbindung testen“.
- Mindestens zwei Adapter: **OpenAI-kompatibel** (deckt OpenAI, OpenRouter, Ollama, LM Studio, vLLM ab) und **Anthropic Messages API** nativ. Tool-Calling und Bild-Input sind Pflichtfähigkeiten. Wenn ein Modell kein Tool-Calling kann, verständliche Fehlermeldung statt stiller Fehlfunktion.
- Lokale AI: Ollama auf dem Host muss aus dem Container erreichbar sein (`host.docker.internal` / `extra_hosts` in Compose).
- API-Key verschlüsselt speichern (Schlüssel aus neuem env-Secret, von `build.sh` generiert), nie an den Browser ausliefern, nie loggen.
- Prüfe, ob der **WP AI Client** (AI Building Blocks) in der verwendeten WP-Version stabil verfügbar ist und uns Arbeit abnimmt. Nur nutzen, wenn er lokale OpenAI-kompatible Endpunkte und Tool-Calling sauber abdeckt; sonst eigene schlanke Abstraktion. Entscheidung begründen.

### 2.3 Werkzeuge der AI (Tools)
Alle schreibenden Operationen laufen über **definierte, typisierte Tools**. Kein freies PHP/SQL/Shell für die AI. Registriere die Tools nach Möglichkeit über die **WordPress Abilities API** (ab WP 6.9). Dann können sie später auch per MCP-Adapter von externen Agents genutzt werden. Prüfe die WP-Version im Image (`wordpress:latest`) und pinne sie.

Mindestumfang:
- **Lesen:** Seiten/Posts/Menüs/Medien auflisten, Seitenstruktur als Block-Baum (geparste Blöcke + aufgelöste CPT-Daten), verfügbare Komponenten inkl. Schema (siehe Manifest), aktuelle Styles (Custom CSS, theme.json).
- **Inhalte:** Page/Post anlegen und bearbeiten, Template setzen (`Nextpress` / `Default`), Menüs, SEO-Felder (Yoast), Medien hochladen + Alt-Text.
- **Blöcke platzieren:** serverseitiger **Block-Composer**. Er erzeugt für einen Block exakt das, was `edit.js` heute im Editor tut: CPT-Eintrag mit identischer Meta-Struktur plus Block-Markup (`<!-- wp:nextpress-block/... {attrs} -->`) mit Token und InnerBlocks so, dass der **Gutenberg-Editor den Block ohne Validierungsfehler öffnet**.
- **Styling:** Custom CSS (bestehende `additionalCSS`-Mechanik), theme.json-Werte.
- **Komponenten:** hochgeladene/generierte Komponente analysieren, Manifest vorschlagen, Build anstoßen, Build-Status abfragen.

### 2.4 Komponenten-Manifest + deterministischer Generator (Fundament)
Die AI soll **nicht** frei 6 Dateien schreiben. Stattdessen:
- Pro Komponente ein Manifest (z. B. `component.manifest.json`) als **Single Source of Truth**: Token-Name, Anzeigename, Beschreibung „wann einsetzen“, Felder mit Typen und Defaults, Kind-Slots (erlaubte Kind-Blöcke), Medienfelder, Beispielinhalt.
- Ein **Generator-Script** erzeugt daraus deterministisch alle 6 Artefakte (Query, FactoryMap-Eintrag, CPT-Definition, Block-Ordner, Registrierung). Er wird von Menschen und AI gleichermaßen genutzt.
- Neue/generierte Komponenten-CPTs nicht durch Editieren von `cpt_dictionary.php` registrieren, sondern über eine generierte Registry (Datei oder Option), die das Plugin zusätzlich zum bestehenden Dictionary einliest.
- Bestehende Komponenten erst einmal **nur exemplarisch** migrieren (2–3 Stück inkl. einer mit Kind-Blöcken, z. B. Carousel/Carousel Slide), ohne Verhaltensänderung. Das Manifest liefert gleichzeitig den Kontext, den die AI über verfügbare Komponenten bekommt.

### 2.5 Änderungsmodell: Entwurf + Bestätigung
- Die AI arbeitet in **Changesets**: Sie plant Operationen, führt sie als Entwurf aus und zeigt im Chat eine verständliche Zusammenfassung („Neue Seite ‚Leistungen‘ als Entwurf, 3 Blöcke: …“). Der Vibe-Coder bestätigt mit „Übernehmen“ oder verwirft.
- Achtung: Block-Daten liegen in separaten CPT-Posts mit Status `publish`. Eine Änderung daran wäre sofort live. Änderungen an live genutzten Blöcken daher **copy-on-write** (neue CPT-Einträge für den Entwurf, Referenzen erst beim Übernehmen umhängen).
- Jedes übernommene Changeset ist rückgängig machbar (Undo im Chat). Nutze WP-Revisionen, wo sie reichen.
- Code-Changesets (neue Komponenten) erfordern immer explizite Bestätigung vor Build/Deploy.
- Phase 2 (Vorschau) muss Changesets vor dem Übernehmen anzeigen können. Das Datenmodell soll das bereits erlauben (Preview-Token / Next.js Draft Mode).

### 2.6 Chat-UI
- Eigenständige React-App im WP-Admin (Build mit `@wordpress/scripts` wie die bestehenden Plugins), vollflächig, schlicht.
- Streaming der Antworten, sichtbare Tool-Schritte („Lege Seite an…“), Changeset-Karten mit Übernehmen/Verwerfen/Rückgängig.
- Anhänge: **Bilder** (landen in der Mediathek; die AI nutzt sie als Inhalt oder als Design-Referenz, z. B. „bau das wie auf dem Screenshot“; an lokale Modelle als Base64, nicht als interne URL) und **Komponenten** (`.tsx` einzeln oder `.zip`).
- Konversationen pro User persistent (inkl. Anhängen, Tool-Calls, Changesets), mehrere Konversationen möglich.

### 2.7 Agent-Loop: wo läuft er?
Entscheide in M0 mit Begründung (ADR). Anforderungen: lange Laufzeiten (mehrere Tool-Runden), Streaming, keine PHP-Timeouts, abbrechbar.
Meine Tendenz: WordPress bleibt Single Source of Truth für alle Daten, Rechte und Tools. Der Loop läuft in einem separaten internen Node-Service (`vibe-agent`), der die Tools über die WP-REST/Abilities-Schnittstelle im Namen des Users aufruft. Die Chat-UI spricht nur mit WP (Proxy), der Agent ist nicht öffentlich erreichbar. Alternative: Loop in PHP mit Hintergrundjobs + Polling. Wäge ab.

### 2.8 Build-Worker für Komponenten
- Eigener interner Service (`vibe-builder`), **getrennt** vom Agent-Loop: nimmt Build-Jobs aus einer Queue, streamt Logs/Status zurück in den Chat.
- Ablauf: Komponente + Manifest → Generator → Checks → Build WP-Block-Assets → Build Next.js → Deploy → Healthcheck → bei Fehler automatisch auf vorherigen Stand zurück.
- Prüfe, ob die WP-Block-Assets ohne Rebuild des WP-Images direkt ins Plugin-Verzeichnis im `wordpress_data`-Volume deployt werden können. Next.js braucht wegen der statischen Imports in der FactoryMap einen Rebuild. Ziel: kein oder minimaler Downtime (z. B. Build in neues Verzeichnis + Umschalten), Rollback auf den letzten funktionierenden Build.
- Generierter Code wird als **Git-Commit** in einem Repo im Volume versioniert (Nachvollziehbarkeit, Rollback, später Sync zu GitLab möglich).
- Sicherheit (Komponenten laufen serverseitig in Next.js = Codeausführung auf dem Server; Bild-Inputs können Prompt-Injection enthalten):
  - Kein Docker-Socket in öffentlich erreichbaren Containern. Wenn der Builder Container steuern muss, die minimal nötige Lösung wählen und begründen.
  - Statische Prüfung vor dem Build: `tsc`, ESLint, AST-Check gegen verbotene Imports/APIs in Komponenten (`fs`, `child_process`, `process.env`, Netzwerkzugriffe auf interne Hosts …).
  - Neue npm-Abhängigkeiten nur über eine Allowlist oder explizite Admin-Freigabe.
  - Build-Umgebung ohne Produktions-Secrets.

### 2.9 Phase 2 (jetzt NICHT umsetzen, aber nicht verbauen)
Neben dem Chat eine navigierbare Live-Vorschau der Next.js-Seite (iframe), auch für noch nicht übernommene Changesets. Plane deshalb jetzt schon ein: Framing aus dem WP-Admin erlauben (CSP `frame-ancestors`), Draft-Mode/Preview-Token für Changesets, und die Möglichkeit, dass der Chat weiß, welche Seite gerade in der Vorschau offen ist.

---

## 3. Meilensteine

Arbeite auf einem Branch `feature/vibe-coder`, ein oder mehrere saubere Commits pro Meilenstein. **Nach jedem Meilenstein stoppen**, Ergebnis + offene Punkte zusammenfassen und auf meine Freigabe warten.

- **M0 – Analyse & Architektur:** Repo durchgehen, Auffälligkeiten aus Abschnitt 1 verifizieren, Entscheidungen zu 2.2 (WP AI Client ja/nein), 2.7 (Agent-Loop) und 2.8 (Deploy-Strategie) treffen. Ergebnis: `docs/vibe-coder/ARCHITECTURE.md` (inkl. Datenmodell, Sequenzdiagramme für „Seite anlegen“ und „Komponente hochladen“, Sicherheitsmodell) und eine `CLAUDE.md` mit den Projektkonventionen. Kein Produktivcode.
- **M1 – Manifest, Generator, Block-Composer:** Generator + 2–3 migrierte Komponenten ohne Verhaltensänderung. Serverseitiger Block-Composer mit Roundtrip-Test (erzeugte Seite rendert in Next.js identisch und öffnet im Gutenberg-Editor ohne Validierungsfehler und ohne doppelte CPT-Einträge).
- **M2 – Plugin-Grundgerüst:** neues Plugin (Vorschlag: `nextpress_vibe_coder`), Rolle + Admin-Lockdown, Settings + verschlüsselte Key-Ablage, Provider-Adapter + Verbindungstest. Integration in `WordPress.Dockerfile`, `setup-wordpress.sh`, `.env.example`, `build.sh`.
- **M3 – Chat + Tools + Changesets:** Chat-UI, Agent-Loop, Tools für Inhalte/Blöcke/Styling, Changeset-Flow inkl. Undo, Bild-Upload + Vision.
- **M4 – Komponenten-Pipeline:** Upload/Generierung → Manifest-Vorschlag → Bestätigung → Build-Worker → Deploy → Rollback.
- **M5 – Härtung & Doku:** Tests, Fehlerfälle (Provider down, Build failt, ungültiges Modell-Output), README-Update, Doku für Vibe-Coder und Admin.

## 4. Akzeptanzkriterien (Gesamt)
1. `./build.sh build` auf frischem System bringt den kompletten Stack inkl. Vibe-Coder-Plugin und Rolle hoch, ohne manuelle Schritte.
2. Ein Vibe-Coder-User sieht nach Login ausschließlich den Chat. Direkte URLs zu anderen Admin-Seiten sind gesperrt.
3. Der Prompt „Leg eine Seite ‚Über uns‘ mit einem Hero, einer Timeline mit 3 Einträgen und meinem hochgeladenen Teamfoto an“ führt zu einem Changeset. Nach „Übernehmen“ ist die Seite in Next.js korrekt gerendert, für Admins im normalen Dashboard sichtbar und im Gutenberg-Editor fehlerfrei bearbeitbar. „Rückgängig“ stellt den vorherigen Zustand her.
4. Funktioniert mit OpenAI-kompatiblem Cloud-Endpunkt und mit einem lokalen Ollama-Modell (Tool-Calling-fähig).
5. Eine hochgeladene `.tsx`-Komponente wird nach Bestätigung als Block verfügbar, von der AI platzierbar und im Frontend gerendert. Ein absichtlich fehlerhafter Build lässt die laufende Seite unverändert.
6. API-Key taucht weder im Browser noch in Logs noch in Git auf.
7. Bestehende Blöcke, Kontaktformular, Preview und Revalidation funktionieren unverändert.

## 5. Arbeitsweise
- Erst lesen, dann planen, dann bauen. Keine großflächigen Refactorings bestehender Komponenten außerhalb des Auftrags.
- Bei Annahmen über externe APIs (WP-Version, Abilities API, WP AI Client, Provider-APIs): aktuelle Doku prüfen statt aus dem Gedächtnis.
- Vor jedem Meilenstein-Abschluss: Builds laufen lassen (`npm run build` in den Plugins und in Next.js, Docker-Build), Tests ausführen, Ergebnis berichten.
- Offene Fragen sammeln und gebündelt stellen, nicht mitten im Meilenstein stillschweigend entscheiden.
