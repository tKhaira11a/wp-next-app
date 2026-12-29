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
# Live-Test M6: Komponenten mit eigenem Gutenberg-Block-Code (manifest.block).
# Fixture: scripts/fixtures/custom-block (Eltern- und Kind-Block mit SCSS, gemeinsamer Hook,
# Next-Komponente). Ein gescripteter Mock-Provider spielt die Tool-Aufrufe ab; Upload, Analyse,
# Rechteprüfung, Build mit @wordpress/scripts, Release, Gutenberg und Next sind echt.
#
#   1. Rechte: Vibe-Coder-Admin (ohne unfiltered_html) und AI-geschriebener Block-Code abgelehnt
#   2. Administrator: Zip hochladen, beide Blöcke vorschlagen, übernehmen, Build
#   3. Ergebnis: Blöcke registriert, SCSS kompiliert, eigener Editor-Code im Gutenberg aktiv
#   4. AI platziert den Block, Next rendert ihn
#   5. Aufräumen: Komponenten wieder entfernen (zweiter Build)
#
# Aufruf: scripts/test-vibe-coder-m6.sh   (Stack per ./build.sh; dauert 5–10 min)
# ============================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$SCRIPT_DIR")"
cd "$ROOT"
set -a; . ./.env; set +a
WP_URL="http://localhost:${WP_PORT:-8888}"
NEXT_URL="http://localhost:${NEXTJS_PORT:-3000}"
MOCK_PORT=18082
TMP="$(mktemp -d)"
FAILURES=0
SCRIPT="$TMP/script.json"
echo '[]' > "$SCRIPT"
chmod 644 "$SCRIPT"; chmod 755 "$TMP"
BUILD_TIMEOUT=${BUILD_TIMEOUT:-1500}
FIXTURE="$ROOT/scripts/fixtures/custom-block"

wp() { docker compose exec -T -u www-data wordpress wp "$@" 2>/dev/null | tr -d '\r'; }
ok() { echo "✔ $*"; }
bad() { echo "✖ $*"; FAILURES=$((FAILURES + 1)); }
expect() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (erwartet: $2, ist: $3)"; fi; }
contains() { if echo "$3" | grep -qE "$2"; then ok "$1"; else bad "$1 (erwartet: /$2/, ist: $(echo "$3" | head -c 300))"; fi; }
jq_() { python3 -c "import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1]))" "$1"; }

# REST als eingeloggter User; COOKIES/NONCE wählen den User
api() { curl -s -b "$COOKIES" -X "$1" -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json' ${3:+-d "$3"} "$WP_URL/wp-json$2"; }
api_status() { curl -s -o /dev/null -w '%{http_code}' -b "$COOKIES" -X "$1" -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json' ${3:+-d "$3"} "$WP_URL/wp-json$2"; }
upload() { curl -s -b "$COOKIES" -H "X-WP-Nonce: $NONCE" -F "files[]=@$2" "$WP_URL/wp-json/nextpress-vibe/v1/conversations/$1/component-sources"; }
run_chat() { # run_chat <conversation> <text> [sources-json]
  local res run
  res=$(api POST "/nextpress-vibe/v1/conversations/$1/runs" "{\"text\":\"$2\",\"sources\":${3:-[]}}")
  run=$(echo "$res" | jq_ 'd.get("runId","")' 2>/dev/null)
  if [ -z "$run" ]; then echo "START-FEHLER: $res"; return; fi
  curl -s -N --max-time 120 -b "$COOKIES" "$WP_URL/wp-json/nextpress-vibe/v1/runs/$run/events?after=0&_wpnonce=$NONCE"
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
tool_results() { wp eval "global \$wpdb; foreach ( \$wpdb->get_col( \$wpdb->prepare( 'SELECT content FROM ' . NPVC_Db::table( 'messages' ) . \" WHERE conversation_id = %d AND role = 'tool' ORDER BY id\", $1 ) ) as \$c ) { echo substr( (string) \$c, 0, 6000 ), \"\n\"; }"; }
registered() { wp eval "echo WP_Block_Type_Registry::get_instance()->is_registered( '$1' ) ? 'ja' : 'nein';"; }
wp_current() { docker compose exec -T wordpress sh -c 'readlink wp-content/nextpress-generated/current || echo none' 2>/dev/null | tr -d '\r'; }
manifest() { python3 -c "import json,sys; print(json.dumps(json.load(open(sys.argv[1]))))" "$FIXTURE/manifests/$1.json"; }
login() { # login <user> <pass> <cookiefile> → Nonce
  curl -s -c "$3" -o /dev/null "$WP_URL/wp-login.php"
  curl -s -b "$3" -c "$3" -o /dev/null --data-urlencode "log=$1" --data-urlencode "pwd=$2" -d 'wp-submit=Log+In&testcookie=1' "$WP_URL/wp-login.php"
  curl -s -b "$3" "$WP_URL/wp-admin/admin.php?page=nextpress-vibe-coder" | grep -o 'npvcChat = {[^}]*' | grep -o '"nonce":"[a-f0-9]*"' | cut -d'"' -f4
}

cleanup() {
  docker rm -f npvc-mock-provider-m6 >/dev/null 2>&1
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
    foreach ( array( "skill_list", "skill_item" ) as $type ) {
      foreach ( get_posts( array( "post_type" => $type, "post_status" => "any", "numberposts" => -1, "fields" => "ids" ) ) as $p ) { wp_delete_post( $p, true ); }
    }
  ' >/dev/null
  for uid in ${ADMIN_ID:-} ${VADMIN_ID:-}; do docker compose exec -T wordpress wp --allow-root user delete "$uid" --yes >/dev/null 2>&1; done
  wp option delete npvc_settings npvc_api_key npvc_api_key_hint >/dev/null
  [ -n "${BACKUP_SETTINGS:-}" ] && wp option add npvc_settings "$BACKUP_SETTINGS" --format=json --autoload=no >/dev/null
  [ -n "${BACKUP_KEY:-}" ] && wp option add npvc_api_key "$BACKUP_KEY" --autoload=no >/dev/null
  [ -n "${BACKUP_HINT:-}" ] && wp option add npvc_api_key_hint "$BACKUP_HINT" --autoload=no >/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "--- 0. Vorbereitung"
BACKUP_SETTINGS=$(wp option get npvc_settings --format=json)
BACKUP_KEY=$(wp option get npvc_api_key)
BACKUP_HINT=$(wp option get npvc_api_key_hint)
docker inspect -f '{{.State.Health.Status}}' wp-next-vibe-builder 2>/dev/null | grep -q healthy && ok "vibe-builder läuft (healthy)" || bad "vibe-builder läuft nicht"
expect "Vorher: Testblock nicht registriert" "nein" "$(registered nextpress-block/skill-list)"

MOCK_KEY="sk-mock-$(openssl rand -hex 16)"
docker rm -f npvc-mock-provider-m6 >/dev/null 2>&1
docker run -d --rm --name npvc-mock-provider-m6 --network wp-next-app_wp-next-network \
  -v "$ROOT/services/vibe-agent/test/mock-provider.ts:/mock/mock-provider.ts:ro" \
  -v "$SCRIPT:/mock/script.json:ro" \
  node:24-alpine node /mock/mock-provider.ts "$MOCK_PORT" "$MOCK_KEY" /mock/script.json >/dev/null
wp eval "update_option( 'npvc_settings', array( 'provider_type' => 'openai-compatible', 'base_url' => 'http://npvc-mock-provider-m6:$MOCK_PORT/v1', 'model' => 'mock-model', 'vision_model' => '' ), false ); NPVC_Settings::store_api_key( '$MOCK_KEY' );" >/dev/null

STAMP=$(date +%s)
ADMIN_LOGIN="admin-m6-$STAMP"; ADMIN_PASS="$(openssl rand -hex 16)"
ADMIN_ID=$(docker compose exec -T wordpress wp --allow-root user create "$ADMIN_LOGIN" "$ADMIN_LOGIN@example.invalid" --role=administrator --user_pass="$ADMIN_PASS" --porcelain 2>/dev/null | tr -d '\r')
VADMIN_LOGIN="vadmin-m6-$STAMP"; VADMIN_PASS="$(openssl rand -hex 16)"
VADMIN_ID=$(docker compose exec -T wordpress wp --allow-root user create "$VADMIN_LOGIN" "$VADMIN_LOGIN@example.invalid" --role=vibe_coder_admin --user_pass="$VADMIN_PASS" --porcelain 2>/dev/null | tr -d '\r')
ADMIN_NONCE=$(login "$ADMIN_LOGIN" "$ADMIN_PASS" "$TMP/admin-cookies")
VADMIN_NONCE=$(login "$VADMIN_LOGIN" "$VADMIN_PASS" "$TMP/vadmin-cookies")
[ -n "$ADMIN_NONCE" ] && ok "Login als Administrator" || bad "keine Nonce (Administrator)"
[ -n "$VADMIN_NONCE" ] && ok "Login als Vibe-Coder-Admin" || bad "keine Nonce (Vibe-Coder-Admin)"
as_admin() { COOKIES="$TMP/admin-cookies"; NONCE="$ADMIN_NONCE"; }
as_vadmin() { COOKIES="$TMP/vadmin-cookies"; NONCE="$VADMIN_NONCE"; }

ZIP="$TMP/Skill-Liste.zip"
python3 - "$FIXTURE" "$ZIP" <<'PY'
import os, sys, zipfile
src, out = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
    for base, _, files in os.walk(os.path.join(src, "Skill-Liste")):
        for name in sorted(files):
            path = os.path.join(base, name)
            z.write(path, os.path.relpath(path, src))
PY
[ -s "$ZIP" ] && ok "Test-Archiv gebaut (Skill-Liste/GutenbergBlock + NextjsAppComponenten, mit SCSS)" || bad "Archiv fehlt"

echo "--- 1. Rechte"
as_vadmin
CONV0=$(new_conv)
UP0=$(upload "$CONV0" "$ZIP")
SRC0=$(echo "$UP0" | jq_ 'd.get("sourceId","")')
[ -n "$SRC0" ] && ok "Upload mit .scss angenommen (Quelle $SRC0)" || bad "Upload: $(echo "$UP0" | head -c 300)"
expect "Analyse erkennt beide Blöcke" "GutenbergBlock/skill-item GutenbergBlock/skill-list" "$(echo "$UP0" | jq_ '" ".join(b["dir"] for b in d["analysis"]["blocks"])')"
expect "Analyse ohne Probleme (Editor-Code nicht nach Next-Regeln geprüft)" "True" "$(echo "$UP0" | jq_ 'd["analysis"]["ok"]')"
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__component_propose","arguments":{"source_id":$SRC0,"manifest":$(manifest skill-list)}}]},
 {"text":"Das ging nicht."}
]
JSON
run_chat "$CONV0" "Stell die Skill-Liste bereit" "[$SRC0]" >/dev/null
contains "Vibe-Coder-Admin: Vorschlag abgelehnt (nur Administratoren)" "nur Administratoren" "$(tool_results "$CONV0")"
expect "Vibe-Coder-Admin: kein Changeset" "" "$(changesets_of "$CONV0" code | xargs)"

as_admin
CONV1=$(new_conv)
FILES=$(python3 - "$FIXTURE/Skill-Liste" <<'PY'
import json, os, sys
root = sys.argv[1]
out = []
for base, _, files in os.walk(root):
    for name in sorted(files):
        path = os.path.join(base, name)
        out.append({"path": os.path.relpath(path, root), "content": open(path, encoding="utf8").read()})
print(json.dumps(out))
PY
)
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__component_write","arguments":{"name":"Skill-Liste (AI)","files":$FILES}}]},
 {"text":"Code geschrieben."}
]
JSON
run_chat "$CONV1" "Schreib mir einen eigenen Block" >/dev/null
AI_SRC=$(wp eval "global \$wpdb; echo (int) \$wpdb->get_var( \$wpdb->prepare( 'SELECT id FROM ' . NPVC_Db::table( 'component_sources' ) . \" WHERE conversation_id = %d AND kind = 'ai' ORDER BY id DESC LIMIT 1\", $CONV1 ) );")
if [ -n "$AI_SRC" ] && [ "$AI_SRC" != "0" ]; then
  CONV1B=$(new_conv)
  wp eval "global \$wpdb; \$wpdb->update( NPVC_Db::table( 'component_sources' ), array( 'conversation_id' => $CONV1B ), array( 'id' => $AI_SRC ) );" >/dev/null
  cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__component_propose","arguments":{"source_id":$AI_SRC,"manifest":$(manifest skill-list)}}]},
 {"text":"Das ging nicht."}
]
JSON
  run_chat "$CONV1B" "Stell ihn bereit" >/dev/null
  contains "AI-geschriebener Block-Code abgelehnt (nur aus Upload)" "nur aus einem Upload" "$(tool_results "$CONV1B")"
  expect "AI-geschriebener Block-Code: kein Changeset" "" "$(changesets_of "$CONV1B" code | xargs)"
else
  bad "component-write hat keine AI-Quelle angelegt: $(tool_results "$CONV1" | head -c 400)"
fi

echo "--- 2. Administrator: hochladen, vorschlagen, übernehmen"
CONV=$(new_conv)
UP=$(upload "$CONV" "$ZIP")
SRC=$(echo "$UP" | jq_ 'd.get("sourceId","")')
[ -n "$SRC" ] && ok "Upload als Administrator (Quelle $SRC)" || bad "Upload: $(echo "$UP" | head -c 300)"
DRAFTS=$(wp eval "echo wp_json_encode( NPVC_Components::source( $SRC )['analysis']['draftManifests'] );")
expect "Manifest-Entwürfe je Block" "skill-item skill-list" "$(echo "$DRAFTS" | jq_ '" ".join(sorted(m["slug"] for m in d))')"
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__component_analyze","arguments":{"source_id":$SRC}}]},
 {"toolCalls":[{"name":"nextpress_vibe__component_propose","arguments":{"source_id":$SRC,"manifest":$(manifest skill-list)}}]},
 {"toolCalls":[{"name":"nextpress_vibe__component_propose","arguments":{"source_id":$SRC,"manifests":[$(manifest skill-list),$(manifest skill-item)]}}]},
 {"text":"Beide Blöcke sind vorbereitet. Klicke auf Übernehmen."}
]
JSON
run_chat "$CONV" "Stell die Skill-Liste mit ihrem eigenen Block bereit" "[$SRC]" | grep -q '"type":"end","status":"done"' && ok "Chat-Run beendet" || bad "Chat-Run"
RESULTS=$(tool_results "$CONV")
contains "Analyse nennt den eigenen Block-Code" "own Gutenberg block code" "$RESULTS"
contains "Eltern-Block allein abgelehnt, mit Hinweis auf gemeinsamen Vorschlag" "must be proposed together" "$RESULTS"
CS=$(changesets_of "$CONV" code | xargs)
SUM=$(api GET "/nextpress-vibe/v1/changesets/$CS")
expect "Changeset mit beiden Komponenten" "2" "$(echo "$SUM" | jq_ 'len(d["items"])')"
contains "Zusammenfassung warnt vor eigenem Gutenberg-Code" "eigenen Gutenberg-Code" "$SUM"
as_vadmin
expect "Übernehmen als Vibe-Coder-Admin abgelehnt" "403" "$(api_status POST "/nextpress-vibe/v1/changesets/$CS/apply")"
as_admin
W0=$(wp_current)
expect "Übernehmen als Administrator startet den Build" "building" "$(api POST "/nextpress-vibe/v1/changesets/$CS/apply" | jq_ 'd.get("status")')"
T0=$(date +%s)
expect "Build erfolgreich" "applied" "$(wait_changeset "$CS")"
echo "  (Build-Dauer: $(( $(date +%s) - T0 )) s)"
BUILD=$(api GET "/nextpress-vibe/v1/changesets/$CS")
[ "$(echo "$BUILD" | jq_ 'd["build"]["status"]')" = "succeeded" ] || echo "  Build-Log: $(echo "$BUILD" | jq_ 'd["build"]["log"]' | tail -40)"

echo "--- 3. Ergebnis im WordPress"
W1=$(wp_current); REL="$(basename "$W1")"
[ "$W1" != "$W0" ] && ok "WP-Blöcke aus neuem Release ($REL)" || bad "WP-Release unverändert"
expect "Eltern-Block registriert" "ja" "$(registered nextpress-block/skill-list)"
expect "Kind-Block registriert" "ja" "$(registered nextpress-block/skill-item)"
expect "Registry: eigener Editor, Block im Unterordner" "custom build/generated/skill-list/skill-list" "$(wp eval '$c = NextPress_Component_Registry::instance()->get_by_slug( "skill-list" ); echo $c["editor"], " ", $c["blockDir"];')"
BASE="$WP_URL/wp-content/nextpress-generated/releases/$REL/build/generated/skill-list/skill-list"
expect "Editor-Skript per HTTP" "200" "$(curl -s -o /dev/null -w '%{http_code}' "$BASE/index.js")"
CSS=$(curl -s "$BASE/index.css")
contains "SCSS kompiliert (Variable aufgelöst)" "border:2px dashed #2b6cb0" "$CSS"
contains "SCSS kompiliert (Verschachtelung aufgelöst)" "\.np-skill-list-editor__marker" "$CSS"
echo "$CSS" | grep -q '\$np-skill-accent' && bad "SCSS-Variable roh im CSS" || ok "keine SCSS-Syntax im ausgelieferten CSS"
docker compose exec -T wordpress sh -c 'find wp-content/nextpress-generated -name "*.php" -o -name "*.scss" | wc -l' 2>/dev/null | tr -d '\r' | grep -qx 0 && ok "Keine PHP-/SCSS-Quellen im Release-Volume" || bad "PHP/SCSS im Release-Volume"
expect "Meta-Feld tagId (extraMeta) per REST registriert" "string" "$(wp eval 'echo get_registered_meta_keys( "post", "skill_list" )["tagId"]["type"] ?? "fehlt";')"

echo "--- 4. AI platziert den Block, Next rendert ihn"
PAGE_TITLE="Skills M6-$STAMP"
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__content_create","arguments":{"title":"$PAGE_TITLE","status":"publish","blocks":[
   {"block":"nextpress-block/skill-list","fields":{"list_title":"Meine Skills M6"},"children":[
     {"block":"nextpress-block/skill-item","fields":{"skill_name":"TypeScript-M6","skill_level":90}},
     {"block":"nextpress-block/skill-item","fields":{"skill_name":"SCSS-M6","skill_level":70}}]}]}}]},
 {"text":"Seite vorbereitet."}
]
JSON
CONV2=$(new_conv)
run_chat "$CONV2" "Leg eine Seite mit meinen Skills an" | grep -q '"status":"done"' && ok "Run beendet" || bad "Run mit eigenem Block"
CS2=$(changesets_of "$CONV2" content | xargs)
expect "Seite übernommen" "applied" "$(api POST "/nextpress-vibe/v1/changesets/$CS2/apply" | jq_ 'd.get("status")')"
PAGE=$(wp eval "foreach ( NPVC_Changesets::ops( $CS2 ) as \$o ) { if ( 'post.create' === \$o['op'] ) { echo \$o['target_id']; } }")
TEST_PAGES="$PAGE"
SLUG=$(wp post get "$PAGE" --field=post_name)
sleep 2
HTML=$(curl -s "$NEXT_URL/$SLUG/")
contains "Next rendert die Komponente" "np-skill-list__title" "$HTML"
contains "Next rendert Feld und Kinder" "Meine Skills M6.*TypeScript-M6.*SCSS-M6" "$(echo "$HTML" | tr -d '\n')"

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
    return { type: !!wp.blocks.getBlockType('nextpress-block/skill-list'), total: all.length, invalid: all.filter((b) => !b.isValid).map((b) => b.name) };
  });
  // Der Block steht im Editor-Canvas (iframe) oder, je nach WP-Version, im Hauptdokument.
  result.border = null;
  for (let i = 0; i < 30 && !result.border; i++) {
    for (const frame of page.frames()) {
      const border = await frame.evaluate(() => {
        const el = document.querySelector('.np-skill-list-editor');
        return el ? getComputedStyle(el).borderTopStyle : null;
      }).catch(() => null);
      if (border) { result.border = border; break; }
    }
    if (!result.border) await page.waitForTimeout(1000);
  }
  console.log(JSON.stringify(result));
  await browser.close();
})().catch((e) => { console.log(JSON.stringify({ error: e.message })); process.exit(0); });
JS
  EDITOR=$(PW="$ROOT/nextpress_vibe_coder/node_modules/playwright" WP="$WP_URL" USER_NAME="$ADMIN_LOGIN" USER_PASS="$ADMIN_PASS" POST="$PAGE" node "$TMP/editor.cjs" 2>/dev/null)
  contains "Gutenberg kennt den Block" '"type":true' "$EDITOR"
  contains "Gutenberg: AI-Markup passt zu save.js (keine ungültigen Blöcke)" '"invalid":\[\]' "$EDITOR"
  contains "Gutenberg: eigener Editor-Code mit kompiliertem SCSS aktiv" '"border":"dashed"' "$EDITOR"
else
  echo "  (Gutenberg-Prüfung übersprungen: Playwright fehlt)"
fi

echo "--- 5. Aufräumen: Komponenten entfernen"
wp post delete "$PAGE" --force >/dev/null; TEST_PAGES=""
cat > "$SCRIPT" <<'JSON'
[
 {"toolCalls":[{"name":"nextpress_vibe__component_remove","arguments":{"slug":"skill-list"}},
               {"name":"nextpress_vibe__component_remove","arguments":{"slug":"skill-item"}}]},
 {"text":"Entfernen vorbereitet."}
]
JSON
CONV3=$(new_conv)
run_chat "$CONV3" "Entferne die Skill-Liste wieder" >/dev/null
CS3=$(changesets_of "$CONV3" code | xargs)
if [ -n "$CS3" ]; then
  api POST "/nextpress-vibe/v1/changesets/$CS3/apply" >/dev/null
  expect "Entfernen gebaut" "applied" "$(wait_changeset "$CS3")"
  expect "Block danach nicht mehr registriert" "nein" "$(registered nextpress-block/skill-list)"
else
  bad "Entfernen nicht vorgeschlagen: $(tool_results "$CONV3" | head -c 400)"
fi

echo
if [ "$FAILURES" -eq 0 ]; then echo "Alle Prüfungen bestanden"; else echo "$FAILURES Prüfung(en) fehlgeschlagen"; fi
exit "$FAILURES"
