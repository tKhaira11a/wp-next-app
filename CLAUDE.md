# CLAUDE.md: Projektkonventionen wp-next-app (NextPress)

Headless WordPress + Next.js + eigene Gutenberg-Blöcke, Docker-orchestriert. Architektur des Vibe-Coder-Features: `docs/vibe-coder/ARCHITECTURE.md`.

## Struktur
- `wp-next-app/`: Next.js 15 (App Router). **Aktives App-Verzeichnis ist `wp-next-app/app/`** (das ignorierte Duplikat `src/app/` wurde in M1 entfernt; `theme.json` liegt in `src/config/`). Alias `@/*` → `src/*`.
- `nextpress_gb_element_plugin/`: Gutenberg-Blöcke (`src/<block>/`) + CPT-Registrierung (`CPTs/`).
- `nextpress_contact_form_plugin/`: Formular-Blöcke, analog aufgebaut.
- `nextpress_vibe_coder/`: Vibe-Coder-Plugin (Rollen, Lockdown, verschlüsselte Provider-Settings, REST `nextpress-vibe/v1`, Abilities, Changesets, Chat-App in `src/chat` → `npm run build`). PHP-Tests: `php nextpress_vibe_coder/tests/unit.test.php`.
- `services/vibe-agent/`: interner Node-Service (Provider-Adapter, Agent-Loop ab M3), HMAC-geschützt, keine Ports. `npm run build` = Typecheck + Tests.
- `services/vibe-builder/`: interner Build-Dienst für Komponenten (M4, ADR-4): Analyse, Generator, `next build`, Release-Umschaltung, Rollback. Keine Ports, kein Docker-Socket, Builds als unprivilegierter User. `npm run build` = Typecheck + Tests. Release-Runner von Next: `wp-next-app/runner/`.
- `headless/`: WP-Theme (Preview-Links, Revalidate-Hook, Template `Nextpress`).
- Live-Tests gegen den Stack: `scripts/test-roundtrip.sh`, `scripts/test-vibe-coder.sh` (M2), `scripts/test-vibe-coder-m3.sh` (Chat, Changesets), `scripts/test-vibe-coder-m4.sh` (Komponenten-Upload, Build, Fehl-Build, Rollback; dauert 10–20 min), `scripts/test-vibe-coder-m5.sh` (Komponenten entfernen, npm-Pakete freigeben, Fehlerfälle; 10–15 min), `scripts/test-vibe-coder-page-render.sh` (Vibe-Coder-Seite nach dem Übernehmen in Next laden, auch im Draft Mode), `scripts/test-vibe-coder-m7.sh` (Komponenten-Pakete nach Vertrag A/B/C, Ablehnung ungültiger Pakete, Editor-Wechsel und Rollback; 15–25 min). Handbuch: `docs/vibe-coder/HANDBUCH.md`, Projektprotokoll: `docs/vibe-coder/PROTOKOLL.md`.
- `scripts/`: Entrypoint + `setup-wordpress.sh` (Init-Container). `build.sh` ist der maßgebliche Build/Start-Weg (das `Makefile` ist veraltet).

## Block-Kette (eine Komponente = 6 Stellen)
1. `wp-next-app/src/components/ui/<X>.tsx`
2. `wp-next-app/src/queries/CPTs/<x>.ts` (Query per `DATABASE_ID`)
3. `wp-next-app/src/utils/ComponentFactoryMap.tsx` (statische Imports!)
4. `nextpress_gb_element_plugin/CPTs/cpt_dictionary.php` (CPT-Slug = Displayname sanitized, lower, `_`, **max. 20 Zeichen**; GraphQL-Typ PascalCase, Felder camelCase)
5. `nextpress_gb_element_plugin/src/<block>/` (`block.json`, `edit.js`, `save.js`, `index.js`, `editor.scss`)
6. `NextPress-GB-Components.php` → `register_block_type`

`save.js` schreibt ein Token `[$Name:{cptId}]` (Kinder: `[$name:id]` oder `[$Name:id/]…[/Name:id]`). Next wandelt es um in `<!-- COMPONENT:Name:id -->` und dann in `componentFactoryMap[Name](id)`. Kinder rendert der Eltern-Factory-Eintrag über die ID-Liste im Eltern-CPT.
Ab M1 werden neue Komponenten über Manifest + Generator erzeugt (`components/<slug>/component.manifest.json`, Schema `schemas/component-manifest.schema.json`, `tools/nextpress-gen`). Generierte Dateien (`@generated`) nicht von Hand editieren.
Hochgeladene Komponenten-Pakete: Vertrag `docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md` (Tabellen darin erzeugt `node services/vibe-builder/src/spec-tables.ts --write`), lokal prüfen mit `npm run vibe:validate -- <ordner|zip>` (einmalig `npm run vibe:setup`), Referenzpakete in `examples/component-packages/`.

## Konventionen
- **GPL-3.0-Header** in jeder neuen Quelldatei (Text wie in bestehenden Dateien: `Copyright (C) 2026 Tarik Khairalla (khairalla-code)` …).
- GraphQL-Typnamen PascalCase, Feldnamen camelCase. **Keine PHP-reservierten Wörter** als Feld-/Meta-Namen.
- Plugin-Init-Timing beachten: CPTs auf `init`, GraphQL-Felder auf `graphql_register_types`. Nach Schema-Änderungen Cache/Transients flushen (siehe `setup-wordpress.sh`), sonst gibt es Race Conditions beim Codegen.
- **BEM** für CSS. **TypeScript-first** mit Interfaces + Mapper-Funktionen WP→Next (`src/types/`).
- Konfiguration ausschließlich **env-getrieben** (dev/prod). Neue Secrets generiert `build.sh` (`openssl rand`), sie landen nie im Repo.
- Admin-UI-Strings über WP-i18n (`__()`, Textdomain des jeweiligen Plugins), Default-Sprache **Deutsch**.
- Keine großflächigen Refactorings bestehender Komponenten außerhalb des Auftrags.
- Annahmen über externe APIs (WP, Abilities API, Provider) gegen aktuelle Doku prüfen.

## Vibe-Coder-Regeln (Kurzfassung, Details in ARCHITECTURE.md)
- WordPress ist Single Source of Truth. Jede AI-Aktion läuft als **Ability** im Kontext des auslösenden Users mit Capability-Prüfung.
- Schreibende Abilities erzeugen nur **Changeset-Operationen** (Entwurf). Block-CPTs sind **copy-on-write**, Live-CPTs werden nie direkt geändert.
- Kein freies PHP/SQL/Shell für die AI. Kein Docker-Socket in Containern. Build ohne Produktionssecrets.
- API-Keys werden verschlüsselt gespeichert (`NEXTPRESS_VIBE_ENC_KEY`), nie an den Browser ausgeliefert, nie geloggt.

## Arbeitsweise
- Branch `feature/vibe-coder`. Nach jedem Meilenstein stoppen und auf Freigabe warten.
- Vor Meilenstein-Abschluss: `npm run build` in beiden Plugins und in `wp-next-app` (braucht laufendes WP für Codegen), Docker-Build, Tests.
