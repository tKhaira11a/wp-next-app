#!/bin/bash
#
#  Copyright (C) 2026 Tarik Khairalla (khairalla-code)
#   https://khairalla-code.com | https://github.com/tKhaira11a/wp-next-app-complete-.git
#
#  This program is free software: you can redistribute it and/or modify it under the terms of the GNU General Public License as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.
#
#  This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for more details.
#
#  You should have received a copy of the GNU General Public License along with this program. If not, see <https://www.gnu.org/licenses/>.
#
#

# ============================================
# Live-Test M4 (Komponenten-Pipeline) gegen den laufenden Stack (./build.sh muss gelaufen sein,
# inkl. vibe-builder). Ein gescripteter Mock-Provider spielt die Tool-Aufrufe ab; Upload, Analyse,
# Generator, Builds, Release-Umschaltung und Rollback sind echt.
#
#  1. Rechte: Builder-Endpunkte nur mit HMAC, Upload nur mit Komponenten-Recht, Dateitypen
#  2. Akzeptanzkriterium 5: hochgeladene .tsx → Analyse → Vorschlag (Code-Changeset) → Übernehmen
#     → Build → Block in WP registriert und im Editor gültig → AI platziert ihn → Next rendert ihn
#  3. Absichtlich fehlerhafter Build: Seite und Releases bleiben unverändert
#  4. Rückgängig: vorheriges Next-Release und keine hochgeladenen Blöcke mehr
#  5. Sicherheit: keine Secrets im Builder, Build-User kann das Secret nicht lesen, keine Secrets in Logs
#
# Aufruf: scripts/test-vibe-coder-m4.sh   (dauert wegen der drei Builds ca. 10–20 Minuten)
# ============================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$SCRIPT_DIR")"
cd "$ROOT"
set -a; . ./.env; set +a
WP_URL="http://localhost:${WP_PORT:-8888}"
NEXT_URL="http://localhost:${NEXTJS_PORT:-3000}"
MOCK_PORT=18080
TMP="$(mktemp -d)"
FAILURES=0
SCRIPT="$TMP/script.json"
echo '[]' > "$SCRIPT"
chmod 644 "$SCRIPT"; chmod 755 "$TMP"
BUILD_TIMEOUT=${BUILD_TIMEOUT:-1500}

wp() { docker compose exec -T -u www-data wordpress wp "$@" 2>/dev/null | tr -d '\r'; }
ok() { echo "✔ $*"; }
bad() { echo "✖ $*"; FAILURES=$((FAILURES + 1)); }
expect() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (erwartet: $2, ist: $3)"; fi; }
jq_() { python3 -c "import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1]))" "$1"; }

api() { # api <METHOD> <route> [json]
  curl -s -b "$TMP/cookies" -X "$1" -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json' ${3:+-d "$3"} "$WP_URL/wp-json$2"
}
api_status() {
  curl -s -o /dev/null -w '%{http_code}' -b "$TMP/cookies" -X "$1" -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json' ${3:+-d "$3"} "$WP_URL/wp-json$2"
}
upload() { # upload <conversation> <datei...>  → JSON
  local conv=$1; shift
  local args=()
  for f in "$@"; do args+=(-F "files[]=@$f"); done
  curl -s -b "$TMP/cookies" -H "X-WP-Nonce: $NONCE" "${args[@]}" "$WP_URL/wp-json/nextpress-vibe/v1/conversations/$conv/component-sources"
}
run_chat() { # run_chat <conversation> <text> [sources-json]
  local res run
  res=$(api POST "/nextpress-vibe/v1/conversations/$1/runs" "{\"text\":\"$2\",\"sources\":${3:-[]}}")
  run=$(echo "$res" | jq_ 'd.get("runId","")' 2>/dev/null)
  if [ -z "$run" ]; then echo "START-FEHLER: $res"; return; fi
  curl -s -N --max-time 120 -b "$TMP/cookies" "$WP_URL/wp-json/nextpress-vibe/v1/runs/$run/events?after=0&_wpnonce=$NONCE"
}
changesets_of() { # changesets_of <conversation> <kind> → IDs
  api GET "/nextpress-vibe/v1/conversations/$1" | jq_ '" ".join(str(c["id"]) for c in d["changesets"].values() if c.get("kind")=="'"$2"'")'
}
wait_changeset() { # wait_changeset <id> → Endstatus (wartet, solange building/reverting)
  local start status
  start=$(date +%s)
  while :; do
    status=$(api GET "/nextpress-vibe/v1/changesets/$1" | jq_ 'd.get("status")' 2>/dev/null)
    if [ "$status" != "building" ] && [ "$status" != "reverting" ]; then echo "$status"; return; fi
    if [ $(( $(date +%s) - start )) -gt "$BUILD_TIMEOUT" ]; then echo "timeout:$status"; return; fi
    sleep 10
  done
}
last_tool() { wp eval "global \$wpdb; echo substr( (string) \$wpdb->get_var( \$wpdb->prepare( 'SELECT content FROM ' . NPVC_Db::table( 'messages' ) . \" WHERE conversation_id = %d AND role = 'tool' ORDER BY id DESC LIMIT 1\", $1 ) ), 0, 600 );"; }
next_release() { curl -s "$NEXT_URL/api/health/" | jq_ 'd.get("release")' 2>/dev/null; }
wp_current() { docker compose exec -T wordpress sh -c 'readlink wp-content/nextpress-generated/current || echo none' 2>/dev/null | tr -d '\r'; }
registered() { wp eval "echo WP_Block_Type_Registry::get_instance()->is_registered( '$1' ) ? 'ja' : 'nein';"; }
draft_manifest() { # draft_manifest <source-id> <displayName> → Manifest-JSON aus der echten Analyse
  wp eval "echo wp_json_encode( NPVC_Components::source( $1 )['analysis']['draftManifest'] );" \
    | python3 -c "import json,sys; m=json.load(sys.stdin); m['displayName']=sys.argv[1]; m['description']='Testkomponente'; m['whenToUse']='Für Tarife'; print(json.dumps(m))" "$2"
}

cleanup() {
  docker rm -f npvc-mock-provider >/dev/null 2>&1
  for p in ${TEST_PAGES:-}; do wp post delete "$p" --force >/dev/null; done
  if [ -n "${VIBE_ID:-}" ]; then
    wp eval '
      global $wpdb;
      foreach ( array( '"${VIBE_ID}"', '"${CODER_ID:-0}"' ) as $uid ) {
        $cs = $wpdb->get_col( $wpdb->prepare( "SELECT id FROM " . NPVC_Db::table( "changesets" ) . " WHERE user_id = %d", $uid ) );
        foreach ( $cs as $id ) {
          foreach ( get_posts( array( "post_type" => "any", "post_status" => "any", "numberposts" => -1, "meta_key" => "_nextpress_vibe_changeset", "meta_value" => $id, "fields" => "ids" ) ) as $p ) { wp_delete_post( $p, true ); }
          $wpdb->delete( NPVC_Db::table( "changeset_ops" ), array( "changeset_id" => $id ) );
          $wpdb->delete( NPVC_Db::table( "build_jobs" ), array( "changeset_id" => $id ) );
        }
        $wpdb->delete( NPVC_Db::table( "changesets" ), array( "user_id" => $uid ) );
        foreach ( $wpdb->get_col( $wpdb->prepare( "SELECT id FROM " . NPVC_Db::table( "conversations" ) . " WHERE user_id = %d", $uid ) ) as $c ) {
          $wpdb->delete( NPVC_Db::table( "messages" ), array( "conversation_id" => $c ) );
        }
        $wpdb->delete( NPVC_Db::table( "conversations" ), array( "user_id" => $uid ) );
        $wpdb->delete( NPVC_Db::table( "runs" ), array( "user_id" => $uid ) );
        $wpdb->delete( NPVC_Db::table( "component_sources" ), array( "user_id" => $uid ) );
      }
    ' >/dev/null
    docker compose exec -T wordpress wp --allow-root user delete "$VIBE_ID" --yes >/dev/null 2>&1
    [ -n "${CODER_ID:-}" ] && docker compose exec -T wordpress wp --allow-root user delete "$CODER_ID" --yes >/dev/null 2>&1
  fi
  wp option delete npvc_settings npvc_api_key npvc_api_key_hint >/dev/null
  [ -n "${BACKUP_SETTINGS:-}" ] && wp option add npvc_settings "$BACKUP_SETTINGS" --format=json --autoload=no >/dev/null
  [ -n "${BACKUP_KEY:-}" ] && wp option add npvc_api_key "$BACKUP_KEY" --autoload=no >/dev/null
  [ -n "${BACKUP_HINT:-}" ] && wp option add npvc_api_key_hint "$BACKUP_HINT" --autoload=no >/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

login() { # login <user> <pass> <cookiefile> → Nonce
  curl -s -c "$3" -o /dev/null "$WP_URL/wp-login.php"
  curl -s -b "$3" -c "$3" -o /dev/null --data-urlencode "log=$1" --data-urlencode "pwd=$2" -d 'wp-submit=Log+In&testcookie=1' "$WP_URL/wp-login.php"
  curl -s -b "$3" "$WP_URL/wp-admin/admin.php?page=nextpress-vibe-coder" | grep -o 'npvcChat = {[^}]*' | grep -o '"nonce":"[a-f0-9]*"' | cut -d'"' -f4
}

echo "--- 0. Vorbereitung"
BACKUP_SETTINGS=$(wp option get npvc_settings --format=json)
BACKUP_KEY=$(wp option get npvc_api_key)
BACKUP_HINT=$(wp option get npvc_api_key_hint)
docker inspect -f '{{.State.Health.Status}}' wp-next-vibe-builder 2>/dev/null | grep -q healthy && ok "vibe-builder läuft (healthy)" || bad "vibe-builder läuft nicht"
[ -n "$(next_release)" ] && ok "Next läuft über den Release-Runner ($(next_release))" || bad "Next /api/health/ ohne Release"
if [ -n "$(wp eval 'echo NextPress_Component_Registry::instance()->staged() ? 1 : "";')" ]; then bad "Vorher: staged-Zeiger gesetzt"; fi

MOCK_KEY="sk-mock-$(openssl rand -hex 16)"
docker rm -f npvc-mock-provider >/dev/null 2>&1
docker run -d --rm --name npvc-mock-provider --network wp-next-app_wp-next-network \
  -v "$ROOT/services/vibe-agent/test/mock-provider.ts:/mock/mock-provider.ts:ro" \
  -v "$SCRIPT:/mock/script.json:ro" \
  node:24-alpine node /mock/mock-provider.ts "$MOCK_PORT" "$MOCK_KEY" /mock/script.json >/dev/null
wp eval "update_option( 'npvc_settings', array( 'provider_type' => 'openai-compatible', 'base_url' => 'http://npvc-mock-provider:$MOCK_PORT/v1', 'model' => 'mock-model', 'vision_model' => '' ), false ); NPVC_Settings::store_api_key( '$MOCK_KEY' );" >/dev/null

STAMP=$(date +%s)
VIBE_LOGIN="vibe-m4-$STAMP"; VIBE_PASS="$(openssl rand -hex 16)"
VIBE_ID=$(docker compose exec -T wordpress wp --allow-root user create "$VIBE_LOGIN" "$VIBE_LOGIN@example.invalid" --role=vibe_coder_admin --user_pass="$VIBE_PASS" --porcelain 2>/dev/null | tr -d '\r')
CODER_LOGIN="coder-m4-$STAMP"; CODER_PASS="$(openssl rand -hex 16)"
CODER_ID=$(docker compose exec -T wordpress wp --allow-root user create "$CODER_LOGIN" "$CODER_LOGIN@example.invalid" --role=vibe_coder --user_pass="$CODER_PASS" --porcelain 2>/dev/null | tr -d '\r')
NONCE=$(login "$VIBE_LOGIN" "$VIBE_PASS" "$TMP/cookies")
[ -n "$NONCE" ] && ok "Login als Vibe-Coder-Admin" || bad "keine Nonce"
curl -s -b "$TMP/cookies" "$WP_URL/wp-admin/admin.php?page=nextpress-vibe-coder" | grep -q '"components":true' && ok "Chat-App: Komponenten-Upload freigeschaltet" || bad "Chat-App ohne Komponenten-Recht"

mkdir -p "$TMP/src"
cat > "$TMP/src/PreisKarte.tsx" <<'TSX'
export interface PreisKarteProps {
  /** Tarif */
  tarif: string;
  price?: number;
  period?: "Monat" | "Jahr";
  ctaUrl?: string;
}

export default function PreisKarte({ tarif, price = 29, period = "Monat", ctaUrl = "/kontakt/" }: PreisKarteProps) {
  return (
    <div className="np-preis-karte">
      <h3 className="np-preis-karte__tarif">{tarif}</h3>
      <p className="np-preis-karte__price">{price} € pro {period}</p>
      <a className="np-preis-karte__cta" href={ctaUrl}>Jetzt buchen</a>
    </div>
  );
}
TSX
# Fehl-Build: kaputtes CSS besteht die statischen Prüfungen und scheitert erst in next build.
sed -e 's/PreisKarte/KaputteKarte/g' -e 's/preis-karte/kaputte-karte/g' \
    -e 's#^export default function#import "./KaputteKarte.css";\nexport default function#' "$TMP/src/PreisKarte.tsx" > "$TMP/src/KaputteKarte.tsx"
printf '.np-kaputte-karte { color: red;\n' > "$TMP/src/KaputteKarte.css"
# Typfehler: fängt tsc schon vor dem Build ab.
sed -e 's/PreisKarte/TypKarte/g' -e 's/preis-karte/typ-karte/g' \
    -e 's#^export default function#const broken: number = "kein number";\nexport default function#' "$TMP/src/PreisKarte.tsx" > "$TMP/src/TypKarte.tsx"
printf 'import axios from "axios";\nexport default function Netz() { axios.get("/x"); return <div />; }\n' > "$TMP/src/Netz.tsx"
printf '<?php echo 1;' > "$TMP/src/evil.php"

echo "--- 1. Rechte und Prüfungen"
CONV=$(api POST /nextpress-vibe/v1/conversations '{}' | jq_ 'd["id"]')
expect "Builder-Endpunkt ohne Signatur" "401" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$WP_URL/wp-json/nextpress-vibe/v1/internal/builder/claim")"
expect "Builder-Endpunkt mit Cookie, ohne Signatur" "403" "$(api_status POST /nextpress-vibe/v1/internal/builder/claim '{}')"
expect "Builder-Endpunkt mit falscher Signatur" "401" "$(curl -s -o /dev/null -w '%{http_code}' -X POST -H "X-Npvc-Timestamp: $(date +%s)" -H "X-Npvc-Nonce: $(openssl rand -hex 16)" -H "X-Npvc-Signature: $(openssl rand -hex 32)" "$WP_URL/wp-json/nextpress-vibe/v1/internal/builder/claim")"
CODER_NONCE=$(login "$CODER_LOGIN" "$CODER_PASS" "$TMP/coder-cookies")
CODER_CONV=$(curl -s -b "$TMP/coder-cookies" -X POST -H "X-WP-Nonce: $CODER_NONCE" -H 'Content-Type: application/json' -d '{}' "$WP_URL/wp-json/nextpress-vibe/v1/conversations" | jq_ 'd["id"]')
expect "Upload ohne Komponenten-Recht" "403" "$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/coder-cookies" -H "X-WP-Nonce: $CODER_NONCE" -F "files[]=@$TMP/src/PreisKarte.tsx" "$WP_URL/wp-json/nextpress-vibe/v1/conversations/$CODER_CONV/component-sources")"
curl -s -b "$TMP/coder-cookies" "$WP_URL/wp-admin/admin.php?page=nextpress-vibe-coder" | grep -q '"components":false' && ok "Chat-App: Vibe-Coder ohne Komponenten-Upload" || bad "Vibe-Coder sieht Komponenten-Upload"
expect "Upload .php abgelehnt" "400" "$(curl -s -o /dev/null -w '%{http_code}' -b "$TMP/cookies" -H "X-WP-Nonce: $NONCE" -F "files[]=@$TMP/src/evil.php" "$WP_URL/wp-json/nextpress-vibe/v1/conversations/$CONV/component-sources")"
NETZ=$(upload "$CONV" "$TMP/src/Netz.tsx")
echo "$NETZ" | jq_ 'd["analysis"]["problems"][0]' | grep -q 'axios' && ok "Analyse: nicht freigegebenes Paket gemeldet" || bad "Analyse Netz: $NETZ"
echo "$NETZ" | jq_ '" ".join(d["analysis"]["problems"])' | grep -qi 'fetch\|netzwerk\|axios' && ok "Analyse: Problemtext verständlich" || bad "Analyse-Text: $NETZ"

echo "--- 2. Akzeptanzkriterium 5: Upload → Block → Seite"
R0=$(next_release); W0=$(wp_current)
UP=$(upload "$CONV" "$TMP/src/PreisKarte.tsx")
SRC=$(echo "$UP" | jq_ 'd.get("sourceId","")')
[ -n "$SRC" ] && ok "Upload .tsx (Quelle $SRC)" || bad "Upload: $UP"
expect "Analyse erkennt die Komponente" "PreisKarte (PreisKarte.tsx)" "$(echo "$UP" | jq_ 'd["analysis"]["component"]')"
expect "Analyse: Props → Felder" "tarif:string price:number period:enum ctaUrl:url" "$(echo "$UP" | jq_ '" ".join(p["name"]+":"+str(p["field"]) for p in d["analysis"]["props"])')"
MANIFEST=$(draft_manifest "$SRC" "Preiskarte")
echo "$MANIFEST" | grep -q '"blockName": "nextpress-block/preis-karte"' && ok "Manifest-Entwurf aus der Analyse" || bad "Manifest: $MANIFEST"
cat > "$SCRIPT" <<JSON
[
 {"text":"Ich prüfe die Komponente. ","toolCalls":[{"name":"nextpress_vibe__component_analyze","arguments":{"source_id":$SRC}}]},
 {"toolCalls":[{"name":"nextpress_vibe__component_propose","arguments":{"source_id":$SRC,"manifest":$MANIFEST}}]},
 {"text":"Die Preiskarte ist vorbereitet. Klicke auf Übernehmen, um sie zu bauen."}
]
JSON
STREAM=$(run_chat "$CONV" "Bitte stelle diese Komponente als Block bereit." "[$SRC]")
echo "$STREAM" | grep -q '"type":"end","status":"done"' && ok "Chat-Run beendet" || bad "Stream: $(echo "$STREAM" | tail -c 500)"
docker logs npvc-mock-provider 2>&1 | grep -q 'source_id' >/dev/null; # nur Debug
api GET "/nextpress-vibe/v1/conversations/$CONV" | grep -q 'Uploaded component source\|component_source' && ok "Upload steht als Teil der Nachricht im Verlauf" || bad "Upload fehlt im Verlauf"
CS=$(changesets_of "$CONV" code | xargs)
[ -n "$CS" ] || echo "  Letztes Werkzeug-Ergebnis: $(last_tool "$CONV")"
SUM=$(api GET "/nextpress-vibe/v1/changesets/$CS")
expect "Code-Changeset als Entwurf" "draft" "$(echo "$SUM" | jq_ 'd["status"]')"
echo "$SUM" | jq_ 'd["items"][0]["title"]' | grep -q 'Neue Komponente „Preiskarte“ (nextpress-block/preis-karte)' && ok "Zusammenfassung von WP" || bad "Zusammenfassung: $SUM"
expect "Vor dem Übernehmen: Block nicht registriert" "nein" "$(registered nextpress-block/preis-karte)"

expect "Übernehmen startet den Build" "building" "$(api POST "/nextpress-vibe/v1/changesets/$CS/apply" | jq_ 'd.get("status")')"
expect "Zweiter Build während eines Builds abgelehnt" "409" "$(api_status POST "/nextpress-vibe/v1/changesets/$CS/apply")"
T0=$(date +%s)
expect "Build erfolgreich" "applied" "$(wait_changeset "$CS")"
echo "  (Build-Dauer: $(( $(date +%s) - T0 )) s)"
BUILD=$(api GET "/nextpress-vibe/v1/changesets/$CS")
[ "$(echo "$BUILD" | jq_ 'd["build"]["status"]')" = "succeeded" ] || echo "  Build-Log: $(echo "$BUILD" | jq_ 'd["build"]["log"]' | tail -30)"
R1=$(next_release); W1=$(wp_current)
[ "$R1" != "$R0" ] && ok "Next läuft mit neuem Release ($R1)" || bad "Next-Release unverändert ($R1)"
[ "$W1" != "$W0" ] && ok "WP-Blöcke aus neuem Release ($W1)" || bad "WP-Release unverändert"
expect "Block registriert" "ja" "$(registered nextpress-block/preis-karte)"
wp eval 'echo wp_json_encode( NPVC_Abilities::components_list(), JSON_UNESCAPED_SLASHES );' | grep -q '"block":"nextpress-block/preis-karte"' && ok "components-list enthält den Block (für die AI)" || bad "components-list ohne neuen Block"
docker compose exec -T wordpress sh -c 'find wp-content/nextpress-generated -name "*.php" | wc -l' 2>/dev/null | tr -d '\r' | grep -qx 0 && ok "Keine PHP-Dateien im Release-Volume" || bad "PHP-Dateien im Release-Volume"
expect "Editor-Skript aus dem Volume per HTTP" "200" "$(curl -s -o /dev/null -w '%{http_code}' "$WP_URL/wp-content/nextpress-generated/releases/$(basename "$W1")/build/generated/preis-karte/index.js")"
expect "registry.json im Volume nicht als PHP ausführbar/abrufbar sinnvoll (kein 500)" "200" "$(curl -s -o /dev/null -w '%{http_code}' "$WP_URL/wp-content/nextpress-generated/releases/$(basename "$W1")/registry.json")"

PAGE_TITLE="Preise M4-$STAMP"
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__content_create","arguments":{"title":"$PAGE_TITLE","status":"publish","blocks":[
   {"block":"core/heading","content":"Unsere Tarife","level":2},
   {"block":"nextpress-block/preis-karte","fields":{"tarif":"Basis-Tarif M4","price":19,"period":"Monat","cta_url":"/kontakt/"}}]}}]},
 {"text":"Seite mit Preiskarte vorbereitet."}
]
JSON
CONV2=$(api POST /nextpress-vibe/v1/conversations '{}' | jq_ 'd["id"]')
run_chat "$CONV2" "Leg eine Preisseite mit der neuen Preiskarte an" | grep -q '"status":"done"' && ok "AI platziert den neuen Block (Run beendet)" || bad "Run mit neuem Block"
CS2=$(changesets_of "$CONV2" content | xargs)
APPLY2=$(api POST "/nextpress-vibe/v1/changesets/$CS2/apply")
expect "Seite übernommen" "applied" "$(echo "$APPLY2" | jq_ 'd.get("status")')"
PAGE=$(wp eval "foreach ( NPVC_Changesets::ops( $CS2 ) as \$o ) { if ( 'post.create' === \$o['op'] ) { echo \$o['target_id']; } }")
TEST_PAGES="$PAGE"
SLUG=$(wp post get "$PAGE" --field=post_name)
sleep 2
HTML=$(curl -s "$NEXT_URL/$SLUG/")
echo "$HTML" | grep -q 'np-preis-karte__tarif' && ok "Next rendert die hochgeladene Komponente" || bad "Next rendert die Komponente nicht"
echo "$HTML" | grep -q 'Basis-Tarif M4' && ok "Next rendert die Feldwerte" || bad "Feldwert fehlt im HTML"

if [ -d nextpress_vibe_coder/node_modules/playwright ]; then
  cat > "$TMP/editor.cjs" <<'JS'
const { chromium } = require(process.env.PW);
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  await page.goto(process.env.WP + '/wp-login.php');
  await page.fill('#user_login', process.env.USER_NAME);
  await page.fill('#user_pass', process.env.USER_PASS);
  await Promise.all([page.waitForNavigation(), page.click('#wp-submit')]);
  await page.goto(process.env.WP + '/wp-admin/post.php?action=edit&post=' + process.env.POST);
  await page.waitForFunction(() => window.wp?.data?.select('core/block-editor')?.getBlocks()?.length > 0, null, { timeout: 60000 });
  const result = await page.evaluate(() => {
    const walk = (blocks) => blocks.flatMap((b) => [b, ...walk(b.innerBlocks)]);
    const all = walk(wp.data.select('core/block-editor').getBlocks());
    return { type: !!wp.blocks.getBlockType('nextpress-block/preis-karte'), total: all.length, invalid: all.filter((b) => !b.isValid).map((b) => b.name) };
  });
  console.log(JSON.stringify(result));
  await browser.close();
})().catch((e) => { console.log(JSON.stringify({ error: e.message })); process.exit(0); });
JS
  EDITOR=$(PW="$ROOT/nextpress_vibe_coder/node_modules/playwright" WP="$WP_URL" USER_NAME="$WP_ADMIN_USER" USER_PASS="$WP_ADMIN_PASSWORD" POST="$PAGE" node "$TMP/editor.cjs" 2>/dev/null)
  echo "$EDITOR" | grep -q '"type":true' && ok "Gutenberg kennt den Block" || bad "Gutenberg: $EDITOR"
  echo "$EDITOR" | grep -q '"invalid":\[\]' && ok "Gutenberg: keine ungültigen Blöcke ($EDITOR)" || bad "Gutenberg: $EDITOR"
else
  echo "  (Gutenberg-Prüfung übersprungen: Playwright fehlt)"
fi

echo "--- 3. Absichtlich fehlerhafter Build"
# Eigene Unterhaltung: der Mock zählt Schritte über die Assistant-Nachrichten der Unterhaltung.
CONV3=$(api POST /nextpress-vibe/v1/conversations '{}' | jq_ 'd["id"]')
UPT=$(upload "$CONV3" "$TMP/src/TypKarte.tsx")
expect "Typfehler vor dem Build erkannt (tsc)" "False" "$(echo "$UPT" | jq_ 'd["analysis"]["ok"]')"
echo "$UPT" | grep -q 'TS2322' && ok "Fehlerliste nennt TS2322 mit Datei" || bad "Typfehler-Analyse: $(echo "$UPT" | head -c 400)"
UP3=$(upload "$CONV3" "$TMP/src/KaputteKarte.tsx" "$TMP/src/KaputteKarte.css")
SRC3=$(echo "$UP3" | jq_ 'd.get("sourceId","")')
expect "Kaputtes CSS besteht die statische Prüfung (fällt erst im Build auf)" "True" "$(echo "$UP3" | jq_ 'd["analysis"]["ok"]')"
MANIFEST3=$(draft_manifest "$SRC3" "Kaputte Karte")
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__component_propose","arguments":{"source_id":$SRC3,"manifest":$MANIFEST3}}]},
 {"text":"Vorgeschlagen."}
]
JSON
run_chat "$CONV3" "Noch diese Komponente bitte" "[$SRC3]" | grep -q '"status":"done"' && ok "Vorschlag der fehlerhaften Komponente" || bad "Run kaputte Komponente"
CS3=$(changesets_of "$CONV3" code | xargs)
[ -n "$CS3" ] && ok "Code-Changeset für die fehlerhafte Komponente" || bad "kein Code-Changeset: $(last_tool "$CONV3")"
expect "Übernehmen (fehlerhaft)" "building" "$(api POST "/nextpress-vibe/v1/changesets/$CS3/apply" | jq_ 'd.get("status")')"
expect "Build schlägt fehl" "failed" "$(wait_changeset "$CS3")"
FAIL=$(api GET "/nextpress-vibe/v1/changesets/$CS3")
echo "$FAIL" | jq_ 'd["build"]["log"] or ""' | grep -qi 'css\|error' && ok "Build-Protokoll nennt den Fehler" || bad "Build-Log: $(echo "$FAIL" | head -c 400)"
echo "$FAIL" | jq_ 'd["error"]' | grep -q 'unverändert' && ok "Meldung: Website unverändert" || bad "Fehlermeldung: $(echo "$FAIL" | jq_ 'd["error"]')"
expect "Next-Release unverändert" "$R1" "$(next_release)"
expect "WP-Release unverändert" "$W1" "$(wp_current)"
expect "Kaputter Block nicht registriert" "nein" "$(registered nextpress-block/kaputte-karte)"
expect "Kein staged-Zeiger übrig" "" "$(wp eval 'echo NextPress_Component_Registry::instance()->staged() ? "staged" : "";')"
curl -s "$NEXT_URL/$SLUG/" | grep -q 'Basis-Tarif M4' && ok "Seite läuft unverändert weiter" || bad "Seite nach Fehl-Build kaputt"

echo "--- 4. Rückgängig"
expect "Fehlgeschlagenen Vorschlag verwerfen" "discarded" "$(api POST "/nextpress-vibe/v1/changesets/$CS3/discard" | jq_ 'd.get("status")')"
wp post delete "$PAGE" --force >/dev/null; TEST_PAGES=""
expect "Rückgängig startet Rollback" "reverting" "$(api POST "/nextpress-vibe/v1/changesets/$CS/revert" | jq_ 'd.get("status")')"
expect "Rollback erfolgreich" "reverted" "$(wait_changeset "$CS")"
expect "Next wieder auf dem vorherigen Release" "$R0" "$(next_release)"
expect "WP-Blöcke wieder auf dem vorherigen Stand" "$W0" "$(wp_current)"
expect "Block nicht mehr registriert" "nein" "$(registered nextpress-block/preis-karte)"

echo "--- 5. Sicherheit"
docker exec wp-next-vibe-builder printenv | grep -qE '^(HEADLESS_SECRET|WP_APP_PASS|NEXTPRESS_VIBE_ENC_KEY|VIBE_AGENT_SECRET|MYSQL|WORDPRESS_DB)' && bad "Builder kennt fremde Secrets" || ok "Builder hat keine fremden Secrets"
docker exec -u 1002 wp-next-vibe-builder cat /proc/1/environ >/dev/null 2>&1 && bad "Build-User kann das Builder-Secret lesen" || ok "Build-User kann /proc/1/environ nicht lesen"
docker exec -u 1002 wp-next-vibe-builder ls /data/repo >/dev/null 2>&1 && bad "Build-User kann das Komponenten-Repo lesen" || ok "Build-User kann das Komponenten-Repo nicht lesen"
docker exec -u 1002 wp-next-vibe-builder sh -c 'touch /workspace/wp-next-app/node_modules/.x' >/dev/null 2>&1 && bad "Build-User kann node_modules ändern" || ok "node_modules für Build-User schreibgeschützt"
docker inspect wp-next-vibe-builder -f '{{json .HostConfig.PortBindings}}' | grep -q 'HostPort' && bad "Builder veröffentlicht Ports" || ok "Builder ohne veröffentlichte Ports"
docker inspect wp-next-vibe-builder -f '{{json .HostConfig.Binds}} {{json .Mounts}}' | grep -q 'docker.sock' && bad "Docker-Socket im Builder" || ok "Kein Docker-Socket im Builder"
docker history --no-trunc wp-next-app-nextjs 2>/dev/null | grep -qE "HEADLESS_SECRET=|WP_APP_PASS=|RESEND_API_KEY=" && bad "Secrets im Next-Image" || ok "Keine Secrets im Next-Image"
LOGS=$(docker logs wp-next-vibe-builder 2>&1; docker logs wp-next-nextjs 2>&1; docker compose logs wordpress 2>/dev/null)
LEAK=0
for s in "$VIBE_BUILDER_SECRET" "${HEADLESS_SECRET:-}" "$MOCK_KEY"; do
  [ -n "$s" ] && echo "$LOGS" | grep -qF "$s" && LEAK=1
done
[ "$LEAK" = 0 ] && ok "Keine Secrets in den Logs" || bad "Secret in Logs gefunden"

echo ""
[ "$FAILURES" = 0 ] && echo "Alle M4-Prüfungen bestanden" || echo "$FAILURES Prüfung(en) fehlgeschlagen"
exit $(( FAILURES > 0 ))
