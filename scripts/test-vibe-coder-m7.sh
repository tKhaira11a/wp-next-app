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

# ============================================
# Live-Test M7: Komponenten-Pakete nach dem Vertrag (docs/vibe-coder/COMPONENT-PACKAGE-SPEC.md).
# Referenzpakete: examples/component-packages (A feature-liste, B feature-liste-editor, C zitat-karte),
# Negativ-Pakete: scripts/fixtures/negative. Ein gescripteter Mock-Provider platziert die Blöcke;
# Upload, Paketprüfung, Rechte, Build, Release, Gutenberg (Playwright) und Next sind echt.
#
#   1. Lokaler Validator: Referenzpakete grün, Negativ-Pakete rot (gleicher Code wie der Server)
#   2. Ablehnung: ungültige Pakete → 422 mit Fehlerliste, nichts gespeichert, kein Changeset, kein Build
#   3. Rechte: Vibe-Coder-Admin darf kein Paket mit eigenem Editor hochladen
#   4. A + C hochladen → ein Changeset → übernehmen → Build → Blöcke im Editor gültig, keine doppelten
#      CPT-Einträge, AI platziert die Blöcke, Next rendert (Kinder, Medienfeld, dayjs, Assets)
#   5. B: eigener Editor für die Feature-Liste → bestehende Seite bleibt gültig und rendert unverändert
#   6. Rollback von B stellt den generierten Editor wieder her
#   7. Aufräumen: Komponenten entfernen (Build)
#
# Aufruf: scripts/test-vibe-coder-m7.sh   (Stack per ./build.sh; dauert 15–25 min)
# ============================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$SCRIPT_DIR")"
cd "$ROOT"
set -a; . ./.env; set +a
WP_URL="http://localhost:${WP_PORT:-8888}"
NEXT_URL="http://localhost:${NEXTJS_PORT:-3000}"
MOCK_PORT=18083
MOCK_NAME=npvc-mock-provider-m7
TMP="$(mktemp -d)"
FAILURES=0
SCRIPT="$TMP/script.json"
echo '[]' > "$SCRIPT"
chmod 644 "$SCRIPT"; chmod 755 "$TMP"
BUILD_TIMEOUT=${BUILD_TIMEOUT:-1500}
EXAMPLES="$ROOT/examples/component-packages"
NEGATIVE="$ROOT/scripts/fixtures/negative"

wp() { docker compose exec -T -u www-data wordpress wp "$@" 2>/dev/null | tr -d '\r'; }
ok() { echo "✔ $*"; }
bad() { echo "✖ $*"; FAILURES=$((FAILURES + 1)); }
expect() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (erwartet: $2, ist: $3)"; fi; }
contains() { if grep -qE "$2" <<< "$3"; then ok "$1"; else bad "$1 (erwartet: /$2/, ist: $(echo "$3" | head -c 400))"; fi; }
jq_() { python3 -c "import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1]))" "$1"; }

api() { curl -s -b "$COOKIES" -X "$1" -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json' ${3:+-d "$3"} "$WP_URL/wp-json$2"; }
api_status() { curl -s -o /dev/null -w '%{http_code}' -b "$COOKIES" -X "$1" -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json' ${3:+-d "$3"} "$WP_URL/wp-json$2"; }
upload() { curl -s -w '\n%{http_code}' -b "$COOKIES" -H "X-WP-Nonce: $NONCE" -F "files[]=@$2" "$WP_URL/wp-json/nextpress-vibe/v1/conversations/$1/component-sources"; }
body() { echo "$1" | sed '$d'; }
code() { echo "$1" | tail -1; }
run_chat() {
  local res run
  res=$(api POST "/nextpress-vibe/v1/conversations/$1/runs" "{\"text\":\"$2\",\"sources\":[]}")
  run=$(echo "$res" | jq_ 'd.get("runId","")' 2>/dev/null)
  if [ -z "$run" ]; then echo "START-FEHLER: $res"; return; fi
  curl -s -N --max-time 180 -b "$COOKIES" "$WP_URL/wp-json/nextpress-vibe/v1/runs/$run/events?after=0&_wpnonce=$NONCE"
}
new_conv() { api POST /nextpress-vibe/v1/conversations '{}' | jq_ 'd["id"]'; }
changesets_of() { api GET "/nextpress-vibe/v1/conversations/$1" | jq_ '" ".join(str(c["id"]) for c in d["changesets"].values() if c.get("kind")=="'"$2"'")'; }
wait_changeset() {
  local start status
  start=$(date +%s)
  while :; do
    status=$(api GET "/nextpress-vibe/v1/changesets/$1" | jq_ 'd.get("status")' 2>/dev/null)
    if [ "$status" != "building" ] && [ "$status" != "reverting" ]; then echo "$status"; return; fi
    if [ $(( $(date +%s) - start )) -gt "$BUILD_TIMEOUT" ]; then echo "timeout:$status"; return; fi
    sleep 10
  done
}
build_log() { api GET "/nextpress-vibe/v1/changesets/$1" | jq_ '(d.get("build") or {}).get("log") or d.get("error")' | tail -40; }
registered() { wp eval "echo WP_Block_Type_Registry::get_instance()->is_registered( '$1' ) ? 'ja' : 'nein';"; }
wp_current() { docker compose exec -T wordpress sh -c 'readlink wp-content/nextpress-generated/current || echo none' 2>/dev/null | tr -d '\r'; }
count_sources() { wp eval "global \$wpdb; echo (int) \$wpdb->get_var( 'SELECT COUNT(*) FROM ' . NPVC_Db::table( 'component_sources' ) );"; }
count_cpt() { wp eval "echo count( get_posts( array( 'post_type' => '$1', 'post_status' => 'any', 'numberposts' => -1, 'fields' => 'ids' ) ) );"; }
login() {
  curl -s -c "$3" -o /dev/null "$WP_URL/wp-login.php"
  curl -s -b "$3" -c "$3" -o /dev/null --data-urlencode "log=$1" --data-urlencode "pwd=$2" -d 'wp-submit=Log+In&testcookie=1' "$WP_URL/wp-login.php"
  curl -s -b "$3" "$WP_URL/wp-admin/admin.php?page=nextpress-vibe-coder" | grep -o 'npvcChat = {[^}]*' | grep -o '"nonce":"[a-f0-9]*"' | cut -d'"' -f4
}
make_zip() { # make_zip <ordner> <zip>: Inhalt des Ordners (ohne README.md) als Archiv
  python3 - "$1" "$2" <<'PY'
import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for base, _, files in os.walk(src):
        for name in sorted(files):
            path = os.path.join(base, name)
            z.write(path, os.path.relpath(path, src))
PY
}
# Next-HTML eines Abschnitts ohne Build-abhängige Teile (Asset-Hashes, React-IDs)
section() { python3 -c '
import re, sys
html = sys.stdin.read()
m = re.search(r"<section class=\"np-feature-liste.*?</section>", html, re.S)
s = m.group(0) if m else ""
s = re.sub(r"/_next/static/media/[^\")]+", "ASSET", s)
print(s)'; }

cleanup() {
  docker rm -f "$MOCK_NAME" >/dev/null 2>&1
  for p in ${TEST_PAGES:-}; do wp post delete "$p" --force >/dev/null; done
  wp eval '
    global $wpdb;
    foreach ( array( '"${ADMIN_ID:-0}"', '"${VADMIN_ID:-0}"' ) as $uid ) {
      if ( ! $uid ) { continue; }
      foreach ( $wpdb->get_col( $wpdb->prepare( "SELECT id FROM " . NPVC_Db::table( "changesets" ) . " WHERE user_id = %d", $uid ) ) as $id ) {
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
    foreach ( array( "feature_liste", "feature_eintrag", "zitat_karte" ) as $type ) {
      foreach ( get_posts( array( "post_type" => $type, "post_status" => "any", "numberposts" => -1, "fields" => "ids" ) ) as $p ) { wp_delete_post( $p, true ); }
    }
  ' >/dev/null
  for uid in ${ADMIN_ID:-} ${VADMIN_ID:-}; do docker compose exec -T wordpress wp --allow-root user delete "$uid" --yes >/dev/null 2>&1; done
  wp option delete npvc_settings npvc_api_key npvc_api_key_hint >/dev/null
  [ -n "${BACKUP_SETTINGS:-}" ] && wp option add npvc_settings "$BACKUP_SETTINGS" --format=json --autoload=no >/dev/null
  [ -n "${BACKUP_KEY:-}" ] && wp option add npvc_api_key "$BACKUP_KEY" --autoload=no >/dev/null
  [ -n "${BACKUP_HINT:-}" ] && wp option add npvc_api_key_hint "$BACKUP_HINT" --autoload=no >/dev/null
  if [ -n "${PACKAGES_ADDED:-}" ]; then wp eval 'NPVC_Components::revoke_package( "dayjs" );' >/dev/null; fi
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "--- 0. Vorbereitung"
docker inspect -f '{{.State.Health.Status}}' wp-next-vibe-builder 2>/dev/null | grep -q healthy && ok "vibe-builder läuft (healthy)" || bad "vibe-builder läuft nicht"
for b in feature-liste feature-eintrag zitat-karte; do expect "Vorher: $b nicht registriert" "nein" "$(registered nextpress-block/$b)"; done
BACKUP_SETTINGS=$(wp option get npvc_settings --format=json)
BACKUP_KEY=$(wp option get npvc_api_key)
BACKUP_HINT=$(wp option get npvc_api_key_hint)

MOCK_KEY="sk-mock-$(openssl rand -hex 16)"
docker rm -f "$MOCK_NAME" >/dev/null 2>&1
docker run -d --rm --name "$MOCK_NAME" --network wp-next-app_wp-next-network \
  -v "$ROOT/services/vibe-agent/test/mock-provider.ts:/mock/mock-provider.ts:ro" \
  -v "$SCRIPT:/mock/script.json:ro" \
  node:24-alpine node /mock/mock-provider.ts "$MOCK_PORT" "$MOCK_KEY" /mock/script.json >/dev/null
wp eval "update_option( 'npvc_settings', array( 'provider_type' => 'openai-compatible', 'base_url' => 'http://$MOCK_NAME:$MOCK_PORT/v1', 'model' => 'mock-model', 'vision_model' => '' ), false ); NPVC_Settings::store_api_key( '$MOCK_KEY' );" >/dev/null

STAMP=$(date +%s)
ADMIN_LOGIN="admin-m7-$STAMP"; ADMIN_PASS="$(openssl rand -hex 16)"
ADMIN_ID=$(docker compose exec -T wordpress wp --allow-root user create "$ADMIN_LOGIN" "$ADMIN_LOGIN@example.invalid" --role=administrator --user_pass="$ADMIN_PASS" --porcelain 2>/dev/null | tr -d '\r')
VADMIN_LOGIN="vadmin-m7-$STAMP"; VADMIN_PASS="$(openssl rand -hex 16)"
VADMIN_ID=$(docker compose exec -T wordpress wp --allow-root user create "$VADMIN_LOGIN" "$VADMIN_LOGIN@example.invalid" --role=vibe_coder_admin --user_pass="$VADMIN_PASS" --porcelain 2>/dev/null | tr -d '\r')
ADMIN_NONCE=$(login "$ADMIN_LOGIN" "$ADMIN_PASS" "$TMP/admin-cookies")
VADMIN_NONCE=$(login "$VADMIN_LOGIN" "$VADMIN_PASS" "$TMP/vadmin-cookies")
[ -n "$ADMIN_NONCE" ] && ok "Login als Administrator" || bad "keine Nonce (Administrator)"
[ -n "$VADMIN_NONCE" ] && ok "Login als Vibe-Coder-Admin" || bad "keine Nonce (Vibe-Coder-Admin)"
as_admin() { COOKIES="$TMP/admin-cookies"; NONCE="$ADMIN_NONCE"; }
as_vadmin() { COOKIES="$TMP/vadmin-cookies"; NONCE="$VADMIN_NONCE"; }

if ! wp option get npvc_packages --format=json | grep -q '"dayjs"'; then
  R=$(wp eval "\$r = NPVC_Components::approve_package( 'dayjs', '1.11.13', $ADMIN_ID ); echo is_wp_error( \$r ) ? \$r->get_error_message() : 'ok';")
  expect "dayjs@1.11.13 freigegeben (Abhängigkeit von Paket A)" "ok" "$R"
  PACKAGES_ADDED=1
fi

for p in feature-liste feature-liste-editor zitat-karte; do make_zip "$EXAMPLES/$p" "$TMP/$p.zip"; done
for p in ohne-vertrag vertrag-verletzt; do make_zip "$NEGATIVE/$p" "$TMP/neg-$p.zip"; done

echo "--- 1. Lokaler Validator (npm run vibe:validate)"
if [ -d wp-next-app/node_modules/typescript ] && [ -d tools/nextpress-gen/node_modules ] && [ -d services/vibe-builder/node_modules ]; then
  validate() { npm run -s vibe:validate -- "$@" --json >/dev/null 2>&1; echo $?; }
  expect "A gültig" "0" "$(validate "$EXAMPLES/feature-liste" --approved dayjs@1.11.13)"
  expect "B gültig (mit Snapshot)" "0" "$(validate "$EXAMPLES/feature-liste-editor" --snapshot "$EXAMPLES/snapshot-mit-feature-liste.json")"
  expect "C gültig (Zip)" "0" "$(validate "$TMP/zitat-karte.zip")"
  expect "Negativ ohne Vertrag abgelehnt" "1" "$(validate "$NEGATIVE/ohne-vertrag")"
  expect "Negativ mit Vertragsverletzungen abgelehnt" "1" "$(validate "$NEGATIVE/vertrag-verletzt")"
else
  echo "  (übersprungen: npm run vibe:setup fehlt)"
fi

echo "--- 2. Ungültige Pakete werden abgelehnt, nichts wird integriert"
as_admin
W0=$(wp_current)
SOURCES0=$(count_sources)
CONVN=$(new_conv)
R=$(upload "$CONVN" "$TMP/neg-ohne-vertrag.zip")
expect "Archiv ohne Manifest mit Editor-Code: 422" "422" "$(code "$R")"
RULES=$(body "$R" | jq_ '" ".join(sorted({p["rule"] for p in d["data"]["problems"] if p["severity"]=="error"}))')
for rule in package-manifest-missing import import-missing editor-import-missing editor-own-helper tsc; do
  contains "Fehlerliste enthält $rule" "(^| )$rule( |$)" "$RULES"
done
contains "Fehler mit Datei und Zeile" "GutenbergBlock/karten-block/hooks/useCptSync.js:13 editor-own-helper" "$(body "$R" | jq_ '"\n".join(p["file"] + ":" + str(p["line"]) + " " + p["rule"] for p in d["data"]["problems"])')"
R=$(upload "$CONVN" "$TMP/neg-vertrag-verletzt.zip")
expect "Paket mit Vertragsverletzungen: 422" "422" "$(code "$R")"
RULES=$(body "$R" | jq_ '" ".join(sorted({p["rule"] for p in d["data"]["problems"] if p["severity"]=="error"}))')
for rule in composer-save composer-token composer-meta editor-network editor-foreign-url dependency-version; do
  contains "Fehlerliste enthält $rule" "(^| )$rule( |$)" "$RULES"
done
expect "Keine Quelle gespeichert" "$SOURCES0" "$(count_sources)"
expect "Kein Changeset angelegt" "" "$(changesets_of "$CONVN" code | xargs)"
NOTES=$(api GET "/nextpress-vibe/v1/conversations/$CONVN" | jq_ 'sum(1 for m in d["messages"] for p in m.get("parts",[]) if p.get("type")=="package_check" and not p.get("ok"))')
expect "Fehlerliste steht im Chat-Verlauf (2 Prüfungen)" "2" "$NOTES"
expect "Kein Build gestartet (Release unverändert)" "$W0" "$(wp_current)"

echo "--- 3. Rechte: Vibe-Coder-Admin"
as_vadmin
CONVV=$(new_conv)
R=$(upload "$CONVV" "$TMP/zitat-karte.zip")
expect "Paket mit eigenem Editor (C) als Vibe-Coder-Admin: 403" "403" "$(code "$R")"
contains "Meldung nennt Administratoren" "nur Administratoren" "$(body "$R")"
expect "Keine Quelle gespeichert" "$SOURCES0" "$(count_sources)"

echo "--- 4. A + C hochladen, übernehmen, bauen"
as_admin
CONV=$(new_conv)
R=$(upload "$CONV" "$TMP/feature-liste.zip")
expect "Paket A angenommen (201)" "201" "$(code "$R")"
expect "Paket A: Variante und Komponenten" "A feature-eintrag,feature-liste" "$(body "$R" | jq_ 'd["package"]["variant"] + " " + ",".join(sorted(c["slug"] for c in d["package"]["components"]))')"
R=$(upload "$CONV" "$TMP/zitat-karte.zip")
expect "Paket C angenommen (201)" "201" "$(code "$R")"
CS=$(changesets_of "$CONV" code | xargs)
SUM=$(api GET "/nextpress-vibe/v1/changesets/$CS")
expect "Ein Changeset mit drei Komponenten" "3" "$(echo "$SUM" | jq_ 'len(d["items"])')"
contains "Zusammenfassung: geprüftes Paket" "Komponenten-Paket, Variante C" "$SUM"
contains "Zusammenfassung warnt vor eigenem Gutenberg-Code" "eigenen Gutenberg-Code" "$SUM"
as_vadmin
expect "Übernehmen als Vibe-Coder-Admin abgelehnt" "403" "$(api_status POST "/nextpress-vibe/v1/changesets/$CS/apply")"
as_admin
expect "Übernehmen startet den Build" "building" "$(api POST "/nextpress-vibe/v1/changesets/$CS/apply" | jq_ 'd.get("status")')"
T0=$(date +%s)
S=$(wait_changeset "$CS"); expect "Build A + C erfolgreich" "applied" "$S"
echo "  (Build-Dauer: $(( $(date +%s) - T0 )) s)"
[ "$S" = "applied" ] || echo "  Build-Log: $(build_log "$CS")"
W1=$(wp_current)
for b in feature-liste feature-eintrag zitat-karte; do expect "$b registriert" "ja" "$(registered nextpress-block/$b)"; done
expect "Registry: Editor generiert (A) bzw. eigener Editor (C)" "manifest custom" "$(wp eval '$r = NextPress_Component_Registry::instance(); echo $r->get_by_slug( "feature-liste" )["editor"], " ", $r->get_by_slug( "zitat-karte" )["editor"];')"
REPO=$(docker compose exec -T vibe-builder sh -c 'cd /data/repo && ls components/zitat-karte/src components/zitat-karte/src/editor' 2>/dev/null | tr -d '\r' | xargs)
contains "Paketdateien ohne Präfix im Komponenten-Repo" "ZitatKarte.tsx.*mapZitatKarte.tsx.*save.js" "$REPO"

echo "--- 4b. AI platziert die Blöcke, Next rendert sie"
IMG="$WP_URL/wp-includes/images/w-logo-blue.png"
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__content_create","arguments":{"title":"Pakete M7-$STAMP","status":"publish","blocks":[
   {"block":"nextpress-block/feature-liste","fields":{"liste_titel":"Unsere Stärken M7","liste_intro":"Intro M7","stand_datum":"2026-03-01"},"children":[
     {"block":"nextpress-block/feature-eintrag","fields":{"eintrag_titel":"Schnell-M7","eintrag_text":"Text eins","eintrag_bild":"$IMG"}},
     {"block":"nextpress-block/feature-eintrag","fields":{"eintrag_titel":"Sicher-M7","eintrag_text":"Text zwei"}}]},
   {"block":"nextpress-block/zitat-karte","fields":{"zitat_text":"Zitat aus dem Paket M7","zitat_autor":"Alex Muster","zitat_rolle":"Test","akzent":"muted"}}]}}]},
 {"text":"Seite vorbereitet."}
]
JSON
CONV2=$(new_conv)
run_chat "$CONV2" "Leg eine Seite mit Feature-Liste und Zitat an" | grep -q '"status":"done"' && ok "Run beendet" || bad "Run mit Paket-Blöcken"
CS2=$(changesets_of "$CONV2" content | xargs)
expect "Seite übernommen" "applied" "$(api POST "/nextpress-vibe/v1/changesets/$CS2/apply" | jq_ 'd.get("status")')"
PAGE=$(wp eval "foreach ( NPVC_Changesets::ops( $CS2 ) as \$o ) { if ( 'post.create' === \$o['op'] ) { echo \$o['target_id']; } }")
TEST_PAGES="$PAGE"
SLUG=$(wp post get "$PAGE" --field=post_name)
sleep 2
HTML=$(curl -s "$NEXT_URL/$SLUG/")
FLAT=$(echo "$HTML" | tr -d '\n')
contains "Next rendert Feature-Liste mit Kindern" "Unsere Stärken M7.*Schnell-M7.*Sicher-M7" "$FLAT"
contains "Medienfeld gerendert" "w-logo-blue.png" "$FLAT"
contains "Freigegebenes Paket (dayjs) formatiert das Datum" "Stand: (<!-- -->)?1\. März 2026" "$FLAT"
contains "Asset aus dem Paket (SVG) eingebunden" "/_next/static/media/muster" "$FLAT"
contains "Zitat-Karte (Mapper) gerendert" "np-zitat-karte.*Zitat aus dem Paket M7.*Alex Muster" "$FLAT"
contains "Zitat-Karte: Akzent aus dem Feld" "bg-muted" "$FLAT"
SECTION_BEFORE=$(echo "$HTML" | section)

CPT_BEFORE="$(count_cpt feature_liste)/$(count_cpt feature_eintrag)/$(count_cpt zitat_karte)"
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
    return { total: all.length, invalid: all.filter((b) => !b.isValid).map((b) => b.name), names: [...new Set(all.map((b) => b.name))].sort() };
  });
  result.classes = [];
  for (let i = 0; i < 20; i++) {
    for (const frame of page.frames()) {
      const found = await frame.evaluate((selectors) => selectors.filter((s) => document.querySelector(s)), JSON.parse(process.env.SELECTORS)).catch(() => []);
      result.classes.push(...found);
    }
    result.classes = [...new Set(result.classes)];
    if (result.classes.length) break;
    await page.waitForTimeout(1000);
  }
  // Länger warten als der Debounce von useCptSync (3 s): Öffnen darf keine CPT-Einträge anlegen.
  await page.waitForTimeout(6000);
  console.log(JSON.stringify(result));
  await browser.close();
})().catch((e) => { console.log(JSON.stringify({ error: e.message })); process.exit(0); });
JS
editor() { PW="$ROOT/nextpress_vibe_coder/node_modules/playwright" WP="$WP_URL" USER_NAME="$ADMIN_LOGIN" USER_PASS="$ADMIN_PASS" POST="$PAGE" SELECTORS="$1" node "$TMP/editor.cjs" 2>/dev/null; }
HAS_PW=0; [ -d nextpress_vibe_coder/node_modules/playwright ] && HAS_PW=1
if [ "$HAS_PW" = 1 ]; then
  E=$(editor '[".np-zitat-karte-editor",".np-feature-liste-editor",".np-manifest-block"]')
  contains "Gutenberg: AI-Markup gültig (keine ungültigen Blöcke)" '"invalid":\[\]' "$E"
  contains "Gutenberg: eigener Editor von C aktiv" 'np-zitat-karte-editor' "$E"
  contains "Gutenberg: generierter Editor von A aktiv" 'np-manifest-block' "$E"
  expect "Öffnen im Editor legt keine CPT-Einträge an" "$CPT_BEFORE" "$(count_cpt feature_liste)/$(count_cpt feature_eintrag)/$(count_cpt zitat_karte)"
else
  echo "  (Gutenberg-Prüfung übersprungen: Playwright fehlt)"
fi

echo "--- 5. Variante B: eigener Editor für die Feature-Liste"
CONVB=$(new_conv)
R=$(upload "$CONVB" "$TMP/feature-liste-editor.zip")
expect "Paket B angenommen (201)" "201" "$(code "$R")"
expect "Paket B: Update von feature-liste" "B feature-liste True" "$(body "$R" | jq_ 'd["package"]["variant"] + " " + d["package"]["components"][0]["slug"] + " " + str(d["package"]["components"][0]["update"])')"
CSB=$(changesets_of "$CONVB" code | xargs)
contains "Zusammenfassung: Editor wird ersetzt" "Der eigene Editor ersetzt den bisherigen Editor" "$(api GET "/nextpress-vibe/v1/changesets/$CSB")"
expect "Übernehmen startet den Build" "building" "$(api POST "/nextpress-vibe/v1/changesets/$CSB/apply" | jq_ 'd.get("status")')"
S=$(wait_changeset "$CSB"); expect "Build B erfolgreich" "applied" "$S"
[ "$S" = "applied" ] || echo "  Build-Log: $(build_log "$CSB")"
expect "Registry: feature-liste hat jetzt den eigenen Editor" "custom" "$(wp eval 'echo NextPress_Component_Registry::instance()->get_by_slug( "feature-liste" )["editor"];')"
REPO=$(docker compose exec -T vibe-builder sh -c 'cd /data/repo && ls components/feature-liste/src components/feature-liste/src/editor' 2>/dev/null | tr -d '\r' | xargs)
contains "Next-Dateien von A bleiben, Editor kommt dazu" "FeatureListe.tsx.*assets.*edit.js" "$REPO"
sleep 2
HTML=$(curl -s "$NEXT_URL/$SLUG/")
expect "Bestehende Seite rendert unverändert" "$SECTION_BEFORE" "$(echo "$HTML" | section)"
if [ "$HAS_PW" = 1 ]; then
  CPT_BEFORE="$(count_cpt feature_liste)/$(count_cpt feature_eintrag)/$(count_cpt zitat_karte)"
  E=$(editor '[".np-feature-liste-editor"]')
  contains "Gutenberg: bestehende Seite nach dem Editor-Wechsel gültig" '"invalid":\[\]' "$E"
  contains "Gutenberg: neuer Editor von B aktiv" 'np-feature-liste-editor' "$E"
  expect "Neuer Editor legt beim Öffnen keine CPT-Einträge an" "$CPT_BEFORE" "$(count_cpt feature_liste)/$(count_cpt feature_eintrag)/$(count_cpt zitat_karte)"
fi

echo "--- 6. Rollback von B"
expect "Rückgängig startet Rollback" "reverting" "$(api POST "/nextpress-vibe/v1/changesets/$CSB/revert" | jq_ 'd.get("status")')"
S=$(wait_changeset "$CSB"); expect "Rollback erfolgreich" "reverted" "$S"
expect "Registry: wieder generierter Editor" "manifest" "$(wp eval 'echo NextPress_Component_Registry::instance()->get_by_slug( "feature-liste" )["editor"];')"
expect "WP-Release wieder wie nach A + C" "$W1" "$(wp_current)"
REPO=$(docker compose exec -T vibe-builder sh -c 'cd /data/repo && ls components/feature-liste/src' 2>/dev/null | tr -d '\r' | xargs)
echo "$REPO" | grep -q editor && bad "Editor-Ordner nach Rollback noch im Repo" || ok "Komponenten-Repo ohne den Editor von B"
HTML=$(curl -s "$NEXT_URL/$SLUG/")
expect "Seite rendert nach dem Rollback unverändert" "$SECTION_BEFORE" "$(echo "$HTML" | section)"
if [ "$HAS_PW" = 1 ]; then
  E=$(editor '[".np-feature-liste-editor",".np-manifest-block"]')
  contains "Gutenberg: nach Rollback gültig" '"invalid":\[\]' "$E"
  contains "Gutenberg: generierter Editor wieder aktiv" 'np-manifest-block' "$E"
  echo "$E" | grep -q 'np-feature-liste-editor' && bad "Editor von B nach Rollback noch aktiv" || ok "Editor von B nach Rollback nicht mehr aktiv"
fi

echo "--- 7. Aufräumen: Komponenten entfernen"
wp post delete "$PAGE" --force >/dev/null; TEST_PAGES=""
wp eval 'foreach ( array( "feature_liste", "feature_eintrag", "zitat_karte" ) as $t ) { foreach ( get_posts( array( "post_type" => $t, "post_status" => "any", "numberposts" => -1, "fields" => "ids" ) ) as $p ) { wp_delete_post( $p, true ); } }' >/dev/null
cat > "$SCRIPT" <<'JSON'
[
 {"toolCalls":[{"name":"nextpress_vibe__component_remove","arguments":{"slug":"feature-liste"}},
               {"name":"nextpress_vibe__component_remove","arguments":{"slug":"feature-eintrag"}},
               {"name":"nextpress_vibe__component_remove","arguments":{"slug":"zitat-karte"}}]},
 {"text":"Entfernen vorbereitet."}
]
JSON
CONV3=$(new_conv)
run_chat "$CONV3" "Entferne die Testkomponenten wieder" >/dev/null
CS3=$(changesets_of "$CONV3" code | xargs)
if [ -n "$CS3" ]; then
  api POST "/nextpress-vibe/v1/changesets/$CS3/apply" >/dev/null
  expect "Entfernen gebaut" "applied" "$(wait_changeset "$CS3")"
  for b in feature-liste feature-eintrag zitat-karte; do expect "$b danach nicht mehr registriert" "nein" "$(registered nextpress-block/$b)"; done
else
  bad "Entfernen nicht vorgeschlagen"
fi

echo
if [ "$FAILURES" -eq 0 ]; then echo "Alle Prüfungen bestanden"; else echo "$FAILURES Prüfung(en) fehlgeschlagen"; fi
exit "$FAILURES"
