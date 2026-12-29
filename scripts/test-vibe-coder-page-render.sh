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
# Regressionstest: per Vibe-Coder angelegte Seite nach dem Übernehmen in Next.js laden.
#
# Fehlerbild (Dezember 2026): /faq/ warf im Prod-Build "TypeError: Cannot read properties of
# null (reading 'content')". Ursache: Im Draft Mode (Cookie aus einer früheren Vorschau) fragten
# die Templates mit asPreview: true. WPGraphQL liefert dann die neueste Revision, die der
# App-User (nextpress_frontend) bei fremden, veröffentlichten Seiten nicht lesen darf, also null.
# Übernommene Vibe-Coder-Seiten haben immer eine Revision.
#
# Ablauf: Seite per Chat (gescripteter Mock-Provider) anlegen → Entwurf in der Vorschau öffnen
# (setzt Draft Mode wie im Browser) → Changeset übernehmen → Seite ohne Cookies, mit Draft Mode
# und mit Draft Mode ohne wp_jwt (abgelaufen) laden: jeweils 200 und gerenderter Inhalt.
#
# Aufruf: scripts/test-vibe-coder-page-render.sh   (Stack per ./build.sh, räumt Testdaten auf)
# ============================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$SCRIPT_DIR")"
cd "$ROOT"
set -a; . ./.env; set +a
WP_URL="http://localhost:${WP_PORT:-8888}"
NEXT_URL="http://localhost:${NEXTJS_PORT:-3000}"
MOCK_PORT=18081
TMP="$(mktemp -d)"
FAILURES=0
SCRIPT="$TMP/script.json"
echo '[]' > "$SCRIPT"
chmod 644 "$SCRIPT"; chmod 755 "$TMP"
STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

wp() { docker compose exec -T -u www-data wordpress wp "$@" 2>/dev/null | tr -d '\r'; }
ok() { echo "✔ $*"; }
bad() { echo "✖ $*"; FAILURES=$((FAILURES + 1)); }
expect() { # expect <name> <erwartet> <ist>
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (erwartet: $2, ist: $3)"; fi
}
jq_() { python3 -c "import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1]))" "$1"; }

api() { # api <METHOD> <route> [json]   REST als eingeloggter Vibe-Coder (Cookie + X-WP-Nonce)
  curl -s -b "$TMP/cookies" -X "$1" -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json' ${3:+-d "$3"} "$WP_URL/wp-json$2"
}

run_chat() { # run_chat <conversation> <text>
  local res run
  res=$(api POST "/nextpress-vibe/v1/conversations/$1/runs" "{\"text\":\"$2\",\"attachments\":[]}")
  run=$(echo "$res" | jq_ 'd.get("runId","")' 2>/dev/null)
  if [ -z "$run" ]; then echo "START-FEHLER: $res"; return; fi
  curl -s -N --max-time 90 -b "$TMP/cookies" "$WP_URL/wp-json/nextpress-vibe/v1/runs/$run/events?after=0&_wpnonce=$NONCE"
}

# Seite laden; Ausgabe: "<Status> <1|0 Inhalt gefunden>"
load() { # load <pfad> <needle> [cookie-jar]
  local code
  code=$(curl -s -o "$TMP/page.html" -w '%{http_code}' ${3:+-b "$3"} "$NEXT_URL$1")
  echo "$code $(grep -c "$2" "$TMP/page.html" | sed 's/^\([1-9]\).*/1/')"
}

cleanup() {
  docker rm -f npvc-mock-provider-render >/dev/null 2>&1
  if [ -n "${VIBE_ID:-}" ]; then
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
    docker compose exec -T wordpress wp --allow-root user delete "$VIBE_ID" --yes >/dev/null 2>&1
  fi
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

MOCK_KEY="sk-mock-$(openssl rand -hex 16)"
docker rm -f npvc-mock-provider-render >/dev/null 2>&1
docker run -d --rm --name npvc-mock-provider-render --network wp-next-app_wp-next-network \
  -v "$ROOT/services/vibe-agent/test/mock-provider.ts:/mock/mock-provider.ts:ro" \
  -v "$SCRIPT:/mock/script.json:ro" \
  node:24-alpine node /mock/mock-provider.ts "$MOCK_PORT" "$MOCK_KEY" /mock/script.json >/dev/null
wp eval "update_option( 'npvc_settings', array( 'provider_type' => 'openai-compatible', 'base_url' => 'http://npvc-mock-provider-render:$MOCK_PORT/v1', 'model' => 'mock-model', 'vision_model' => '' ), false ); NPVC_Settings::store_api_key( '$MOCK_KEY' );" >/dev/null

VIBE_LOGIN="vibe-render-$(date +%s)"
VIBE_PASS="$(openssl rand -hex 16)"
VIBE_ID=$(docker compose exec -T wordpress wp --allow-root user create "$VIBE_LOGIN" "$VIBE_LOGIN@example.invalid" --role=vibe_coder --user_pass="$VIBE_PASS" --porcelain 2>/dev/null | tr -d '\r')
curl -s -c "$TMP/cookies" -o /dev/null "$WP_URL/wp-login.php"
curl -s -b "$TMP/cookies" -c "$TMP/cookies" -o /dev/null --data-urlencode "log=$VIBE_LOGIN" --data-urlencode "pwd=$VIBE_PASS" \
  -d 'wp-submit=Log+In&testcookie=1' "$WP_URL/wp-login.php"
NONCE=$(curl -s -b "$TMP/cookies" "$WP_URL/wp-admin/admin.php?page=nextpress-vibe-coder" | grep -o 'npvcChat = {[^}]*' | grep -o '"nonce":"[a-f0-9]*"' | cut -d'"' -f4)
[ -n "$NONCE" ] && ok "Login als Vibe-Coder" || bad "keine Nonce von der Chat-Seite"

echo "--- 1. Seite per Vibe-Coder anlegen"
STAMP="$(date +%s)"
TITLE="Render-Test $STAMP"
NEEDLE="Antworten-$STAMP"
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__content_create","arguments":{"title":"$TITLE","blocks":[
   {"block":"nextpress-block/hero","fields":{"headline":"Häufige Fragen","text":"$NEEDLE"}}]}}]},
 {"text":"Die Seite ist vorbereitet. Bitte prüfen und übernehmen."}
]
JSON
CONV=$(api POST /nextpress-vibe/v1/conversations '{}' | jq_ 'd["id"]')
run_chat "$CONV" "Leg eine FAQ-Seite mit einem Hero an" | grep -q '"type":"end","status":"done"' && ok "Run beendet" || bad "Run nicht beendet"
CS=$(api GET "/nextpress-vibe/v1/conversations/$CONV" | jq_ 'max([int(k) for k in d["changesets"].keys()] or [0])')
PAGE=$(wp eval "foreach ( NPVC_Changesets::ops( $CS ) as \$o ) { if ( 'post.create' === \$o['op'] ) { echo \$o['target_id']; } }")
[ -n "$PAGE" ] && ok "Seite $PAGE im Changeset $CS" || { bad "keine Seite im Changeset"; exit 1; }
expect "Seite ist Entwurf" "draft" "$(wp post get "$PAGE" --field=post_status)"

echo "--- 2. Entwurf in der Vorschau (setzt Draft Mode wie im Browser)"
JAR="$TMP/next-jar"
PREVIEW=$(curl -s -o /dev/null -w '%{http_code} %{redirect_url}' -c "$JAR" "$NEXT_URL/api/preview/?secret=$HEADLESS_SECRET&id=$PAGE")
expect "Vorschau-Login leitet auf /preview/$PAGE" "307 $NEXT_URL/preview/$PAGE" "$PREVIEW"
grep -q '__prerender_bypass' "$JAR" && ok "Draft-Mode-Cookie gesetzt" || bad "kein Draft-Mode-Cookie"
grep -q 'wp_jwt' "$JAR" && ok "wp_jwt gesetzt" || bad "kein wp_jwt"
# Nur Status: Draft-CPTs fremder Autoren sieht der App-User (nextpress_frontend, ohne
# edit_others_posts) nicht, deren Vorschau kommt erst mit Phase 2 (ARCHITECTURE.md ADR-7).
expect "Vorschau des Entwurfs (Status)" "200" "$(load "/preview/$PAGE/" "." "$JAR" | cut -d' ' -f1)"

echo "--- 3. Übernehmen"
expect "Übernehmen" "applied" "$(api POST "/nextpress-vibe/v1/changesets/$CS/apply" | jq_ 'd.get("status")')"
expect "Seite veröffentlicht" "publish" "$(wp post get "$PAGE" --field=post_status)"
expect "Block-CPTs veröffentlicht" "publish" "$(wp post list --post_type=hero --meta_key=_nextpress_vibe_changeset --meta_value="$CS" --post_status=any --field=post_status | sort -u | xargs)"
SLUG=$(wp post get "$PAGE" --field=post_name)
REVISIONS=$(wp post list --post_type=revision --post_parent="$PAGE" --post_status=any --format=count)
[ "${REVISIONS:-0}" -ge 1 ] && ok "Seite hat $REVISIONS Revision(en) (Voraussetzung für das Fehlerbild)" || bad "keine Revision, Test deckt das Fehlerbild nicht ab"
INFO=$(curl -s "$WP_URL/graphql" -H 'Content-Type: application/json' -d "{\"query\":\"{ contentNode(id:\\\"/$SLUG/\\\", idType: URI){ databaseId status } }\"}" | jq_ 'd["data"]["contentNode"]')
expect "ContentInfo per URI zeigt auf die übernommene Seite" "{'databaseId': $PAGE, 'status': 'publish'}" "$INFO"
sleep 2

echo "--- 4. Seite in Next.js laden"
expect "ohne Cookies (Status, Inhalt)" "200 1" "$(load "/$SLUG/" "$NEEDLE")"
expect "mit Draft Mode und wp_jwt (Status, Inhalt)" "200 1" "$(load "/$SLUG/" "$NEEDLE" "$JAR")"
grep -v 'wp_jwt' "$JAR" > "$JAR.expired"
expect "mit Draft Mode, wp_jwt abgelaufen (Status, Inhalt)" "200 1" "$(load "/$SLUG/" "$NEEDLE" "$JAR.expired")"

echo "--- 5. Next-Log"
LOG=$(docker logs --since "$STARTED" wp-next-nextjs 2>&1)
echo "$LOG" | grep -q "Cannot read properties of null" && bad "TypeError im Next-Log: $(echo "$LOG" | grep -m1 'Cannot read')" || ok "kein TypeError im Next-Log"
echo "$LOG" | grep -q "\[nextpress\] page nicht ladbar" && bad "Template meldet nicht ladbare Seite: $(echo "$LOG" | grep -m1 'nicht ladbar')" || ok "keine nicht ladbare Seite gemeldet"

echo ""
if [ "$FAILURES" -eq 0 ]; then echo "Alle Prüfungen bestanden."; else echo "$FAILURES Prüfung(en) fehlgeschlagen."; fi
exit "$FAILURES"
