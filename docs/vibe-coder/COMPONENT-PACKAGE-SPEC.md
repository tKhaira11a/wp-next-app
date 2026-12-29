<!--
  Copyright (C) 2026 Tarik Khairalla (khairalla-code)
   https://khairalla-code.com | https://github.com/tKhaira11a/wp-next-app-complete-.git
  GPL-3.0-or-later. Tabellen zwischen BEGIN/END generated werden aus dem Prüfcode erzeugt
  (node services/vibe-builder/src/spec-tables.ts --write); nicht von Hand ändern.
-->

# NextPress Komponenten-Paket: Vertrag (specVersion 1)

Dieses Dokument ist der verbindliche Vertrag für Komponenten-Pakete, die in eine NextPress-Instanz hochgeladen werden: Headless WordPress mit Gutenberg als Editor, Next.js 15 (App Router, React 18, Tailwind CSS 4) als Frontend. Wer ein Paket genau nach diesem Dokument baut und es mit `npm run vibe:validate` prüft, kann es ohne Nacharbeit hochladen: Das System erzeugt daraus Query, Factory-Eintrag, CPT-Registrierung und Block, baut nach Bestätigung durch einen Menschen und schaltet live.

Das Dokument ist als alleiniger Kontext für eine KI geschrieben. Wörter wie **muss**, **darf nicht** und **soll** sind verbindlich.

## Inhalt

1. Überblick und Ablauf
2. Archivstruktur (Varianten A, B, C)
3. Manifest
4. Konventionen für eigenen Editor-Code
5. Gemeinsame Laufzeit-Helfer (`@nextpress/editor`)
6. Importe und Assets
7. Abhängigkeiten
8. Styling
9. Sicherheitsregeln
10. TypeScript und Next-Code
11. Lizenz-Header
12. Lokaler Validator
13. Checkliste „fertig zum Hochladen“
14. Versionen und Änderungen

---

## 1. Überblick und Ablauf

Eine Komponente besteht aus drei Teilen, die über das **Manifest** (`component.manifest.json`) zusammenhängen:

- **Daten in WordPress:** Jede Block-Instanz hat einen eigenen Eintrag in einem Custom Post Type (CPT). Die Feldwerte stehen als Post-Meta darin.
- **Editor in Gutenberg:** Der Block speichert in den Beitragsinhalt nur ein **Token** `[$<TokenName>:<cptId>]`. Die Daten selbst liegen im CPT.
- **Darstellung in Next.js:** Next ersetzt das Token durch die React-Komponente, lädt die Felder per WPGraphQL und übergibt sie als Props.

Der Ablauf:

1. Paket bauen und lokal prüfen: `npm run vibe:validate -- <ordner|paket.zip>`, Exit-Code 0.
2. Archiv im Vibe-Coder-Chat hochladen (Knopf „Komponente“).
3. Das System prüft das Paket mit **denselben** Prüfungen wie der Validator.
   - Bei Fehlern wird nichts integriert. Der Chat zeigt die Fehlerliste mit Datei, Zeile und Regel.
   - Ohne Fehler legt das System einen Änderungsvorschlag an.
4. Ein Mensch klickt „Übernehmen“. Danach laufen Generator, Build von Editor-Blöcken und Next.js, die Release-Umschaltung und ein Smoke-Test. Scheitert etwas, bleibt die Website unverändert.
5. Ein Rollback (Knopf „Rückgängig“) stellt den vorherigen Stand wieder her.

Eigener Editor-Code (Varianten B und C) läuft im WP-Admin im Browser aller Redakteure. Hochladen und Übernehmen dürfen deshalb nur **Administratoren** (WordPress-Recht `unfiltered_html`). Die Vibe-Coder-AI ändert hochgeladenen Code nicht.

## 2. Archivstruktur

Ein Paket ist ein Ordner oder ein `.zip`-Archiv. Es enthält **je Komponente einen Ordner** `<slug>/` mit genau zwei Einträgen:

```
<slug>/component.manifest.json   Manifest (Pflicht)
<slug>/src/**                    Quellcode und Assets der Komponente
```

Das ist dieselbe Struktur wie `components/<slug>/` im Komponenten-Repo des Systems. Andere Dateien außerhalb von `src/` sind nicht erlaubt (Regel `package-stray-file`).

Zwei Ausnahmen:
- Ein einzelner gemeinsamer Wurzelordner im Zip, z. B. `mein-paket/feature-liste/…`, wird entfernt.
- Bei nur einer Komponente darf das Archiv direkt mit `component.manifest.json` und `src/` beginnen. Der Ordnername entfällt dann.

Eltern- und Kind-Block sind **zwei Komponenten**, also zwei Ordner im selben Paket. Sie werden zusammen geprüft und zusammen übernommen.

### 2.1 Variante A: nur Next-Komponente (Editor wird generiert)

```
feature-liste/
  component.manifest.json        ohne "block"
  src/FeatureListe.tsx           render.component.file
  src/assets/muster.svg          Asset (optional)
feature-eintrag/
  component.manifest.json        Kind: "parent": "nextpress-block/feature-liste", render.factory false
  src/FeatureEintrag.tsx         optional (wird vom Eltern-Code genutzt) oder leer
```

Der Gutenberg-Block entsteht vollständig aus dem Manifest:
- Felder erscheinen in der Seitenleiste.
- Kinder werden als InnerBlocks eingefügt.
- Der CPT-Sync ist eingebaut.

Für die meisten Komponenten ist das die richtige Wahl.

### 2.2 Variante C: Next-Komponente plus eigener Editor-Block

```
zitat-karte/
  component.manifest.json        mit "block": { "root": "editor", "dir": "editor" }
  src/ZitatKarte.tsx             Next-Komponente
  src/assets/anfuehrung.svg      Asset
  src/editor/block.json          Pflicht
  src/editor/index.js            Pflicht (registerBlockType, importiert ./editor.scss)
  src/editor/edit.js             Editor-Oberfläche
  src/editor/save.js             Pflicht, gibt nur das Token aus (§4.1)
  src/editor/editor.scss         Editor-Styles (BEM)
```

- **`block.root`** ist der Ordner in `src/` mit dem gesamten Editor-Code. Nichts darunter landet in Next.js, und Editor-Code darf nichts außerhalb importieren.
- **`block.dir`** ist der Ordner mit `block.json`. Er ist gleich `root` oder liegt darunter.

Der Editor-Ordner wird mit `@wordpress/scripts` (webpack) gebaut: JS/JSX, SCSS, CSS, Bilder, JSON.

### 2.3 Variante B: nur eigener Editor für eine vorhandene Komponente

```
feature-liste-editor/
  component.manifest.json        { "specVersion": 1, "editorFor": "FeatureListe", "block": { … } }
  src/editor/block.json, index.js, edit.js, save.js, editor.scss
```

- Variante B ersetzt nur den Editor einer **schon hochgeladenen** Komponente. Mitgelieferte Komponenten sind ausgeschlossen (Regel `editor-target-builtin`).
- Der Bezug läuft über `editorFor` = `token.name` der Komponente.
- Das System übernimmt das bestehende Manifest unverändert (Felder, CPT, Token, Kinder, Darstellung) und setzt nur `block`. Die Next-Dateien der Komponente bleiben.
- Felder, Attribute und Meta-Keys des neuen Editors müssen deshalb exakt zum bestehenden Manifest passen (§4).
- Schon gespeicherte Seiten bleiben gültig, weil `save()` dasselbe Token ausgibt wie der generierte Editor.
- Ein Rollback stellt den vorherigen Editor wieder her.

Die Daten der vorhandenen Komponente (Manifest, Felder) liefert der Snapshot der Instanz (§12.2).

### 2.4 Grenzen

| Grenze | Wert |
|---|---|
| Dateien | höchstens 60 |
| Größe | 1 MB je Datei, 5 MB zusammen |
| Ordnertiefe | höchstens 6 Pfadsegmente, Pfad höchstens 160 Zeichen (nach Entfernen eines gemeinsamen Wurzelordners) |
| Erlaubte Endungen | `.tsx .ts .jsx .js .css .scss .svg .png .jpg .jpeg .webp .gif .woff2 .json` |
| Dateinamen | `[A-Za-z0-9_][A-Za-z0-9_.-]*` je Segment, keine Leerzeichen, kein `..`, nicht absolut |
| Stillschweigend ignoriert | `package.json`, Lockfiles, `tsconfig.json`, `README.md`, `LICENSE*`, `.DS_Store`, `__MACOSX/` |
| Abgelehnt | `node_modules/`, alle anderen Endungen (z. B. `.php`, `.sh`, `.html`, `.ttf`, `.woff`) |

`.scss` ist nur im Editor-Code erlaubt (Regel `scss-next`). Next-Code nutzt Tailwind oder CSS-Dateien.

## 3. Manifest

Das Manifest ist JSON. Schema: `schemas/component-manifest.schema.json` (JSON Schema 2020-12). Server und Validator nutzen genau dieses Schema.

### 3.1 Pflichtfelder je Variante

| Feld | A | C | B | Bedeutung |
|---|---|---|---|---|
| `specVersion` | ✔ | ✔ | ✔ | Version dieses Vertrags, zurzeit `1`. Unbekannte Werte werden abgelehnt (`spec-version`). `manifestVersion` ist der veraltete Name und wird mit Warnung akzeptiert. |
| `slug` | ✔ | ✔ | – | kebab-case, max. 40 Zeichen, **gleich dem Ordnernamen**. Bestimmt Ordner und Dateinamen. |
| `displayName` | ✔ | ✔ | – | Name im Block-Inserter (1–60 Zeichen), in der Sprache der Website (Deutsch). |
| `blockName` | ✔ | ✔ | – | `nextpress-block/<slug>` |
| `description` | ✔ | ✔ | – | Kurzbeschreibung (Inserter, AI-Kontext). |
| `cpt.slug` | ✔ | ✔ | – | `snake_case`, **max. 20 Zeichen** (WordPress-Limit), eindeutig. |
| `cpt.graphqlSingleName` | ✔ | ✔ | – | camelCase, z. B. `featureListe`; eindeutig in WPGraphQL. |
| `token.name` | ✔ | ✔ | – | PascalCase, z. B. `FeatureListe`; eindeutig. |
| `fields` | ✔ | ✔ | – | Liste der Felder (§3.2), darf leer sein. |
| `render` | ✔ | ✔ | – | Darstellung in Next (§3.4). |
| `block` | – | ✔ | ✔ | eigener Editor: `{ "root": "editor", "dir": "editor", "extraMeta": {…}? }` |
| `editorFor` | – | – | ✔ | `token.name` der hochgeladenen Komponente |

Optional sind:
- `version` (`1.0.0`)
- `whenToUse`: Hinweis für die AI, wann der Block passt; dringend empfohlen.
- `category`
- `parent`: nur als Kind dieses Blocks einfügbar.
- `children` (§3.3)
- `innerContent`: freier InnerBlocks-Inhalt, als HTML im CPT gespiegelt.
- `supports`: Farbe und Typografie wie in `block.json`.
- `editor.labelField`
- `dependencies` (§7)
- `example`: Beispielwerte; bei Kindern `"children": [ {…} ]`.
- `token.style`: `plain` (Standard) oder `wrapped`.
- Bei Variante B zusätzlich nur `description`.

Unbekannte Felder sind ein Fehler (`schema`). Querbezüge prüft der Generator-Probelauf (`generator`):
- CPT, Token, Block-Name und GraphQL-Name sind im ganzen System eindeutig.
- `children.block` existiert.
- Das Kind nennt den Eltern-Block als `parent`.

### 3.2 Felder

```json
{ "key": "eintrag_titel", "type": "string", "label": "Titel", "default": "", "required": true }
```

| Eigenschaft | Regel |
|---|---|
| `key` | Meta-Key im CPT, `^[a-z][a-z0-9_]*$`. **Keine PHP-reservierten Wörter** (`class`, `function`, `list`, `array`, `echo`, `print`, `new`, `default`, `switch`, `case`, `return`, `static`, `global`, `public`, `private`, `protected`, `abstract`, `interface`, `trait`, `namespace`, `use`, `match`, `fn`) und nicht `attributes`. |
| `type` | `string`, `text` (mehrzeilig), `richtext` (Inline-HTML), `number`, `boolean`, `url`, `media` (Bild-URL aus der Mediathek), `enum` (mit `options`), `color` |
| `attribute` | Name des Block-Attributs, Standard: `key` in camelCase (`eintrag_titel` → `eintragTitel`). Nicht `cptId`, `instanceId`, `style`, `className`, `lock`, `metadata`, `anchor`. |
| `label`, `help` | Texte in der Seitenleiste (Deutsch) |
| `default`, `required`, `min`, `max`, `step`, `options`, `control`, `metaType` | wie im Schema |

In GraphQL und Next heißt das Feld wie der Key in camelCase (`eintrag_titel` → `eintragTitel`). Die Typen sind:
- `number`: GraphQL `Float`
- `boolean`: `Boolean`
- alles andere: `String`, auch `media` (die Bild-URL)

### 3.3 Kinder

```json
"children": { "block": "nextpress-block/feature-eintrag", "idsMetaKey": "eintrag_ids", "min": 1 }
```

- Die CPT-IDs der Kind-Blöcke stehen im Eltern-CPT unter `idsMetaKey`, als **JSON-Array von Zahlen in Reihenfolge**, als String gespeichert: `"[12,15,19]"`.
- Next lädt die Kinder in dieser Reihenfolge.
- Das Kind-Manifest hat `"parent": "nextpress-block/<eltern-slug>"` und `"render": { "factory": false }`. Gerendert wird das Kind vom Eltern-Block.
- Optional: `idsAttribute` (Block-Attribut mit derselben Liste, `type: array`).

### 3.4 Darstellung (render)

```json
"render": {
  "factory": true,
  "component": { "file": "FeatureListe.tsx", "export": "default" },
  "props": {
    "titel": { "field": "liste_titel" },
    "eintraege": { "children": { "map": { "titel": { "field": "eintrag_titel" }, "bild": { "field": "eintrag_bild" } } } }
  }
}
```

- `factory: true`: Der Block wird in Next gerendert. `false` gilt nur für Kinder, die der Eltern-Block darstellt.
- `component.file` ist relativ zu `src/`, `export` ist `"default"` oder der Name eines benannten Exports.
- `props` ordnet jedem Prop eine Quelle zu:
  - `{ "field": "<key>" }`
  - `{ "const": <Wert> }`
  - `{ "innerContent": true }`: gerenderte InnerBlocks
  - `{ "children": { "map": { "<prop>": { "field": "<kind-key>" } } } }`: Liste der Kinder als Objekte
- **`mapper`** ist die Alternative zu `component` und `props`: eine Datei in `src/` (nur Dateiname, kein Unterordner) mit `export default function (ctx) { return <JSX/> }`. Sie bekommt:
  - `ctx.raw`: GraphQL-Felder in camelCase, inkl. `attributes` als JSON-String
  - `ctx.children`: Liste von `{ raw, attributes, styles, innerContent }`
  - `ctx.attributes`, `ctx.styles`, `ctx.innerContent`

  Ein Mapper eignet sich für Umrechnungen WP → Next, z. B. JSON parsen, Zahlen runden oder Felder gruppieren.
- `wrapperClassName`: Klasse des Wrappers. Standard: `np-component np-component--<slug>`.

### 3.5 block (Varianten B und C)

```json
"block": { "root": "editor", "dir": "editor", "extraMeta": { "akzent": "string" } }
```

`extraMeta` registriert weitere Meta-Keys, die der Editor-Code schreibt, aber nicht als Feld anbietet. Typen sind `string`, `number` oder `boolean`.

## 4. Konventionen für eigenen Editor-Code

Diese Regeln stellen sicher, dass der **Block-Composer** des Systems Blöcke so erzeugen kann, wie der Editor sie speichert. Die AI platziert Blöcke serverseitig über den Composer. Gutenberg öffnet die Seite danach ohne „Dieser Block enthält unerwarteten Inhalt“.

### 4.1 save.js: nur das Token

`save()` muss **genau** das Token ausgeben, ohne weiteres Markup, ohne `useBlockProps.save()` und ohne Bedingungen:

| Manifest | save() gibt aus |
|---|---|
| ohne `children`/`innerContent` | `[$<TokenName>:{cptId}]` |
| mit `children` oder `innerContent` | `[$<TokenName>:{cptId}]<InnerBlocks.Content />` |
| `token.style: "wrapped"` | `[$<TokenName>:{cptId}/]<div><InnerBlocks.Content /></div>[/<TokenName>:{cptId}]` |

```js
import { InnerBlocks } from '@wordpress/block-editor';

export default function save( { attributes } ) {
	const { cptId } = attributes;
	return (
		<>
			[$FeatureListe:{ cptId }]
			<InnerBlocks.Content />
		</>
	);
}
```

Prüfregeln: `composer-save` und `composer-token`.

### 4.2 block.json

| Eigenschaft | Regel | Prüfregel |
|---|---|---|
| `name` | gleich `blockName` | `composer-block-name` |
| `parent` | `["<manifest.parent>"]`, sonst weglassen | `composer-parent` |
| `attributes.cptId` | `{ "type": "number" }` (Pflicht) | `composer-cptid` |
| `attributes.<feld>` | je Manifest-Feld ein Attribut mit dem Attributnamen (§3.2). Typ `number` für `number`, `boolean` für `boolean`, sonst `string`. | `composer-attribute` |
| `attributes.style` | `{ "type": "object" }` empfohlen (zusätzliches CSS der AI) | `composer-style` (Warnung) |
| `attributes.instanceId` | `{ "type": "string" }` empfohlen | – |
| `editorScript` | `"file:./index.js"` | `editor-entry` |
| `editorStyle` | `"file:./index.css"`, wenn `index.js` eine `.scss`/`.css` importiert | – |
| `apiVersion` | `3` | – |

### 4.3 CPT, Meta und Attribut-JSON

- **CPT:** Gespeichert wird nur in den CPT `cpt.slug` des Manifests, über `saveEntityRecord( 'postType', '<cpt.slug>', … )` (`composer-cpt`).
- **Meta-Keys**, die der Code schreibt, müssen im Manifest stehen, als `fields[].key`, `children.idsMetaKey`, `innerContent.*MetaKey` oder `block.extraMeta`. Sonst verwirft die REST-API sie stillschweigend (`composer-meta`).
- **`meta.attributes`:** `JSON.stringify( attributes )` des Blocks. Daraus liest Next Klassen und Zusatz-CSS.
- **Feldwerte** stehen unter ihrem `key` im Meta. Zahlen werden als Zahl gespeichert, Booleans als Boolean, alles andere als String.
- **Kind-IDs:** `JSON.stringify( childCptIds( innerBlocks ) )` unter `children.idsMetaKey` (§5).

### 4.4 Keine doppelten CPT-Einträge

- Jeder Block legt **genau einen** CPT-Eintrag an.
- Das Öffnen einer bestehenden Seite legt **keinen** neuen Eintrag an.
- Ein kopierter Block bekommt einen eigenen Eintrag.

Das garantiert `useCptSync` aus `@nextpress/editor` (§5). Pakete müssen ihn verwenden. Eigene Sync-Logik ohne ihn erzeugt die Warnung `composer-sync` und muss dieselben drei Regeln einhalten. Eine eigene Kopie von `useCptSync` ist verboten (§5).

### 4.5 Editor-Styles (BEM)

- Klassen folgen BEM mit Präfix: `np-<slug>-editor`, `np-<slug>-editor__element`, `np-<slug>-editor__element--modifier`.
- Keine globalen Selektoren (`body`, `.wp-block`, `h2`), keine `!important`.
- Styles in `editor.scss` werden von `index.js` importiert (`import './editor.scss';`) und als `index.css` gebaut.

### 4.6 Vollständiges Beispiel edit.js (Eltern-Block)

```js
import { __ } from '@wordpress/i18n';
import { InspectorControls, InnerBlocks, useBlockProps, store as blockEditorStore } from '@wordpress/block-editor';
import { PanelBody, TextControl } from '@wordpress/components';
import { useDispatch, useSelect } from '@wordpress/data';
import { useCptSync, childCptIds } from '@nextpress/editor';
import './editor.scss';

export default function Edit( { attributes, setAttributes, clientId } ) {
	const { cptId, listeTitel } = attributes;
	const { saveEntityRecord } = useDispatch( 'core' );
	const innerBlocks = useSelect( ( select ) => select( blockEditorStore ).getBlock( clientId )?.innerBlocks || [], [ clientId ] );
	const meta = () => ( {
		attributes: JSON.stringify( attributes ),
		liste_titel: listeTitel || '',
		eintrag_ids: JSON.stringify( childCptIds( innerBlocks ) ),
	} );
	useCptSync( {
		clientId,
		attributes,
		externalDependencies: [ innerBlocks ],
		createCallback: async () => {
			const post = await saveEntityRecord( 'postType', 'feature_liste', { title: `feature-liste-${ clientId }`, status: 'publish', meta: meta() } );
			if ( post?.id ) {
				setAttributes( { cptId: post.id } );
			}
		},
		updateCallback: async () => {
			if ( cptId ) {
				await saveEntityRecord( 'postType', 'feature_liste', { id: cptId, meta: meta() } );
			}
		},
	} );
	return ( … );
}
```

## 5. Gemeinsame Laufzeit-Helfer (`@nextpress/editor`)

Das System stellt Helfer bereit, die Editor-Code importiert. **Pakete bringen keine eigenen Kopien mit.**

Grund: Eine veraltete Kopie von `useCptSync` hat bei jedem Öffnen einer Seite neue CPT-Einträge angelegt. Das ist stiller Datenschaden, der erst in der Datenbank auffällt. Die gemeinsame Fassung wird mit dem System gepflegt. Eine Datei `useCptSync.*` oder eine eigene Definition `useCptSync` im Paket ist deshalb ein **Fehler** (`editor-own-helper`).

```js
import { useCptSync, childCptIds } from '@nextpress/editor';
```

<!-- BEGIN generated:editor-runtime -->
| Import aus `@nextpress/editor` | Zweck |
|---|---|
| `useCptSync` | legt pro Block genau einen CPT-Eintrag an (nicht beim Öffnen einer Seite), aktualisiert ihn debounced bei echten Änderungen, erkennt kopierte Blöcke |
| `childCptIds` | CPT-IDs der Kind-Blöcke in Reihenfolge (für children.idsMetaKey, JSON-Array von Zahlen) |
<!-- END generated:editor-runtime -->

`useCptSync( { clientId, attributes, externalDependencies, createCallback, updateCallback, debounceDelay = 3000 } )`:
- `createCallback` legt den Eintrag an und setzt `cptId`.
- `updateCallback` aktualisiert ihn.
- Der Hook ändert selbst keine Attribute.

Andere Namen aus `@nextpress/editor` gibt es nicht (`editor-runtime-export`).

## 6. Importe und Assets

**Alles, was zur Komponente gehört, liegt im Paket.** Erlaubt sind:

| Code | Erlaubte Importe |
|---|---|
| Next-Code (`src/` außer `block.root`) | relative Pfade im Paket (`./`, `../`), die Aliase aus der Tabelle unten, npm-Pakete nach §7 |
| Editor-Code (`block.root`) | relative Pfade **innerhalb von `block.root`**, `@nextpress/editor`, `@wordpress/*`, `react`, `react-dom` und die npm-Pakete des Block-Plugins (`uuid`, `node-html-parser`) |

Nicht erlaubt (Regeln `import`, `import-missing`, `editor-import-missing`, `editor-outside-root`, `editor-package`, `editor-node`, `editor-absolute`):
- andere interne Pfade wie `@/types/…`, `@/utils/…`, `@/components/parts/…`
- Node-Module
- absolute Pfade
- Importe, deren Datei fehlt
- Editor-Code, der Next-Dateien importiert, und umgekehrt

Freigegebene Projekt-Aliase für Next-Code und ihre Exporte:

<!-- BEGIN generated:aliases -->
| Import | Exporte |
|---|---|
| `@/components/ui/3d-card` | `CardContainer`, `CardBody`, `CardItem`, `useMouseEnter` |
| `@/components/ui/3d-marquee` | `ThreeDMarquee` |
| `@/components/ui/3d-pin` | `PinContainer`, `PinPerspective` |
| `@/components/ui/Accordion` | `Accordion`, `AccordionItem`, `AccordionTrigger`, `AccordionContent` |
| `@/components/ui/AnimatedTestimonials` | `AnimatedTestimonials` |
| `@/components/ui/BackgroundBoxes` | `BoxesCore`, `BackgroundBoxes` |
| `@/components/ui/button` | `Button`, `buttonVariants` |
| `@/components/ui/ButtonGrid` | `default` |
| `@/components/ui/Carousel` | `Carousel` |
| `@/components/ui/CarouselControl` | `CarouselControl` |
| `@/components/ui/Chart` | `ChartConfig`, `ChartContainer`, `ChartTooltip`, `ChartTooltipContent`, `ChartLegend`, `ChartLegendContent`, `ChartStyle` |
| `@/components/ui/Collapsible` | `Collapsible`, `CollapsibleTrigger`, `CollapsibleContent` |
| `@/components/ui/Compare` | `Compare` |
| `@/components/ui/container-scroll-animation` | `ContainerScroll`, `Header`, `Card` |
| `@/components/ui/DarkmodeToggle` | `DarkmodeToggle` |
| `@/components/ui/expandable-card` | `default`, `CloseIcon` |
| `@/components/ui/form-elements/Button` | `ButtonProps`, `Button`, `buttonVariants` |
| `@/components/ui/form-elements/calendar` | `Calendar`, `CalendarDayButton` |
| `@/components/ui/form-elements/checkbox` | `Checkbox` |
| `@/components/ui/form-elements/ControlledInput` | `FormContext`, `ControlledInput` |
| `@/components/ui/form-elements/date-picker` | `DatePicker` |
| `@/components/ui/form-elements/drawer` | `Drawer`, `DrawerPortal`, `DrawerOverlay`, `DrawerTrigger`, `DrawerClose`, `DrawerContent`, `DrawerHeader`, `DrawerFooter`, `DrawerTitle`, `DrawerDescription` |
| `@/components/ui/form-elements/file-upload` | `FileUpload`, `GridPattern` |
| `@/components/ui/form-elements/input` | `Input` |
| `@/components/ui/form-elements/input-otp` | `InputOTP`, `InputOTPGroup`, `InputOTPSlot`, `InputOTPSeparator` |
| `@/components/ui/form-elements/label` | `Label` |
| `@/components/ui/form-elements/popover` | `Popover`, `PopoverTrigger`, `PopoverContent`, `PopoverAnchor` |
| `@/components/ui/form-elements/radio-group` | `RadioGroup`, `RadioGroupItem` |
| `@/components/ui/form-elements/select` | `Select`, `SelectContent`, `SelectGroup`, `SelectItem`, `SelectLabel`, `SelectScrollDownButton`, `SelectScrollUpButton`, `SelectSeparator`, `SelectTrigger`, `SelectValue` |
| `@/components/ui/form-elements/slider` | `Slider` |
| `@/components/ui/form-elements/sonner` | `Toaster` |
| `@/components/ui/form-elements/switch` | `Switch`, `ControlledSwitch` |
| `@/components/ui/form-elements/textarea` | `Textarea` |
| `@/components/ui/form-elements/toggle` | `Toggle`, `toggleVariants` |
| `@/components/ui/form-elements/toggle-group` | `ToggleGroup`, `ToggleGroupItem` |
| `@/components/ui/HeroParallax` | `HeroParallax`, `ProductCard` |
| `@/components/ui/infinite-moving-cards` | `InfiniteMovingCards` |
| `@/components/ui/label` | `Label` |
| `@/components/ui/link-preview` | `LinkPreview` |
| `@/components/ui/macbook-scroll` | `MacbookScroll`, `Lid`, `Trackpad`, `Keypad`, `KBtn`, `SpeakerGrid`, `OptionKey` |
| `@/components/ui/Menu` | `MenuItem`, `Menu`, `ProductItem`, `HoveredLink` |
| `@/components/ui/ParallaxGrid` | `ParallaxGrid` |
| `@/components/ui/ParticalCanvas` | `default` |
| `@/components/ui/Progress` | `Progress` |
| `@/components/ui/SimpleCard` | `Card`, `CardHeader`, `CardFooter`, `CardTitle`, `CardDescription`, `CardContent` |
| `@/components/ui/SimpleCarousel` | `CarouselApi`, `Carousel`, `CarouselContent`, `CarouselItem`, `CarouselPrevious`, `CarouselNext` |
| `@/components/ui/Slide` | `Slide` |
| `@/components/ui/Slider` | `Slider` |
| `@/components/ui/sonner` | `Toaster` |
| `@/components/ui/SparklesCore` | `SparklesCore` |
| `@/components/ui/sticky-scroll-reveal` | `StickyScroll` |
| `@/components/ui/tabs` | `Tabs`, `FadeInDiv` |
| `@/components/ui/text-reveal-card` | `TextRevealCard`, `TextRevealCardTitle`, `TextRevealCardDescription`, `MemoizedStars` |
| `@/components/ui/TextGenerateEffect` | `TextGenerateEffect` |
| `@/components/ui/timeline` | `Timeline` |
| `@/components/ui/tracing-beam` | `TracingBeam` |
| `@/lib/utils` | `cn` |
<!-- END generated:aliases -->

**Assets** (Bilder, Schriften `.woff2`, JSON, CSS) liegen im Paket und werden **nur relativ** importiert:
- Next: `import muster from './assets/muster.svg'` ergibt `StaticImageData`, nutzbar mit `muster.src` oder `next/image`.
- Editor: `import icon from './icon.svg'` ergibt eine URL.
- CSS: `url(./schrift.woff2)` ist relativ zur CSS-Datei.

Keine URLs zu fremden Hosts (`editor-foreign-url`) und keine absoluten Pfade wie `/fonts/…`.

## 7. Abhängigkeiten

- **Ohne Deklaration** darf Next-Code die installierten Basis-Pakete importieren:

<!-- BEGIN generated:packages -->
| Paket | installierte Version |
|---|---|
| `react` | 18.3.1 |
| `react-dom` | 18.3.1 |
| `next/image` | ^15.5.2 |
| `next/link` | ^15.5.2 |
| `framer-motion` | ^12.7.2 |
| `motion` | ^12.18.1 |
| `clsx` | ^2.1.1 |
| `tailwind-merge` | ^3.3.0 |
| `class-variance-authority` | ^0.7.1 |
| `lucide-react` | ^0.488.0 |
| `@tabler/icons-react` | ^3.34.0 |
| `@radix-ui/react-accordion` | ^1.2.11 |
| `@radix-ui/react-collapsible` | ^1.1.11 |
| `@radix-ui/react-dialog` | ^1.1.14 |
| `@radix-ui/react-hover-card` | ^1.1.14 |
| `@radix-ui/react-label` | ^2.1.7 |
| `@radix-ui/react-popover` | ^1.1.14 |
| `@radix-ui/react-progress` | ^1.1.7 |
| `@radix-ui/react-select` | ^2.2.5 |
| `@radix-ui/react-slider` | ^1.3.5 |
| `@radix-ui/react-slot` | ^1.2.3 |
| `@radix-ui/react-switch` | ^1.1.4 |
| `@radix-ui/react-tabs` | ^1.1.12 |
| `@radix-ui/react-toggle` | ^1.1.9 |
| `@radix-ui/react-toggle-group` | ^1.1.10 |
| `embla-carousel-react` | ^8.6.0 |
| `date-fns` | ^3.6.0 |
| `recharts` | ^2.15.3 |
| `mini-svg-data-uri` | ^1.4.4 |
<!-- END generated:packages -->

- **Jedes andere npm-Paket** muss im Manifest mit **exakter Version** stehen und auf der Instanz von einem Administrator freigegeben sein (Vibe-Coder → Komponenten → „npm-Paket freigeben“, gleiche Version):

  ```json
  "dependencies": { "dayjs": "1.11.13" }
  ```

  Unterpfade (`dayjs/locale/de`) gehören zum Paket. Regeln:
  - `dependency-undeclared`: importiert, aber nicht deklariert
  - `dependency-version`: nicht exakt, z. B. `^1.11.13`
  - `dependency-unapproved`: nicht freigegeben
  - `dependency-version-mismatch`: andere Version freigegeben
  - `dependency-unused`: Warnung
- **Editor-Code** kann keine zusätzlichen Pakete nutzen.
- Freigaben einer Instanz kennt der Validator nur über den Snapshot (§12.2) oder `--approved name@version`.

## 8. Styling

- **Next:** Tailwind CSS 4, Klassen direkt in `className`. Nutze die Theme-Tokens dieses Projekts, keine Farben oder Größen eines anderen Projekts wie `text-heading-4`, `bg-background-6` oder `stroke-1`. Hell- und Dunkelmodus laufen über die Tokens. `dark:` ist verfügbar (Klasse `.dark` am Dokument). Für Verknüpfungen von Klassen `cn` aus `@/lib/utils`.

<!-- BEGIN generated:theme -->
| Art | Tokens | Beispiele |
|---|---|---|
| Farben | `accent`, `accent-foreground`, `background`, `border`, `card`, `card-foreground`, `chart-1`, `chart-2`, `chart-3`, `chart-4`, `chart-5`, `destructive`, `foreground`, `input`, `muted`, `muted-foreground`, `popover`, `popover-foreground`, `primary`, `primary-500`, `primary-foreground`, `ring`, `secondary`, `secondary-foreground`, `sidebar`, `sidebar-accent`, `sidebar-accent-foreground`, `sidebar-border`, `sidebar-foreground`, `sidebar-primary`, `sidebar-primary-foreground`, `sidebar-ring` | `bg-card`, `text-muted-foreground`, `border-border`, `bg-primary-500/20` |
| Radien | `lg`, `md`, `sm`, `xl` | `rounded-lg`, `rounded-xl` |
| Schriften | `display` | `font-sans`, `font-display` |
| Animation | `scroll` | `animate-scroll` |
<!-- END generated:theme -->

- Zusätzlich gibt es alle Standard-Utilities von Tailwind 4: Abstände, Flex/Grid, Typografie (`text-sm` … `text-5xl`), Breakpoints `sm md lg xl 2xl`, Standardpalette (`slate`, `zinc`, `emerald` …) und `tw-animate-css` (`animate-in`, `fade-in` …).
- Eigene CSS-Dateien in Next-Code: BEM mit Präfix `np-<slug>__…`, keine globalen Selektoren.
- Der Wrapper hat die Klassen `np-component np-component--<slug>`.
- **Editor:** BEM-SCSS nach §4.5. Tailwind steht im Editor nicht zur Verfügung.

## 9. Sicherheitsregeln

Next-Code läuft im Browser aller Besucher, Editor-Code im WP-Admin mit den Rechten des eingeloggten Users. Die Regeln werden per AST-Analyse, ESLint und tsc geprüft, auf dem Code genau so, wie er hochgeladen wurde.

### 9.1 Editor-Code (zusätzlich zu 9.3)

<!-- BEGIN generated:editor-rules -->
| Regel | Verboten | Grund |
|---|---|---|
| `editor-eval` | eval(), new Function()/Function(), setTimeout/setInterval mit Text statt Funktion | führt beliebigen Text als Code aus, der nicht im Paket steht |
| `editor-network` | fetch, XMLHttpRequest, WebSocket, EventSource, navigator.sendBeacon, Worker/SharedWorker/serviceWorker, importScripts, RTCPeerConnection | Daten aus dem WP-Admin dürfen nicht an fremde Hosts gehen; WordPress erreicht der Code über @wordpress/api-fetch oder core-data |
| `editor-apifetch-url` | apiFetch({ url: … }) (nur path ist erlaubt) | mit url schickt apiFetch die Nonce des Users an eine beliebige Adresse |
| `editor-dynamic-import` | import()/require() mit variablem Pfad | lädt Code nach, der beim Bauen nicht geprüft wurde |
| `editor-import-meta` | import.meta | new URL(…, import.meta.url) bündelt beliebige Dateien |
| `editor-script-element` | document.createElement('script' \| 'iframe' \| 'frame' \| 'object' \| 'embed' \| 'link' \| 'base') | lädt fremden Code oder fremde Seiten ins Admin-Dokument |
| `editor-html-injection` | innerHTML/outerHTML zuweisen, insertAdjacentHTML, document.write/writeln, createContextualFragment, dangerouslySetInnerHTML, RawHTML | HTML aus Daten würde ungefiltert ausgeführt (XSS im Admin) |
| `editor-attribute` | setAttribute für src, href, srcdoc, action, formaction und on*-Handler; Eigenschaften srcdoc, action, formAction und on* per Zuweisung | so lassen sich Skripte, Formulare und Handler am Prüfer vorbei einschleusen |
| `editor-navigation` | location (auch window/document.location) zuweisen, location.assign/replace, window.open | leitet den eingeloggten User auf fremde Seiten um |
| `editor-global-index` | window[…], globalThis[…], self[…], document[…] mit berechnetem Schlüssel | umgeht die Prüfung der Namen oben |
| `editor-foreign-url` | absolute URLs (http://, https://, //host) in Code, JSX und Styles; Ausnahme: XML-Namensräume von w3.org | Code, Styles, Bilder und Schriften kommen nur aus dem Paket |
<!-- END generated:editor-rules -->

WordPress-Daten holt der Editor-Code über `@wordpress/data` (`useSelect`, `useDispatch( 'core' )`) oder `apiFetch( { path: '/wp/v2/…' } )`, nie mit `url`.

### 9.2 Next-Code (zusätzlich zu 9.3)

<!-- BEGIN generated:next-rules -->
| Regel | Verboten | Grund |
|---|---|---|
| `forbidden-process` | process | Zugriff auf process/Umgebungsvariablen ist nicht erlaubt. |
| `forbidden-require` | require | require() ist nicht erlaubt, bitte statische import-Anweisungen verwenden. |
| `forbidden-eval` | eval | eval() ist nicht erlaubt. |
| `forbidden-Function` | Function | new Function()/Function() ist nicht erlaubt. |
| `forbidden-fetch` | fetch | Netzwerkzugriffe (fetch) sind in Komponenten nicht erlaubt; Daten kommen über die Block-Felder. |
| `forbidden-XMLHttpRequest` | XMLHttpRequest | Netzwerkzugriffe (XMLHttpRequest) sind nicht erlaubt. |
| `forbidden-WebSocket` | WebSocket | Netzwerkzugriffe (WebSocket) sind nicht erlaubt. |
| `forbidden-EventSource` | EventSource | Netzwerkzugriffe (EventSource) sind nicht erlaubt. |
| `forbidden-sendBeacon` | sendBeacon | Netzwerkzugriffe (sendBeacon) sind nicht erlaubt. |
| `forbidden-importScripts` | importScripts | importScripts ist nicht erlaubt. |
| `forbidden-Worker` | Worker | Web Worker sind nicht erlaubt. |
| `forbidden-SharedWorker` | SharedWorker | Web Worker sind nicht erlaubt. |
| `forbidden-__non_webpack_require__` | __non_webpack_require__ | Direkter Modulzugriff ist nicht erlaubt. |
| `forbidden-Deno` | Deno | Laufzeit-APIs sind nicht erlaubt. |
| `forbidden-Bun` | Bun | Laufzeit-APIs sind nicht erlaubt. |
| `dangerous-html` | dangerouslySetInnerHTML | HTML aus Daten würde ungefiltert ausgeführt (XSS) |
| `dynamic-import` | import() | lädt Code nach, der beim Bauen nicht geprüft wurde |
| `require` | import x = require() | nur statische ES-Importe werden geprüft |
| `global-index` | window[…], globalThis[…], self[…], global[…], document[…] mit berechnetem Schlüssel | umgeht die Prüfung der Namen |
| `use-server` | "use server" (Server Actions) | Komponenten laufen ohne Server-Logik; Daten kommen über Block-Felder |
| `cookie` | document.cookie | Sitzungsdaten gehören nicht in Komponenten |
| `import` | Node-Module, nicht freigegebene npm-Pakete, interne Pfade außer den freigegebenen Aliasen | nur geprüfter, installierter Code wird gebündelt |
| `import-missing` | relative Importe ohne Datei im Paket | alles, was zur Komponente gehört, liegt im Paket |
| `scss-next` | SCSS in Next-Code | Next.js baut ohne Sass; SCSS nur im Editor-Code |
<!-- END generated:next-rules -->

Daten kommen ausschließlich über die Block-Felder (Props). Netzwerkzugriffe, Umgebungsvariablen und Browser-Speicher sind tabu.

### 9.3 ESLint (Next- und Editor-Code, keine Stilregeln)

<!-- BEGIN generated:lint-rules -->
| ESLint-Regel | Stufe | Gilt für | Grund |
|---|---|---|---|
| `no-eval` | Fehler | alle | führt Text als Code aus |
| `no-implied-eval` | Fehler | alle | setTimeout/setInterval mit Text führen Code aus |
| `no-new-func` | Fehler | alle | new Function führt Text als Code aus |
| `no-script-url` | Fehler | alle | javascript:-Links führen Code aus |
| `react-hooks/rules-of-hooks` | Fehler | alle | Hooks außerhalb von Komponenten oder in Bedingungen brechen React |
| `react-hooks/exhaustive-deps` | Warnung | alle | fehlende Abhängigkeiten in useEffect/useMemo führen zu veralteten Werten |
| `no-undef` | Fehler | nur JavaScript | Tippfehler und fehlende Importe (in TypeScript prüft das tsc) |
<!-- END generated:lint-rules -->

Kommentare wie `// eslint-disable` wirken nicht (`allowInlineConfig: false`).

## 10. TypeScript und Next-Code

- Next-Code ist **TypeScript** (`.tsx`/`.ts`). Er wird mit der `tsconfig.json` von wp-next-app geprüft (`strict`, `jsx: preserve`, Alias `@/*`). Jeder Typfehler ist ein Fehler (`tsc`).
- **Props-Interface:** Die Komponente hat ein exportiertes oder lokales `interface <Name>Props`. Alle Props, die aus Feldern kommen, sind **optional** mit Standardwert im Code. Ein Feld kann leer sein.
- **Mapper WP → Next:** Umrechnungen gehören in einen Mapper (`render.mapper`) oder eine Funktion `map<Name>(raw)` mit eigenem Interface für die Rohdaten, nicht verstreut in JSX.
- `"use client"` setzt das System automatisch, wenn Hooks oder Event-Handler genutzt werden. Es darf auch selbst stehen.
- Default-Export oder benannter Export wie in `render.component.export`.
- Editor-Code ist JavaScript (JSX, `.js`), ESLint `no-undef` gilt.

## 11. Lizenz-Header

Jede Quelldatei (`.ts`, `.tsx`, `.js`, `.jsx`, `.scss`, `.css`) beginnt mit dem GPL-Header des Projekts:

```
/*
 *  Copyright (C) 2026 <Autor/in>
 *
 *  This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
 *
 *  This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
 *
 *  You should have received a copy of the GNU General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.
 */
```

`"use client";` steht, wenn vorhanden, als erste Anweisung **nach** dem Header-Kommentar. JSON-Dateien haben keinen Header.

## 12. Lokaler Validator

Der Validator führt **dieselbe Prüfung** aus wie der Server beim Upload, mit gemeinsamem Code (`services/vibe-builder/src/package.ts`):
- Schema und `specVersion`
- Variante und Pflichtdateien
- Importauflösung
- Token-, Meta- und Composer-Abgleich
- AST-Regeln, ESLint und tsc
- Abhängigkeiten
- Generator-Probelauf mit allen Komponenten des Systems

### 12.1 Aufruf

Einmalig im Repo: `npm run vibe:setup`. Das installiert die Abhängigkeiten von `services/vibe-builder`, `tools/nextpress-gen` und `wp-next-app`.

```
npm run vibe:validate -- <ordner|paket.zip>
npm run vibe:validate -- <ordner|paket.zip> --snapshot instanz-snapshot.json
npm run vibe:validate -- <ordner|paket.zip> --json
npm run vibe:validate -- <ordner|paket.zip> --approved dayjs@1.11.13
```

| Exit-Code | Bedeutung |
|---|---|
| `0` | Paket gültig (Warnungen möglich) |
| `1` | Fehler im Paket |
| `2` | Aufruf- oder Umgebungsfehler (z. B. fehlende `node_modules`) |

Ausgabe mit `--json` (stabile Struktur):

```json
{
  "ok": false,
  "specVersion": 1,
  "variant": "C",
  "snapshot": { "createdAt": "2026-12-29T10:00:00Z" },
  "components": [ { "folder": "zitat-karte", "slug": "zitat-karte", "variant": "C", "update": false } ],
  "problems": [
    { "file": "zitat-karte/src/editor/save.js", "line": 4, "rule": "composer-save", "severity": "error",
      "message": "save() gibt … aus, erwartet wird genau [$ZitatKarte:{cptId}] …", "hint": "SPEC §4 …" }
  ]
}
```

- `file` ist relativ zum Paket. Fehlt sie, ist `file` gleich `""`.
- `line` ist 1-basiert, `0` steht für die ganze Datei.
- `severity` ist `"error"` oder `"warning"`.
- Ein Paket ist gültig, wenn kein `error` vorkommt.

### 12.2 Systemstand der Instanz (Snapshot)

Hochgeladene Komponenten und Freigaben von npm-Paketen liegen auf der Instanz, nicht im Repo. Ein Administrator lädt sie herunter: **Vibe-Coder → Komponenten → „Snapshot für den lokalen Validator“**, alternativ per REST `GET /wp-json/nextpress-vibe/v1/package-snapshot`.

Die Datei enthält:
- die Komponenten (Slug, Token, Block-Name, CPT, bei hochgeladenen das Manifest)
- die freigegebenen Pakete mit Version
- die Aliase und die unterstützten `specVersion`-Werte

Sie enthält keine Zugangsdaten und keine Inhalte. Nötig ist der Snapshot für:
- Variante B (Manifest der Zielkomponente)
- Eindeutigkeit gegenüber hochgeladenen Komponenten
- deklarierte Abhängigkeiten

Ohne Snapshot prüft der Validator nur gegen den Stand des Repos.

### 12.3 Regeln der Paketprüfung

<!-- BEGIN generated:package-rules -->
| Regel | Bedeutung |
|---|---|
| `package-files` | Archiv: Pfad, Dateityp, Anzahl oder Größe nicht erlaubt |
| `package-manifest-missing` | kein component.manifest.json (der Code wird trotzdem geprüft) |
| `package-stray-file` | Datei außerhalb von <slug>/component.manifest.json und <slug>/src/** |
| `package-file-missing` | Pflichtdatei fehlt (render-Datei; bei eigenem Editor block.json, index.js, save.js) |
| `package-path-conflict` | Variante B: Editor-Ordner überschneidet sich mit Next-Dateien der Komponente |
| `manifest-json` | Manifest ist kein gültiges JSON |
| `spec-version` | specVersion fehlt oder wird nicht unterstützt (Warnung: veraltetes manifestVersion) |
| `schema` | Manifest verletzt schemas/component-manifest.schema.json |
| `manifest-slug` | slug ungleich Ordnername oder doppelt im Paket |
| `slug-builtin` | slug gehört einer mitgelieferten Komponente |
| `editor-target-unknown` | Variante B: keine hochgeladene Komponente mit token.name = editorFor |
| `editor-target-builtin` | Variante B: editorFor nennt eine mitgelieferte Komponente |
| `composer-save` | save() gibt nicht genau das Token (+ <InnerBlocks.Content />) aus |
| `composer-block-name` | block.json name ≠ manifest.blockName |
| `composer-parent` | block.json parent passt nicht zu manifest.parent |
| `composer-cptid` | block.json ohne Attribut cptId (number) |
| `composer-attribute` | block.json ohne Attribut für ein Manifest-Feld bzw. falscher Typ |
| `composer-style` | Warnung: block.json ohne Attribut style (Zusatz-CSS der AI ginge verloren) |
| `composer-meta` | Code schreibt Meta-Keys, die das Manifest nicht registriert |
| `composer-cpt` | Code speichert in einen anderen CPT als cpt.slug |
| `composer-token` | save.js nennt ein anderes Token als token.name |
| `composer-sync` | Warnung: CPT-Einträge ohne useCptSync aus @nextpress/editor |
| `editor-own-helper` | eigene Kopie eines gemeinsamen Helfers (useCptSync) |
| `editor-runtime-export` | Import eines Namens, den @nextpress/editor nicht exportiert |
| `dependency-undeclared` | importiertes npm-Paket fehlt in dependencies |
| `dependency-version` | Version in dependencies nicht exakt (z. B. ^1.2.3) |
| `dependency-unapproved` | Paket ist auf der Instanz nicht freigegeben |
| `dependency-version-mismatch` | freigegeben ist eine andere Version |
| `dependency-unused` | Warnung: Paket in dependencies wird nicht importiert |
| `generator` | Probelauf des Generators: Querbezüge (CPT, Token, Block-Name, Kinder) ungültig |
| `license-header` | Warnung: Quelldatei ohne GPL-Header (SPEC §11) |
| `tsc` | TypeScript-Fehler (tsconfig von wp-next-app, strict) |
| `hinweis` | Warnung aus Analyse, ESLint oder tsc (z. B. Typen eines Pakets nicht geprüft) |
<!-- END generated:package-rules -->

## 13. Checkliste „fertig zum Hochladen“

- [ ] Je Komponente `<slug>/component.manifest.json` und `<slug>/src/`, sonst nichts. Eltern und Kinder im selben Paket.
- [ ] `specVersion: 1`, `slug` gleich Ordnername.
- [ ] `blockName` ist `nextpress-block/<slug>`.
- [ ] `cpt.slug` ist snake_case mit höchstens 20 Zeichen.
- [ ] Token, CPT und GraphQL-Name sind eindeutig, also nicht im Snapshot vorhanden, außer beim gewollten Update.
- [ ] Feld-Keys sind snake_case, ohne PHP-reservierte Wörter und ohne `attributes`. Labels sind deutsch.
- [ ] `render.component.file` existiert. `props` decken die Felder ab, oder es gibt einen Mapper.
- [ ] Kinder: `children.idsMetaKey` im Eltern-Manifest. Im Kind `parent` und `render.factory: false`.
- [ ] Nur relative Importe im Paket und Aliase aus §6. Assets im Paket, relativ eingebunden. Keine fremden URLs.
- [ ] Zusätzliche npm-Pakete stehen in `dependencies` mit exakter Version und sind auf der Instanz freigegeben.
- [ ] Tailwind-Klassen nur aus diesem Theme (§8). Editor-Styles in BEM.
- [ ] Eigener Editor (B/C), Teil 1:
  - `block.json` mit `name`, `parent`, `cptId` und allen Feld-Attributen;
  - `save()` gibt nur das Token aus (+ `<InnerBlocks.Content />`).
- [ ] Eigener Editor (B/C), Teil 2:
  - `useCptSync` und `childCptIds` aus `@nextpress/editor`, keine eigenen Kopien;
  - Meta-Keys im Manifest.
- [ ] GPL-Header in jeder Quelldatei. TypeScript ohne Fehler.
- [ ] `npm run vibe:validate -- <paket> --snapshot <snapshot.json>` ergibt Exit-Code 0, ohne Fehler.

## 14. Versionen und Änderungen

| specVersion | Datum | Änderung |
|---|---|---|
| 1 | 2026-12-29 | Erste Fassung: Paketstruktur `<slug>/component.manifest.json` + `src/`, Varianten A/B/C, `editorFor`, `@nextpress/editor`, Composer-Regeln, Validator mit `--json`/`--snapshot`. `manifestVersion` gilt als veralteter Alias von `specVersion`. |

Regeln für Änderungen:
- Eine neue `specVersion` gibt es nur bei inkompatiblen Änderungen. Der Server lehnt nicht unterstützte Versionen mit Meldung ab.
- Kompatible Ergänzungen (neue optionale Felder, neue Helfer) behalten die Version und werden hier mit Datum eingetragen.
