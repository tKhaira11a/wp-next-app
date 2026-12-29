<!--
  Copyright (C) 2026 Tarik Khairalla (khairalla-code)
   https://khairalla-code.com | https://github.com/tKhaira11a/wp-next-app-complete-.git

  This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

  This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.

  You should have received a copy of the GNU General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.
-->

# NextPress Vibe-Coder: Architektur (M0)

Status: **Entwurf zur Freigabe** · Stand: 2026-12-14 · Branch: `feature/vibe-coder`

Dieses Dokument enthält das Ergebnis von Meilenstein M0: verifizierter Ist-Zustand, Architekturentscheidungen (ADRs), Datenmodell, Sequenzen, Sicherheitsmodell und offene Fragen. Produktivcode wurde in M0 nicht geändert.

---

## 1. Verifizierter Ist-Zustand

### 1.1 Infrastruktur

| Bereich | Befund | Bewertung |
|---|---|---|
| WP-Image | `FROM wordpress:latest`, ungepinnt. Aktuelle Releases: WP 7.1 (19.08.2026, Point-Releases bis 7.1.5) und WP 7.2 (Anfang Dez. 2026). Die Tags `wordpress:7.1-php8.3-apache` und `wordpress:7.2-php8.3-apache` existieren (per `docker manifest inspect` geprüft). | **Pinnen** (siehe ADR-5). |
| Plugin-Build | `WordPress.Dockerfile` baut beide NextPress-Plugins zur Image-Build-Zeit. Der Entrypoint kopiert sie bei **jedem Containerstart** aus `/docker-entrypoint-initwp.d/` ins Volume (`cp -r`). | Wichtig für Deploys: Alles, was der Builder **in** `wp-content/plugins/nextpress_gb_element_plugin` ablegt, wird beim nächsten Neustart überschrieben bzw. bleibt als Restbestand liegen. Generierte Artefakte brauchen deshalb einen eigenen Ort (ADR-4). |
| Next.js-Build/Start | `build.sh` baut Next.js **nicht** über Compose, sondern mit `DOCKER_BUILDKIT=0 docker build --network …` und startet den Container mit `docker run`. Der Compose-Service `nextjs` ist faktisch ungenutzt bzw. abweichend. | Der Builder kann diesen Weg nicht ohne Docker-Socket nachbilden. Daraus folgt ein Release-Volume-Modell (ADR-4). |
| Secrets im Next-Image | `HEADLESS_SECRET`, `WP_APP_PASS` und `RESEND_API_KEY` werden als `ARG`/`ENV` in die Builder-Stage gegeben. Die Runner-Stage kopiert nur `.next`, trotzdem stehen die Werte in der Image-History der Builder-Stage, und `next build` kann `process.env`-Werte in Server-Bundles inlinen. | Muss für den `vibe-builder` geändert werden: Build ohne Produktionssecrets. |
| App-User | `NextApp-User` wird als **administrator** angelegt. Sein Application Password liegt in der Next-Runtime (`WP_APP_PASS`). | Relevant für das Sicherheitsmodell: Code, der im Next-Prozess läuft, hat damit Admin-Rechte auf WP (§7). |
| Makefile | Referenziert `wordpress-init` und das Profil `with-nextjs`, beides existiert in `docker-compose.yml` nicht. | Veraltet. `build.sh` ist der maßgebliche Weg. |
| Abhängigkeiten im Repo | `wp-graphql-jwt-authentication-develop/` liegt vendored im Repo (wird für Preview-Login genutzt). | OK, bleibt. |

### 1.2 `app/` vs. `src/app/` (verifiziert)

- Next.js nutzt **`wp-next-app/app/`**: Wenn im Projektroot `app/` oder `pages/` existiert, wird `src/app/` als App-Router-Verzeichnis ignoriert. Hier existieren sogar beide (`app/`, `pages/api/send-email.ts`).
- `api/revalidate/route.ts` existiert im aktiven `app/` und ist **identisch** zu `src/app/`.
- Unterschiede gibt es nur bei `api/preview` (Importreihenfolge) und `api/exit-preview`. In `src/app/api/exit-preview` steht `draftMode().enable()` statt `disable()`, ein Bug, der aber inaktiv ist.
- **Achtung:** `src/app/` ist nicht komplett tot. `src/utils/helper.ts` importiert `../app/theme.json`, also `src/app/theme.json`. Ein naives Löschen von `src/app/` bricht den Build.
- **Neuer Befund:** `src/middleware.ts` (Redirection-Plugin-Weiterleitungen) liegt im `src/`-Verzeichnis. Next.js erwartet Middleware auf derselben Ebene wie `app/`, hier also `wp-next-app/middleware.ts`. **Die Redirect-Middleware ist sehr wahrscheinlich inaktiv.** Bestätigung per `next build`-Ausgabe (Zeile „ƒ Middleware") steht in M1 an.
- In `app/[[...slug]]/` liegen `page.js` (Dummy) **und** `page.tsx`. Next.js wählt nach `pageExtensions`-Reihenfolge `page.tsx`, das Dummy ist unnötig.
- **Erledigt in M1 (E-3):** `src/app/` und das Dummy `page.js` entfernt, `theme.json` liegt in `src/config/`, die Middleware unter `wp-next-app/middleware.ts` (robust: Timeout, Fehler blockieren keine Seite, Matcher ohne Assets/API).

### 1.3 `useCptSync`: doppelte CPT-Einträge (verifiziert per Code-Analyse, **kritisch**)

Ablauf beim **bloßen Öffnen** einer bestehenden Seite im Editor (am Beispiel `carousel/edit.js`):

1. Der Hook initialisiert `hasCreatedCPT = false` und ignoriert ein vorhandenes `cptId`. Die lokale Variable `hasCreatedCPT = !!cptId` im Block wird dem Hook nicht übergeben.
2. `clientId` ist pro Editor-Session neu, das gespeicherte `instanceId` stimmt also nie überein. Folge: `setAttributes({instanceId})`, was **den Post als geändert markiert**, und zusätzlich `setHasCreatedCPT(false)`.
3. Der Create-Effect hat `createCallback` als Dependency. Die Funktion bekommt bei jedem Render eine neue Identität. Solange der Hook-State `false` ist, löst **jeder Render** (z. B. durch `setIsPendingUpdate`, `setAttributes(instanceId)` oder `innerBlocks`) einen weiteren `saveEntityRecord` aus.
4. Ergebnis: Pro Block und Editor-Öffnung entstehen **ein oder mehrere neue CPT-Posts** mit Status `publish`. `cptId` wird auf den neuesten umgebogen. Eltern-Blöcke schreiben anschließend per Debounce neue Kind-ID-Listen in **ihren neuen** CPT.
5. Speichert der Nutzer nicht, bleibt die Live-Seite auf den alten CPTs, und die neuen bleiben als Waisen liegen. Speichert er, zeigt die Seite auf die neuen CPTs, und die alten sind verwaist. Daten gehen nicht verloren, aber der Bestand an CPT-Posts wächst ohne Grenze. Außerdem ist jede Seite nach dem Öffnen „dirty“.

Konsequenz für den Vibe-Coder: Von der AI erzeugte Blöcke würden beim ersten Öffnen durch einen Admin dupliziert. Bei laufenden, noch nicht übernommenen Changesets könnten sie sogar ungewollt live gehen, weil die Duplikate als `publish` angelegt werden.
**Fix in M1** (Voraussetzung für Akzeptanzkriterium 3, Roundtrip-Test):

- Der Hook bekommt `cptId` und gilt als „erstellt“, wenn `cptId` gesetzt ist. Create läuft genau einmal (Ref-Guard statt State, kein Callback in den Dependencies).
- `instanceId` wird nicht mehr bei jedem Laden überschrieben. Es soll nur noch Block-Duplikate erkennen (Copy/Paste): Gleicher `cptId` bei zwei Blöcken bedeutet, dass der zweite einen neuen CPT bekommt.
- Ohne Verhaltensänderung für den Nutzer, aber das betrifft alle 38 Blöcke über den gemeinsamen Hook. Die Blöcke haben teilweise eigene lokale Zustände, die vereinheitlicht werden müssen.

### 1.4 Weitere Befunde zur Block-Kette

- **Token-Formen:** Elternblöcke schreiben `[$Name:id]` + `InnerBlocks.Content`. Kinder schreiben entweder `[$name:id]` (z. B. `carouselSlide`, ohne Factory-Eintrag, rendert `null`) oder eine Klammerform `[$TimelineItem:id/] <div>…</div> [/TimelineItem:id]`, deren Inhalt `removeCustomTagContent` entfernt. Kinder rendert der Eltern-Factory-Eintrag über die ID-Liste im Eltern-CPT, **nicht** über das Markup. Inhalte von Kind-InnerBlocks werden zusätzlich als serialisiertes HTML in `child_content` des Kind-CPT gespiegelt.
- Der Block-Composer muss also pro Block **drei** Dinge konsistent erzeugen: Block-Kommentar mit Attributen, Token-Markup exakt wie `save.js`, sowie CPT-Meta inklusive `attributes`-JSON, ID-Listen und `child_content`.
- **Block-Validierung:** `save.js` liefert für Container ein Fragment (Token-Text + InnerBlocks), ohne Wrapper-Element. Der Composer muss den Text byteidentisch erzeugen, auch Leerzeichen. Deshalb verlangt M1 Fixture-Tests: Markup im Node-Test mit `@wordpress/blocks` `serialize()` und den echten `save`-Funktionen erzeugen und mit der PHP-Ausgabe vergleichen.
- **Inkonsistenzen**, die das Manifest auflösen muss: Token-Namen weichen von Display- und CPT-Namen ab (`"3dCard"` ↔ `Three D Card` ↔ CPT `three_d_card`; `StickyRevContainer` ↔ `Sticky Reveal Con`; `AniTabControl`). Die ID-Listen-Meta heißt mal `slide_ids`, mal `item_ids`, `tab_ids`, `list_item_ids`, `accordion_items` oder `testimonial_list`. Durch die Kürzung auf 20 Zeichen entstehen Slugs wie `animated_tabcontrol`. Das Manifest legt alle Namen **explizit** fest, nichts wird abgeleitet.
- `carousel/edit.js` setzt `productListIds` statt `slideIds` (Copy-Paste-Fehler, harmlos).
- **Custom CSS, zwei Mechaniken:** `CAC_Custom_CSS_Plugin` speichert in der Option `cac_custom_css` und gibt sie nur via `wp_head` aus, was headless wirkungslos ist. Next.js liest per GraphQL `additionalCSS` = `wp_get_custom_css()`, also den Core-Customizer-Post `custom_css`. Das Styling-Tool der AI muss **`wp_update_custom_css_post()`** nutzen, nicht die CAC-Option.
- **`theme.json`** ist in Next.js statisch importiert (`src/app/theme.json` via `helper.ts`). Eine Änderung erfordert einen Next-Rebuild und ist damit ein Code-Changeset, kein Content-Changeset (offene Frage F-4).
- `next.config.js`: Der hartkodierte Fremd-Host `taxido-development.de` in `images.remotePatterns` wird in M2 entfernt bzw. env-getrieben (`NEXT_IMAGE_REMOTE_HOSTS`, kommasepariert).
- **Preview:** `api/preview` interpoliert `WP_USER`/`WP_APP_PASS` per String in eine GraphQL-Mutation und setzt das Cookie `wp_jwt` ohne `HttpOnly`/`Secure`/`SameSite`. Für Phase 2 (Changeset-Vorschau) wird das ohnehin ersetzt (ADR-7).
- Es gibt **keine Tests** und kein Lint in CI. Test-Infrastruktur kommt in M1 hinzu (PHPUnit über `wp-env` bzw. `wp eval-file`, Jest/Vitest für JS).

---

## 2. Gesamtbild

```mermaid
flowchart LR
  subgraph Browser
    UI[Vibe-Chat UI<br/>WP-Admin React-App]
    GB[Gutenberg-Editor<br/>Admins]
  end
  subgraph public[öffentlich erreichbar]
    WP[WordPress<br/>+ nextpress_vibe_coder<br/>Abilities / REST / Changesets]
    NX[Next.js Runtime<br/>Release-Runner]
  end
  subgraph internal[nur internes Netz]
    AG[vibe-agent<br/>Node, Agent-Loop<br/>Provider-Adapter]
    BD[vibe-builder<br/>Node, Job-Queue<br/>Generator, tsc, wp-scripts, next build]
    DB[(MariaDB)]
  end
  LLM[(LLM-Provider<br/>OpenAI-kompatibel / Anthropic / Ollama@host)]

  UI -- REST + SSE (Cookie+Nonce) --> WP
  WP -- start/cancel/stream (HMAC) --> AG
  AG -- Abilities-REST mit Run-Token --> WP
  AG --> LLM
  WP -- Build-Job anlegen --> DB
  BD -- Jobs pollen / Status melden (HMAC) --> WP
  BD -- schreibt --> V1[(vol: nextpress_generated<br/>WP-Block-Assets + registry.json)]
  BD -- schreibt --> V2[(vol: next_releases<br/>Next-Standalone-Builds)]
  BD -- git --> V3[(vol: component_repo)]
  WP -- liest --> V1
  NX -- liest/aktiviert --> V2
  NX -- GraphQL --> WP
  WP --- DB
```

Grundsätze:

1. **WordPress ist Single Source of Truth** für Daten, Rechte, Tools (Abilities), Konversationen und Changesets.
2. **Der Agent ist zustandsarm.** Er führt einen Run aus, kennt aber keine Daten außer denen, die er über Abilities liest. Er hat keinen DB-Zugriff.
3. **Der Builder ist vom Agent getrennt.** Er hat keine Produktionssecrets und keine öffentlichen Ports. Er bekommt Jobs nur, nachdem ein Mensch das Code-Changeset bestätigt hat.
4. **Keine Docker-Socket-Freigabe** in irgendeinem Container (ADR-4).

---

## 3. Architekturentscheidungen (ADRs)

### ADR-1: WP AI Client nicht für den Agent-Loop nutzen, nur optional für den Verbindungstest

**Kontext:** WP 7.0 (Mai 2026) hat den WP AI Client (`wp_ai_client_prompt()`) und den Connectors-Screen in Core gebracht. Provider (OpenAI, Anthropic, Google, per Plugin auch Ollama) werden als Pakete bzw. Plugins ergänzt. Function Calling unterstützt der Client. **Streaming ist (Stand 7.1/7.2) nicht in der Core-API verfügbar**, sondern nur im darunterliegenden `php-ai-client`. Eine Streaming-Erweiterung war zuletzt ein offener PR. Generische OpenAI-kompatible Endpunkte (LM Studio, vLLM, OpenRouter mit eigener Base-URL) gibt es nur über Drittanbieter-Provider-Plugins. Credentials verwaltet der Connectors-Screen, nicht unsere verschlüsselte Ablage.

**Entscheidung:** Eigene schlanke Provider-Abstraktion in **TypeScript im `vibe-agent`** mit zwei Adaptern:

- `openai-compatible` für `/v1/chat/completions` mit `tools`, `tool_choice`, `stream: true` und `image_url` als Data-URL (Base64). Das deckt OpenAI, OpenRouter, Ollama (`/v1`), LM Studio und vLLM ab.
- `anthropic` für die native Messages API (`/v1/messages`) mit `tools`, SSE-Streaming und Bildern als `image`-Block (`source.type = base64`).

Fähigkeitsprüfung: Der Verbindungstest schickt einen Mini-Prompt mit einem Dummy-Tool und `tool_choice: auto` plus klarer Anweisung (M2-Korrektur: aktuelle Claude-Modelle lehnen erzwungenes `any`/`tool` mit HTTP 400 ab; `auto` funktioniert bei allen Providern). Kommt kein Tool-Call zurück, meldet die UI: „Das Modell unterstützt kein Tool-Calling. Bitte ein anderes Modell wählen.“ Analog läuft ein Bild-Test für das Vision-Modell.

**Begründung:** Der Loop läuft in Node (ADR-2). Ein PHP-Client wäre dort nicht nutzbar, und ohne Streaming erfüllt er eine Pflichtanforderung nicht. Lokale OpenAI-kompatible Endpunkte wären nur über Drittplugins abgedeckt. Die Abstraktion ist klein (2 Adapter, ca. 400 LOC) und vollständig testbar.
**Revisionspunkt:** Sobald der Core-AI-Client Streaming und generische OpenAI-kompatible Endpunkte stabil anbietet, kann ein dritter Adapter `wp-ai-client` folgen. Dabei ruft der Agent WP auf, und WP nutzt den Connector. Das Interface wird so geschnitten, dass das möglich bleibt.

### ADR-2: Der Agent-Loop läuft im separaten internen Node-Service `vibe-agent`

**Optionen:**

| | A: Node-Service `vibe-agent` | B: PHP + Hintergrundjobs + Polling |
|---|---|---|
| Lange Laufzeiten | natürlich (Event-Loop, kein Request-Limit) | Action Scheduler/WP-Cron + `set_time_limit`, fragil unter Apache mod_php; Cron in Docker braucht echten Cron-Trigger |
| Streaming | Token-Streaming vom Provider direkt | nur „Schritt-Streaming“ via Polling; Token-Streaming praktisch nicht |
| Abbrechen | `AbortController` auf laufenden Provider-Request | erst beim nächsten Job-Checkpoint |
| Rechte | über Abilities-REST im Namen des Users (gleiche Prüfungen wie für MCP) | direkt in PHP, einfacher |
| Betrieb | ein Container mehr | keiner mehr |
| Wiederverwendbarkeit | Tools sind gezwungenermaßen saubere Abilities → später MCP-fähig | Gefahr von „internen Abkürzungen“ |

**Entscheidung: A.** Präzisierungen:

- **Die Chat-UI spricht nur mit WP.** WP-Endpunkte: `POST /nextpress-vibe/v1/conversations/{id}/runs` (startet einen Run), `DELETE …/runs/{id}` (bricht ab) und `GET …/runs/{id}/events` (SSE-Proxy).
- **Ein Run ist vom HTTP-Request entkoppelt.** WP legt den Run in der DB an und ruft `POST vibe-agent:7070/runs` auf (HMAC-signiert mit `VIBE_AGENT_SECRET`). Der Agent arbeitet unabhängig weiter, auch wenn der Browser die Verbindung verliert.
- **Events:** Der Agent puffert die Events eines Runs (Ring-Buffer, fortlaufende `seq`). Der WP-SSE-Proxy streamt sie mit `Last-Event-ID` als resumable Stream durch (`set_time_limit(0)`, `ignore_user_abort(false)`, Output-Buffer aus, Heartbeat alle 15 s). Bricht der Proxy ab, verbindet sich der Client neu und setzt ab der letzten `seq` fort.
  Fallback (falls Reverse-Proxy oder Hosting SSE puffert): Long-Polling auf denselben Endpunkt mit `?after=seq`.
- **Persistenz:** Der Agent schreibt fertige Nachrichten, Tool-Calls und Tool-Ergebnisse über einen internen Endpunkt nach WP (`POST /nextpress-vibe/v1/internal/runs/{id}/messages`). Der Event-Puffer ist nur für Live-Streaming da, die Historie liegt in WP.
- **Ausführung im Namen des Users:** WP stellt beim Run-Start ein **Run-Token** aus: HMAC-signiert mit `user_id`, `run_id`, `conversation_id`, `exp` (max. 30 min, verlängerbar während der Run aktiv ist) und `jti`. Der Agent sendet es bei jedem Ability-Aufruf als `Authorization: NextpressRun <token>`. Ein `determine_current_user`-Filter akzeptiert das Token **nur** auf `/wp-abilities/v1/*` und `/nextpress-vibe/v1/internal/*`, nur für Runs mit Status `running` und nur von der Agent-IP bzw. aus dem internen Netz. Danach greifen die normalen `permission_callback`s der Abilities mit `current_user_can()`. Damit ist eine Rechteausweitung ausgeschlossen: Der Agent kann nie mehr als der User.
- **Provider-Key:** WP entschlüsselt den Key beim Run-Start und übergibt ihn im (internen, HMAC-signierten) Start-Request. Der Agent hält ihn nur im Speicher des Runs und loggt ihn nicht (Redaction im Logger für `authorization`, `apiKey` und `x-api-key`).
- **Loop-Grenzen:** max. Tool-Runden pro Run (Default 25), max. Laufzeit (Default 10 min) und Token-Budget. Alle Werte sind env-konfigurierbar.

### ADR-3: Tools als WordPress Abilities

Die Abilities API ist seit WP 6.9 in Core (REST: `/wp-abilities/v1/abilities`, Ausführung `…/{name}/run`; `readonly`-Abilities per GET). Mit 7.0 kam ein JS-Client hinzu, und es gibt einen offiziellen MCP-Adapter. **Entscheidung:** Alle AI-Werkzeuge werden als Abilities in der Kategorie `nextpress-vibe` registriert, mit JSON-Schema für Input und Output. Der Agent liest beim Run-Start die Liste der Abilities des aktuellen Users (der Endpunkt filtert bereits nach Berechtigung) und übersetzt deren Schemas in Tool-Definitionen für den Provider. Tool-Namen werden auf das Provider-Muster `^[a-zA-Z0-9_-]{1,64}$` gemappt (`nextpress-vibe/page-create` → `nextpress_vibe__page_create`).

**Schreibende Abilities schreiben nie direkt live.** Sie hängen eine Operation an das offene Changeset der Konversation an (§5). Nur `changeset-apply`/`-revert` verändern Live-Daten, und diese beiden sind **nicht** als AI-Tools freigegeben, sondern nur über die UI-Buttons erreichbar (eigener REST-Endpunkt, Nonce, Capability `nextpress_vibe_apply`).

### ADR-4: Deploy-Strategie für Komponenten (kein Docker-Socket)

**WP-Block-Assets:** Ein neues Named Volume `nextpress_generated` wird in `wordpress` unter `/var/www/html/wp-content/nextpress-generated` gemountet, im `vibe-builder` read-write. Struktur:

```
nextpress-generated/
  releases/<release-id>/blocks/<block>/ (block.json, index.js, index.asset.php, *.css)
  releases/<release-id>/registry.json   (CPT-Definitionen + Block-Liste + Manifest-Hashes)
  current -> releases/<release-id>      (Symlink, atomar per rename umgeschaltet)
```

`nextpress_gb_element_plugin` liest zusätzlich zum `cpt_dictionary.php` die Datei `current/registry.json` und registriert die CPTs, Meta und GraphQL-Felder sowie die Blöcke (`register_block_type( $dir )`). Für `register_block_type` ist kein PHP aus dem Volume nötig: `index.asset.php` wird **nicht** inkludiert. Die Asset-Dependencies stehen stattdessen in `registry.json`, und Skripte werden über `wp_register_script` und den Handle in `block.json` registriert. **Aus dem beschreibbaren Volume wird also nie PHP ausgeführt.** Zusätzlich setzt eine `.htaccess` `php_flag engine off`. Das Verzeichnis liegt außerhalb von `plugins/` und wird vom Entrypoint nicht überschrieben. Ein Rebuild des WP-Images ist nicht nötig.

**Next.js:** Statische Imports in der FactoryMap erzwingen einen Rebuild. Deshalb:

- `next.config.js` bekommt `output: 'standalone'`. Ein Release ist ein Verzeichnis `next_releases/<release-id>/` mit `server.js`, `.next/static` und `public`.
- Der Next-Container startet einen kleinen **Release-Runner** (Node, ca. 150 LOC, liegt im Image) auf `:3000`. Er hält einen Reverse-Proxy und startet den Kindprozess `node releases/<current>/server.js` auf einem internen Port.
- Ein Umschalten läuft so ab: Der Builder schreibt `next_releases/<id>/` und danach `next_releases/pending.json`. Der Runner bemerkt das per File-Watch und Poll-Fallback, startet die neue Release auf dem alternativen Port und prüft per Healthcheck `GET /api/health` plus eine Probe-Seite. Ist alles in Ordnung, schaltet er den Proxy um, beendet den alten Prozess (Graceful Drain) und schreibt `current.json` und `status.json`. Schlägt die Prüfung fehl, beendet er den neuen Prozess, bleibt beim alten und schreibt `status.json` mit Fehler. Das ergibt **keine Downtime**.
- Rollback = `pending.json` auf die vorherige Release-ID zeigen lassen. Die letzten N=5 Releases werden behalten.
- Erster Start: `build.sh` baut wie heute ein Image. Dessen Standalone-Build wird beim ersten Start als Release `base` ins Volume kopiert, falls `current.json` fehlt.

**Gesamtablauf eines Komponenten-Deploys** (Job im `vibe-builder`):
Generator → statische Prüfungen → `wp-scripts build` (nur generierte Blöcke) → `next build` (Workspace mit generierten Dateien) → Git-Commit im `component_repo` → WP-Assets in `releases/<id>` → Next-Release schreiben → `pending.json` → auf `status.json` warten → bei Erfolg WP-Symlink `current` umschalten und GraphQL-Schema-Cache flushen (über einen internen WP-Endpunkt) → Smoke-Test (Seite mit neuer Komponente rendern) → fertig.
Scheitert irgendein Schritt vor dem Umschalten, ändert sich nichts am Live-System. Scheitert der Smoke-Test nach dem Umschalten, werden beide Seiten auf die vorherige Release zurückgesetzt (Akzeptanzkriterium 5).

**Reihenfolge WP vor Next:** Das neue GraphQL-Schema (neue CPT-Felder) muss existieren, **bevor** `next build` laufen kann, denn Codegen liest das Live-Schema. Deshalb wird zuerst nur die neue `registry.json` (additive CPTs, keine Blöcke) in einem „Schema-Stage“-Schritt aktiv geschaltet. Additive Felder sind abwärtskompatibel. Danach folgen der Next-Build und anschließend die Blöcke im Editor. Entfernen von Feldern oder Komponenten ist in M4 nicht vorgesehen (F-6).

**Abgelehnt:** Docker-Socket bzw. Socket-Proxy im Builder (Root-äquivalent, auch mit Proxy-Filter mit großer Angriffsfläche) und das WP-Image pro Komponente neu zu bauen (Downtime, dauert Minuten).

### ADR-5: WP-Version pinnen

~~Empfehlung (M0): `FROM wordpress:7.1-php8.3-apache`, weil 7.2 erst eine Woche alt und ungetestet war.~~
**Entscheidung (M2, 14.12.2026): `FROM wordpress:7.2-php8.3-apache`.** Der M1-Live-Test lief bereits auf 7.2 (damals noch `latest`): WPGraphQL 2.30.0, Yoast 29.1 + WPGraphQL-SEO 6.0.0 und JWT 0.7.0 funktionieren, Codegen/Next-Build ohne Schema-Diff, Editor ohne Validierungsfehler. Der Paritätstest läuft gegen die 7.2-Bundles (`WP_VERSION` in `tests/composer/wp-env.mjs`). 7.2 enthält ebenfalls Abilities API, Abilities-REST und AI Client. Hinweis: Ein späterer Wechsel zurück auf 7.1 ist nicht möglich (Datenbank-Upgrade).
Die Plugins aus dem Store (`wp-graphql`, `wordpress-seo`, …) werden in `setup-wordpress.sh` mit `--version=` gepinnt, damit Schema und Codegen reproduzierbar bleiben.

### ADR-6: Manifest + Generator als Single Source of Truth

- Pro Komponente gibt es `components/<slug>/component.manifest.json` mit JSON-Schema-Validierung (`schemas/component-manifest.schema.json`, seit M7; vorher `docs/vibe-coder/manifest.schema.json`). Daneben liegt `components/<slug>/<Name>.tsx` (die UI-Komponente). Optional gibt es einen `mapper.ts`, falls die Abbildung WP→Props nicht generisch ist.
- Der Generator (Node-CLI `tools/nextpress-gen`, TypeScript) erzeugt **deterministisch** (gleicher Input = byteidentischer Output, mit Header-Kommentar `@generated`, nicht editieren):
  1. `src/queries/CPTs/generated/<slug>.ts`
  2. `src/utils/generated/ComponentFactoryMap.generated.tsx`. Die bestehende `ComponentFactoryMap` wird **einmalig** um einen Spread `...generatedFactoryMap` ergänzt. Bestehende Einträge bleiben, bis sie migriert sind.
  3. `registry.json` (CPT-Definitionen; ersetzt für generierte Komponenten den Eintrag in `cpt_dictionary.php`)
  4. `blocks/<slug>/` mit `block.json`, `edit.js`, `save.js`, `index.js` und `editor.scss` aus Templates. `edit.js` nutzt den reparierten `useCptSync`.
  5. die Block-Registrierung, die durch `registry.json` geschieht (kein Eintrag in `NextPress-GB-Components.php` nötig)
  6. eine Composer-Beschreibung für den serverseitigen Block-Composer (PHP liest dieselbe `registry.json`)
- **Migrierte Bestandskomponenten** (M1, exemplarisch): `Carousel` + `Carousel Slide` (Kind-Slots), `Progress` (einfach), `Timeline Container` + `Timeline Item` (Kinder mit freiem InnerBlocks-Inhalt, wichtig für Akzeptanzkriterium 3). Die Migration bildet **exakt** die bestehenden Namen ab (CPT-Slug, Meta-Keys, Token, Block-Name), damit vorhandene Inhalte unverändert weiter funktionieren. Für migrierte Bestandskomponenten schreibt der Generator in die bestehenden Pfade, damit Imports stabil bleiben. Die alten Handdateien werden dabei ersetzt. Der Vergleich per Snapshot-Test stellt sicher, dass `save()` identisches Markup erzeugt.
- **Manifest-Felder** (Auszug): `token`, `blockName`, `displayName`, `cptSlug`, `graphqlSingle`, `description`, `whenToUse`, `fields[] {key, type: string|number|boolean|richtext|media|url|enum|json, default, label, required, enumValues}`, `children {blockName, idsMetaKey, min, max, contentMetaKey?}`, `parent`, `example`, `npmDependencies[]`, `version`.

### ADR-7: Vorschau / Phase 2 vorbereitet

- Changesets haben einen `preview_token` (zufällig, gespeichert als Hash, 24 h gültig).
- `api/preview` in Next bekommt in Phase 2 eine Variante `?changeset=<token>`: Draft Mode plus ein HttpOnly-Cookie. GraphQL-Anfragen gehen dann mit `X-Nextpress-Changeset: <token>` an WP, und WP löst in diesem Kontext Draft-Posts bzw. Draft-CPTs des Changesets auf.
- CSP: Next.js setzt `Content-Security-Policy: frame-ancestors 'self' ${WP_SITE_URL}` (env-getrieben). Der Header kommt in M2 dazu, weil er nichts kaputt macht.
- Die Chat-Run-Anfrage hat bereits ein optionales Feld `context.previewPath`. Es bleibt bis Phase 2 leer.

---

## 4. Rollen & Admin-Lockdown

- **Zwei Rollen (E-5):**
  - `vibe_coder`: `read`, `upload_files`, `nextpress_vibe_chat`, `nextpress_vibe_apply` plus die Inhalts-Capabilities der Tools (E-2: Veröffentlichen nach Bestätigung im Chat, auch fremde Seiten und Blog-Posts): `edit_pages`, `publish_pages`, `edit_published_pages`, `edit_others_pages`, `edit_posts`, `publish_posts`, `edit_published_posts`, `edit_others_posts`, `edit_theme_options` (Menüs, Custom CSS) und `manage_categories`. Ohne `delete_*`: Löschen heißt Papierkorb, nur über ein bestätigtes Changeset.
  - `vibe_coder_admin`: alles von `vibe_coder` plus `nextpress_vibe_components` (Komponenten hochladen, bauen, deployen). Später (E-6) zusätzlich `nextpress_vibe_components_remove`.
  - Begründung für Rollen statt User-Config: WordPress-Bordmittel (Benutzerverwaltung, `current_user_can`, Audit-Plugins) funktionieren ohne Sonderlogik, und jede Ability prüft genau eine Capability. Eine User-Meta-Konfiguration müsste an jeder Stelle zusätzlich gelesen werden.
- `administrator` bekommt alle `nextpress_vibe_*`-Capabilities und `manage_options` für die Settings.
- **Lockdown** (gilt für User, die `nextpress_vibe_chat` haben, aber **nicht** `edit_dashboard`):
  - `admin_menu` (Priorität 9999): Alle Menüs werden entfernt, nur „Vibe-Coder“ bleibt.
  - `admin_init`: Eine Whitelist der erlaubten `$pagenow`/`page`-Kombinationen (Chat-Seite, `profile.php`, `admin-ajax.php`, `async-upload.php`). Alles andere wird per `wp_safe_redirect` auf den Chat umgeleitet (`index.php` ebenso). **Serverseitig**, nicht nur ausgeblendet.
  - REST: Der Filter `rest_pre_dispatch` erlaubt für diese Rolle nur `nextpress-vibe/v1/*`, `wp-abilities/v1/*` (nur über das Run-Token) sowie `wp/v2/media` (POST, Upload) und `wp/v2/users/me`. Ohne diese Sperre könnte die Rolle über `wp/v2/*` an Changesets vorbei direkt live schreiben.
  - Admin-Bar: alle Knoten außer `my-account` und `logout` entfernen. `show_admin_bar` ist im Frontend ohnehin irrelevant (headless).
  - `login_redirect` führt auf den Chat.
- **Nachvollziehbarkeit für Admins:**
  - Pages, Posts und Medien der AI erscheinen ganz normal. Zusätzlich gibt es Post-Meta `_nextpress_vibe_changeset` und eine Admin-Spalte „Erstellt durch Vibe-Coder“.
  - Neues Admin-Untermenü „Vibe-Coder → Verlauf“ (nur Admin): read-only Liste der Changesets (Wer, Wann, Status, Operationen, Diff), Links auf die betroffenen Posts und Undo.
  - „Vibe-Coder → Block-Daten“ (read-only): Tabelle der Block-CPT-Posts mit Typ, ID, referenzierenden Seiten (Rückwärtsindex aus `post_content`-Tokens) und einem Waisen-Filter. Die CPTs bleiben `show_ui => false`. Kein Editieren an Gutenberg vorbei, sonst würden zwei Wahrheiten entstehen.

## 5. Changeset-Modell

### 5.1 Ablauf

1. Pro Konversation gibt es höchstens ein offenes Changeset (`status=draft`). Schreibende Abilities fügen Operationen hinzu und führen sie **als Entwurf** aus.
2. Am Ende des Runs ruft der Agent `nextpress-vibe/changeset-summarize` auf. Die Zusammenfassung erzeugt WP deterministisch aus den Operationen, nicht die AI. So kann die AI den Nutzer nicht über den Inhalt eines Changesets täuschen. Die AI darf einen Begleittext schreiben.
3. Die UI zeigt die Changeset-Karte mit den Buttons [Übernehmen] [Verwerfen] und später [Rückgängig].
4. Übernehmen (`POST /changesets/{id}/apply`, Capability `nextpress_vibe_apply`, Nonce) führt alle Operationen in einer Transaktion aus, soweit WP das zulässt. Schlägt das fehl, werden die bereits angewendeten Operationen in umgekehrter Reihenfolge zurückgerollt. Danach folgt **ein** Revalidate-Aufruf.
5. Rückgängig (`/revert`) spielt die `before`-Snapshots in umgekehrter Reihenfolge ein. Erlaubt ist das nur, solange kein späteres Changeset dieselben Objekte geändert hat. Sonst zeigt die UI einen Konflikt und bietet „neues Changeset zum Wiederherstellen“ an.

### 5.2 Entwurfsmechanik je Objektart

| Objekt | Entwurf | Übernehmen | Rückgängig |
|---|---|---|---|
| **Neue Page/Post** | sofort als `draft` angelegt (sichtbar in der Dashboard-Liste als Entwurf, Meta `_nextpress_vibe_changeset`) | `post_status=publish` | `wp_trash_post` |
| **Bestehende Page/Post** | Live-Post bleibt unverändert. Vorgeschlagener Inhalt und Felder liegen in der Op (`after`). Für die Vorschau gibt es eine **Autosave-Revision** (`wp_create_post_autosave` ist genau der Mechanismus, den die WP-Vorschau nutzt). | `wp_update_post(after)`, WP legt automatisch eine Revision an. Die Revision-ID wird in der Op gespeichert. | `wp_restore_post_revision(before_revision_id)` |
| **Block-CPTs** (copy-on-write) | **Immer neue** CPT-Posts mit `post_status=draft`, auch bei Änderung eines bestehenden Blocks: Kopie mit `_nextpress_vibe_copy_of`. Der Draft-Inhalt der Page referenziert die neuen IDs. Live-CPTs werden **nie** verändert. | Draft-CPTs auf `publish` setzen, dann Page-Update. „Referenzen umhängen“ passiert implizit, weil der neue `post_content` die neuen IDs enthält. | Page-Revision wiederherstellen. Die alten CPTs sind unverändert und wieder referenziert. Die neuen CPTs werden auf `draft` zurückgesetzt. |
| **Medien** | sofort in der Mediathek (Uploads aus dem Chat), Meta `_nextpress_vibe_changeset`. Alt-Text-Änderungen an bestehenden Medien als Op. | Alt-Text setzen | alten Alt-Text setzen |
| **Menüs** | Op mit Soll-Struktur | Menüpunkte anlegen bzw. ändern | `before`-Snapshot der Menüpunkte wiederherstellen |
| **Custom CSS** | Op mit `before`/`after` | `wp_update_custom_css_post` | `before` zurückschreiben (der `custom_css`-Post hat Revisionen) |
| **SEO (Yoast)** | Op mit `before`/`after` der `_yoast_wpseo_*`-Meta | Meta setzen | `before` setzen |
| **Template** | Teil der Page-Op (`_wp_page_template` = `templates/nextpress.php` bzw. `default`) | – | – |

**Wichtig:** Draft-CPTs werden von der bestehenden GraphQL-Abfrage (`asPreview`) nur mit Authentifizierung aufgelöst. Die Live-Site sieht sie daher nicht. Für Phase 2 löst die Vorschau sie über den Changeset-Token auf (ADR-7).

**Garbage-Collection:** Ein täglicher Cron löscht Draft-CPTs verworfener Changesets nach 7 Tagen. Waisen aus dem Altbestand (§1.3) werden nur gelistet, nicht gelöscht.

### 5.3 Code-Changesets

`kind=code`: Operationen sind `component-add` und `component-update` mit Manifest, Quelldatei(en) und Diff. Übernehmen bedeutet hier nicht „sofort live“, sondern **Build-Job anlegen**. Live-Schaltung erfolgt erst nach erfolgreichem Build und Healthcheck. Rückgängig heißt, die vorherige Release zu aktivieren (ADR-4).

## 6. Datenmodell

Eigene Tabellen (per `dbDelta`, Präfix `{$wpdb->prefix}npvc_`), weil Nachrichten- und Operationsmengen als Posts und Meta schlecht abfragbar wären:

```
npvc_conversations  id PK, user_id IDX, title, status(active|archived), created_at, updated_at
npvc_messages       id PK, conversation_id IDX, run_id NULL, role(user|assistant|tool|system_note),
                    content LONGTEXT JSON  -- Parts: {type:text|image|tool_call|tool_result|changeset_ref|component_upload, ...}
                    created_at
npvc_runs           id PK, conversation_id IDX, user_id, status(queued|running|done|failed|cancelled),
                    provider, model, rounds, tokens_in, tokens_out, error_code, error_message,
                    started_at, ended_at
npvc_changesets     id PK, conversation_id IDX, user_id, kind(content|code),
                    status(draft|applying|applied|discarded|reverted|failed),
                    summary JSON, preview_token_hash, preview_expires_at,
                    created_at, applied_at, applied_by, reverted_at, reverted_by
npvc_changeset_ops  id PK, changeset_id IDX, seq, op(page.create|page.update|block.compose|menu.set|css.set|seo.set|media.alt|component.add|...),
                    target_type, target_id NULL, draft_refs JSON (z.B. erzeugte Draft-CPT-IDs),
                    before JSON, after JSON, before_revision_id NULL, after_revision_id NULL,
                    status(pending|applied|reverted|failed)
npvc_components     id PK, slug UNIQUE, token, version, manifest JSON, source_kind(builtin|upload|generated),
                    status(proposed|building|active|failed|disabled), created_by, created_at, updated_at
npvc_build_jobs     id PK, changeset_id, status(queued|running|succeeded|failed|rolled_back),
                    step, log LONGTEXT, release_id, git_sha, started_at, ended_at, claimed_by
```

Optionen: `npvc_settings` (Provider-Typ, Base-URL, Modell, Vision-Modell, Limits) sowie `npvc_api_key` (verschlüsselt, separat, `autoload=no`).

Anhänge: Bilder sind WP-Attachments. Komponenten-Uploads (`.tsx`/`.zip`) liegen **nicht** in der Mediathek, sondern in `wp-content/uploads/npvc-private/<uuid>/` mit `.htaccess deny` und zufälligem Namen. Der Builder holt sie über einen internen, HMAC-geschützten Endpunkt. ZIP-Prüfung: max. Größe, max. Dateianzahl, kein Pfad mit `..`, keine Symlinks, nur `.tsx/.ts/.css/.json/.md`.

Verschlüsselung: Libsodium `sodium_crypto_secretbox` mit dem Schlüssel `NEXTPRESS_VIBE_ENC_KEY` (32 Byte, base64; von `build.sh` generiert, als Konstante in `wp-config.php` via `wp config set`). Gespeichert werden `nonce ‖ ciphertext`. Die UI zeigt nur `••••1234` und „gesetzt/nicht gesetzt“. Der Wert wird nie per REST, `wp_localize_script` oder im Fehlertext ausgeliefert.

## 7. Sicherheitsmodell

### 7.1 Vertrauensgrenzen

| Akteur | Vertrauen | Maßnahmen |
|---|---|---|
| Vibe-Coder-User | authentifiziert, eingeschränkt | Capabilities, Lockdown, REST-Whitelist, Bestätigung jedes Changesets |
| LLM-Ausgabe | **untrusted** (Prompt-Injection über Bilder, Texte, Seiteninhalte) | nur typisierte Tools mit Schema-Validierung in WP; keine Apply-/Revert-Tools; keine freien PHP/SQL/Shell/HTTP-Tools; Ausgaben gelten als Daten; HTML in Inhalten wird per `wp_kses_post` gefiltert (für Rollen ohne `unfiltered_html`); Zusammenfassungen erzeugt WP deterministisch |
| `vibe-agent` | intern, mittel | kein DB-Zugriff, keine Secrets außer dem Run-Key im Speicher; ruft WP nur mit dem Run-Token des Users auf; HMAC für WP→Agent |
| Hochgeladener/generierter Komponenten-Code | **untrusted**, wird aber in Next serverseitig ausgeführt | siehe 7.2 |
| `vibe-builder` | intern, führt untrusted Code aus (Build) | keine Prod-Secrets, kein Docker-Socket, eigene Netz-Policy, nicht-root, Ressourcen-Limits |

### 7.2 Komponenten-Code

Statische Prüfung vor dem Build (alles muss bestehen):

1. **AST-Check** (TypeScript-Compiler-API):
   - Erlaubte Imports nur aus einer Allowlist: `react`, `framer-motion`/`motion`, `clsx`, `tailwind-merge`, `@/lib/utils`, `@/components/ui/*`, `lucide-react`, `@tabler/icons-react` sowie die vom Admin freigegebenen Pakete.
   - Verboten sind `fs`, `child_process`, `net`, `http(s)`, `dns`, `vm`, `worker_threads`, `process`, `process.env`, `eval`, `new Function`, dynamisches `import()`, `require`, `globalThis`-Indexzugriffe, `fetch`/`XMLHttpRequest`/`WebSocket` (Ausnahme: Komponenten mit Manifest-Flag `network: ["https://…"]`, die der Admin freigibt), `dangerouslySetInnerHTML` (nur mit Admin-Freigabe), `"use server"` und Server Actions.
   - Komponenten müssen `"use client"` sein oder rein präsentational. Datenzugriff erfolgt ausschließlich über die generierten Factory-Einträge.
2. `tsc --noEmit` im Workspace und ESLint (`next/core-web-vitals` plus eigene Regeln).
3. **npm-Abhängigkeiten:** nur Pakete aus `docs/vibe-coder/npm-allowlist.json` (versioniert) oder solche, die der Admin pro Paket mit fester Version freigibt. `npm ci --ignore-scripts` mit Lockfile-Diff im Changeset.
4. Build-Umgebung: kein `HEADLESS_SECRET`, kein `WP_APP_PASS`, kein `RESEND_API_KEY`. Nur `NEXT_PUBLIC_*` und die interne GraphQL-URL für Codegen. Egress nur zum WP-Container und zur npm-Registry (falls Abhängigkeiten nötig).

**Restrisiko (wichtig):** Zur Laufzeit liegt der Komponentencode im selben Node-Prozess wie `WP_APP_PASS` eines **Administrator**-Users. Der AST-Check ist eine Hürde, aber keine Sandbox. Empfehlung (F-7): Den App-User in M2 auf eine eigene Rolle `nextpress_frontend` mit minimalen Rechten herabstufen (nur Preview-Lesen und Redirection-Liste) und `HEADLESS_SECRET` in der Next-Runtime nur für die Prüfung eingehender Requests nutzen.

### 7.3 Weitere Punkte

- Der API-Key erscheint weder im Browser noch in Logs oder Git: verschlüsselte Option, Redaction im Agent-Logger, keine Debug-Ausgabe von Request-Bodies. **Befund (M0):** Im Repo-Root gab es keine `.gitignore`; seit M1 ignoriert sie `.env`, `.env.*`, `shared/` und `*.log`.
- `VIBE_AGENT_SECRET`, `VIBE_BUILDER_SECRET` und `NEXTPRESS_VIBE_ENC_KEY` erzeugt `build.sh` (analog `HEADLESS_SECRET`).
- Netz: `vibe-agent` und `vibe-builder` haben keine `ports:`. Ollama ist über `extra_hosts: ["host.docker.internal:host-gateway"]` im Agent erreichbar. SSRF-Schutz: Die Base-URL setzt nur `manage_options`. Der Agent erlaubt keine weiteren URLs aus Tool-Ausgaben.
- Rate-Limits pro User: Runs pro Stunde und parallele Runs = 1 pro Konversation.
- Audit: Jede Ability-Ausführung wird mit User, Run, Ability und Ergebnis-Status geloggt, **ohne** Inputs mit Secrets.

## 8. Sequenzen

### 8.1 „Seite anlegen“

```mermaid
sequenceDiagram
  autonumber
  actor U as Vibe-Coder
  participant UI as Chat-UI (WP-Admin)
  participant WP as WordPress (nextpress_vibe_coder)
  participant AG as vibe-agent
  participant LLM as Provider
  participant NX as Next.js

  U->>UI: "Leg Seite 'Über uns' mit Hero, Timeline (3) und Teamfoto an" + Bild
  UI->>WP: POST /wp/v2/media (Teamfoto)
  WP-->>UI: attachment_id
  UI->>WP: POST /nextpress-vibe/v1/conversations/{c}/runs {text, attachments}
  WP->>WP: Message speichern, Run anlegen, Run-Token ausstellen, Key entschlüsseln
  WP->>AG: POST /runs (HMAC) {runId, token, provider cfg + key, history}
  WP-->>UI: 202 {runId}
  UI->>WP: GET /runs/{r}/events (SSE)
  WP->>AG: GET /runs/{r}/events (proxied)
  AG->>WP: GET /wp-abilities/v1/abilities (Run-Token)
  AG->>WP: run components-list, media-get(attachment_id)
  AG->>LLM: messages + tools + Bild (Base64)
  LLM-->>AG: tool_call page-create
  AG-->>UI: event step "Lege Seite an…"
  AG->>WP: run nextpress-vibe/page-create {title, template: Nextpress}
  WP->>WP: Changeset(draft) + Page(draft) + Op
  LLM-->>AG: tool_call block-compose {page, blocks:[Hero, TimelineContainer{3 Items}, core/image]}
  AG->>WP: run nextpress-vibe/block-compose
  WP->>WP: Composer: Draft-CPTs (Container + 3 Items), Markup, Page-Entwurf aktualisieren, Op
  AG->>WP: run changeset-summarize
  WP-->>AG: Zusammenfassung (deterministisch)
  AG->>WP: POST internal/messages (Assistant-Text, Tool-Calls)
  AG-->>UI: event changeset {id, summary}
  U->>UI: [Übernehmen]
  UI->>WP: POST /changesets/{id}/apply (Nonce)
  WP->>WP: Draft-CPTs → publish, Page → publish
  WP->>NX: PUT /api/revalidate (tags: wordpress)
  WP-->>UI: applied
  Note over U,UI: [Rückgängig] → /revert → Page in Papierkorb, CPTs → draft, revalidate
```

### 8.2 „Komponente hochladen“

```mermaid
sequenceDiagram
  autonumber
  actor U as Vibe-Coder
  participant UI as Chat-UI
  participant WP as WordPress
  participant AG as vibe-agent
  participant BD as vibe-builder
  participant NX as Next Release-Runner

  U->>UI: PricingTable.tsx hochladen: "Mach daraus einen Block"
  UI->>WP: POST /nextpress-vibe/v1/uploads (privat, geprüft)
  UI->>WP: POST /runs
  WP->>AG: start run
  AG->>WP: run component-analyze {upload_id}
  WP->>BD: (sync, intern) analyze: AST-Check + Props-Extraktion
  BD-->>WP: Props-Typen, Verstöße, Imports
  AG->>WP: run component-propose-manifest {manifest}
  WP->>WP: Manifest validieren (Schema, Namenskollisionen), Code-Changeset(draft)
  AG-->>UI: Changeset-Karte (Code): Manifest, Felder, Abhängigkeiten, Prüfergebnis
  U->>UI: [Übernehmen & bauen] (Capability nextpress_vibe_components)
  UI->>WP: POST /changesets/{id}/apply
  WP->>WP: build_job(queued)
  BD->>WP: claim job (HMAC, Polling)
  BD->>BD: Generator → AST/tsc/eslint → Git-Commit
  BD->>WP: Schema-Stage: registry.json (nur CPTs) aktivieren, Schema flush
  BD->>BD: wp-scripts build, next build (ohne Prod-Secrets)
  BD-->>WP: Log-Stream (Steps) → UI via SSE
  BD->>NX: pending.json (Release r42)
  NX->>NX: start r42, Healthcheck, Proxy umschalten
  NX-->>BD: status.json ok
  BD->>WP: Blöcke aktivieren (current → r42), Smoke-Test
  alt Fehler in irgendeinem Schritt
    BD->>NX: pending.json → vorherige Release
    BD->>WP: current → vorherige, Job failed, Log
  end
  WP-->>UI: "Komponente PricingTable ist verfügbar"
```

## 9. Abilities (Mindestumfang)

Präfix `nextpress-vibe/`. Lesende Abilities haben `readonly: true`.

| Ability | Capability (zusätzlich `nextpress_vibe_chat`) | Wirkung |
|---|---|---|
| `content-list` (pages/posts, Filter) | `edit_pages`/`edit_posts` | lesen |
| `page-structure` (Block-Baum + aufgelöste CPT-Daten) | `edit_post` auf ID | lesen |
| `menus-list`, `media-list`, `media-get` | `edit_theme_options` / `upload_files` | lesen |
| `components-list` (Manifeste: whenToUse, Felder, Kinder, Beispiel) | – | lesen |
| `styles-get` (Custom CSS, theme.json read-only) | `edit_theme_options` | lesen |
| `page-create`, `post-create` | `publish_pages`/`publish_posts` | Op |
| `content-update` (Titel, Slug, Excerpt, Template, Status-Wunsch) | `edit_post` | Op |
| `block-compose` (Baum aus Manifest-Komponenten + Core-Blöcken an Position) | `edit_post` | Op + Draft-CPTs |
| `block-update`, `block-remove`, `block-move` | `edit_post` | Op (copy-on-write) |
| `menu-set` | `edit_theme_options` | Op |
| `seo-set` | `edit_post` | Op |
| `media-set-alt` | `upload_files` + `edit_post` | Op |
| `css-set` | `edit_theme_options` | Op |
| `changeset-summarize`, `changeset-status` | – | lesen |
| `component-analyze`, `component-propose-manifest`, `build-status` | `nextpress_vibe_components` | Op (Code) |

Erlaubte Core-Blöcke für `block-compose` (Allowlist, F-8): `core/paragraph`, `core/heading`, `core/image`, `core/list`, `core/list-item`, `core/buttons`, `core/button`, `core/group`, `core/columns`, `core/column`, `core/spacer`, `core/separator`, `core/quote`. Markup erzeugt WP serverseitig per `serialize_blocks()`. Damit die Ausgabe gültig ist, kommen Templates pro Core-Block hinzu, gesichert durch Fixture-Tests gegen `@wordpress/blocks`.

## 10. Repo-Struktur (geplant)

```
nextpress_vibe_coder/            neues WP-Plugin (PHP + @wordpress/scripts Chat-App)
  nextpress-vibe-coder.php
  includes/ (Roles, Lockdown, Settings, Crypto, Rest/, Abilities/, Changesets/, Composer/, Db/)
  src/chat/ (React-App)  src/settings/
  languages/ (de_DE Default; Textdomain nextpress-vibe-coder)
services/vibe-agent/             Node 22, TypeScript, Dockerfile
services/vibe-builder/           Node 22, TypeScript, Dockerfile (+ next + wp-scripts toolchain)
services/next-release-runner/    in wp-next-app-Image kopiert
tools/nextpress-gen/             Generator-CLI (von Builder und Menschen genutzt)
components/<slug>/               Manifeste + Quellcode (M1: carousel, carousel-slide, progress, timeline-*, hero)
docs/vibe-coder/                 ARCHITECTURE.md, COMPONENT-PACKAGE-SPEC.md, PROMPT-TEMPLATE.md, npm-allowlist.json, Nutzer-/Admin-Doku
schemas/                         component-manifest.schema.json (Generator, Builder, Validator)
examples/component-packages/     Referenzpakete A/B/C
```

## 11. Meilensteinplan (verfeinert)

- **M1:** Manifest-Schema, Generator, Migration Carousel/Carousel Slide, Progress, Timeline Container/Item; **Fix `useCptSync`**; Block-Composer (PHP) + Fixture-Tests (Node `serialize()` vs. PHP); Roundtrip-Test gegen den laufenden Stack: Seite per Composer erzeugen → Next-HTML-Snapshot vergleichen → Editor per Playwright öffnen, ohne Validierungsfehler und ohne neue CPT-Posts (Zählung vorher/nachher).
- **M2:** Plugin-Gerüst, Rolle + Lockdown + REST-Whitelist, Settings + Crypto, `vibe-agent`-Skeleton mit Adaptern + Verbindungstest, WP-Pin, `build.sh`/`.env.example`/Compose (Agent-Service, `extra_hosts`), `remotePatterns` env-getrieben, CSP `frame-ancestors`.
- **M3:** Chat-UI, Run-Lifecycle, SSE-Proxy, Abilities (Inhalte, Blöcke, Styling, SEO, Menüs), Changesets inkl. Undo, Bild-Upload + Vision.
- **M4:** Upload/Analyse/Manifest-Vorschlag, `vibe-builder`, Release-Runner, Deploy, Rollback, Git-Repo im Volume.
- **M5:** Fehlerfälle, Tests, Doku, README; dazu Komponenten entfernen und npm-Pakete freigeben (Ergebnis §18).

## 12. Entscheidungen (Freigabe M0)

- **E-1 WP-Version:** ~~`wordpress:7.1-php8.3-apache`~~ → in M2 auf Wunsch auf `wordpress:7.2-php8.3-apache` geändert (siehe ADR-5).
- **E-2 Rechte:** Der Vibe-Coder darf nach Bestätigung im Chat veröffentlichen, fremde Seiten und Blog-Posts ändern.
- **E-3 Aufräumen:** `src/app`, Middleware-Ort, toter Code erledigt in M1 (siehe Abschnitt 13).
- **E-4 theme.json zur Laufzeit:** Die Design-Tokens werden in M3 eine WP-Option (`nextpress_theme_settings`, validiert gegen das theme.json-Schema, versioniert über Changesets) und per GraphQL ausgeliefert. Next lädt sie pro Request (Cache-Tag `wordpress`, also per Revalidate sofort aktiv); `src/config/theme.json` bleibt Fallback und Startwert.
- **E-5 Rollen:** `vibe_coder` und `vibe_coder_admin` (Abschnitt 4).
- **E-6 Entfernen von Komponenten:** nicht in M4; später ggf. nur für `vibe_coder_admin`.
- **E-7 App-User:** In M2 prüfen, welche Rechte WPGraphQL-Preview (Entwürfe lesen), JWT-Login und die Redirection-REST-API brauchen. Danach Rolle `nextpress_frontend` mit genau diesen Rechten statt `administrator`.
- **E-8 Hero + Upload als Kernanforderung:** Schlichter `Hero` ist in M1 als reine Manifest-Komponente umgesetzt. Die Bestandsblöcke sind Vorlagen, keine Produktanforderung. Wichtigstes Ziel des Produkts: React-Komponenten (z. B. Export aus Google Stitch) im Dashboard hochladen, **auch als Archiv mit mehreren Dateien** (Komponenten, Unterkomponenten, CSS, Bilder/Fonts). Konsequenzen für M4:
  - Upload-Format: einzelne `.tsx/.jsx` oder `.zip`. Archivprüfung vor dem Entpacken: Größenlimit (gesamt/pro Datei/Anzahl), keine Pfade mit `..`/absolut/Symlinks (Zip-Slip), Allowlist der Endungen (`.tsx .ts .jsx .js .css .svg .png .jpg .webp .woff2 .json`), kein `package.json`-Install aus dem Archiv.
  - Analyse: Einstiegskomponente erkennen (Default-Export/Props-Interface), relative Importe auflösen, Bare-Imports gegen die npm-Allowlist prüfen, Tailwind-Klassen übernehmen, Assets nach `components/<slug>/assets/` (Next: `public/generated/<slug>/`).
  - Die AI schlägt aus dem Props-Interface ein Manifest vor (Felder, Typen, Defaults). Der Mensch bestätigt im Chat; danach Generator, Build, Deploy wie in ADR-4.
- **E-9 Deployment:** Docker bleibt das Ziel; ADR-4 (Release-Volume, kein Docker-Socket) gilt.
- **E-10 Sprache:** Systemprompt und Antworten in der WP-Sprache des Users (`get_user_locale()`), Fallback Deutsch. Aufwand gering: Locale wird beim Run mitgegeben.

## 13. Ergebnis M1

- **Manifest + Generator:** `docs/vibe-coder/manifest.schema.json` (seit M7 `schemas/component-manifest.schema.json`), `tools/nextpress-gen` (deterministisch, `--check` für CI). Kollisionen mit handgeschriebenen Blöcken, CPTs und Tokens werden abgelehnt.
- **Migriert:** Carousel/Carousel Slide, Progress, Timeline Container/Item. Nachweise: Next-Render-Snapshots byte-identisch zum alten Code; Bestandsinhalte (mit den alten Blöcken erzeugt) öffnen in den echten Gutenberg-Bundles von WP 7.1.5 ohne Validierungsfehler und serialisieren byte-identisch (`legacy.attributeOrder` hält die Attributreihenfolge).
- **Block-Composer (PHP):** erzeugt aus einem Block-Baum Markup und CPT-Meta exakt wie der Editor (Paritätstest gegen WP 7.1.5). Validiert vollständig, bevor irgendetwas geschrieben wird. WP-CLI: `wp nextpress compose|components|count-cpts`.
- **Bugfixes/Härtung:** `useCptSync` (Duplikate), offenes Mail-Relay in `/api/send-email` (Empfänger kam aus dem Request; jetzt nur aus dem Formular-CPT, Werte escapt, Limits), Open Redirect in `exit-preview`, Vorschau-Cookie `HttpOnly`/`SameSite`, Zugangsdaten als GraphQL-Variablen statt String-Interpolation, Secret-Vergleich in konstanter Zeit, `build.sh` gibt keine Secrets mehr aus, Sitemap (Seiten fehlten, Block-CPTs waren enthalten, Datum ungültig; Autor-Endpunkt mit Benutzernamen entfernt), Bild-Hosts env-getrieben.
- **Entfernt:** `src/app/`, `pages/`, `page.js`-Dummy, unbenutzte Klasse `CAC_Custom_CSS_Plugin`, `docker-compose.simple.yml`, `deploy.sh`, `scripts/wp-cli-setup.sh`, `examples/`. Makefile ruft nur noch `build.sh` auf.
- **Live-Test M1 (14.12.2026):** `scripts/test-roundtrip.sh` gegen den Docker-Stack grün (9 Block-CPTs, keine Duplikate, Editor ohne ungültige Blöcke, Zählung vorher/nachher gleich).

## 14. Ergebnis M2

- **Plugin `nextpress_vibe_coder`** (Textdomain `nextpress-vibe-coder`, Strings Deutsch):
  - Rollen `vibe_coder`, `vibe_coder_admin` (§4), Administratoren erhalten alle `nextpress_vibe_*`-Capabilities. Rollen werden bei Versionswechsel (`NPVC_Roles::ROLES_VERSION`) neu geschrieben; bei Deaktivierung verlieren die Vibe-Rollen ihre Rechte (ohne Plugin kein Lockdown).
  - Lockdown serverseitig: Admin-Seiten-Whitelist (auch Seiten, die WP selbst mit 403 beendet, werden über `admin_page_access_denied` auf den Chat umgeleitet), admin-ajax-Whitelist (`heartbeat`, `rest-nonce`, `npvc_*`), REST-Whitelist (`nextpress-vibe/v1/*`, `GET users/me`, `POST media`; `batch/v1` gesperrt), GraphQL läuft für gesperrte User anonym, XML-RPC-Login gesperrt, Admin-Bar/Menü reduziert, Login → Chat.
  - Einstellungen (nur `manage_options`): Provider-Typ, Basis-URL, Modell, Vision-Modell, API-Key. Key per libsodium-secretbox verschlüsselt (`npvc_api_key`, autoload aus), Anzeige nur `••••1234`. Ein Guard verhindert Klartext in der Option.
  - Verbindungstest `POST /nextpress-vibe/v1/settings/test` (gedrosselt): der gespeicherte Key wird nur mitgeschickt, wenn Provider-Typ und Basis-URL den gespeicherten Werten entsprechen (sonst könnte ein Test den Key an einen beliebigen Host senden).
  - Chat-Seite: Platzhalter, die React-App folgt in M3.
- **`services/vibe-agent`** (Node 24, TypeScript per Type Stripping, kein Build-Schritt): `GET /health`, `POST /v1/provider/test` (HMAC: Timestamp, Nonce mit Replay-Schutz, SHA-256 des Bodys; gemeinsamer Testvektor mit PHP). Adapter `openai-compatible` (fetch) und `anthropic` (offizielles SDK, `@anthropic-ai/sdk`). Logger mit Redaction. Container: keine Ports, read-only, `cap_drop: ALL`, `no-new-privileges`, nicht-root, `extra_hosts` für `host.docker.internal`.
- **E-7 App-User:** Rolle `nextpress_frontend` (read, edit_posts/edit_pages für Entwurfs-Vorschau in WPGraphQL, read_private_*). Für diese Rolle sind REST außer `GET redirection/v1/redirect`, alle GraphQL-Mutationen außer `login`/`refreshJwtAuthToken`, der Admin-Bereich und XML-RPC gesperrt. Ein geleaktes App-Passwort erlaubt nur noch Lesen.
- **WP 7.2** statt 7.1 (ADR-5 aktualisiert), Store-Plugins gepinnt (WPGraphQL 2.30.0, WPGraphQL-SEO 6.0.0, Redirection 5.10.1, Yoast 29.1).
- **CSP** `frame-ancestors 'self' <WP_SITE_URL>` (env `CSP_FRAME_ANCESTORS`, Build-Arg).
- **Gefundene und behobene Altfehler:**
  - App-Passwörter waren im Docker-Stack nie verfügbar (WP erlaubt sie nur über HTTPS oder in `local`); Vorschau-Login und Redirection-Middleware konnten nie funktionieren. Jetzt freigegeben nur für Anfragen an den internen Host (`NEXTPRESS_INTERNAL_WP_HOST`, Default `wp-next-wordpress`), öffentliches HTTP weiter abgelehnt (Entscheidung des Nutzers).
  - Redirection-Tabellen wurden nie angelegt (Klasse `Red_Database` existiert in 5.x nicht mehr) → `wp redirection database install`.
  - Revalidate aus WP ging an `localhost:3000` im WP-Container → neue `HEADLESS_INTERNAL_URL`.
  - `wp config set` und `build.sh` schrieben Secret-Werte ins Log → `--quiet` bzw. nur Schlüsselnamen.
  - `shared/.env.nextjs` gehörte nach dem Setup `root` (mv aus dem Container).
  - `wp nextpress count-cpts` war nicht registriert.
- **Tests:** Agent 21 (`npm run build` in `services/vibe-agent`), Plugin-PHP 21 (`php nextpress_vibe_coder/tests/unit.test.php`), Paritätstest gegen WP-7.2-Bundles, Live: `scripts/test-roundtrip.sh` und `scripts/test-vibe-coder.sh` (50 Prüfungen).
- **Lokale Modelle (Ollama) auf dem Host:** Ollama muss auf allen Interfaces lauschen (`OLLAMA_HOST=0.0.0.0`), und die Host-Firewall muss Verbindungen aus dem Docker-Netz zulassen (z. B. ufw: `sudo ufw allow in on br-+ to any port 11434`). Stand 14.12.2026 abends: Firewall-Regel gesetzt, Ollama erreichbar (siehe §15, Akzeptanzkriterium 4).
- **Offen / bewusst nicht in M2:**
  - Next-Image enthält `HEADLESS_SECRET`, `WP_APP_PASS`, `RESEND_API_KEY` als Build-Args/ENV (Secrets im Image). Gehört zur Build-Trennung in M4.
  - `HEADLESS_SECRET` steht im Vorschau-Link (Query-Parameter) und ist damit für jeden Editor sichtbar; erlaubt auch Revalidate-Aufrufe. Vorschlag: getrennte Secrets oder signierte, kurzlebige Vorschau-Tokens.
  - Admin-Übersichten „Verlauf“ und „Block-Daten“ (§4) folgen mit den Changesets in M3.
  - `setup-wordpress.sh` legt bei jedem Lauf ein weiteres App-Passwort „NextJS-App“ an (alte bleiben bestehen).

## 15. Ergebnis M3

- **Ablauf eines Runs:** Chat-App → `POST /nextpress-vibe/v1/conversations/{id}/runs` (WP prüft Eingabe, Anhänge, Parallel-Runs, Rate-Limit 60/h, Provider-Konfiguration) → WP legt Run an, stellt ein **Run-Token** aus und startet den Agent per HMAC (`POST /v1/runs`, Verlauf, entschlüsselter Key, interne WP-URL) → der Agent lädt die Abilities (`?category=nextpress-vibe`) und ruft sie mit `Authorization: NextpressRun <token>` auf → WP führt sie **als der auslösende User** aus (Capability-Prüfung pro Ability) → Agent speichert Nachrichten und meldet das Ende über `/internal/runs/{id}/*`.
- **Run-Token** (`NPVC_Run_Token`): HMAC über `{uid, run, conv, exp, jti}`, Schlüssel aus `wp_salt('auth')` (der Agent kann keine Tokens erzeugen), 30 min gültig, nur gültig solange der Run `running` ist und jti/User/Unterhaltung passen, nur am internen Host und nur für `wp-abilities/v1/abilities[/nextpress-vibe/*]` und `nextpress-vibe/v1/internal/*`. Per Cookie sind Abilities für Vibe-Coder weiter gesperrt (sonst ginge es am Chat vorbei).
- **Abilities (17):** lesend `content-list`, `page-structure`, `components-list`, `media-list`, `styles-get`, `menu-get`, `changeset-summary`; schreibend (nur mit Run-Kontext, nur Changeset-Ops) `content-create`, `content-update`, `blocks-add`, `block-update`, `block-remove`, `block-move`, `seo-set`, `media-set-alt`, `css-set`, `menu-set`, `theme-set`. Abweichend von §9: `block-compose` heißt `content-create`/`blocks-add`; Blöcke werden über Pfade (`"1.0"`) adressiert.
- **Seiten-Editor** (`NPVC_Page_Editor`): zerlegt den Inhalt in Top-Level-Blöcke, wandelt den betroffenen Block in einen Composer-Baum zurück, ändert ihn und komponiert ihn neu: **alle** CPTs dieses Teilbaums entstehen neu als Entwurf (copy-on-write), Live-CPTs bleiben unberührt. Nicht bearbeitbare Blöcke (fremde/Core-Blöcke außerhalb der Allowlist) werden mit einer Fehlermeldung an das Modell abgelehnt, nicht verändert.
- **Changesets** (`NPVC_Changesets`): Ops `post.create`, `post.update`, `seo.set`, `media.alt`, `css.set`, `menu.set`, `theme.set`. Übernehmen mit Konfliktprüfung (Live-Inhalt muss dem Snapshot entsprechen), Rollback in umgekehrter Reihenfolge bei Fehlern, **ein** Revalidate; der Revalidate-Hook des Themes ist währenddessen ausgesetzt. Rückgängig nur, solange kein späteres übernommenes Changeset dieselben Objekte betrifft und der Inhalt unverändert ist. Verwerfen löscht Entwurfsseiten und Entwurfs-CPTs. Die Zusammenfassung erzeugt WP deterministisch. Täglicher Cron `npvc_gc` räumt Entwurfs-CPTs verworfener/zurückgenommener Changesets nach 7 Tagen ab.
- **Agent** (`services/vibe-agent`): Run-Loop mit Runden- (25, Filter `npvc_max_rounds`) und Zeitlimit (600 s), Abbruch, Event-Puffer mit Sequenznummern (`status`, `text`, `message`, `tool`, `changeset`, `error`, `end`), Streaming der Provider (Anthropic `messages.stream`, OpenAI-kompatibel SSE), Thinking-Blöcke werden innerhalb eines Runs unverändert zurückgegeben, `refusal` wird behandelt. Systemprompt Englisch, Antwort in der Sprache des Users (E-10). Separates Vision-Modell beschreibt Bilder, wenn konfiguriert. Tool-Ergebnisse werden auf 12 000 Zeichen gekürzt.
- **Streaming zur UI:** `GET /runs/{id}/events` proxied WP per curl als SSE (resumable über `after`/`Last-Event-ID`); Fallback Long-Polling (`?mode=poll`).
- **Chat-App** (React, `@wordpress/scripts`, `nextpress_vibe_coder/src/chat`, Build nach `build/` im Docker-Build): Unterhaltungen, Live-Text, Werkzeug-Schritte, Changeset-Karten (Übernehmen/Verwerfen/Rückgängig), Bild-Upload (Datei, Drag & Drop, Einfügen), Stopp.
- **Admin:** „Verlauf“ (alle Changesets, Rückgängig), „Block-Daten“ (CPT → referenzierende Seiten, Waisen-Filter), Spalte „Vibe-Coder“ in Seiten-/Beitragslisten.
- **E-4 Design-Tokens:** Option `nextpress_theme_settings` (Default aus `theme-defaults.json` = bisherige `theme.json`), Editor-Palette über `wp_theme_json_data_theme`, GraphQL-Feld `nextpressThemeSettings`; Next lädt sie zur Laufzeit (`src/utils/themeSettings.ts`, Cache-Tag `wordpress`, Fallback `theme.json`).
- **Gefundener und behobener Altfehler:** Das Init-Setup ruft WP-CLI als root auf; dabei legt `wp_upload_dir()` `uploads/<Jahr>/<Monat>` root-eigen an. Medien-Uploads scheiterten nach jedem frischen Setup (auch in Folgemonaten, weil `uploads/` selbst root gehörte). `setup-wordpress.sh` setzt den Besitzer jetzt auf `www-data`.
- **Tests:** Agent 26, Plugin-PHP 31, Live `scripts/test-vibe-coder-m3.sh` (55 Prüfungen, gescripteter Mock-Provider: Akzeptanzkriterium 3 inkl. Gutenberg-Validierung per Playwright, Copy-on-write, Tokens, Verwerfen, Abbrechen, Rechte, Secrets).
- **Offen / bewusst nicht in M3:**
  - Core-Blöcke im Composer nur `paragraph`, `heading`, `image` (statt der Allowlist aus §9). Erweiterung braucht pro Block Templates + Fixture-Tests.
  - Vorschau geänderter bestehender Seiten (Autosave-Revision, §5.2) erst mit Phase 2; bis dahin zeigt die Karte die Zusammenfassung.
  - Next liefert für unbekannte Pfade Status 200 (Soft-404), Altverhalten.
  - Akzeptanzkriterium 4: siehe §16.

## 16. Lokales Modell (Akzeptanzkriterium 4, nach M3)

Getestet am 14.12.2026 mit Ollama (systemd, `OLLAMA_HOST=0.0.0.0:11434`, `OLLAMA_CONTEXT_LENGTH=16384`) und `qwen2.5-coder:14b-instruct-q4_K_M`, Provider „OpenAI-kompatibel“, Base-URL `http://host.docker.internal:11434/v1`, ohne API-Key.

**Anbindung**
- `extra_hosts: host.docker.internal:host-gateway` jetzt auch am Service `wordpress` (der Agent hatte es schon). `docker-compose.simple.yml` gibt es seit M1 nicht mehr. Ohne den Eintrag löst der WP-Container den Namen nicht auf; die Gateway-IP (`172.18.0.1`) ginge auch, ist aber nicht stabil.
- Firewall: `ufw allow in on br-+ to any port 11434` (Hinweis in `.env.example`).

**Timeouts** (Sekunden, env, Bereich 5–3600): `VIBE_AGENT_LLM_TIMEOUT` (Cloud, 300), `VIBE_AGENT_LOCAL_LLM_TIMEOUT` (900, gilt bei Base-URLs auf localhost, `*.internal`, `*.local`, privaten IPs oder Hosts ohne Punkt), `VIBE_AGENT_TEST_TIMEOUT` („Verbindung testen“, 240; WP wartet entsprechend länger).

**Kaltstart vs. Fehler im Verbindungstest:** Vor dem Chat-Request fragt der Agent `GET {base}/models` (10 s) und, bei Ollama, `GET /api/ps` (geladene Modelle). Nicht erreichbar → sofort „Netzwerk“, 401/403 → Zugangsdaten, Modell fehlt → „nicht gefunden“ mit Liste vorhandener Modelle, alles ohne auf einen Chat-Timeout zu warten. Läuft der Chat-Request bei erreichbarem Server mit vorhandenem Modell in den Timeout, meldet der Test `cold_start` statt eines Fehlers. War das Modell nicht geladen, sagt die Einstellungsseite nach Erfolg, dass die Dauer am Kaltstart lag (gemessen: 24 s für ~9 GB).

**Tool-Calls als Text** (`providers/text-tool-calls.ts`): Ollama liefert die Aufrufe von qwen2.5-coder als Text in `message.content` mit `finish_reason: "stop"`. Fehlen `tool_calls`, sucht der Adapter in dieser Reihenfolge: `<tool_call>`-Tags, Code-Fences, dann jedes ausgeglichene JSON-Objekt bzw. Array im Text (auch mit Prosa davor/danach). Akzeptiert werden `{name, arguments}`, `{function: {name, arguments}}`, `parameters`, Argumente als String, Arrays mehrerer Aufrufe, JS-Kommentare und hängende Kommas. Tool-Namen dürfen auch als Ability-Name geschrieben sein (`components-list`, `nextpress-vibe/components-list`), wenn eindeutig. Unbekannte Namen bleiben Text; ein Aufruf mit bekanntem Namen, aber unlesbarem JSON (z. B. Platzhalter `<post_id>`), geht als Fehler-Ergebnis an das Modell zurück, damit es korrigieren kann.

**Robustheit, die für schwächere Modelle nötig war** (gilt für alle Provider):
- `content-create` prüft die Blöcke vor dem Anlegen (Probelauf des Composers ohne Schreibzugriff). Ungültige Blöcke → Status 400, keine leere Seite, das Modell soll denselben Aufruf korrigiert wiederholen. Vorher entstand eine Seite ohne Blöcke und der Fehler kam mit Status 500.
- Eindeutige Verwechslungen korrigiert der Seiten-Editor vor dem Composer: Kind-Komponenten in `innerBlocks` → `children` (und Core-Blöcke in `children` einer Komponente mit freiem Inhalt → `innerBlocks`), Bildfelder als `{url, alt}` → URL plus `<feld>_alt`. Bei uneindeutigen Fällen bleibt die Composer-Fehlermeldung, ergänzt um einen Hinweis zu `children`/`innerBlocks`.
- Nachhaken im Run-Loop (höchstens 2-mal je Run, nicht gespeichert): nach einem gescheiterten Tool-Aufruf, wenn das Modell nur „ich versuche es erneut“ schreibt; und wenn bisher nur gelesen wurde und die Antwort keine Rückfrage ist („jetzt ändere ich …“ ohne Aufruf). Antwortet das Modell auf Letzteres mit `DONE`, gilt die erste Antwort.

**Ergebnis Akzeptanzkriterium 4: erfüllt** für „Seite mit Blöcken per Chat anlegen → übernehmen → rückgängig“. Run „Über uns mit Hero und Timeline (3 Einträge)“: 3 Runden, ~45 s (`components-list` → `content-create`), Changeset mit Hero und Timeline-Container (3), übernommen (Seite live in Next, Gutenberg-Validierung per Playwright: 8 Blöcke, 0 ungültig), rückgängig gemacht (Seite im Papierkorb, Next zeigt sie nicht mehr).

**Zuverlässigkeit über mehrere Schritte** (26 Runs, jeweils neue Unterhaltung, Prompts auf Deutsch; die Fixes oben kamen schrittweise dazu):

| Aufgabe | erfolgreich | typische Fehler |
|---|---|---|
| Seite mit Hero + Timeline anlegen | 5 von 13 (ab Einführung der Korrekturen 5 von 8; zwei der drei Fehler sind seitdem abgefangen) | erfundene Felder (`subheadline`, `title`), erfundener Block (`nextpress-block/timeline`), `components-list` übersprungen; anfangs: JSON mit Prosa, Kommentare, `innerBlocks` statt `children`, Rückfrage trotz klarer Anweisung |
| Seite nur mit Core-Blöcken | 1 von 1 | – |
| Block auf bestehender Seite ändern | 0 von 4 | Platzhalter `<post_id>`, erfundene IDs, falscher Pfad ohne vorher `page-structure` zu lesen, hört nach Ankündigung auf |
| Absatz anhängen | 1 von 2 | Seite nicht gefunden (Suche zu eng) |
| SEO setzen | 1 von 2 | Platzhalter `<post_id>` dreimal wiederholt |
| Menüeintrag | 0 von 3 | zweimal nur gelesen; einmal erfundene ID (verlinkte „Sample Page“ statt „Über uns“) |
| Design-Token ändern | 1 von 1 | ändert globale Schriftgröße statt nur Hero (vertretbar) |

Beobachtungen: Einzelschritte (1–2 Werkzeuge, Struktur aus `components-list`) funktionieren meist. Aufgaben, die eine ID aus einem vorherigen Lesezugriff weiterreichen müssen (suchen → ID → Struktur → Pfad → ändern), scheitern überwiegend: das Modell rät IDs oder setzt Platzhalter ein, statt zuerst zu lesen. Antworten kommen oft auf Englisch, obwohl der User Deutsch schreibt und der Prompt die Sprache vorgibt. Nichts davon gefährdet Daten: Fehler bleiben im Entwurf, falsche IDs scheitern an der Rechteprüfung (403) oder fallen in der Zusammenfassung auf. Vision: qwen2.5-coder kann keine Bilder; der Verbindungstest meldet das (Bild-Upload braucht ein separates Vision-Modell).

**Empfehlung:** Lokale Modelle dieser Größe für „neue Seite aus Komponenten“ ja, für Änderungen an bestehenden Seiten nur mit Kontrolle. Bessere Ergebnisse sind von größeren lokalen Modellen mit nativen Tool-Calls zu erwarten (z. B. Qwen3 ab 30B, Llama 3.3 70B), nicht getestet.

**Offen:**
- Beim Löschen eines Users bleiben seine Unterhaltungen und Changesets in den Plugin-Tabellen (kein `deleted_user`-Hook).
- ~~„Nicht berechtigt“ (403) bei nicht existierenden Post-IDs führt das Modell in die Irre~~ → erledigt in §16.1 (Meldung mit bearbeitbaren Seiten).

### 16.1 Modellwechsel auf qwen3.5:9b (Thinking, Vision)

Getestet am 14.12.2026 mit `qwen3.5:9b` (Ollama 0.40.22; Capabilities completion, tools, vision, thinking), gleiche Base-URL, Vision-Modell-Feld leer (Bilder gehen direkt an das Hauptmodell). **Achtung:** Ollama lief dabei mit `OLLAMA_CONTEXT_LENGTH=16384` (laut `/api/ps`), nicht mit 32K. Empfehlung: `OLLAMA_CONTEXT_LENGTH=32768`.

**Thinking über `/v1/chat/completions` (gemessen):** Ollama liefert die Überlegungen getrennt, nicht als `<think>` im Text: ohne Streaming in `message.reasoning`, gestreamt in `delta.reasoning`. Tool-Aufrufe kommen bei qwen3.5 nativ in `tool_calls` (`finish_reason: "tool_calls"`). Abschalten geht mit `reasoning_effort: "none"`; `think: false` ignoriert der OpenAI-Endpunkt.
- Der Adapter liest `reasoning`/`reasoning_content` nie als Antworttext. `<think>…</think>` im Text (andere Server) wird entfernt, auch über Chunk-Grenzen; JSON im Denk-Text wird nicht als Tool-Call gewertet.
- Einstellung „Thinking“ (Standard des Modells / An / Aus) in den Vibe-Coder-Einstellungen, an den Agent als `thinking: "on" | "off"` → `reasoning_effort: "medium" | "none"`. Bei „Standard“ wird nichts gesendet (Modelle ohne Denkmodus lehnen den Parameter teils ab). Nur OpenAI-kompatibel; bei Anthropic gilt der Modell-Standard.
- Im Chat erscheint während des Denkens der Schritt „Denkt nach“ (ein Eintrag, nicht gespeichert).
- Streams fordern `stream_options.include_usage` an; ohne lieferten OpenAI und Ollama keine Token-Zahlen.

**Maßnahmen gegen die Fehlerbilder aus §16:**
- **Strenges Tool-Schema:** `content-create` und `blocks-add` bekommen über `meta.npvc_model_schema` ein Schema mit einer `anyOf`-Variante je Block (Block-Name als `enum`, Felder mit Typ, Pflichtfeldern, `enum`-Optionen, `additionalProperties: false`, Kind-Komponenten unter `children`, erlaubte Core-Blöcke unter `innerBlocks`), erzeugt aus den Manifesten. Der Agent nutzt es als Tool-Parameter; WordPress validiert weiter gegen das lockere `input_schema`, damit die Korrekturen des Seiten-Editors greifen und die Composer-Meldungen verständlich bleiben (WPs `anyOf`-Fehler nennen nur eine Variante). `block-update` bleibt beim lockeren Schema: drei strenge Knoten-Schemas kosteten allein ~24 KB. Gemessener Prompt mit allen 18 Tools: 7 791 Token (vorher 4 461).
- **Kandidaten in Fehlern:** unbekannte/nicht bearbeitbare `post_id` → „No editable page or post with ID x. Use one of these IDs: 75 page "Über uns"; …“ (nur Seiten, die der User bearbeiten darf; „gibt es nicht“ und „nicht erlaubt“ bewusst gleich). Falscher Block-Pfad → alle Pfade der Seite mit Typ und Erkennungsmerkmal. Unbekannter Block → Liste der gültigen Blöcke. Ungültige `postId` im Menü → veröffentlichte Seiten.
- **Systemprompt:** IDs und Pfade nur aus vorherigen Tool-Ergebnissen oder der Nachricht des Users, keine Platzhalter; Antwortsprache = Sprache der letzten User-Nachricht (Anweisung am Ende). `components-list` ist nicht mehr Pflicht, die Parameter enthalten die Komponenten.

**Neue Fehlerbilder mit qwen3.5 und was dagegen hilft:**
- **Verschachtelte Argumente als String:** Bei tiefen Block-Bäumen ist das JSON des Modells oft ungültig (Klammern falsch geschlossen); Ollama reicht es dann als String durch (`"blocks": "[{…}]"`). Der Agent wandelt Strings in Arrays/Objekte um, wenn das Schema das erwartet (auch mit überzähligen Klammern am Ende oder angehängtem Rest des Aufrufs wie `…], "template": "nextpress"}`); bleibt es unlesbar, bekommt das Modell statt WPs „blocks[0] is not of type object“ die Stelle des Fehlers und den Rat, weniger Blöcke pro Aufruf zu senden. Von 29 beobachteten Strings sind 12 so rettbar; bei den anderen teilt das Modell den Aufruf danach selbst auf (content-create + blocks-add).
- **`content: null`:** Antwortet das Modell nur mit Denken (leer), schickte der Adapter danach `content: null` zurück → Ollama 400 „invalid message content type: <nil>“ (3 Runs). Jetzt leerer String; leere Antworten werden nicht zurückgeschickt, auf eine leere Antwort folgt ein Hinweis, bleibt es leer, endet der Run mit Meldung statt stumm.
- **Ankündigen statt Handeln** schon in der ersten Runde („Ich erstelle jetzt …“) → das Nachhaken greift jetzt auch ohne vorherigen Lesezugriff (Rückfragen ausgenommen).
- **`status: draft` ungefragt** (5 von 28 Runs) → Parameterbeschreibung präzisiert; im Nachlauf 0 Fälle.
- Absatz-Inhalt mit umschließendem `<p>` wird ausgepackt.

**Ergebnis Akzeptanzkriterium 4: erfüllt.** „Über uns“ mit Hero und Timeline (3): 3 Runden, 24 s, übernommen (live in Next, Gutenberg-Validierung 12 Blöcke, 0 ungültig), rückgängig gemacht (Papierkorb, nicht mehr in Next).

**Vergleich über dieselben 26 Aufgaben** (plus 2 Bild-Tests; je Run eine neue Unterhaltung; Thinking „Standard“):

| Aufgabe | qwen2.5-coder:14b | qwen3.5:9b | Anmerkung qwen3.5 |
|---|---|---|---|
| Seite mit Hero + Timeline anlegen | 5 von 13 | 11 von 13 | Lauf 1. Fehler: einmal drei Container mit je einem Eintrag, einmal bestehende Seite geändert statt neu angelegt. Im Nachlauf nach den Fixes 9 von 13, davon 3 „Seite gibt es schon“ (Testseite aus Lauf 1 lag noch als Entwurf vor); danach Prüfläufe 3 von 3 und der AK-4-Lauf |
| Seite nur mit Core-Blöcken | 1 von 1 | 1 von 1 | |
| Block auf bestehender Seite ändern | 0 von 4 | 4 von 4 | ID über `content-list`, Pfad über `page-structure`, 8–13 s; Timeline-Titel „2020 - Wachstum“ → „2023 - Wachstum“ (Jahr ersetzt) |
| Absatz anhängen | 1 von 2 | 2 von 2 | einer erst im Nachlauf (vorher `content: null`-Fehler) |
| SEO setzen | 1 von 2 | 2 von 2 | |
| Menüeintrag | 0 von 3 | 3 von 3 | zwei erst im Nachlauf (vorher `content: null`-Fehler); immer die richtige ID |
| Design (Hero-Überschriften größer) | 1 von 1 | 0 von 2 | CSS-Selektor geraten (`.nextpress-block\/hero …`, `.nextpress-block-hero .core-heading`), wirkt nicht |
| **Summe** | **9 von 26** | **23 von 26** | |
| Bild: Entwurf nachbauen | – (kein Vision) | 1 von 1 | alle Texte aus dem Screenshot korrekt als Hero + Timeline (1987/2004/2021) |
| Bild als Hero-Bild mit Alt-Text | – | 1 von 1 | Bild-URL und Alt-Text korrekt; zusätzlich ungefragt eine Timeline aus dem Bildinhalt |

Dauer: Seiten im Mittel ~45 s (14–121 s; fehlerfreie in 2 Runden 14–26 s), Änderungen 6–13 s; Eingabe-Token je Run 17 k (2 Runden) bis 213 k (20 Runden). Keine erfundenen IDs, keine Platzhalter, Antworten durchgehend auf Deutsch (qwen2.5: oft Englisch).

**Thinking „Aus“** (6 + 3 Runs): Seiten 8–32 s statt ~20–45 s, 6 von 7 Seiten-Runs erfolgreich (der fehlgeschlagene war eine reine Ankündigung, vor dem Fix des Nachhakens), Änderung und Menü je 1 von 1. Für dieses Modell ist „Aus“ schneller und nicht erkennbar schlechter; „Standard“ bleibt Default, weil das je Modell verschieden ist.

**Empfehlung:** qwen3.5:9b ist für Seiten aus Komponenten und für gezielte Änderungen brauchbar, deutlich besser als qwen2.5-coder:14b. Schwach bleibt freies CSS (Klassennamen der Komponenten sind dem Modell unbekannt).

**Nachtrag (CSS-Selektoren, Kontext 32K):** Der Generator schreibt je Komponente `css` in die Registry: `root` (Wrapper im Frontend, `.np-component--<slug>`) und alle BEM-Klassen `np-…` aus dem Quellcode der Komponente. `components-list` gibt sie als `css.root`/`css.classes` aus, Kind-Komponenten ohne eigenen Wrapper mit `insideParent`. Die eigenen Mapper von Carousel, Progress und Timeline Container setzen jetzt ebenfalls `np-component np-component--<slug>`. `css-set` verbietet in der Beschreibung erfundene Klassen und Block-Namen als Selektor. Ollama läuft jetzt mit `OLLAMA_CONTEXT_LENGTH=32768`.
Wiederholung „Mach die Überschriften im Hero etwas größer.“ (3 Runs): 2× `css-set` mit dem richtigen Selektor `.np-hero__headline`, 1× Rückfrage nach der Seite (vorher 0 von 2 mit wirkungslosem Selektor). Der Selektor wirkt im Frontend (geprüft: Custom CSS schlägt die Tailwind-Klasse). Die gewählten Werte (42px, `x-large`) sind allerdings kleiner als die aktuellen 60px auf dem Desktop: Das Modell kennt die berechneten Größen nicht.

**Offen:**
- Bei „größer/kleiner“ fehlen dem Modell die aktuellen Werte (Tailwind-Klassen im Code); denkbar wären Default-Größen im Manifest oder ein Lesezugriff auf berechnete Styles.
- Gibt es eine Seite gleichen Titels schon, ändert oder meldet das Modell manchmal, statt anzulegen; die Meldung „wartet auf Apply“ war dabei falsch.

## 17. Ergebnis M4 (Komponenten-Pipeline)

Umgesetzt wie ADR-4, mit diesen Präzisierungen und Abweichungen:

**Ablauf.** Upload im Chat (`POST /conversations/{id}/component-sources`, `.tsx/.ts/.jsx/.js/.css`/Bilder oder `.zip`, max. 5 MB) oder AI-Code (`component-write`) → `component-analyze` (Builder: Quellen normalisieren, AST-Prüfung, Einstiegskomponente und Props, Manifest-Entwurf) → `component-propose` (Builder: Generator-Probelauf mit allen vorhandenen Komponenten; Kollisionen, Schemafehler) → Code-Changeset (`kind=code`, Ops `component.add`/`component.update`) → „Übernehmen“ legt einen Build-Job an → der `vibe-builder` holt ihn per HMAC-Polling ab → Ergebnis an WP → Karte im Chat zeigt Schritt und Protokoll.
Status eines Code-Changesets: `draft → building → applied | failed` (failed: „Erneut bauen“ oder „Verwerfen“), `applied → reverting → reverted`.

**Builder-Job** (`services/vibe-builder/src/pipeline.ts`): Workspace zurücksetzen (Quellordner aus der unveränderten Kopie im Image, `node_modules` bleiben root-eigen) → Komponenten aus dem Git-Repo (`/data/repo`, Volume `vibe_builder_data`) erneut prüfen, `"use client"` ergänzen → Generator → `wp-scripts build` nur für `src/generated` → WP-Release (`releases/<id>/registry.json` + `build/generated/<slug>/`, **ohne** `.php`; die Abhängigkeiten aus `index.asset.php` stehen als `assets.editorScript` in der Registry) → Zeiger `staged` + Schema-Flush → `next build` (nur `NEXT_PUBLIC_*`, `NOT_FOUND_ID`) → Next-Release + `pending.json` → Runner prüft und schaltet um → Zeiger `current`, `staged` weg, Schema-Flush → Prüfung „Blöcke registriert“ + Smoke-Test `/api/health/` → Git-Commit. Fehler vor dem Umschalten: nichts ändert sich, Release-Ordner und Git-Stand werden verworfen. Fehler danach: beide Zeiger zurück (Job-Status `rolled_back`).
Rollback-Job: Next auf das Release vor dem Deploy, WP-`current` auf das Release davor (oder entfernt), `git revert`. Nur der **letzte** erfolgreiche Build kann zurückgenommen werden; ältere bräuchten einen Neubau ohne die Komponente (nicht in M4).
Neuaufbau nach Image-Update: Läuft Next mit dem Basis-Release des Images, obwohl das Repo Komponenten enthält, fordert der Builder einen `rebuild`-Job an (höchstens alle 10 Minuten, nach zwei Fehlschlägen in 6 h nicht mehr automatisch).

**Release-Runner:** liegt in `wp-next-app/runner/runner.mjs` (Teil des Next-Build-Kontexts; nicht `services/`). Basis-Release `base-<BUILD_ID>` aus dem Image, Health-Pfad `/api/health/` (wegen `trailingSlash`), Release-ID wird in der Health-Antwort geprüft, die letzten 5 Releases bleiben.

**WordPress:** WordPress registriert die Blöcke aus `current` (Editor-Skript vorab mit Abhängigkeiten aus der Registry registriert, damit `index.asset.php` nie geladen wird) und CPTs/GraphQL zusätzlich aus `staged`. Den PHP-Schutz des Volumes macht eine Apache-Konfiguration im Image (`docker/nextpress-generated.conf`: `php_admin_flag engine off`, keine Skript-Endungen, `AllowOverride None`) statt einer `.htaccess` im Volume, weil der Builder (untrusted Code) dort schreiben kann. Uploads bis 8 MB (`docker/php-uploads.ini`).

**Sicherheit Builder:** keine Ports, kein Docker-Socket, `cap_drop: ALL` + `SETUID/SETGID/CHOWN/DAC_OVERRIDE/FOWNER/KILL`, `no-new-privileges`, Speicher-/CPU-/PID-Limits. Der Hauptprozess hält nur `VIBE_BUILDER_SECRET`; Generator, `wp-scripts` und `next build` laufen als User `vbuild` (1002) mit minimaler Umgebung (kein Secret, kein Zugriff auf `/proc/1/environ`, das Repo oder schreibbare `node_modules`). Builder → WP: HMAC über die REST-Route, Nonce einmalig (Option mit UNIQUE-Key), 5 Minuten Zeitfenster.
`build.sh` übergibt dem Next-Image keine Secrets mehr (`HEADLESS_SECRET`, `WP_APP_PASS`, `RESEND_API_KEY` nur noch zur Laufzeit) und erzeugt `VIBE_BUILDER_SECRET`. Next- und Builder-Image nutzen Node 24.

**npm-Pakete (Entscheidung M4):** nur Pakete aus `docs/vibe-coder/npm-allowlist.json`, die in `wp-next-app` schon installiert sind; kein `npm install` im Builder.

**Abweichungen vom Datenmodell (§6):**
- Komponenten-Quellen liegen in der Tabelle `npvc_component_sources` (Dateien base64 in JSON), nicht unter `uploads/npvc-private/`: nie über den Webserver erreichbar, keine Dateirechte-Fragen, Builder bekommt sie im Job. ZIPs entpackt WordPress im Speicher (Größe vor dem Entpacken geprüft, `node_modules` abgelehnt), die Pfad-/Endungs-Prüfung macht der Builder.
- Statt `npvc_components` gilt die Registry des aktiven Releases als Stand (welche Komponenten hochgeladen sind); die Historie steht in `npvc_build_jobs` und im Git-Repo des Builders.
- Komponenten-Werkzeuge sieht der Agent nur, wenn der User `nextpress_vibe_components` hat (Vibe-Coder-Admin, Administrator); der Systemprompt bekommt dann einen Abschnitt zum Ablauf.

**Altfehler behoben (Entrypoint):** `scripts/docker-entrypoint-wp.sh` kopierte Plugins/Themes bei jedem Start mit `cp -r quelle ziel` in das vorhandene Volume. Existierte `ziel` schon, landete die neue Version als `ziel/quelle`, aktiv blieb die alte. Image-Updates kamen deshalb nur mit frischen Volumes an (fiel bisher nicht auf, weil jeder Meilenstein frisch aufgesetzt wurde). Jetzt: Kopie nach `ziel.new`, dann austauschen.

**Nicht in M4:** Komponenten entfernen, Admin-Freigabe weiterer npm-Pakete, `tsc`/ESLint als eigener Prüfschritt (die Typprüfung von `next build` fängt Typfehler), Vorschau eines Builds vor dem Umschalten.

## 18. Ergebnis M5 (Härtung, Entfernen, npm-Pakete, Doku)

Auf Wunsch des Nutzers enthält M5 zusätzlich zwei Punkte, die in M4 offen waren: **Komponenten entfernen** und **weitere npm-Pakete freigeben**, beides nur mit `nextpress_vibe_components` (Vibe-Coder-Admin, Administrator).

**Komponenten entfernen.**
- Neue Operation `component.remove` im Code-Changeset (Ziel-ID je Slug stabil, damit mehrere Entfernungen in einem Changeset nicht kollidieren). Wege: Werkzeug `component-remove` im Chat (Karte, „Übernehmen“) oder Button auf der neuen Seite *Vibe-Coder → Komponenten* (Klick = Bestätigung, eigener Changeset mit `conversation_id = 0`, sofort übernommen).
- Prüfung beim Vorschlag **und** beim Übernehmen: nur hochgeladene Komponenten des aktiven Releases, nie mitgelieferte; abgelehnt, solange ein Inhalt den Block enthält (alle Post-Typen und Status außer Papierkorb/Revisionen/Auto-Entwürfe, also auch Entwürfe aus Changesets; `LIKE`-Vorfilter + `has_block`). Die Meldung nennt die Inhalte.
- Builder: Deploy-Job mit `remove: [slug]` löscht `components/<slug>` im Repo (mitgelieferte und nicht vorhandene → Fehler im Schritt `prepare`) und baut ohne die Komponente; danach normaler Ablauf (Umschalten, Commit). Gespeicherte Block-CPT-Posts bleiben in der Datenbank (sie werden ohne Komponente nicht mehr registriert). Rückgängig = Rollback-Job wie in §17 (nur der letzte Build).

**npm-Pakete freigeben.**
- Freigaben liegen in der Option `npvc_packages` (Name, exakte Version, Lizenz/Größe/Abhängigkeiten, wer/wann). Die Seite *Komponenten* zeigt Basisliste und Freigaben; Freigeben und Entziehen nur dort (nicht durch die AI).
- Prüfung über den Builder (`POST /packages/check`): Format (Name, **exakte** SemVer-Version), nicht `next`/`@next/*` (z. B. `next/script` würde fremde Skripte laden), nicht doppelt zur Basisliste; Pakete aus `wp-next-app/package.json` nur in genau der installierten Version (Freigabe ohne Installation, nichts Vorhandenes wird ersetzt); sonst `npm view` in der Registry (gibt es die Version, Lizenz, `deprecated`, Peer-Abhängigkeiten). Fehlende Peers, die weder Next.js mitbringt noch freigegeben sind, blockieren die Freigabe.
- Analyse und Generator-Probelauf bekommen die Freigaben von WP mitgeschickt (Allowlist = Basisliste + Freigaben). Jeder Deploy-/Rebuild-Job bekommt die vollständige Liste; der Builder gleicht `node_modules` vor dem Prüfschritt ab: `npm install --no-save --ignore-scripts --legacy-peer-deps <name@version …>` als root (die Build-User können `node_modules` weiter nicht ändern), nur wenn sich die Liste seit dem letzten Abgleich geändert hat. Ohne Freigaben stellt `npm install` den Stand des Lockfiles wieder her (entfernt entzogene Pakete). `package.json`/Lockfile bleiben unverändert; transitive Abhängigkeiten sind nicht gepinnt (bewusst, dokumentiert im Handbuch).
- Entzug nur, wenn keine Komponente im Repo das Paket importiert (Builder `GET /status` liefert die Importe je Komponente).
- Vertrauensgrenze: Die AST-Prüfung gilt dem Komponenten-Code, nicht dem Inhalt freigegebener Pakete; deren Code läuft beim Build (als `vbuild`, ohne Secrets) und im Browser. Freigeben ist deshalb eine Admin-Entscheidung.

**Seite „Komponenten“ und Lockdown.** Untermenü mit `nextpress_vibe_components`; der Lockdown lässt für diese User zusätzlich `admin.php?page=nextpress-vibe-coder-components` und die vier `admin-post.php`-Aktionen der Seite zu (Nonce + Capability prüfen die Handler). Inhalt: Build-Status, letzte 10 Builds mit Protokoll und Rückgängig für den letzten, Komponenten mit Verwendung und Entfernen, npm-Pakete.

**Härtung (Fehlerfälle).**
- *Build-Dienst holt Aufträge nicht ab* (Container gestoppt): bisher blieb der Changeset für immer auf „building“ und blockierte weitere Builds. Jetzt endet ein Auftrag, der 15 Minuten nicht abgeholt wurde, als Fehler mit Hinweis auf den Container; ein laufender ohne Abschluss nach 60 Minuten (länger als alle Schritt-Zeitlimits des Builders zusammen). Geprüft bei jedem Lesen eines bauenden Changesets, vor jedem neuen Build und im täglichen Aufräumen.
- *Provider nicht erreichbar, ungültige Modell-Ausgabe, AI-Dienst nicht erreichbar*: das Verhalten aus M3 (verständliche Meldung, Run endet als Fehler bzw. Fehler geht ans Modell zurück, nichts wird geändert) ist jetzt durch den Live-Test abgedeckt; Änderungen waren nicht nötig.
- *Altfehler aus M4, durch schnell aufeinanderfolgende Builds im M5-Test aufgefallen:* Die Registry löste den Zeiger `current` mit `realpath()` auf; PHP cached das pro Apache-Prozess bis zu 120 s. Ein Worker sah kurz nach dem Umschalten noch das alte Release, die Prüfung „Blöcke registriert“ schlug fehl und der Build wurde zurückgerollt (bzw. die Seite *Komponenten* zeigte einen veralteten Stand). `release_path()` leert jetzt vorher den Stat-Cache.
- Systemnotizen von Builds landen nur noch in echten Unterhaltungen (`conversation_id > 0`); „Rückgängig“ im *Verlauf* meldet bei Code-Changesets „wird zurückgenommen“ statt „wurde rückgängig gemacht“.

**Tests.** `scripts/test-vibe-coder-m5.sh` (Rechte, Paketprüfung inkl. Registry, Build mit installiertem Paket und Rendering in Next, Entzug gesperrt, Entfernen per Chat und Seite, Rückgängig, Entzug nach dem Entfernen, Fehlerfälle Provider/Modell-Ausgabe/Build-Dienst/AI-Dienst). Unit-Tests: Builder (Paketformat, Allowlist), PHP (Formatprüfung der Freigabe, Option).

**Doku.** `docs/vibe-coder/HANDBUCH.md` (Benutzer, Vibe-Coder-Admins, Administratoren, Fehlerfälle), README-Abschnitt „Vibe Coder“, `docs/vibe-coder/PROTOKOLL.md` (alle Meilenstein-Berichte inkl. Modellwechsel).

**Weiterhin offen:** Rückgängig nur für den letzten Build; Vorschau eines Builds vor dem Umschalten; transitive Abhängigkeiten freigegebener Pakete nicht gepinnt; Standardgrößen für CSS-Selektoren (README-TODO); Vorschau-Link enthält weiterhin `HEADLESS_SECRET` (§14); Unterhaltungen gelöschter User bleiben in den Plugin-Tabellen; Next liefert für unbekannte Seiten 200 statt 404.

## 19. M6: Komponenten mit eigenem Gutenberg-Block-Code

Auftrag (Dez. 2026): Archive dürfen neben der Next-Komponente einen fertigen Gutenberg-Block mitbringen (Beispiel *Tech-Stack-Block.zip*: `GutenbergBlock/<block>/{block.json,index.js,edit.js,save.js,editor.scss}` plus gemeinsame Hilfsdateien, `NextjsAppComponenten/…`). Entscheidung des Nutzers: **Variante A**, nur für Administratoren.

**Sicherheitsabwägung.** Block-JavaScript läuft im WP-Admin im Browser jedes Redakteurs und Administrators, mit deren Rechten (z. B. neue Administratoren anlegen). Deshalb gilt die WordPress-Regel für beliebiges HTML/JS: nur User mit `unfiltered_html`. Vibe-Coder-Admins haben das Recht nicht und können eigenen Block-Code weder vorschlagen noch übernehmen. Eigener Block-Code kommt außerdem **nur aus einem Upload**, nie aus Code, den die AI mit `component-write` schreibt (Prompt-Injection). Geprüft wird beides beim Vorschlagen (Kontext des Chat-Users) und beim Übernehmen (Kontext des klickenden Users), `NPVC_Components::check_custom_block()`. Die Zusammenfassung weist auf den Editor-Code hin.

**Manifest.** Neues optionales Feld `block: { root, dir, extraMeta? }`: `root` ist der Ordner mit dem gesamten Editor-Code (in `src/`), `dir` der Ordner mit `block.json` und `index.js`. `extraMeta` sind weitere Meta-Felder, die der Code schreibt (z. B. `tagId`, Namen in camelCase erlaubt). Ein Archiv mit Eltern- und Kind-Block ergibt zwei Manifeste mit derselben Quelle (`parent`/`children` wie bisher).

**Generator.** Mit `block` erzeugt er keinen Editor (`index.js`/`manifest.json`/`block.json`), sondern kopiert `root` unverändert nach `nextpress_gb_element_plugin/src/generated/<slug>/`, ohne Ordner mit einer anderen `block.json` (die gehören zum anderen Block). Nichts aus `root` landet in Next.js. Registry: `editor: "custom"`, `blockDir: build/generated/<slug>/<unterordner>`, `blockAttributeOrder` aus der hochgeladenen `block.json`. Prüfungen: `name` = `blockName`, `editorScript` = `file:./index.js`, keine `render`/`viewScript`/`script`, `parent` passt, `cptId`/`instanceId` und alle Feld-Attribute existieren in `block.json`.

**Builder.** `.scss` ist als Upload erlaubt. Ordner mit `block.json` werden erkannt (`services/vibe-builder/src/editor.ts`); ihr Editor-Code (alles, was von `index.js` aus relativ importiert wird) wird nicht nach den Next-Regeln geprüft (dort sind z. B. `window`/`fetch` verboten), sondern nur auf das, was den Build betrifft: Importe bleiben im Editor-Ordner (JS, SCSS `@import/@use/@forward`, `url()`), keine absoluten Pfade, kein `import.meta`, `require()`/`import()` nur mit festem Pfad, npm-Pakete nur `@wordpress/*`, `react` und die `dependencies` des Block-Plugins. Hintergrund: webpack bündelt jede referenzierte Datei ins öffentlich ausgelieferte Volume. `/validate` prüft zusätzlich die Konsistenz von Code und Manifest: Meta-Keys aus `meta: { … }`, CPT-Slug (`postType`/`cptName`/`saveEntityRecord`) und das Token aus `save.js`. `/analyze` liefert `editorBlocks` und je Block einen Manifest-Entwurf (`draftManifests`; Meta-Key → Attribut, z. B. `stack_title` → `title`, Kind-IDs, `extraMeta`). Gebaut wird wie bisher mit `wp-scripts build` (bringt `sass` mit); die Next-App braucht **kein** `sass`. SCSS in Next-Komponenten bleibt abgelehnt (mit eigener Meldung). Editor-Dateien bekommen kein `"use client"`. Das WP-Release übernimmt Unterordner rekursiv (weiter ohne PHP).

**AI.** `component-analyze` nennt die erkannten Blöcke und die Entwürfe; die AI schlägt alle Blöcke einer Quelle in **einem** Aufruf vor (`component-propose` mit `manifests`) und behält `block`, Namen und Feld-Keys. Hintergrund: Eltern und Kind verweisen aufeinander und sind einzeln ungültig. `/validate` bekommt deshalb die übrigen Manifeste des Aufrufs und die schon im offenen Changeset vorgeschlagenen als `companions`. Komponenten-Operationen sind je Slug eindeutig (vorher je Quelle: zwei Blöcke aus derselben Quelle hätten sich überschrieben). Platzieren auf Seiten funktioniert wie bei generierten Blöcken, solange `save.js` das Token-Format „plain“ schreibt (`[$Name:{cptId}]` + `InnerBlocks.Content`). Der Live-Test prüft das in Gutenberg (keine ungültigen Blöcke).

**Tests.** Generator (Übernahme statt Generierung, Konsistenz, Fehlerfälle), Builder (Erkennung, Grenzen des Editor-Ordners, Pakete, SCSS in Next, Entwürfe), PHP (Recht und Herkunft), Live-Test `scripts/test-vibe-coder-m6.sh` mit Fixture `scripts/fixtures/custom-block` (Eltern- und Kind-Block mit SCSS und gemeinsamem Hook). **Seit M7 abgelöst** (§20): Eigener Editor-Code kommt nur noch als Paket nach Vertrag; die AI entwirft keine Manifeste mit `block` mehr, `scripts/test-vibe-coder-m7.sh` ersetzt den M6-Test. Die Fixture bleibt für Generator- und Editor-Unit-Tests.


## 20. M7: Paket-Vertrag für hochgeladene Komponenten

Auftrag (Dez. 2026, nach Kurskorrektur): Hauptweg für fremden oder extern generierten Code ist ein verbindlicher **Paket-Vertrag** (`docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md`, specVersion 1), abgeleitet aus dem bestehenden Manifest, kein zweites Format. Die Vibe-Coder-AI ändert hochgeladenen Code nicht. Die zuerst geplante Variante „AI passt Uploads an“ (Upload-Versionen, Nachreichen, `component-edit`, Diff-UI) liegt geparkt auf `feature/ai-component-edit-parked`.

**Varianten.** Je Komponente ein Ordner `<slug>/component.manifest.json` + `<slug>/src/` (wie `components/<slug>/` im Repo).
- **A:** Next-Komponente, Editor aus dem Manifest generiert.
- **B:** nur eigener Editor (`editorFor` = `token.name`) für eine schon **hochgeladene** Komponente. Das System übernimmt deren Manifest und setzt `block`; die Next-Dateien bleiben (`mergeEditor`).
- **C:** beides.

**Gemeinsamer Prüfcode.** `services/vibe-builder/src/package.ts` (`validatePackage`) läuft im Builder (`POST /package/validate`) und lokal (`npm run vibe:validate`, `src/validate-cli.ts`). Er prüft:
- Layout und Schema (`schemas/component-manifest.schema.json`, Ajv 2020, auch im Generator), `specVersion` (unbekannte Versionen mit Meldung abgelehnt, `manifestVersion` als veralteter Alias);
- Variante, Pflichtdateien und Importauflösung;
- AST-Regeln für Next- und Editor-Code (`analyze.ts`, `editor-rules.ts`), ESLint nur mit Sicherheits- und Korrektheitsregeln (`lint.ts`), tsc (`typecheck.ts`);
- Abhängigkeiten (exakte Version, Freigabe);
- Composer-Kompatibilität (`composer.ts`: `save()` gibt genau das Token aus, `block.json` mit Namen, Parent, `cptId` und Feld-Attributen, Meta-Keys und CPT stimmen);
- gemeinsame Helfer: eigene `useCptSync`-Kopien werden abgelehnt;
- einen Generator-Probelauf mit allen Komponenten des Systems.

Ergebnis ist eine Liste `{file, line, rule, severity, message, hint}`; `--json` liefert sie stabil für KI-Schleifen.

**Gemeinsame Laufzeit-Helfer.** Alias `@nextpress/editor` (webpack-Alias im Block-Plugin, `nextpress_gb_element_plugin/webpack.config.js` → `src/editor-runtime/`): `useCptSync`, `childCptIds`. Begründung für Ablehnung statt Warnung: Eine veraltete Kopie hat bei jedem Öffnen CPT-Einträge angelegt (stiller Datenschaden).

**Systemstand für die CLI: Snapshot statt `--instance`.** Ein Administrator lädt unter Vibe-Coder → Komponenten den Snapshot herunter (`GET /nextpress-vibe/v1/package-snapshot`: Komponenten mit Manifesten der hochgeladenen, freigegebene Pakete, Aliase, specVersions). Gründe:
- reproduzierbar und offline;
- keine Zugangsdaten in der Schleife einer externen KI;
- kein zusätzlicher, von außen erreichbarer Endpunkt mit Token;
- der Server prüft beim Upload ohnehin erneut.

**Upload-Ablauf (WP).** Enthält ein Upload `component.manifest.json` oder `block.json`, prüft das System ihn als Paket (`NPVC_Components::upload_package`):
- **Fehler:** 422 mit Fehlerliste. Es wird nichts gespeichert, kein Changeset angelegt und nichts gebaut; im Chat steht die Prüfung als Notiz.
- **Erfolg:** Bei B und C ist `unfiltered_html` nötig. Je Komponente entsteht eine Changeset-Operation (`package: true`, `variant`, `srcPrefix`, `editorOnly`, zusammengeführtes Manifest); Build und Deploy laufen wie bisher nach „Übernehmen“.

Die AI sieht das Ergebnis im Verlauf und erklärt nur. Uploads ohne Manifest (einzelne `.tsx`) bleiben beim AI-Weg; dort entwirft die AI nur das Manifest, der Editor wird immer generiert. `component-propose` mit `block` wird abgelehnt.

**Spezifikation aus dem Code.** Regeltabellen, Aliase mit Exporten, Basis-Pakete und Theme-Tokens in der Spezifikation erzeugt `services/vibe-builder/src/spec-tables.ts`. Ein Unit-Test prüft, dass sie aktuell sind.

**Tests.**
- Builder-Unit-Tests: Referenzpakete A/B/C grün, synthetische Negativ-Pakete (`scripts/fixtures/negative/`) rot mit erwarteten Regeln, `--json`-Struktur, Exit-Codes, Zip, Snapshot, Spezifikation aktuell. Optional `local-fixtures/Tech-Stack-Block.zip` (gitignoriert, fremdes Projekt).
- PHP-Unit-Tests.
- Live-Test `scripts/test-vibe-coder-m7.sh`.

---

Quellen für externe Annahmen (Stand Dez. 2026, in M2 gegen offizielle Doku zu verifizieren):

- Abilities-API-REST (`/wp-abilities/v1/abilities/{name}/run`, readonly per GET, Auth erforderlich): https://developer.wordpress.org/apis/abilities-api/rest-api-endpoints/
- Abilities API in WP 6.9: https://make.wordpress.org/core/2025/11/10/
- WP 7.0 AI Client/Connectors: https://www.infoq.com/news/2026/07/wordpress-7-ai/ , https://mecanik.dev/en/posts/wordpress-7-ai-client/
- Streaming im AI Client nicht in Core: https://digitalmatters.me/web-design/wordpress-7-1-ai-client/
- Ollama-Provider für WP AI Client: https://github.com/Fueled/ai-provider-for-ollama
- WP 7.1-Release: https://raidboxes.io/en/blog/wordpress/wordpress-7-1/
