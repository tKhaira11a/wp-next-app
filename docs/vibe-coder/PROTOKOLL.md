# Vibe-Coder – Projektprotokoll

Protokoll des gesamten Umsetzungsprozesses für den Vibe-Coder in NextPress (Branch
`feature/vibe-coder`, 14.–15. Dezember 2026). Es enthält die Abschlussberichte aller Meilensteine
**im Wortlaut**, so wie sie nach jedem Meilenstein vorgelegt wurden, dazu die Entscheidungen und
Freigaben des Auftraggebers und den Umweg über die lokalen Modelle (Akzeptanzkriterium 4). Die
Berichte spiegeln jeweils den Stand ihres Zeitpunkts wider; spätere Meilensteine haben einige der
dort genannten offenen Punkte erledigt (siehe Abschnitt „Was aus den offenen Punkten wurde“).

Grundlage: Auftrag `vibe-coder-agent-prompt.md`; Architektur und Entscheidungen:
`docs/vibe-coder/ARCHITECTURE.md`; Bedienung: `docs/vibe-coder/HANDBUCH.md`.

## Überblick

| Schritt | Abschluss | Commits | Ergebnis |
|---|---|---|---|
| M0 Analyse & Architektur | 14.12., 16:02 | `8cc669e` | Ist-Analyse, ADRs, 10 offene Fragen |
| M1 Manifest, Generator, Composer | 14.12., 17:21 | `3848931`, `de9b91b`, `b7575b1`, `86787d7`, `9f129cc` | Generator für die Block-Kette, `useCptSync`-Fix, Aufräumen, Sicherheitsfixes, Roundtrip-Test |
| Zwischenschritt: WordPress 7.2 | 14.12. | in `8bf2b12` | Pin von 7.1 auf 7.2 geändert |
| M2 Plugin-Grundgerüst, Agent, Rollen | 14.12., 18:22 | `8bf2b12` | Rollen + Lockdown, verschlüsselte Settings, `vibe-agent`, Frontend-Rolle |
| M3 Chat, Agent-Loop, Changesets | 14.12., 21:20 | `faeff02` | Chat-App, 17 Werkzeuge, Changesets mit Rückgängig, Akzeptanzkriterium 3 |
| Umweg 1: lokales Modell qwen2.5-coder:14b | 14.12., 22:20 | `a59c6b2` | Ollama-Anbindung, Tool-Calls als Text, Kaltstart; 9 von 26 Aufgaben |
| Umweg 2: Modellwechsel auf qwen3.5:9b | 14.12., 23:37 | `4647ea8` | Thinking, Vision, strengeres Schema; 23 von 26 Aufgaben |
| Umweg 3: CSS-Selektoren | 14.12., 23:53 | `4ce2712`, `af70ecf` | Selektoren in `components-list`, TODO Standardgrößen |
| M4 Komponenten-Pipeline | 15.12., 03:07 | `20af257` | Upload → Build → Umschalten → Rollback, Akzeptanzkriterium 5 |
| M5 Härtung, Entfernen, npm-Pakete, Doku | 15.12. | `2fcf5a3` | Entfernen, Paketfreigabe, Fehlerfälle, Handbuch, dieses Protokoll |

---

## Auftrag

> in der Datei /home/tarik/Repos/wp-next-app/vibe-coder-agent-prompt.md findest du anweisungen für ein neues Update für dieses Projekt. Setze diese bitte um

---

## M0 – Analyse & Architektur

### Bericht

> M0 ist fertig und liegt als Commit `8cc669e` auf dem neuen Branch `feature/vibe-coder`. Ich habe nur Dokumentation geschrieben, keinen Produktivcode: `docs/vibe-coder/ARCHITECTURE.md` und `CLAUDE.md`. Builds habe ich nicht laufen lassen, weil sich am Code nichts geändert hat. Das kommt ab M1 bei jedem Meilenstein.
>
> ##### Die wichtigsten Befunde
>
> - **Doppelte Block-Einträge (`useCptSync`): kritisch.** Schon das bloße Öffnen einer Seite im Gutenberg-Editor legt pro Block einen oder mehrere neue Block-Einträge mit Status `publish` an. Der Hook ignoriert ein schon vorhandenes `cptId`. Außerdem stößt jede neue Darstellung im Editor ein weiteres Anlegen an. Jede Seite gilt danach als geändert, und alte Einträge bleiben verwaist liegen. Das habe ich aus dem Code abgeleitet, im laufenden Editor ist es noch nicht bestätigt. Die Korrektur ist Teil von M1.
> - **`app/` und `src/app/`:** Next.js nutzt nur `wp-next-app/app/`. Die Route `api/revalidate` gibt es dort, sie ist identisch. `src/app/` ist aber nicht ganz unbenutzt, denn `helper.ts` liest `src/app/theme.json`.
> - **Weiterleitungen vermutlich ohne Wirkung:** Die Middleware für das Redirection-Plugin liegt in `src/middleware.ts`. Next.js erwartet sie aber neben `app/`, also werden die Weiterleitungen wahrscheinlich gar nicht ausgeführt.
> - **Zwei Wege für Custom CSS:** Next.js liest das CSS aus dem Customizer, die Plugin-Option `cac_custom_css` kommt im Frontend nie an. Das Styling-Werkzeug der AI muss deshalb den Customizer-Weg nutzen.
> - **Secrets:**
>   - Im Repo-Root gibt es keine `.gitignore`. `.env` und `shared/.env.nextjs` mit allen generierten Secrets könnten versehentlich committet werden.
>   - Die Secrets für Next.js werden beim Docker-Build als Build-Argumente übergeben und können so im Image landen.
>   - Der App-User für Next.js ist ein Administrator.
> - **Fremder Hostname:** `taxido-development.de` steht weiterhin fest in `next.config.js`.
>
> ##### Entscheidungen (begründet in den ADRs)
>
> - **WP AI Client: nein.** Ich baue eine eigene, kleine TypeScript-Anbindung mit zwei Adaptern: OpenAI-kompatibel und Anthropic. Der AI Client in WordPress kann Antworten nicht streamen, und beliebige OpenAI-kompatible Endpunkte deckt er nur über Plugins von Drittanbietern ab.
> - **Agent-Loop:** Er läuft im separaten internen Node-Dienst `vibe-agent`. Die Chat-Oberfläche spricht nur mit WordPress. Ein Lauf ist von der Browser-Verbindung entkoppelt und läuft weiter, wenn die Verbindung abreißt. Alle Werkzeuge werden als WordPress Abilities registriert und mit einem kurzlebigen Token im Namen des Users aufgerufen. So kann die AI nie mehr als der User selbst. Übernehmen und Rückgängig sind keine Werkzeuge der AI, sondern nur Buttons in der Oberfläche.
> - **Deploy neuer Komponenten:** Es braucht keinen Docker-Socket.
>   - Die WP-Block-Dateien kommen in ein eigenes Volume (`nextpress-generated`). Daraus wird nie PHP ausgeführt.
>   - Next.js läuft als eigenständiger Build (`standalone`) aus einem Release-Volume.
>   - Ein kleiner Steuerprozess startet jede neue Version, prüft sie und schaltet erst dann um. Das ergibt keine Ausfallzeit und erlaubt einen Rollback.
> - **Änderungsmodell:** Live-Seiten und Live-Blöcke werden im Entwurf nie angefasst, die AI legt immer neue Entwurfs-Einträge an. Die Zusammenfassung im Chat erzeugt WordPress selbst, nicht die AI, damit sie den Nutzer nicht über den Inhalt täuschen kann.
> - **WP-Version:** Ich empfehle, `wordpress:7.1-php8.3-apache` fest einzutragen. Laut Webrecherche ist 7.1 seit August 2026 stabil, 7.2 kam erst Anfang Dezember 2026. Dass es die Image-Tags für 7.1 und 7.2 gibt, habe ich geprüft.
>
> Die Infos zu WordPress-Versionen, Abilities API und AI Client stammen zum Teil aus Blogs. In M2 prüfe ich sie gegen die offizielle Doku, die Quellen stehen im Dokument.
>
> ##### Offene Fragen (gesammelt, Details in Abschnitt 12)
>
> 1. **WP-Version:** 7.1 fest eintragen (meine Empfehlung) oder direkt 7.2?
> 2. **Rechte der Rolle:** Darf der Vibe-Coder nach Bestätigung im Chat selbst veröffentlichen? Darf er Seiten anderer Autoren und Blog-Posts ändern?
> 3. **Aufräumen:** `src/app/` entfernen und die Middleware an die richtige Stelle verschieben? Dann wären die Weiterleitungen wieder aktiv, das ändert also das Verhalten. Oder nur dokumentieren?
> 4. **`theme.json`:** Soll sie statisch bleiben (jede Änderung braucht einen neuen Build) oder zur Laufzeit änderbar werden?
> 5. **Komponenten-Builds:** Darf der Vibe-Coder sie selbst freigeben, oder braucht jeder Build einen Admin? Ich empfehle Admin-Freigabe als Standard.
> 6. **Umfang in M4:** Nur Komponenten hinzufügen und ändern, oder auch entfernen?
> 7. **App-User:** Darf ich den App-User für Next.js vom Administrator auf eine Rolle mit minimalen Rechten herabstufen?
> 8. **„Hero“ in Kriterium 3:** Einen schlichten Hero-Block gibt es nicht, nur „Parallax Heroshot“. Ist der gemeint, oder soll ich in M1 einen neuen `Hero` als erste Generator-Komponente bauen?
> 9. **Produktion:** Läuft sie auch über `build.sh` auf einem Docker-Host, oder gibt es ein anderes Ziel?
> 10. **Sprache der AI:** Standardmäßig Deutsch oder nach der WP-Sprache des Users?
>
> Gibst du M0 frei, und wie entscheidest du die Fragen 1 bis 10? Danach starte ich mit M1.

### Entscheidungen und Freigabe

> M0 ist freigegeben. Zu deinen Fragen: 1. 7.1 fest eintragen; 2. Ja zu allen erfragten Rechten des Vibe-coders; 3. Refactor gerne src/app und alle anderen unsauberen und offenen codestellen die du noch findest. Mir ist bewusst, dass in der Codebase noch das ein oder andere unnötige liegt.; 4. Am besten zur Laufzeit änderbar.; 5. Das sinnvollste wäre tatsächlich eine Zusatz option. Also Vibe-Coder ohne build-rechte und mit build-rechten("vibe-coder-admin"). Mach daraus zwei rollen, oder eine config für den expliziten User. Je nachdem was sinnvoller und ergibiger ist.; 6. Entfernen erstmal nicht. Kann in einem später feature ergänzt werden. Vllt sogar genau nur beim vibe-coder-admin aus 5.; 7.Prüfe nochmal, ob das mit den nötigen Konfigurationen für eine Headless WP-Instanz mit Next.js App und GraphQl okay ist, aber ja dann stufe gerne die Rechte runter, wenn er sie nicht braucht. 8. Mach ein schlichten. Allgemein sind alle schon vorhandene Blöcke lediglich Beispiele an denen du lernen kannst, wie die Architektur gedacht ist und wie die Attribute der GB-Blöcke mit den Parametern eines NextJs Blocks zusammen gebracht werden. Die vorhandenen Blöcke haben keine für das Endprodukt zwingende Funktion. Sie dienen dir, als vorlage. Das wichtigste für das Endprodukt, ist dass ich neue Komponenten, z.B. als React-Komponente exportiert aus einer Plattform wie stitch.google.com, einfach im WordPress Dashboard hochladen kann und diese in die Architektur integriert werden.  Bedenke dabei, dass eine Komponente auch aus mehreren Datein, gebündelt in einem Archiv bestehen kann.; 9. Bislang ist Docker die Art wie ich die Plattform deployn will.; 10. WP-Sprache des Users wäre sehr gut, wenn es nicht zu viel mehr-aufwandt bedeutet

---

## M1 – Manifest, Generator, Block-Composer

### Bericht (Code-Stand, ohne Docker)

> M1 ist fertig und liegt in vier Commits auf `feature/vibe-coder`. Nicht getestet ist bisher alles, was den laufenden Docker-Stack braucht. Auf Docker habe ich keinen Zugriff, deshalb habe ich `./build.sh` nicht laufen lassen, den Live-Test nicht gemacht, und `npm run build` in `wp-next-app` steht ebenfalls noch aus, weil der Codegen ein laufendes WordPress braucht.
>
> ##### Was M1 umfasst
>
> **Komponenten über Manifest und Generator**
> - Jede Komponente wird in einer einzigen Datei beschrieben: `components/<slug>/component.manifest.json`.
> - Der Generator `tools/nextpress-gen` erzeugt daraus alle sechs Stellen der Block-Kette: Block, CPT, Query, Factory-Eintrag und Registry. Gleiche Eingabe ergibt immer die gleichen Dateien. Mit `--check` lässt sich prüfen, ob die generierten Dateien aktuell sind.
> - Überschneidungen mit bestehenden Blöcken, CPTs oder Tokens lehnt der Generator ab.
> - Umgestellt sind Carousel und Carousel Slide, Progress sowie Timeline Container und Item. Neu dazu kommt ein schlichter **Hero**, der nur aus Manifest und einer React-Datei besteht. Das ist das Vorbild für hochgeladene Komponenten in M4.
>
> **Bestehende Seiten bleiben unverändert**
> - Die Ausgabe in Next.js ist Byte für Byte identisch mit der des alten Codes.
> - Getestet habe ich gegen die Editor-Skripte von WordPress 7.1.5 selbst. Seiten, die mit den alten Blöcken gespeichert wurden, öffnen ohne Fehlermeldung „Block enthält unerwarteten Inhalt“ und werden beim Speichern Byte für Byte gleich geschrieben.
>
> **Seiten serverseitig zusammenbauen (Block-Composer)**
> - Ein neuer PHP-Baustein baut aus einer Blockstruktur das Seiten-Markup und die Block-Daten genau so, wie der Editor sie speichert. Das ist die Grundlage für die AI in M3.
> - Er prüft die gesamte Eingabe, bevor er etwas schreibt.
> - Neue WP-CLI-Befehle: `wp nextpress compose`, `components` und `count-cpts`.
>
> **Aufräumen**
> - `src/app/`, `pages/` und das Dummy `page.js` sind entfernt, `theme.json` liegt jetzt unter `src/config/`, die Middleware an der Stelle, an der Next.js sie sucht.
> - Ebenfalls weg: die nie benutzte Klasse `CAC_Custom_CSS_Plugin`, `docker-compose.simple.yml`, `deploy.sh`, `wp-cli-setup.sh` und `examples/`. Das Makefile ruft nur noch `build.sh` auf.
> - Neu ist eine `.dockerignore`. Bisher gingen über 1,3 GB `node_modules` sowie `.env` und `shared/` mit in den Docker-Build, also auch Secrets.
>
> ##### Sicherheitslücken, die ich beim Aufräumen gefunden und behoben habe
>
> - **`/api/send-email` war ein offenes Mail-Relay.** Empfänger, Betreff und HTML-Text kamen ungeprüft vom Browser, also konnte jeder über euren Resend-Account beliebige Mails verschicken. Jetzt liest der Server Empfänger und Vorlage aus dem veröffentlichten Formular in WordPress, die eingegebenen Werte werden escapt, und es gibt Limits für Felder und Anhänge.
> - **Vorschau:** Über `exit-preview` ließ sich auf fremde Seiten weiterleiten (Open Redirect), das ist geschlossen. Das Vorschau-Cookie hat jetzt `HttpOnly`, `SameSite` und `Secure`. Benutzername und Passwort werden nicht mehr direkt in den GraphQL-Text eingesetzt, sondern als Variablen übergeben.
> - **`build.sh`** hat Admin- und App-Passwort im Klartext ausgegeben. Jetzt steht dort nur noch „gesetzt“ bzw. ein Verweis auf die Datei.
> - **Sitemap:**
>   - Normale Seiten fehlten komplett, dafür standen alle internen Block-Einträge (`$-carousel-…`) drin.
>   - Das Änderungsdatum war ungültig, weshalb `sitemap.ts` abbrach.
>   - Der Autoren-Endpunkt verriet die Benutzernamen; er und der Taxonomie-Endpunkt wurden nicht benutzt und sind entfernt.
>
> ##### Tests
> | Bereich | Ergebnis |
> |---|---|
> | Generator (Gleiche Eingabe, gleiche Ausgabe; Validierung, Kollisionen) | 10/10 |
> | `useCptSync` (Jest) | 5/5 |
> | Composer-Validierung (PHP) | 16/16 |
> | Gleichheit mit WP 7.1.5 (inkl. bestehender Seiten) | 10/10 |
> | Next.js (Render-Snapshots, Mail, Vorschau) | 12/12 |
> | Builds beider Plugins, Typprüfung der Next-App | ohne Fehler (nur die erwarteten fehlenden Codegen-Typen `@/gql`) |
>
> Ich habe außerdem absichtlich Fehler in den Composer eingebaut; der Gleichheitstest hat sie erkannt.
>
> ##### Bitte selbst ausführen
> ```
> ./build.sh
> scripts/test-roundtrip.sh
> ```
> Das Skript legt eine Testseite per Composer an, prüft die Zahl der neuen Block-Einträge und die Ausgabe in Next.js und räumt danach wieder auf. Zum Schluss die ausgegebene Editor-URL öffnen und `wp nextpress count-cpts` vorher und nachher vergleichen. Es dürfen keine neuen Einträge dazukommen.
>
> ##### Was sich im Verhalten ändert
> - **Die Weiterleitungen aus dem Redirection-Plugin greifen jetzt wirklich.** Pro Seitenaufruf kommt eine Abfrage an WordPress dazu, die nach höchstens 1,5 s abbricht.
> - **Neue env-Variable `MAIL_FROM`** (Absender, muss bei Resend verifiziert sein). Ohne sie antwortet das Kontaktformular mit 503. Der Absender war bisher fest `noreply@khairalla-code.com`.
> - **`NEXT_IMAGE_REMOTE_HOSTS`** ersetzt den fest eingetragenen Host `taxido-development.de`. Wenn du Bilder von dort brauchst, trag ihn hier ein.
>
> Deine Entscheidungen zu den Fragen 1 bis 10 stehen jetzt in `docs/vibe-coder/ARCHITECTURE.md`. Für 5 habe ich zwei Rollen gewählt, `vibe_coder` und `vibe_coder_admin`, statt einer Einstellung pro User: Dann funktionieren die normale WordPress-Benutzerverwaltung und `current_user_can` ohne Sonderlogik. Die Anforderung, Komponenten auch als Archiv mit mehreren Dateien hochzuladen (z. B. aus Stitch), ist für M4 ausgearbeitet, samt Prüfung des Archivs vor dem Entpacken.
>
> Gibst du M1 frei, damit ich mit M2 anfange (Plugin-Gerüst, die zwei Rollen, gesperrter Admin-Bereich, verschlüsselte Einstellungen, Agent-Grundgerüst, WordPress fest auf 7.1)?

Zu diesem Zeitpunkt hatte die Sitzung noch keinen Zugriff auf Docker. Der Auftraggeber hat den
Linux-User in die Gruppe `docker` aufgenommen und neu gestartet; danach lief der Live-Test.

### Bericht (Live-Test im Docker-Stack)

> Der M1-Docker-Test ist durch und grün, bis auf die Editor-Prüfung im Browser. Dafür musste ich zwei Fehler beheben. Beide Fixes sind noch nicht committet.
>
> **Ergebnis**
> - **`./build.sh`:** MariaDB, WordPress und Next.js laufen. `http://localhost:3000` antwortet mit 200.
> - **`scripts/test-roundtrip.sh --keep`:** Vorher gab es 0 Block-CPTs. Testseite 14 ist angelegt, mit genau 9 neuen Block-CPTs (keine Duplikate). Next.js zeigt `/roundtrip-1797264748/` mit allen Komponenten, und kein Platzhalter-Token bleibt stehen.
> - **`npm run build` in `wp-next-app`:** Läuft durch. Der Codegen gegen das laufende WordPress ändert nichts am eingecheckten Schema.
> - **Tests:** App (12), Plugin-Unit- und Composer-Tests (10) und Generator laufen alle fehlerfrei.
>
> **Behobene Fehler**
> 1. **`scripts/setup-wordpress.sh`, Dateirechte:** Das Setup ersetzte `shared/.env.nextjs` aus dem Container heraus. Danach gehörte die Datei `root`, und `build.sh` brach mit „Keine Berechtigung“ ab. Der Fehler war schon vorher da und fällt nur auf, wenn man ohne `sudo` baut. Jetzt wird die Datei an Ort und Stelle überschrieben und gehört weiter dir.
> 2. **`scripts/setup-wordpress.sh`, Secrets im Log:** Das Setup schrieb alle Secrets ins Log, darunter `HEADLESS_SECRET`, `GRAPHQL_JWT_SECRET` und das App-Passwort. Jetzt erscheinen nur noch die Namen der Einträge. Die Werte aus dem ersten Lauf standen noch in einem lokalen Build-Log (nur Dev-Setup).
> 3. **`class-nextpress-cli.php`:** Mein M1-Fehler. `wp nextpress count-cpts` gab es gar nicht, WP-CLI kannte nur `count_cpts`. Ein `@subcommand count-cpts` behebt das. Damit es im Test schon greift, habe ich die Datei in den laufenden Container kopiert. Erst beim nächsten Docker-Build ist sie fest im Image.
>
> **Noch offen: Editor-Prüfung (braucht dich)**
> Bitte öffne http://localhost:8888/wp-admin/post.php?post=14&action=edit (Login: `admin`, Passwort steht in `.env`). Achte darauf, ob Blöcke als ungültig gemeldet werden. Danach führe aus:
> ```
> ! docker compose exec -T wordpress wp --allow-root nextpress count-cpts
> ```
> Das Ergebnis muss **9** bleiben.
>
> **Gefunden, aber nicht geändert (lag außerhalb des Auftrags)**
> - **Aktualisierung des Frontends aus WordPress funktioniert im Docker-Stack nicht:** `HEADLESS_URL=http://localhost:3000` gilt für die Vorschau-Links im Browser, das ist richtig. WordPress nutzt dieselbe Adresse aber auch serverseitig, um Next.js nach dem Speichern neu laden zu lassen. Aus dem WordPress-Container ist `localhost:3000` nicht erreichbar, daher die `cURL error 7` im Log. Geänderte Seiten bleiben so im Frontend veraltet. Der Roundtrip-Test war trotzdem grün, weil die neue Seite noch nicht zwischengespeichert war. Mein Vorschlag ist eine eigene interne Adresse, z. B. `HEADLESS_INTERNAL_URL=http://wp-next-nextjs:3000`. Das ist auch für M2 wichtig, weil übernommene Änderungen dann im Frontend ankommen müssen.
> - **Secrets im Next.js-Image:** `build.sh` übergibt `HEADLESS_SECRET` und `WP_APP_PASS` beim Bauen des Images. Damit sind sie im Image enthalten, was der Regel „Build ohne Produktionssecrets“ widerspricht. Das gehört zu M2.
>
> Soll ich die Fixes an `scripts/setup-wordpress.sh` und `class-nextpress-cli.php` auf `feature/vibe-coder` committen, sobald du die Editor-Prüfung bestätigt hast?

### Freigabe

> Im Editor wird kein Block als "ungültig" gemeldet. Das Ergebnis des commands ist weiter 9: tarik@Desktop:~/Repos/wp-next-app$ ! docker compose exec -T wordpress wp --allow-root nextpress count-cpts
> 9
> Kannst also commiten und weiter machen

---

## Zwischenschritt – WordPress 7.2 statt 7.1

### Frage des Auftraggebers

> was spircht gegen WordPress 7.2.X? Wir haben es vorhin auf 7.1 fest gesetzt, aber ich weiß gar nicht warum?

### Antwort

> Gegen 7.2 spricht inzwischen kaum noch etwas. Die Festlegung auf 7.1 war in M0 (ADR-5, E-1) eine reine Vorsichtsmaßnahme.
>
> **Warum es damals 7.1 wurde**
> - 7.2 war zu dem Zeitpunkt etwa eine Woche alt. 7.1 lief seit August stabil und hatte schon Point-Releases bis 7.1.5.
> - Niemand hatte geprüft, ob die Plugins, von denen das Frontend abhängt, mit 7.2 funktionieren: WPGraphQL, Yoast mit WPGraphQL-SEO und das JWT-Plugin. Bricht eins davon, schlagen Codegen und Next-Build fehl.
> - Die Funktionen, die wir brauchen (Abilities API mit REST, AI Client), stecken schon in 7.1. 7.2 bringt für uns nichts Zusätzliches.
>
> **Was sich seitdem geändert hat**
> Der M1-Live-Test von vorhin lief schon auf **7.2**, weil das Image noch auf `wordpress:latest` stand. Dabei liefen:
> - WPGraphQL 2.30, Yoast 29.1 und JWT 0.7 ohne Probleme,
> - `npm run build` mit Codegen gegen das 7.2-Schema, ohne Diff zum eingecheckten Schema,
> - der Roundtrip, und im Editor wurde kein Block als ungültig gemeldet (das hast du selbst geprüft).
>
> Der wichtigste Einwand ist damit praktisch erledigt.
>
> **Was noch übrig bleibt**
> - **Paritätstest:** Der automatische Test aus M1 prüft gegen die Gutenberg-Bundles von **7.1.5**. Bei einem Wechsel müsste ich ihn auf 7.2 umstellen und neu laufen lassen. Dein manueller Editor-Check deckt das nur für eine Seite ab.
> - **Keine Bugfix-Releases:** Für 7.2 gibt es noch kein Point-Release (`7.2.1` existiert als Image-Tag nicht). Wir würden also auf dem `.0`-Release sitzen. Für eine Dev-Umgebung ist das unkritisch.
> - **Wechsel zurück:** Ein Wechsel von 7.2 auf 7.1 geht später nicht sauber, denn WordPress kann die Datenbank nicht herabstufen. In die andere Richtung ist es problemlos.
>
> **Meine Empfehlung:** auf `wordpress:7.2-php8.3-apache` wechseln, denn wir hätten es ohnehin bald angehoben. Der Mehraufwand ist klein: Tag im Dockerfile ändern, den Paritätstest auf die 7.2-Bundles umstellen und neu laufen lassen, E-1 und ADR-5 in der Architektur-Doku anpassen.
>
> Zum aktuellen Stand: Der frische Stack, der gerade baut, ist auf 7.1 aufgesetzt. Bei einem Wechsel würde ich die Volumes danach noch einmal frisch aufsetzen. Darin stehen nur Testdaten von heute.
>
> Soll ich auf WordPress 7.2 umstellen, den Paritätstest auf die 7.2-Bundles anpassen und den Stack danach noch einmal frisch aufsetzen?

### Entscheidung

> Ja, stelle auf 7.2 um, vollziehe alle nötigen Anpassungen, bis zu diesem Punkt und mach dann weiter

---

## M2 – Plugin-Grundgerüst, vibe-agent, Rollen

### Bericht

> M2 ist fertig und als `8bf2b12` auf `feature/vibe-coder` committet. Ich warte jetzt auf deine Freigabe, bevor ich mit M3 anfange.
>
> Getestet habe ich auf einem komplett neu aufgesetzten Stack mit WordPress 7.2. `./build.sh` läuft ohne manuelle Schritte durch, und alle Tests sind grün:
> - **Live-Tests:** M1-Roundtrip und der neue M2-Test (`scripts/test-vibe-coder.sh`, 50 Prüfungen).
> - **Builds und Unit-Tests:** Next.js-Build (Codegen gegen das 7.2-Schema ohne Diff) mit 12 Tests, Agent 21 Tests, Vibe-Plugin 21 PHP-Tests, Paritätstest gegen die WP-7.2-Bundles, Builds beider Block-Plugins, Generator-Prüfung.
> - **Logs:** keine Secrets im Build-Log.
>
> Eine Änderung kam nach dem letzten frischen Build: In `setup-wordpress.sh` wird Yoast jetzt vor WPGraphQL SEO installiert. Das ist nur eine getauschte Reihenfolge, auf einer frischen Installation lief sie aber noch nicht.
>
> **Was M2 liefert**
> - **Plugin `nextpress_vibe_coder`:**
>   - Neue Rollen `vibe_coder` und `vibe_coder_admin`. Ein Vibe-Coder landet nach dem Login im Chat und kommt sonst nirgends hin. Das ist serverseitig gesperrt: Admin-Seiten, AJAX und die REST-API. Über GraphQL ist er nur anonym unterwegs, XML-RPC ist zu.
>   - Die Chat-Seite ist noch ein Platzhalter, die eigentliche App kommt in M3.
>   - Einstellungsseite für den AI-Provider. Der API-Key wird verschlüsselt gespeichert und nie an den Browser ausgeliefert. Der Button „Verbindung testen“ prüft, ob das Modell Tool-Calling und Bild-Input kann.
> - **`vibe-agent`:** interner Dienst ohne veröffentlichte Ports. Er spricht OpenAI-kompatible Endpunkte an (OpenAI, Ollama, LM Studio, vLLM, OpenRouter) und Anthropic über das offizielle SDK. Anfragen von WordPress sind signiert. Abweichung von der Architektur: Aktuelle Claude-Modelle lehnen erzwungene Tool-Aufrufe ab, deshalb nutzt der Verbindungstest den automatischen Modus plus Anweisung. Das steht korrigiert in ADR-1.
> - **Next.js-User (E-7):** Er ist kein Administrator mehr, sondern hat die neue Rolle `nextpress_frontend` und darf nur noch lesen (Vorschau, Weiterleitungen). Ein geleaktes App-Passwort erlaubt damit kein Schreiben mehr.
> - **WordPress 7.2** wie besprochen, dazu feste Versionen für die Store-Plugins und ein CSP-Header als Vorbereitung für die spätere Live-Vorschau.
>
> **Altfehler, die M2 aufgedeckt und behoben hat**
> - **Vorschau und Weiterleitungen haben im Docker-Stack nie funktioniert.** WordPress akzeptiert App-Passwörter nur über HTTPS, Next ruft intern aber per HTTP auf. Wie von dir gewählt, sind sie jetzt nur für den internen Hostnamen `wp-next-wordpress` freigegeben. Öffentlich über HTTP bleiben sie gesperrt.
> - **Die Tabellen des Redirection-Plugins wurden nie angelegt**, weil das Setup eine Klasse aufrief, die es in Version 5.x nicht mehr gibt.
> - **Next.js wurde nach Änderungen in WordPress nie neu geladen.** Der Aufruf ging aus dem WP-Container an `localhost:3000`, das ist dort nicht Next.js. Dafür gibt es jetzt `HEADLESS_INTERNAL_URL`.
> - **Secrets im Log:** `wp config set` und `build.sh` haben Secret-Werte ausgegeben. Das hatte ich in M1 übersehen.
>
> **Offene Punkte (stehen in `ARCHITECTURE.md` §14)**
> - **Ollama auf dem Host ist aus dem Docker-Netz nicht erreichbar.** Deine Host-Firewall blockt `host.docker.internal`. Akzeptanzkriterium 4 (lokales Modell) braucht deshalb `OLLAMA_HOST=0.0.0.0` und eine Firewall-Freigabe, zum Beispiel `sudo ufw allow in on br-+ to any port 11434`. Das musst du selbst setzen.
> - **Secrets im Next.js-Image:** `HEADLESS_SECRET`, `WP_APP_PASS` und `RESEND_API_KEY` stecken als Build-Argumente im Image. Das gehört zur Build-Trennung in M4.
> - **Secret im Vorschau-Link:** `HEADLESS_SECRET` steht als Parameter im Vorschau-Link und ist damit für jeden sichtbar, der den Editor nutzt. Mein Vorschlag: kurzlebige, signierte Vorschau-Tokens.
> - **Admin-Übersichten:** „Verlauf“ und „Block-Daten“ kommen in M3 zusammen mit den Changesets.
>
> Willst du die Einstellungsseite selbst ansehen: http://localhost:8888/wp-admin/admin.php?page=nextpress-vibe-coder-settings (Login `admin`, Passwort in `.env`).
>
> Gibst du M2 frei, damit ich mit M3 (Chat-App, Agent-Loop, Tools, Changesets) beginne?

### Freigabe

> M2 ist freigegeben, ich habe "sudo ufw allow in on br-+ to any port 11434" ausgeführt, mach weiter mit M3

---

## M3 – Chat, Agent-Loop, Abilities, Changesets

### Zwischenbericht (Unterbrechung durch das Nutzungslimit)

> Dein Nutzungslimit ist erreicht, deshalb stoppe ich hier mitten in M3. Bisher ist nichts committet. M3 ist auf dem Branch `feature/vibe-coder` nur teilweise umgesetzt und noch nicht lauffähig, weil der Agent-Loop und die Chat-Oberfläche fehlen.
>
> Vorab ein Hinweis zu Ollama: Ollama ist auf deinem Rechner nicht installiert, auf Port 11434 antwortet nichts. Die Firewall-Regel allein reicht also nicht. Für den Test mit einem lokalen Modell müsstest du Ollama installieren und mit `OLLAMA_HOST=0.0.0.0` starten.
>
> **Fertig: die WordPress-Seite im Plugin `nextpress_vibe_coder`**
> - **Datenbank:** fünf eigene Tabellen für Unterhaltungen, Nachrichten, Runs, Changesets und deren Operationen.
> - **Run-Token:** Damit ruft der Agent die Werkzeuge im Namen des Users auf. Es gilt nur über den internen Host, nur für die Werkzeug- und internen Endpunkte und nur solange der Run läuft. Der Agent kann sich selbst keine Tokens ausstellen.
> - **17 Werkzeuge (Abilities):** zum Lesen von Inhalten, Seitenstruktur, Komponenten, Medien, Styles und Menü, und zum Ändern von Seiten, Blöcken (einfügen, ändern, entfernen, verschieben), SEO, Alt-Text, CSS, Menü und Design-Tokens. Schreibende Werkzeuge ändern nichts live, sie landen nur im Changeset.
> - **Seiten-Editor:** Blöcke werden über Pfade wie „2.0“ adressiert. Geänderte Blöcke bekommen neue Entwurfs-Datensätze, die Live-Daten bleiben unverändert, bis du übernimmst.
> - **Changesets:** übernehmen, verwerfen und rückgängig machen, mit Konfliktprüfung und einem einzigen Neuladen des Frontends am Ende. Die Zusammenfassung erzeugt WordPress selbst, nicht die AI. Verworfene Entwürfe räumt ein täglicher Job auf.
> - **REST-Endpunkte:** für Unterhaltungen, Run-Start und -Abbruch, den Event-Stream an die Oberfläche (live oder per Abfrage) und Changesets, dazu interne Endpunkte für den Agent.
> - **Design-Tokens:** Farben und Schriftgrößen liegen jetzt als WordPress-Einstellung vor, inklusive Editor-Palette und GraphQL-Feld. Die Next.js-Seite dafür fehlt noch.
> - **Für Admins:** neue Seiten „Verlauf“ (mit Rückgängig) und „Block-Daten“ sowie eine Spalte „Vibe-Coder“ in den Seiten- und Beitragslisten.
>
> Geprüft ist davon nur, dass die Dateien fehlerfrei laden. Im Container sind die 17 Werkzeuge registriert und die 5 Tabellen angelegt. Funktional getestet ist noch nichts.
>
> **Was noch fehlt**
> 1. **Agent-Loop im `vibe-agent`:** Runs starten, Ereignisse streamen, abbrechen, Werkzeuge aufrufen, separates Vision-Modell, Ergebnisse in WordPress speichern.
> 2. **Chat-Oberfläche:** eine React-App anstelle des Platzhalters.
> 3. **Design-Tokens in Next.js:** zur Laufzeit laden statt aus der festen Datei, dazu die Vorlagen des Generators anpassen.
> 4. **Tests:** PHP-Unit-Tests und ein Live-Test mit einem gescripteten Mock-Provider (Seite „Über uns“ anlegen, übernehmen, rückgängig machen).
> 5. **Abschluss:** Abschnitt in `ARCHITECTURE.md`, alle Builds, Commit, danach warte ich auf deine Freigabe.
>
> Den Stand habe ich in meinen Notizen festgehalten, sodass ich in der nächsten Sitzung direkt mit dem Agent-Loop weitermachen kann.

Nach der Pause („Fahre mit der Arbeit fort“) wurde M3 fortgesetzt und abgeschlossen.

### Bericht

> M3 ist fertig und als `faeff02` auf `feature/vibe-coder` committet. Getestet habe ich auf einem komplett neu aufgesetzten Stack, alle Tests sind grün. Vor M4 warte ich auf deine Freigabe.
>
> **Akzeptanzkriterium 3 ist live erfüllt.** Der Test spielt deinen Beispiel-Prompt ab: „Über uns“ mit Hero, Timeline mit 3 Einträgen und hochgeladenem Teamfoto.
> - Es entsteht ein Changeset als Entwurf, live ist noch nichts.
> - Nach „Übernehmen“ zeigt Next die Seite, und sie steht in der Seitenliste im Dashboard.
> - Gutenberg meldet keinen der 9 Blöcke als ungültig.
> - „Rückgängig“ stellt den vorherigen Zustand wieder her.
>
> Ein Punkt dabei: Das Modell ist im Test ein Mock-Provider, der die Werkzeug-Aufrufe nach Skript abspielt. Alles andere läuft echt (Chat-Schnittstelle als Vibe-Coder-User, Agent, Changesets, Next).
>
> **Was neu ist**
> - **Chat-Oberfläche im WP-Admin:** Unterhaltungen, Text erscheint während der Antwort, sichtbare Arbeitsschritte, Karten mit „Übernehmen“, „Verwerfen“ und „Rückgängig“, Bild-Upload und ein Stopp-Knopf. Im Browser geprüft, ohne JS-Fehler.
> - **17 Werkzeuge für die AI:** Sie laufen immer als der User, der die Anfrage gestellt hat. Schreibende Werkzeuge legen nur Entwürfe an, Block-Daten werden nie direkt geändert, sondern kopiert. Am Chat vorbei kann ein Vibe-Coder-User die Werkzeuge nicht aufrufen.
> - **Agent:** Er streamt die Antworten, lässt sich abbrechen, hat ein Runden- und ein Zeitlimit und kann ein separates Bild-Modell nutzen.
> - **Neue Admin-Seiten:** „Verlauf“ mit Rückgängig und „Block-Daten“.
> - **Design-Tokens (E-4):** Farben und Schriftgrößen liegen jetzt in WordPress, Next lädt sie zur Laufzeit.
>
> **Altfehler, den der frische Aufbau aufgedeckt hat:** Nach jedem neuen Setup scheiterten Medien-Uploads mit Fehler 500. Das Setup legt den Upload-Ordner als root an, WordPress darf dort dann nicht schreiben. Das galt auch für die Folgemonate. Ist behoben in `scripts/setup-wordpress.sh`.
>
> **Tests**
> - Live-Test M3 (`scripts/test-vibe-coder-m3.sh`): 55 Prüfungen bestanden.
> - Live-Tests aus M1 und M2: 5 und 50 Prüfungen bestanden.
> - Agent: 26 Tests, PHP: 31 Tests.
> - Alle Builds sind grün, und in Logs und Image-Build tauchen keine Secrets auf.
>
> **Offen (steht in `ARCHITECTURE.md` §15)**
> - **Lokales Modell (Akzeptanzkriterium 4) ist ungetestet,** weil Ollama auf deinem Rechner nicht installiert ist. Die Firewall-Regel allein reicht nicht. Zum Testen müsstest du Ollama installieren und mit `OLLAMA_HOST=0.0.0.0` starten.
> - **Nur drei Core-Blöcke:** Die AI kann bisher nur Absatz, Überschrift und Bild verwenden. Der Plan sah 13 vor; jeder weitere braucht eigene Vorlagen und Tests.
> - **Vorschau von Änderungen an bestehenden Seiten** kommt erst in Phase 2. Bis dahin zeigt die Karte die Zusammenfassung.
> - **Unbekannte Seiten liefern in Next Status 200 statt 404.** Das war schon vorher so; ich habe es nicht geändert.
>
> Ansehen kannst du den Chat unter http://localhost:8888/wp-admin/admin.php?page=nextpress-vibe-coder. Zuerst musst du unter Vibe-Coder → Einstellungen einen Provider eintragen; im neuen Stack ist noch keiner gesetzt.
>
> Gibst du M3 frei, damit ich mit M4 beginne?

---

## Umweg – lokale Modelle (Akzeptanzkriterium 4)

Nach M3 hat der Auftraggeber Ollama installiert und das lokale Modell in zwei Etappen getestet.
Der Umweg hat die Anbindung lokaler Modelle für alle Provider robuster gemacht (Tool-Calls im
Text, Kaltstart, Thinking, strengeres Schema, Fehler mit Kandidaten).

### Freigabe M3 und Auftrag 1: qwen2.5-coder:14b

> M3 ist freigegeben, 
>
>
> Update zu ARCHITECTURE.md §15 (lokales Modell / Akzeptanzkriterium 4):
>
> Stand auf meinem Rechner:
> - Ollama ist installiert (systemd), OLLAMA_HOST=0.0.0.0:11434 und OLLAMA_CONTEXT_LENGTH=16384 per Override gesetzt, lauscht auf *:11434.
> - Modell: qwen2.5-coder:14b-instruct-q4_K_M (Capabilities laut /api/tags: completion, tools, insert).
> - Aus dem Container wp-next-wordpress erreichbar über die Gateway-IP: curl http://172.18.0.1:11434/api/tags funktioniert. Die Firewall ist also ok.
> - host.docker.internal wird im Container NICHT aufgelöst ("Could not resolve host").
> - Ein Tool-Call-Test gegen /v1/chat/completions liefert den Aufruf als Text in message.content statt in tool_calls, mit finish_reason "stop":
>   content: {"name": "get_time", "arguments": {"city": "Hamburg"}}
> - Der erste Request nach dem Laden des Modells dauert lange (Kaltstart, ca. 9 GB in den VRAM).
>
> Aufgaben:
> 1. extra_hosts: ["host.docker.internal:host-gateway"] bei allen Services eintragen, die das LLM ansprechen (mind. wordpress, ggf. Agent-Service), in docker-compose.yml und docker-compose.simple.yml. Base-URL-Default für lokale Modelle in .env.example/Doku: http://host.docker.internal:11434/v1
> 2. OpenAI-kompatibler Adapter: Ausweichlösung für Tool-Calls. Wenn tool_calls fehlt, aber content ein JSON {"name","arguments"} mit einem registrierten Tool-Namen enthält (roh, in <tool_call>-Tags oder in Code-Fences), als Tool-Call behandeln. Unit-Test mit genau der Antwort oben. Unbekannte Tool-Namen weiter als Text behandeln.
> 3. Timeout für LLM-Requests konfigurierbar machen, Default für lokale Provider großzügig (Kaltstart). "Verbindung testen" soll einen Kaltstart von einem echten Fehler unterscheiden.
> 4. Danach Akzeptanzkriterium 4 mit dem lokalen Modell durchtesten (Seite mit Blöcken per Chat anlegen, Changeset übernehmen, Undo) und das Ergebnis in §15 dokumentieren, inkl. Beobachtungen zur Tool-Calling-Zuverlässigkeit über mehrere Schritte.

### Bericht 1: qwen2.5-coder:14b

> Alle vier Aufgaben sind erledigt und als `a59c6b2` auf `feature/vibe-coder` committet. Akzeptanzkriterium 4 ist mit qwen2.5-coder:14b erfüllt: Seite per Chat angelegt, übernommen und rückgängig gemacht. Änderungen an bestehenden Seiten schafft dieses Modell dagegen meist nicht.
>
> **1. `host.docker.internal`:** Der WordPress-Container hat jetzt den `extra_hosts`-Eintrag, der Agent hatte ihn schon. `docker-compose.simple.yml` gibt es seit M1 nicht mehr, deshalb ist nur `docker-compose.yml` angepasst. Die Base-URL `http://host.docker.internal:11434/v1` und die Firewall-Regel stehen in `.env.example`.
>
> **2. Tool-Aufrufe als Text:** Wenn `tool_calls` fehlt, erkennt der Adapter jetzt Aufrufe im Antworttext:
> - ganz roh, in `<tool_call>`-Tags oder in Code-Fences,
> - auch mit Prosa davor oder danach, mit Kommentaren oder hängenden Kommas,
> - auch wenn statt des Tool-Namens der Ability-Name steht (`components-list`).
>
> Der Unit-Test nutzt genau deine Ollama-Antwort. Unbekannte Namen bleiben Text. Ist ein bekannter Aufruf kaputt (z. B. Platzhalter `<post_id>`), geht ein Fehler ans Modell zurück, damit es korrigieren kann.
>
> **3. Timeouts und Kaltstart:** Die Timeouts sind per env einstellbar: Cloud 300 s, lokal 900 s, Verbindungstest 240 s. Der Verbindungstest prüft zuerst kurz `/v1/models` und `/api/ps`:
> - Ist der Server nicht erreichbar oder fehlt das Modell, meldet er das sofort.
> - Läuft er bei erreichbarem Server mit vorhandenem Modell in den Timeout, meldet er „Kaltstart“ statt eines Fehlers.
>
> Gegen dein Ollama gemessen: 24 s Kaltstart, korrekt erkannt.
>
> **4. Ergebnis mit qwen2.5-coder:14b** (26 Runs, steht in `ARCHITECTURE.md` §16):
> - **Erfolgreicher Durchlauf:** Seite „Über uns“ mit Hero und Timeline aus 3 Einträgen in ~45 s. Übernommen war sie live in Next, mit 0 ungültigen Blöcken im Editor. Nach dem Rückgängigmachen war sie wieder weg.
> - **Neue Seiten:** Das klappt oft, aber nicht immer. Typische Fehler sind erfundene Felder oder Blocknamen.
> - **Änderungen an bestehenden Seiten:** Das klappt meist nicht. Das Modell rät IDs oder setzt Platzhalter ein, statt sie vorher nachzuschlagen. Block ändern: 0 von 4, Menüeintrag: 0 von 3. Daten sind dabei nicht gefährdet: Alles bleibt im Entwurf, falsche IDs scheitern an der Rechteprüfung.
> - **Sprache:** Es antwortet oft auf Englisch, obwohl du Deutsch schreibst.
> - **Bilder:** Das Modell kann keine Bilder verarbeiten. Für Uploads braucht es ein separates Vision-Modell.
>
> **Zusätzlich angepasst, weil das Modell sonst regelmäßig scheiterte:** Das gilt für alle Provider.
> - `content-create` prüft die Blöcke jetzt vor dem Anlegen. Bisher entstand bei einem Fehler eine leere Seite, und der Fehler kam mit Status 500 statt 400.
> - Eindeutige Verwechslungen korrigiert der Seiten-Editor selbst: `innerBlocks` statt `children` und Bilder als Objekt `{url, alt}`.
> - Kündigt das Modell nur an („ich versuche es erneut“) und ruft nichts auf, hakt der Agent höchstens zweimal nach.
>
> **Tests:** Alle grün.
> - Agent: 36 Tests
> - Plugin-PHP: 35 Tests
> - Composer: 10 Tests
> - Chat-App-Build
> - Live-Tests M2 und M3
>
> In den Logs taucht kein Secret auf.
>
> **Noch zu tun / beachten:**
> - **Kein frischer Docker-Build:** Die Plugin-Änderungen habe ich nur in den laufenden Container kopiert. Fest im Image sind sie erst nach `./build.sh`. Der Agent ist schon neu gebaut.
> - **Stack-Zustand:** Ollama ist im Stack als Provider eingetragen. Testnutzer und Testseiten habe ich entfernt.
> - **Zwei neue offene Punkte, nicht geändert:**
>   - Wird ein User gelöscht, bleiben seine Unterhaltungen in den Plugin-Tabellen.
>   - Bei nicht existierenden Post-IDs antwortet WordPress mit „nicht berechtigt“ statt „nicht gefunden“. Das führt das Modell in die Irre.
>
> M4 starte ich, sobald du es sagst.

### Auftrag 2: Modellwechsel auf qwen3.5:9b

> Ich habe nochmal das Modell gewechselt. Musste auch etwas platz auf der Festplatte schaffen. docker builder/image prune usw. 
>
>
> Lokales Modell gewechselt: qwen2.5-coder:14b-instruct-q4_K_M ist entfernt, neu ist qwen3.5:9b (Ollama, Capabilities: tools, vision, thinking; Kontext 32K).
>
> 1. Modell in den Settings/Defaults/Doku auf qwen3.5:9b umstellen. Das separate Vision-Modell kann dasselbe Modell sein, also das Bild direkt an dieses Modell schicken.
> 2. Qwen3.5 hat einen Thinking-Modus. Prüfe, wie Ollama über /v1/chat/completions die Reasoning-Ausgabe liefert (eigenes Feld vs. <think>-Tags in content), und sorge dafür, dass sie weder im Chat als Antwort erscheint noch das Tool-Call-Parsing stört. Thinking als Einstellung an/aus anbieten.
> 3. Vor dem erneuten Test die Fehlerbilder aus §16 im Agenten angehen:
>    - Block-Namen und Felder im Tool-Schema als enum aus dem Manifest statt als freier String
>    - Bei unbekannter/falscher ID eine Fehlermeldung mit den gültigen Kandidaten zurückgeben (z. B. Blöcke der Seite mit ID und Typ)
>    - Systemprompt: IDs nur aus vorherigen Tool-Ergebnissen verwenden; Antwortsprache = Sprache des Users (Anweisung ans Ende des Systemprompts)
> 4. Danach die 26 Testläufe aus §16 mit qwen3.5:9b wiederholen, inkl. eines Tests mit Bild-Upload, und die Ergebnisse als Vergleich zu qwen2.5-coder in §16 dokumentieren.

### Bericht 2: qwen3.5:9b

> Die Umstellung auf qwen3.5:9b ist fertig und als `4647ea8` auf `feature/vibe-coder` committet. Akzeptanzkriterium 4 ist erfüllt, und von den 26 Testaufgaben aus §16 schafft qwen3.5:9b 23. qwen2.5-coder kam auf 9.
>
> **Wichtig vorab:** Dein Ollama läuft mit **16 384 Token Kontext**, nicht mit 32K (laut `/api/ps`). Einzelne Anfragen erreichen schon 8–16k Token. Setz bitte im systemd-Override `OLLAMA_CONTEXT_LENGTH=32768` und starte Ollama neu.
>
> **1. Modell:** Im Stack ist qwen3.5:9b eingetragen, das Feld „Vision-Modell“ ist leer, damit Bilder direkt ans Hauptmodell gehen. Die Einstellungsseite erklärt das jetzt. `.env.example` und die Doku nennen das Modell. Der Verbindungstest meldet Tool-Calling und Bild-Input als funktionierend, Kaltstart 27 s.
>
> **2. Thinking:** Ollama liefert die Überlegungen in einem eigenen Feld `reasoning`, nicht als `<think>` im Text. Die Tool-Aufrufe kommen bei qwen3.5 als echte `tool_calls`.
> - Die Überlegungen erscheinen nie als Chat-Antwort. `<think>`-Tags anderer Server werden ebenfalls entfernt, und JSON darin gilt nicht als Tool-Aufruf.
> - Neue Einstellung „Thinking“ mit „Standard des Modells“, „An“ und „Aus“. „Aus“ entspricht `reasoning_effort: "none"`; `think: false` ignoriert Ollama auf diesem Endpunkt.
> - Im Chat erscheint beim Denken der Schritt „Denkt nach“.
>
> **3. Fehlerbilder aus §16:**
> - **Strenges Schema:** Block-Namen und Felder sind jetzt Enums aus den Manifesten, aber nur für `content-create` und `blocks-add`. Mit `block-update` dazu hätte das Schema allein ~24 KB gekostet. Der Prompt belegt jetzt 7,8k statt 4,5k Token. WordPress prüft weiter gegen das lockere Schema, damit die automatischen Korrekturen und verständlichen Fehlermeldungen erhalten bleiben.
> - **Kandidaten in Fehlern:** Bei falscher Seiten-ID kommt die Liste der bearbeitbaren Seiten, bei falschem Pfad alle Pfade der Seite, bei unbekanntem Block die gültigen Blöcke.
> - **Systemprompt:** IDs nur aus vorherigen Tool-Ergebnissen. Antwortsprache ist die Sprache des Users, die Anweisung steht am Ende des Prompts.
>
> **Neue Fehler, die erst qwen3.5 gezeigt hat (behoben):**
> - **Kaputtes JSON:** Bei tief verschachtelten Blöcken schreibt das Modell oft ungültiges JSON, das dann als String ankommt. Lesbare Fälle repariert der Agent. Sonst bekommt das Modell die Fehlerstelle genannt und teilt den Aufruf danach selbst auf.
> - **Leere Antwort:** Antwortet das Modell nur mit Denken, lehnte Ollama die nächste Anfrage mit Status 400 ab. Das betraf 3 Runs.
> - **Kleinere Fälle:** reine Ankündigung schon in der ersten Runde, ungefragter Entwurfsstatus, `<p>` doppelt im Absatz.
>
> **4. Ergebnisse** (Details in `ARCHITECTURE.md` §16.1):
>
> | Aufgabe | qwen2.5-coder:14b | qwen3.5:9b |
> |---|---|---|
> | Seite mit Hero + Timeline | 5 von 13 | 11 von 13 |
> | Block auf bestehender Seite ändern | 0 von 4 | 4 von 4 |
> | Menüeintrag | 0 von 3 | 3 von 3 |
> | Absatz anhängen, SEO, Core-Seite | 3 von 5 | 5 von 5 |
> | CSS | 1 von 1 | 0 von 2 |
> | **Summe** | **9 von 26** | **23 von 26** |
> | Bild-Tests | (kein Vision) | 2 von 2 |
>
> Drei der Erfolge (ein Absatz, zwei Menüeinträge) kamen erst im Nachlauf, nachdem der Fehler mit der leeren Antwort behoben war.
>
> - **Bild-Tests:** Aus einem Seitenentwurf hat das Modell alle Texte korrekt gelesen und nachgebaut. Ein angehängtes Bild hat es als Hero-Bild mit Alt-Text eingesetzt, dabei aber ungefragt eine Timeline ergänzt.
> - **Verhalten:** IDs kommen immer aus vorherigen Lesezugriffen, es gab keine Platzhalter mehr, und die Antworten sind durchgehend deutsch.
> - **Thinking „Aus“:** Seiten entstehen in 8–32 s statt ~45 s, ohne erkennbar schlechteres Ergebnis (6 von 7).
> - **Akzeptanzkriterium 4:** Seite angelegt, übernommen, live im Frontend, 12 gültige Blöcke im Editor, dann rückgängig gemacht.
>
> Tests, Builds und die Live-Tests aus M2 und M3 sind grün. Testnutzer, Entwürfe und das Testbild habe ich entfernt.
>
> **Noch offen:**
> - **CSS-Selektoren:** Das Modell kennt die Klassennamen der Komponenten nicht und rät Selektoren, die nicht wirken. Abhilfe wäre, die Klassen in `components-list` auszugeben.
> - **Gleichnamige Seite:** Gibt es schon eine Seite mit demselben Titel, ändert das Modell diese manchmal oder meldet sie, statt eine neue anzulegen.
> - **Kein frischer Docker-Build:** Die Plugin-Änderungen sind nur in den laufenden Container kopiert. Fest im Image sind sie erst nach `./build.sh`. Der Agent ist schon neu gebaut.
>
> M4 starte ich auf dein Signal.

### Auftrag 3: CSS-Selektoren (und Kontext 32K gesetzt)

> Gib CSS-Klassen der Komponenten in components-list aus und 
>
>
> tarik@Desktop:~$ printf '[Service]\nEnvironment="OLLAMA_HOST=0.0.0.0:11434"\nEnvironment="OLLAMA_CONTEXT_LENGTH=32768"\n' | sudo tee /etc/systemd/system/ollama.service.d/override.conf
> [sudo] Passwort für tarik:          
> [Service]
> Environment="OLLAMA_HOST=0.0.0.0:11434"
> Environment="OLLAMA_CONTEXT_LENGTH=32768"
> tarik@Desktop:~$ sudo systemctl daemon-reload && sudo systemctl restart ollama
> tarik@Desktop:~$ systemctl show ollama -p Environment --no-pager | tr ' ' '\n' | grep OLLAMA
> OLLAMA_HOST=0.0.0.0:11434
> OLLAMA_CONTEXT_LENGTH=32768
> tarik@Desktop:~$ ollama run qwen3.5:9b "Hallo" >/dev/null
> tarik@Desktop:~$ ollama ps
> NAME          ID              SIZE      PROCESSOR    CONTEXT    RUNNER      UNTIL              
> qwen3.5:9b    56671c2ab938    6.6 GB    100% GPU     32768      llamacpp    4 minutes from now

### Bericht 3: CSS-Selektoren

> `components-list` gibt jetzt die CSS-Klassen der Komponenten aus, committet als `4ce2712` auf `feature/vibe-coder`. Ollama läuft im Stack mit 32 768 Token Kontext (`/api/ps` bestätigt das).
>
> **Was neu ist**
> - **Generator:** Er schreibt für jede Komponente die Selektoren in die Registry. `css.root` ist der Wrapper im Frontend (z. B. `.np-component--hero`), `css.classes` sind die BEM-Klassen aus dem Quellcode (z. B. `np-hero__headline`). Kind-Komponenten ohne eigenen Wrapper verweisen mit `insideParent` auf den Wrapper des Eltern-Blocks.
> - **Wrapper-Klassen:** Carousel, Progress und Timeline Container setzen jetzt ebenfalls `np-component np-component--<slug>`. Vorher hatten sie keinen festen Selektor.
> - **`css-set`:** Die Beschreibung verlangt jetzt Selektoren aus `components-list`. Erfundene Klassen und Block-Namen wie `nextpress-block/hero` sind ausdrücklich ausgeschlossen.
>
> **Test mit qwen3.5:9b** („Mach die Überschriften im Hero etwas größer.“, 3 Runs)
> - Zweimal hat das Modell den richtigen Selektor `.np-hero__headline` gesetzt, einmal hat es nachgefragt, welche Seite gemeint ist. Vorher wirkte keiner der beiden Versuche.
> - Im Frontend greift das CSS: Mit `.np-hero__headline { font-size: 80px }` wechselte die Überschrift von 60px auf 80px.
> - **Es bleibt ein Problem:** Das Modell kennt die aktuelle Größe nicht. Es hat 42px bzw. die Größe `x-large` gesetzt, auf dem Desktop also kleiner als die bisherigen 60px statt größer. Das steht als offener Punkt in §16.1. Lösen ließe sich das mit Standardgrößen im Manifest oder einem Werkzeug, das die tatsächlich angezeigten Größen ausliest.
>
> **Tests**
> - Generator: 11 Tests grün, einer davon neu. Die Prüfung, ob alle generierten Dateien aktuell sind, ist grün.
> - Agent: 48 Tests grün.
> - PHP-Unit-Tests und Composer-Tests: grün.
> - Live-Test aus M3: 55 Prüfungen grün.
> - `npm run build` in `wp-next-app`: grün.
>
> Der lokale Next-Build ist zuerst gescheitert. Das lag nicht an meiner Änderung: Er braucht die Werte aus `.env`, `NOT_FOUND_ID=4` und die WordPress-Adresse `localhost:8888`. Ohne diese Variablen schlägt er auch ohne meine Änderungen fehl. Die Werte habe ich mir notiert.
>
> Testseite, Testnutzer und Test-CSS sind wieder entfernt. Fest im Image sind die Änderungen erst nach `./build.sh`; bis dahin hat der laufende Container nur die kopierten Plugin-Dateien.
>
> Soll ich als Nächstes die Standardgrößen ergänzen oder mit M4 beginnen?

### Entscheidung

> Mach bezüglich der Standardgröße ein Todo-Vermerk in der README oder wo es noch sinnvoll wäre und beginne mit M4

---

## M4 – Komponenten-Pipeline

### Bericht

> M4 ist fertig und als `20af257` auf `feature/vibe-coder` committet. Akzeptanzkriterium 5 ist live erfüllt: Eine hochgeladene `.tsx`-Komponente wird nach dem Übernehmen gebaut, ist dann als Block im Editor verfügbar, die AI kann sie platzieren und Next.js rendert sie. Ein absichtlich fehlerhafter Build ließ die laufende Seite unverändert. Vor M5 warte ich auf deine Freigabe.
>
> **So läuft es im Chat**
> - Mit dem Button „Komponente“ eine `.tsx` oder `.zip` hochladen; schreiben kann die AI eine Komponente auch selbst.
> - Die AI prüft den Code und schlägt den Block vor. Es erscheint eine Karte „Neue Blöcke“.
> - „Übernehmen“ startet den Build, die Karte zeigt den Fortschritt. Ein Build dauerte im Test etwa 70 Sekunden.
> - Schlägt der Build fehl, bleibt die Website unverändert. Die Karte zeigt das Build-Protokoll und bietet „Erneut bauen“ an.
> - „Rückgängig“ schaltet auf den Stand vor dem Build zurück, ebenfalls ohne Ausfallzeit.
> - Den Upload-Button sehen nur Vibe-Coder-Admins und Administratoren, normale Vibe-Coder nicht.
>
> **Tests:** Ich habe den Stack komplett neu aufgesetzt; deine Ollama-Einstellungen sind wieder eingetragen. Alle Live-Tests sind grün:
> - Roundtrip: 5 Prüfungen
> - M2: 50 Prüfungen
> - M3: 55 Prüfungen
> - M4, neu (`scripts/test-vibe-coder-m4.sh`): 63 Prüfungen, darunter die Sicherheitsprüfungen. Der Build-Dienst hat keine fremden Secrets, die Builds können sein eigenes Secret nicht lesen, er hat keinen Docker-Socket, und im Next-Image stecken keine Secrets mehr.
>
> Dazu laufen alle Builds und Unit-Tests ohne Fehler. In Logs und Commit habe ich keine Secrets gefunden.
>
> **Gefundener Altfehler, behoben:** Beim Neustart von WordPress landeten aktualisierte Plugins in einem Unterordner, aktiv blieb die alte Version. Neue Plugin-Stände kamen deshalb bisher nur bei frisch aufgesetzten Volumes an; das fiel nicht auf, weil wir jeden Meilenstein frisch aufgesetzt haben. Für M4 war das kritisch, weil Image-Updates sonst nie ankommen. Außerdem entfernt `./build.sh cleanup` jetzt auch das Volume mit den Next-Releases.
>
> **Abweichungen vom Plan** (Begründungen in `ARCHITECTURE.md` §17):
> - **Uploads liegen in der Datenbank** statt in einem privaten Upload-Ordner. So sind sie nie über den Webserver erreichbar.
> - **Keine eigene Komponenten-Tabelle:** Welche Komponenten aktiv sind, ergibt sich aus dem aktiven Release. Die Historie steht in den Build-Jobs und im Git-Repo des Build-Dienstes.
> - **Kein eigener `tsc`/ESLint-Schritt:** Typfehler fängt `next build` ab, das hat der Fehl-Build-Test gezeigt.
>
> **Nicht in M4:**
> - Komponenten wieder entfernen.
> - Weitere npm-Pakete freigeben, wie von dir entschieden.
> - Rückgängig nur für den jeweils letzten Build.
>
> **Zu beachten:** Die Festplatte ist zu 88 % voll (5,4 GB frei). Das Image des Build-Dienstes ist 2,5 GB groß, und jedes Next-Release belegt zusätzlich Platz. Behalten werden je die letzten 5 Releases.
>
> Gibst du M4 frei, damit ich mit M5 beginne?

### Freigabe und Auftrag für M5

> M4 ist freigegeben, ich habe etwas platz auf der Festplatte geschaffen. Mach weiter mit M5. Schließe "Komponenten wieder entfernen" und "weitere npm-packete freigeben" mit in M5 ein. Dies soll nur für den vibe-coder-admin und Administrator möglich sein. Außerdem schließe das Projekt damit ab, dass du mir alle Berichte, die du mir zum Abschluss eines jeden Meilensteins zusammen geschrieben hast, in einem Protokoll für den gesamten Prozess zusammen stellst. Inkl. die "de-tour" wo ich das LLM nochmal gewechselt habe

---

## M5 – Härtung, Komponenten entfernen, npm-Pakete, Doku

### Bericht

> M5 ist fertig und als `2fcf5a3` auf `feature/vibe-coder` committet. Damit ist der Vibe-Coder vollständig umgesetzt. Getestet habe ich auf einem komplett neu aufgesetzten Stack; alle fünf Live-Tests sind grün.
>
> ##### Komponenten entfernen (nur Vibe-Coder-Admin und Administrator)
> - **Im Chat:** „Entferne die Komponente Datumskarte“. Die AI legt eine Karte an, „Übernehmen“ baut die Website ohne die Komponente neu, „Rückgängig“ holt sie zurück.
> - **Auf der neuen Seite *Vibe-Coder → Komponenten*:** Button „Entfernen“, dort ist der Klick die Bestätigung.
> - **Abgelehnt** werden mitgelieferte Komponenten und solche, deren Block noch irgendwo vorkommt, auch in Entwürfen. Die Meldung nennt die Seiten.
> - Gespeicherte Block-Daten bleiben in der Datenbank erhalten.
>
> ##### npm-Pakete freigeben (nur Vibe-Coder-Admin und Administrator)
> - Auf der Seite *Komponenten*: Name und **exakte** Version eintragen, z. B. `dayjs` / `1.11.13`.
> - **Vor der Freigabe prüft der Build-Dienst:** Gibt es die Version in der npm-Registry, welche Lizenz hat das Paket, ist es veraltet, fehlen Peer-Pakete?
> - **Abgelehnt** werden:
>   - `next` selbst, weil z. B. `next/script` fremde Skripte laden könnte,
>   - Pakete, die schon auf der Basisliste stehen,
>   - von Next.js mitgebrachte Pakete in einer anderen als der installierten Version, damit nichts Vorhandenes ersetzt wird.
> - **Installiert** wird beim nächsten Build, ohne Installations-Skripte. `package.json` und Lockfile bleiben unverändert.
> - **Entziehen** geht erst, wenn keine Komponente das Paket mehr importiert.
> - Die AI selbst kann keine Pakete freigeben; das bleibt eine Entscheidung eines Menschen.
>
> ##### Härtung
> - **Neu behoben:** Lief der Build-Dienst nicht, blieb ein Build für immer auf „wird gebaut“ und blockierte alle weiteren. Jetzt endet ein nicht abgeholter Auftrag nach 15 Minuten mit dem Hinweis auf den Container, ein hängender nach 60 Minuten.
> - **Altfehler aus M4 behoben:** Kurz nach einem Umschalten konnte WordPress noch das alte Release sehen, weil PHP den aufgelösten Symlink `current` pro Prozess bis zu 120 s cached. Bei schnell aufeinanderfolgenden Builds schlug dadurch die Prüfung „Blöcke registriert“ fehl und der Build wurde unnötig zurückgerollt. Aufgefallen ist das erst im M5-Test, der mehrere Builds in wenigen Minuten auslöst.
> - **Geprüft, ohne Änderungsbedarf:**
>   - Provider nicht erreichbar: verständliche Meldung, der Run endet sofort.
>   - Ungültige Modell-Ausgabe (kaputtes JSON, unbekanntes Werkzeug): Der Fehler geht ans Modell zurück, nichts wird geändert.
>   - AI-Dienst nicht erreichbar: verständliche Meldung.
>   - Fehlgeschlagener Build: Website unverändert (seit M4).
>
> ##### Doku
> - `docs/vibe-coder/HANDBUCH.md`: Bedienung für Vibe-Coder, Vibe-Coder-Admins und Administratoren, mit einer Tabelle der Fehlerfälle.
> - README: neuer Abschnitt „Vibe Coder“, Architekturbild mit `vibe-agent` und `vibe-builder`.
> - `ARCHITECTURE.md` §18.
> - Dieses Protokoll.
>
> ##### Tests (frischer Stack)
> | Test | Ergebnis |
> |---|---|
> | Roundtrip (M1) | 5 Prüfungen |
> | `test-vibe-coder.sh` (M2) | 50 Prüfungen |
> | `test-vibe-coder-m3.sh` | 55 Prüfungen |
> | `test-vibe-coder-m4.sh` | 63 Prüfungen, Build 70 s |
> | `test-vibe-coder-m5.sh` (neu) | 61 Prüfungen, drei Builds |
> | Unit-Tests | Builder 15, Agent 49, PHP alle, Generator 11 + `--check` |
> | `npm run build` (wp-next-app) | grün |
>
> Der M5-Test hält den `vibe-agent` für den Fehlerfall „AI-Dienst nicht erreichbar“ kurz an und startet ihn danach wieder.
>
> ##### Weiterhin offen (bewusst nicht in M5)
> - Rückgängig nur für den letzten Build.
> - Keine Vorschau eines Builds vor dem Umschalten.
> - Transitive Abhängigkeiten freigegebener Pakete sind nicht gepinnt.
> - Standardgrößen für CSS-Selektoren (README-TODO).
> - `HEADLESS_SECRET` im Vorschau-Link.
> - Unterhaltungen gelöschter User bleiben in den Plugin-Tabellen.
> - Next liefert für unbekannte Seiten 200 statt 404.

---

## Bugfix nach M5 – Seiten im Draft Mode (`5bad8a6`)

> /faq/ (und jede übernommene Vibe-Coder-Seite) brach mit „Cannot read properties of null (reading 'content')“ ab, sobald der Browser ein Draft-Mode-Cookie hatte: Mit `asPreview` liefert WPGraphQL die neueste Revision, die der App-User nicht lesen darf. Next fragt jetzt im Draft Mode bei `null` ohne Vorschau nach, die Templates antworten sonst mit 404 und schreiben ID und Slug ins Log. Außerdem bindet `docker-compose.yml` das Release-Volume für Next ein. Regressionstest: `scripts/test-vibe-coder-page-render.sh`.

## M6 – Eigener Gutenberg-Block-Code im Upload

### Auftrag

> Archive wie *Tech-Stack-Block.zip* bringen den Gutenberg-Block schon mit (inkl. `.scss`). Das soll möglich sein. Entscheidung: Variante A – erlaubt, aber nur für Administratoren (`unfiltered_html`), gebaut mit `wp-scripts`; `sass` nur in Next installieren, wenn nötig (ist es nicht).

### Bericht

> - `.scss` ist als Upload erlaubt und wird im Block-Build kompiliert. In Next-Komponenten bleibt SCSS abgelehnt (eigene Meldung); `sass` in `wp-next-app` ist nicht nötig.
> - Manifest-Feld `block` (`root`, `dir`, `extraMeta`): Der Generator übernimmt den Editor-Code unverändert statt einen Editor zu erzeugen. Next bekommt nichts davon.
> - Builder: erkennt Block-Ordner, prüft den Editor-Code auf das, was den Build betrifft (Importe im Editor-Ordner, auch SCSS und `url()`; Pakete `@wordpress/*`, `react` und die des Block-Plugins), gleicht Meta-Keys, CPT und Token mit dem Manifest ab und schlägt je Block ein Manifest vor.
> - Rechte: Vorschlagen und Übernehmen nur mit `unfiltered_html` (Administratoren), Code nur aus Uploads, nie von der AI geschrieben. Die Zusammenfassung warnt.
> - Eltern- und Kind-Block werden in **einem** `component-propose`-Aufruf (`manifests`) vorgeschlagen und gemeinsam geprüft (`companions`).
> - Altfehler behoben: Komponenten-Operationen waren je Quelle eindeutig, zwei Blöcke aus einer Quelle hätten sich im Changeset überschrieben. Jetzt je Slug.
> - Altfehler behoben: Styles aus `block.json` von Release-Blöcken wurden im Editor nicht geladen (Core baut die URL für Dateien außerhalb von Plugins mit `plugins_url()`). Das Plugin registriert sie jetzt selbst mit `content_url()`, wie schon das Skript.
> - Live-Test `scripts/test-vibe-coder-m6.sh` mit Fixture `scripts/fixtures/custom-block` (Rechte, Upload, Build mit SCSS, Gutenberg mit kompiliertem CSS, AI platziert den Block, Next rendert ihn, Entfernen).


---

## M7 – Paket-Vertrag für hochgeladene Komponenten

### Auftrag

> Zuerst: Die AI soll hochgeladene Archive anpassen dürfen. Nach Kurskorrektur: Ein verbindlicher **Paket-Vertrag**, abgeleitet aus dem bestehenden Manifest, für drei Varianten:
> - A: nur Next;
> - B: nur eigener Editor für eine registrierte Komponente;
> - C: beides.
>
> Dazu kommen ein gemeinsames JSON-Schema, ein lokaler Validator mit **denselben** Prüfungen wie der Server, drei neue Referenzpakete, eine Prompt-Vorlage für externe KIs und das Tech-Stack-Archiv nur als Negativfall.
>
> Die AI bearbeitet keine Uploads. Die Teile von „AI passt Uploads an“ liegen geparkt auf `feature/ai-component-edit-parked`.

### Bericht

> - **Behalten aus dem ersten M7-Stand:**
>   - Editor-AST-Regeln, ESLint (nur Sicherheit/Korrektheit) und tsc als gemeinsame Prüfungen (`16d7be4`);
>   - Liste fehlender Dateien;
>   - `.scss`, `.json`, Bilder und `.woff2` im Upload.
> - **Spezifikation** `docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md` (specVersion 1). Tabellen aus dem Prüfcode erzeugt, ein Test prüft, dass sie aktuell sind. Dazu `PROMPT-TEMPLATE.md` mit der Schleife bauen → `vibe:validate --json` → beheben.
> - **Schema** nach `schemas/component-manifest.schema.json` verschoben. `manifestVersion` heißt jetzt `specVersion` (alter Name als Alias). Unbekannte Versionen werden mit Meldung abgelehnt. Mitgelieferte Manifeste sind migriert. Die eingecheckte `registry.json` war seit M6 veraltet und ist neu erzeugt.
> - **Validator:** `npm run vibe:validate <ordner|zip> [--json] [--snapshot] [--approved]` und `POST /package/validate` teilen `package.ts`. Systemstand per Snapshot (Begründung in ARCHITECTURE §20).
> - **Gemeinsame Editor-Helfer** über `@nextpress/editor`. Eigene `useCptSync`-Kopien werden abgelehnt.
> - **Upload:** Pakete werden beim Hochladen geprüft.
>   - Bei Fehlern: Ablehnung mit Fehlerliste, nichts gespeichert.
>   - Bei Erfolg: direkt ein Changeset. B/C nur für Administratoren.
>   - Variante B ersetzt nur den Editor; Rückgängig stellt ihn wieder her.
>
>   Eigener Editor-Code geht nur noch als Paket; der AI-Weg generiert den Editor immer.
> - **Referenzpakete** `examples/component-packages/`:
>   - A `feature-liste` + `feature-eintrag`: Kinder, Medienfeld, dayjs, SVG-Asset;
>   - B `feature-liste-editor`;
>   - C `zitat-karte`: Mapper, eigener Editor mit SCSS und Asset.
>
>   Negativ-Pakete liegen in `scripts/fixtures/negative/`.
> - **Live-Test** `scripts/test-vibe-coder-m7.sh` ersetzt `test-vibe-coder-m6.sh`.

---

## Was aus den offenen Punkten wurde

| Offener Punkt (aus Bericht) | Erledigt in |
|---|---|
| `useCptSync` legt doppelte Block-Einträge an (M0) | M1 |
| Redirect-Middleware an falscher Stelle, `src/app/`-Duplikat (M0) | M1 |
| Secrets als Build-Argumente im Next-Image (M0, M1, M2) | M4 |
| App-User von Next.js ist Administrator (M0) | M2 (Rolle `nextpress_frontend`) |
| Next.js wird nach Änderungen nie neu geladen (M1) | M2 (`HEADLESS_INTERNAL_URL`) |
| Ollama aus dem Docker-Netz nicht erreichbar (M2, M3) | Umweg 1 (`extra_hosts`, Firewall, `OLLAMA_HOST`) |
| Lokales Modell ungetestet (M3) | Umweg 1 und 2 |
| CSS-Selektoren unbekannt (Umweg 2) | Umweg 3 |
| Komponenten entfernen, weitere npm-Pakete (M4) | M5 |
| Standardgrößen für CSS-Selektoren (Umweg 3) | offen, README-TODO |
| `HEADLESS_SECRET` im Vorschau-Link (M2) | offen |
| Nur drei Core-Blöcke für die AI (M3) | offen |
| Vorschau von Änderungen an bestehenden Seiten (M3) | offen (Phase 2) |
| Unterhaltungen gelöschter User bleiben (Umweg 1) | offen |
| „nicht berechtigt“ statt „nicht gefunden“ bei falschen IDs (Umweg 1) | entschärft in Umweg 2 (Fehler nennen gültige Kandidaten) |
| Unbekannte Seiten liefern in Next 200 statt 404 (M3) | offen |
| Rückgängig nur für den letzten Build (M4) | offen (bewusst) |
