<!--
  Copyright (C) 2026 Tarik Khairalla (khairalla-code)
   https://khairalla-code.com | https://github.com/tKhaira11a/wp-next-app-complete-.git
  GPL-3.0-or-later.
-->

# Prompt-Vorlage: Komponenten-Paket mit einer externen KI bauen

So nutzt du die Vorlage:

1. Gib der KI zwei Dinge mit:
   - `docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md` als Datei oder Kontext;
   - optional den Snapshot deiner Instanz (Vibe-Coder → Komponenten → „Snapshot für den lokalen Validator herunterladen“).
2. Kopiere den Block unten und ersetze die Platzhalter in `{{ … }}`.
3. Hat die KI Zugriff auf ein Terminal mit diesem Repo (z. B. Claude Code, Cursor), führt sie die Prüfschleife selbst aus. Sonst führst du `npm run vibe:validate` aus und gibst ihr die JSON-Ausgabe zurück.
4. Lade das Paket hoch, sobald der Validator mit Exit-Code 0 endet: im Vibe-Coder-Chat über den Knopf „Komponente“.

Bestehender Code kann Vorlage sein, etwa ein Export aus einem anderen Projekt. Dann lege ihn der KI bei und sage ihr, dass sie ihn **vertragskonform umbauen** soll, statt neu zu schreiben.

---

```text
Du baust ein Komponenten-Paket für eine NextPress-Instanz (Headless WordPress mit Gutenberg,
Next.js 15, React 18, Tailwind CSS 4). Verbindlich ist ausschließlich die beigefügte Spezifikation
COMPONENT-PACKAGE-SPEC.md (specVersion 1). Halte dich wörtlich an sie; erfinde keine Felder,
Aliase, Helfer oder Pakete, die dort nicht stehen.

## Auftrag
Variante: {{ A | B | C }}
  A = nur Next-Komponente, Editor wird aus dem Manifest generiert
  B = nur eigener Editor für die vorhandene, hochgeladene Komponente mit token.name {{ TokenName }}
  C = Next-Komponente plus eigener Editor-Block
Komponente(n): {{ Name(n), Slug(s); bei Eltern/Kind beide nennen }}
Zweck und Inhalt: {{ Was zeigt die Komponente? Welche Felder pflegt die Redaktion (Typ, Pflicht, Standardwert)?
                     Kind-Elemente? Medienfelder? }}
Design: {{ Layout, Abstände, Farben aus den Theme-Tokens (SPEC §8), Hell/Dunkel, Responsiv-Verhalten,
           Animationen, Screenshot oder Link zum Entwurf }}
Editor (nur B/C): {{ Wie soll der Block im Gutenberg-Editor bedient werden? z. B. Text direkt im Block,
                     Medienauswahl in der Seitenleiste }}
Zusätzliche npm-Pakete: {{ keine | name@exakteVersion (müssen auf der Instanz freigegeben sein) }}
Vorlage-Code: {{ keiner | beigefügter Code, vertragskonform umbauen }}
Autor im GPL-Header: {{ Name }}
Sprache der Labels und Texte: Deutsch

## Vorgehen
1. Lies die Spezifikation vollständig. Plane Dateistruktur, Manifest (Felder, Kinder, render) und bei
   B/C block.json, save.js und die Meta-Zuordnung, bevor du Code schreibst.
2. Lege das Paket als Ordner an: je Komponente <slug>/component.manifest.json und <slug>/src/**.
   Alles, was zur Komponente gehört, liegt im Paket; Importe nur relativ oder über die Aliase aus SPEC §6.
3. Prüfe mit dem Validator und behebe alle Fehler, bis er grün ist:
     npm run vibe:validate -- <paket-ordner> --json {{ --snapshot <snapshot.json> }}
   Schleife: bauen → validieren → jeden Eintrag in "problems" mit severity "error" beheben
   (Datei, Zeile, Regel und "hint" mit dem SPEC-Abschnitt stehen dabei) → erneut validieren.
   Wiederhole das, bis der Exit-Code 0 ist. Warnungen beheben, wenn es ohne Umbau geht.
   Ändere nie den Validator, das Schema oder die Spezifikation, um Fehler loszuwerden.
4. Gehe die Checkliste in SPEC §13 Punkt für Punkt durch.
5. Gib am Ende aus:
   - die Dateiliste des Pakets,
   - die letzte Validator-Ausgabe (ok: true),
   - kurz, welche Felder die Redaktion im Editor pflegt und wie der Block aussieht,
   - Annahmen, die du treffen musstest.
   Packe den Ordner danach als .zip (ohne node_modules, ohne versteckte Dateien).
```

---

## Hinweise

- **Ohne Terminal:** Lass die KI das Paket ausgeben und prüfe selbst mit `npm run vibe:validate -- <ordner> --json`. Gib ihr die JSON-Ausgabe unverändert zurück und schreib dazu: „Behebe alle Einträge mit severity error und gib das korrigierte Paket aus.“
- **Variante B:** Ohne Snapshot meldet der Validator `editor-target-unknown`, weil er die Zielkomponente nicht kennt. Gib deshalb immer `--snapshot` mit.
- **Neue npm-Pakete:** Gib sie zuerst unter Vibe-Coder → Komponenten frei und lade danach den Snapshot neu herunter. Sonst meldet der Validator `dependency-unapproved`.
- **Gutenberg-Editor:** Den Editor-Code von B und C können nur Administratoren hochladen und übernehmen.
