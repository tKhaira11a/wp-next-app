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
# Live-Test M3 gegen den laufenden Stack (./build.sh muss gelaufen sein).
# Ein gescripteter Mock-Provider (services/vibe-agent/test/mock-provider.ts) spielt die
# Tool-Aufrufe ab; alles andere ist echt: Chat-REST als Vibe-Coder (Cookie + Nonce),
# vibe-agent, Abilities mit Run-Token, Changesets, Revalidate, Next.js.
#
#  1. Rechte: Abilities/Internes nicht per Cookie, fremde Unterhaltungen gesperrt
#  2. Akzeptanzkriterium 3: „Über uns“ mit Hero, Timeline (3) und hochgeladenem Teamfoto
#     → Changeset (Entwurf, nichts live) → Übernehmen → Next rendert → Gutenberg ohne
#     ungültige Blöcke → Rückgängig stellt den vorherigen Zustand her
#  3. Copy-on-write: Änderung an bestehender Seite bleibt bis zum Übernehmen unsichtbar
#  4. Design-Tokens (E-4): Übernehmen → GraphQL liefert neue Palette → Rückgängig
#  5. Verwerfen und Abbrechen
#  6. Keine Tokens/Keys in Logs
#
# Aufruf: scripts/test-vibe-coder-m3.sh   (räumt Testdaten am Ende auf)
# Die Gutenberg-Prüfung braucht Playwright (nextpress_vibe_coder/node_modules, npx playwright install chromium).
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

wp() { docker compose exec -T -u www-data wordpress wp "$@" 2>/dev/null | tr -d '\r'; }
ok() { echo "✔ $*"; }
bad() { echo "✖ $*"; FAILURES=$((FAILURES + 1)); }
expect() { # expect <name> <erwartet> <ist>
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (erwartet: $2, ist: $3)"; fi
}
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
jq_() { python3 -c "import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1]))" "$1"; }

# REST als eingeloggter Vibe-Coder (wie die Chat-App: Cookie + X-WP-Nonce)
api() { # api <METHOD> <route> [json]
  curl -s -b "$TMP/cookies" -X "$1" -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json'     ${3:+-d "$3"} "$WP_URL/wp-json$2"
}
api_status() {
  curl -s -o /dev/null -w '%{http_code}' -b "$TMP/cookies" -X "$1" -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json'     ${3:+-d "$3"} "$WP_URL/wp-json$2"
}

# Run starten und per SSE (wie der Browser) bis zum Ende verfolgen; Ausgabe: Event-Stream
run_chat() { # run_chat <conversation> <text> [attachments-json]
  local res run
  res=$(api POST "/nextpress-vibe/v1/conversations/$1/runs" "{\"text\":\"$2\",\"attachments\":${3:-[]}}")
  run=$(echo "$res" | jq_ 'd.get("runId","")' 2>/dev/null)
  if [ -z "$run" ]; then echo "START-FEHLER: $res"; return; fi
  LAST_RUN=$run
  curl -s -N --max-time 90 -b "$TMP/cookies" "$WP_URL/wp-json/nextpress-vibe/v1/runs/$run/events?after=0&_wpnonce=$NONCE"
}

conversation_changeset() { # letzte Changeset-ID einer Unterhaltung
  api GET "/nextpress-vibe/v1/conversations/$1" | jq_ 'max([int(k) for k in d["changesets"].keys()] or [0])'
}

cleanup() {
  docker rm -f npvc-mock-provider >/dev/null 2>&1
  if [ -n "${VIBE_ID:-}" ]; then
    # Testinhalte: alle vom Test angelegten Seiten und Block-CPTs (Meta _nextpress_vibe_changeset) entfernen
    wp eval '
      global $wpdb;
      $uid = '"$VIBE_ID"';
      $cs  = $wpdb->get_col( $wpdb->prepare( "SELECT id FROM " . NPVC_Db::table( "changesets" ) . " WHERE user_id = %d", $uid ) );
      foreach ( $cs as $id ) {
        foreach ( get_posts( array( "post_type" => "any", "post_status" => "any", "numberposts" => -1, "meta_key" => "_nextpress_vibe_changeset", "meta_value" => $id, "fields" => "ids" ) ) as $p ) { wp_delete_post( $p, true ); }
        foreach ( NPVC_Changesets::ops( (int) $id ) as $op ) { if ( "post.create" === $op["op"] ) { wp_delete_post( (int) $op["target_id"], true ); } }
        $wpdb->delete( NPVC_Db::table( "changeset_ops" ), array( "changeset_id" => $id ) );
      }
      $wpdb->delete( NPVC_Db::table( "changesets" ), array( "user_id" => $uid ) );
      foreach ( $wpdb->get_col( $wpdb->prepare( "SELECT id FROM " . NPVC_Db::table( "conversations" ) . " WHERE user_id = %d", $uid ) ) as $c ) {
        $wpdb->delete( NPVC_Db::table( "messages" ), array( "conversation_id" => $c ) );
      }
      $wpdb->delete( NPVC_Db::table( "conversations" ), array( "user_id" => $uid ) );
      $wpdb->delete( NPVC_Db::table( "runs" ), array( "user_id" => $uid ) );
    ' >/dev/null
    [ -n "${IMG_ID:-}" ] && wp post delete "$IMG_ID" --force >/dev/null
    docker compose exec -T wordpress wp --allow-root user delete "$VIBE_ID" --yes >/dev/null 2>&1
  fi
  wp option delete npvc_settings npvc_api_key npvc_api_key_hint >/dev/null
  [ -n "${BACKUP_SETTINGS:-}" ] && wp option add npvc_settings "$BACKUP_SETTINGS" --format=json --autoload=no >/dev/null
  [ -n "${BACKUP_KEY:-}" ] && wp option add npvc_api_key "$BACKUP_KEY" --autoload=no >/dev/null
  [ -n "${BACKUP_HINT:-}" ] && wp option add npvc_api_key_hint "$BACKUP_HINT" --autoload=no >/dev/null
  [ -n "${BACKUP_THEME:-}" ] && wp option update nextpress_theme_settings "$BACKUP_THEME" --format=json >/dev/null
  [ -z "${BACKUP_THEME:-}" ] && wp option delete nextpress_theme_settings >/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "--- 0. Vorbereitung"
BACKUP_SETTINGS=$(wp option get npvc_settings --format=json)
BACKUP_KEY=$(wp option get npvc_api_key)
BACKUP_HINT=$(wp option get npvc_api_key_hint)
BACKUP_THEME=$(wp option get nextpress_theme_settings --format=json)

MOCK_KEY="sk-mock-$(openssl rand -hex 16)"
docker rm -f npvc-mock-provider >/dev/null 2>&1
docker run -d --rm --name npvc-mock-provider --network wp-next-app_wp-next-network \
  -v "$ROOT/services/vibe-agent/test/mock-provider.ts:/mock/mock-provider.ts:ro" \
  -v "$SCRIPT:/mock/script.json:ro" \
  node:24-alpine node /mock/mock-provider.ts "$MOCK_PORT" "$MOCK_KEY" /mock/script.json >/dev/null
wp eval "update_option( 'npvc_settings', array( 'provider_type' => 'openai-compatible', 'base_url' => 'http://npvc-mock-provider:$MOCK_PORT/v1', 'model' => 'mock-model', 'vision_model' => '' ), false ); NPVC_Settings::store_api_key( '$MOCK_KEY' );" >/dev/null

VIBE_LOGIN="vibe-m3-$(date +%s)"
VIBE_PASS="$(openssl rand -hex 16)"
VIBE_ID=$(docker compose exec -T wordpress wp --allow-root user create "$VIBE_LOGIN" "$VIBE_LOGIN@example.invalid" --role=vibe_coder --user_pass="$VIBE_PASS" --porcelain 2>/dev/null | tr -d '\r')
curl -s -c "$TMP/cookies" -o /dev/null "$WP_URL/wp-login.php"
curl -s -b "$TMP/cookies" -c "$TMP/cookies" -o /dev/null --data-urlencode "log=$VIBE_LOGIN" --data-urlencode "pwd=$VIBE_PASS" \
  -d 'wp-submit=Log+In&testcookie=1' "$WP_URL/wp-login.php"
NONCE=$(curl -s -b "$TMP/cookies" "$WP_URL/wp-admin/admin.php?page=nextpress-vibe-coder" | grep -o 'npvcChat = {[^}]*' | grep -o '"nonce":"[a-f0-9]*"' | cut -d'"' -f4)
[ -n "$NONCE" ] && ok "Login als Vibe-Coder, Chat-Seite liefert Nonce" || bad "keine Nonce von der Chat-Seite"
docker compose exec -T wordpress sh -c 'test -f wp-content/plugins/nextpress_vibe_coder/build/index.js' && ok "Chat-App gebaut (build/index.js)" || bad "Chat-App fehlt im Image"

# Teamfoto wie in der Chat-App über /wp/v2/media hochladen
python3 -c "
import struct,zlib
w,h=320,200
raw=b''.join(b'\x00'+bytes([40,90,160])*w for _ in range(h))
def chunk(t,d): return struct.pack('>I',len(d))+t+d+struct.pack('>I',zlib.crc32(t+d)&0xffffffff)
open('$TMP/teamfoto.png','wb').write(b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',w,h,8,2,0,0,0))+chunk(b'IDAT',zlib.compress(raw))+chunk(b'IEND',b''))"
MEDIA=$(curl -s -b "$TMP/cookies" -H "X-WP-Nonce: $NONCE" -H 'Content-Disposition: attachment; filename=teamfoto.png' -H 'Content-Type: image/png' \
  --data-binary @"$TMP/teamfoto.png" "$WP_URL/wp-json/wp/v2/media")
IMG_ID=$(echo "$MEDIA" | jq_ 'd.get("id","")' 2>/dev/null)
IMG_URL=$(echo "$MEDIA" | jq_ 'd.get("source_url","")' 2>/dev/null)
[ -n "$IMG_ID" ] && ok "Bild-Upload als Vibe-Coder (ID $IMG_ID)" || bad "Upload: $(echo "$MEDIA" | head -c 200)"

echo "--- 1. Rechte"
expect "Abilities per Cookie gesperrt" "403" "$(api_status GET /wp-abilities/v1/abilities)"
expect "Ability-Run per Cookie gesperrt" "403" "$(api_status POST /wp-abilities/v1/abilities/nextpress-vibe/content-create/run '{"input":{"title":"x"}}')"
expect "Interner Endpunkt ohne Run-Token gesperrt" "403" "$(api_status POST /nextpress-vibe/v1/internal/runs/1/finish '{"status":"done"}')"
expect "Gefälschtes Run-Token abgelehnt" "401" "$(docker compose exec -T wordpress curl -s -o /dev/null -w '%{http_code}' -H 'Authorization: NextpressRun eyJ1aWQiOjF9.AAAA' http://wp-next-wordpress/wp-json/wp-abilities/v1/abilities)"
OTHER=$(wp eval 'echo NPVC_Runs::create_conversation( 1 );')
expect "Fremde Unterhaltung nicht sichtbar" "404" "$(api_status GET "/nextpress-vibe/v1/conversations/$OTHER")"
wp eval "global \$wpdb; \$wpdb->delete( NPVC_Db::table( 'conversations' ), array( 'id' => $OTHER ) );" >/dev/null

echo "--- 2. Akzeptanzkriterium 3: Über uns"
TITLE="Über uns M3-$(date +%s)"
cat > "$SCRIPT" <<JSON
[
 {"text":"Gern! Ich schaue mir zuerst die Bausteine an. ","toolCalls":[{"name":"nextpress_vibe__components_list","arguments":{}}]},
 {"toolCalls":[{"name":"nextpress_vibe__content_create","arguments":{"title":"$TITLE","blocks":[
   {"block":"nextpress-block/hero","fields":{"headline":"Über uns","text":"Wir sind ein kleines Team mit großen Ideen.","image":"$IMG_URL","image_alt":"Unser Team"}},
   {"block":"nextpress-block/timeline-container","children":[
     {"block":"nextpress-block/timeline-item","fields":{"item_title":"2019"},"innerBlocks":[{"block":"core/paragraph","content":"Gründung in der Garage"}]},
     {"block":"nextpress-block/timeline-item","fields":{"item_title":"2022"},"innerBlocks":[{"block":"core/paragraph","content":"Erstes eigenes Büro"}]},
     {"block":"nextpress-block/timeline-item","fields":{"item_title":"2024"},"innerBlocks":[{"block":"core/paragraph","content":"Zehn Leute im Team"}]}]},
   {"block":"core/image","url":"$IMG_URL","alt":"Teamfoto","id":$IMG_ID}]}}]},
 {"toolCalls":[{"name":"nextpress_vibe__changeset_summary","arguments":{}}]},
 {"text":"Ich habe die Seite vorbereitet. Prüfe sie und klicke auf Übernehmen."}
]
JSON
CONV=$(api POST /nextpress-vibe/v1/conversations '{}' | jq_ 'd["id"]')
STREAM=$(run_chat "$CONV" "Leg eine Seite Über uns mit einem Hero, einer Timeline mit 3 Einträgen und meinem hochgeladenen Teamfoto an" "[$IMG_ID]")
echo "$STREAM" | grep -q '"type":"end","status":"done"' && ok "Run per SSE beendet (done)" || bad "Stream: $(echo "$STREAM" | tail -c 400)"
echo "$STREAM" | grep -q '"type":"text"' && ok "Text wurde gestreamt" || bad "kein Text-Event"
echo "$STREAM" | grep -q '"label":"Seite/Beitrag anlegen"' && ok "Werkzeug-Schritt mit Label" || bad "kein Tool-Event"
echo "$STREAM" | grep -q '"type":"changeset"' && ok "Changeset-Event" || bad "kein Changeset-Event"
docker logs npvc-mock-provider 2>&1 | grep '"scripted":true' | head -1 | grep -q '"image":true' && ok "Teamfoto ging als Bild an das Modell" || bad "Bild nicht beim Provider"
CS1=$(conversation_changeset "$CONV")
PAGE=$(wp eval "foreach ( NPVC_Changesets::ops( $CS1 ) as \$o ) { if ( 'post.create' === \$o['op'] ) { echo \$o['target_id']; } }")
expect "Seite ist Entwurf" "draft" "$(wp post get "$PAGE" --field=post_status)"
expect "Block-CPTs sind Entwürfe" "draft" "$(wp post list --post_type=hero,timeline_container,timeline_item --meta_key=_nextpress_vibe_changeset --meta_value="$CS1" --post_status=any --field=post_status | sort -u | tr '\n' ' ' | xargs)"
SUMMARY=$(api GET "/nextpress-vibe/v1/changesets/$CS1")
echo "$SUMMARY" | grep -q 'Timeline Container (3)' && ok "Zusammenfassung von WP (3 Timeline-Einträge)" || bad "Zusammenfassung: $SUMMARY"
# Entwürfe haben noch keinen post_name; Next liefert für Unbekanntes eine Seite mit Status 200 (Soft-404).
SLUG=$(wp eval "echo sanitize_title( '$TITLE' );")
curl -s "$NEXT_URL/$SLUG/" | grep -q "Gründung in der Garage" && bad "Entwurf ist öffentlich" || ok "Next: Entwurf nicht öffentlich"

expect "Übernehmen" "applied" "$(api POST "/nextpress-vibe/v1/changesets/$CS1/apply" | jq_ 'd.get("status")')"
SLUG=$(wp post get "$PAGE" --field=post_name)
expect "Seite veröffentlicht" "publish" "$(wp post get "$PAGE" --field=post_status)"
expect "Block-CPTs veröffentlicht" "publish" "$(wp post list --post_type=hero,timeline_container,timeline_item --meta_key=_nextpress_vibe_changeset --meta_value="$CS1" --post_status=any --field=post_status | sort -u | tr '\n' ' ' | xargs)"
sleep 2
HTML=$(curl -s "$NEXT_URL/$SLUG/")
for needle in "Wir sind ein kleines Team" "Gründung in der Garage" "Erstes eigenes Büro" "Zehn Leute im Team" "teamfoto"; do
  echo "$HTML" | grep -q "$needle" && ok "Next rendert: $needle" || bad "Next rendert nicht: $needle"
done
expect "Dashboard: Seite in der Liste" "1" "$(wp post list --post_type=page --post_status=publish --s="M3-" --format=count)"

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
    return { total: all.length, invalid: all.filter((b) => !b.isValid).map((b) => b.name) };
  });
  console.log(JSON.stringify(result));
  await browser.close();
})().catch((e) => { console.log(JSON.stringify({ error: e.message })); process.exit(0); });
JS
  EDITOR=$(PW="$ROOT/nextpress_vibe_coder/node_modules/playwright" WP="$WP_URL" USER_NAME="$WP_ADMIN_USER" USER_PASS="$WP_ADMIN_PASSWORD" POST="$PAGE" node "$TMP/editor.cjs" 2>/dev/null)
  echo "$EDITOR" | grep -q '"invalid":\[\]' && ok "Gutenberg: keine ungültigen Blöcke ($EDITOR)" || bad "Gutenberg: $EDITOR"
else
  echo "  (Gutenberg-Prüfung übersprungen: Playwright fehlt)"
fi

echo "--- 3. Copy-on-write an bestehender Seite"
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__page_structure","arguments":{"post_id":$PAGE}}]},
 {"toolCalls":[{"name":"nextpress_vibe__block_update","arguments":{"post_id":$PAGE,"path":"1.1","fields":{"item_title":"2023"}}},
               {"name":"nextpress_vibe__seo_set","arguments":{"post_id":$PAGE,"title":"Über uns – Team","description":"Wer wir sind"}}]},
 {"text":"Erledigt, bitte prüfen und übernehmen."}
]
JSON
CONV2=$(api POST /nextpress-vibe/v1/conversations '{}' | jq_ 'd["id"]')
run_chat "$CONV2" "Ändere den zweiten Timeline-Eintrag auf 2023 und setz einen SEO-Titel" | grep -q '"status":"done"' && ok "Änderungs-Run beendet" || bad "Änderungs-Run"
CS2=$(conversation_changeset "$CONV2")
LIVE=$(wp post get "$PAGE" --field=post_content | grep -o '"itemTitle":"20[0-9]*"' | tr '\n' ' ')
expect "Live-Inhalt unverändert vor dem Übernehmen" '"itemTitle":"2019" "itemTitle":"2022" "itemTitle":"2024" ' "$LIVE"
expect "SEO live unverändert" "" "$(wp post meta get "$PAGE" _yoast_wpseo_title)"
expect "Next zeigt noch 2022" "1" "$(curl -s "$NEXT_URL/$SLUG/" | grep -c '2022')"
expect "Übernehmen (Änderung)" "applied" "$(api POST "/nextpress-vibe/v1/changesets/$CS2/apply" | jq_ 'd.get("status")')"
LIVE=$(wp post get "$PAGE" --field=post_content | grep -o '"itemTitle":"20[0-9]*"' | tr '\n' ' ')
expect "Live-Inhalt nach dem Übernehmen" '"itemTitle":"2019" "itemTitle":"2023" "itemTitle":"2024" ' "$LIVE"
expect "SEO-Titel gesetzt" "Über uns – Team" "$(wp post meta get "$PAGE" _yoast_wpseo_title)"
sleep 2
curl -s "$NEXT_URL/$SLUG/" | grep -q '2023' && ok "Next zeigt 2023 (Revalidate)" || bad "Next zeigt die Änderung nicht"

echo "--- 4. Design-Tokens (E-4)"
cat > "$SCRIPT" <<'JSON'
[
 {"toolCalls":[{"name":"nextpress_vibe__theme_set","arguments":{"palette":[{"slug":"primary","name":"Primär","color":"#123abc"}],"fontSizes":[{"slug":"m3-large","name":"Groß","size":"2rem"}]}}]},
 {"text":"Farben vorbereitet."}
]
JSON
CONV3=$(api POST /nextpress-vibe/v1/conversations '{}' | jq_ 'd["id"]')
run_chat "$CONV3" "Mach die Hauptfarbe dunkelblau" >/dev/null
CS3=$(conversation_changeset "$CONV3")
gql() { curl -s -H 'Content-Type: application/json' -d '{"query":"{ nextpressThemeSettings }"}' "$WP_URL/graphql"; }
gql | grep -q '123abc' && bad "Tokens schon vor dem Übernehmen live" || ok "Tokens erst nach dem Übernehmen"
expect "Übernehmen (Tokens)" "applied" "$(api POST "/nextpress-vibe/v1/changesets/$CS3/apply" | jq_ 'd.get("status")')"
gql | grep -q '123abc' && ok "GraphQL nextpressThemeSettings liefert neue Palette" || bad "GraphQL: $(gql | head -c 200)"
expect "Rückgängig (Tokens)" "reverted" "$(api POST "/nextpress-vibe/v1/changesets/$CS3/revert" | jq_ 'd.get("status")')"
gql | grep -q '123abc' && bad "Tokens nach Rückgängig noch aktiv" || ok "Tokens zurückgesetzt"

echo "--- 5. Rückgängig, Verwerfen, Abbrechen"
expect "Rückgängig in falscher Reihenfolge abgelehnt" "409" "$(api_status POST "/nextpress-vibe/v1/changesets/$CS1/revert")"
expect "Rückgängig (Änderung)" "reverted" "$(api POST "/nextpress-vibe/v1/changesets/$CS2/revert" | jq_ 'd.get("status")')"
LIVE=$(wp post get "$PAGE" --field=post_content | grep -o '"itemTitle":"20[0-9]*"' | tr '\n' ' ')
expect "Vorheriger Inhalt wiederhergestellt" '"itemTitle":"2019" "itemTitle":"2022" "itemTitle":"2024" ' "$LIVE"
expect "SEO-Titel zurückgesetzt" "" "$(wp post meta get "$PAGE" _yoast_wpseo_title)"
expect "Rückgängig (Über uns)" "reverted" "$(api POST "/nextpress-vibe/v1/changesets/$CS1/revert" | jq_ 'd.get("status")')"
expect "Seite im Papierkorb" "trash" "$(wp post get "$PAGE" --field=post_status)"
sleep 2
curl -s "$NEXT_URL/$SLUG/" | grep -q "Gründung in der Garage" && bad "Next zeigt die Seite noch" || ok "Next: Seite weg (Revalidate)"

cat > "$SCRIPT" <<'JSON'
[
 {"toolCalls":[{"name":"nextpress_vibe__content_create","arguments":{"title":"Verwerfen-Test","blocks":[{"block":"core/paragraph","content":"weg damit"}]}}]},
 {"text":"Fertig."}
]
JSON
CONV4=$(api POST /nextpress-vibe/v1/conversations '{}' | jq_ 'd["id"]')
run_chat "$CONV4" "Leg eine Testseite an" >/dev/null
CS4=$(conversation_changeset "$CONV4")
DRAFT=$(wp eval "foreach ( NPVC_Changesets::ops( $CS4 ) as \$o ) { echo \$o['target_id']; }")
expect "Verwerfen" "discarded" "$(api POST "/nextpress-vibe/v1/changesets/$CS4/discard" | jq_ 'd.get("status")')"
expect "Entwurf gelöscht" "" "$(wp post get "$DRAFT" --field=ID)"

cat > "$SCRIPT" <<'JSON'
[ {"delayMs":20000,"text":"zu spät"} ]
JSON
CONV5=$(api POST /nextpress-vibe/v1/conversations '{}' | jq_ 'd["id"]')
RES=$(api POST "/nextpress-vibe/v1/conversations/$CONV5/runs" '{"text":"Langsame Anfrage","attachments":[]}')
RUN=$(echo "$RES" | jq_ 'd.get("runId","")')
expect "Zweiter Run in derselben Unterhaltung gesperrt" "409" "$(api_status POST "/nextpress-vibe/v1/conversations/$CONV5/runs" '{"text":"noch eine","attachments":[]}')"
sleep 1
api DELETE "/nextpress-vibe/v1/runs/$RUN" >/dev/null
for i in 1 2 3 4 5 6 7 8 9 10; do
  STATE=$(wp eval "echo NPVC_Runs::get( $RUN )['status'];")
  [ "$STATE" = "running" ] && sleep 1 || break
done
expect "Abbrechen" "cancelled" "$STATE"

echo "--- 6. Secrets"
LOGS=$(docker compose logs --no-color wordpress vibe-agent 2>&1)
TOKEN_PART=$(wp eval "echo substr( NPVC_Runs::get( $RUN )['token_jti'] ?? '', 0, 12 );")
echo "$LOGS" | grep -q "$MOCK_KEY" && bad "API-Key im Log" || ok "API-Key nicht im Log"
echo "$LOGS" | grep -q "NextpressRun " && bad "Run-Token im Log" || ok "Run-Token nicht im Log"
[ -n "$TOKEN_PART" ] && { echo "$LOGS" | grep -q "$TOKEN_PART" && bad "Token-ID im Log" || ok "Token-ID nicht im Log"; }
api GET "/nextpress-vibe/v1/conversations/$CONV" | grep -q "$MOCK_KEY" && bad "Key in Chat-API" || ok "Key nicht in Chat-API"

echo
if [ "$FAILURES" -eq 0 ]; then echo "Alle M3-Prüfungen bestanden"; else echo "$FAILURES Prüfung(en) fehlgeschlagen"; fi
exit "$FAILURES"
