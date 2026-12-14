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
# Live-Test M2 gegen den laufenden Stack (./build.sh muss gelaufen sein).
#
#  1. Installation: WP 7.2, Plugin aktiv, Rollen, Konstanten, App-User-Rolle
#  2. Lockdown: Vibe-Coder sieht nur den Chat (Admin-Seiten, admin-ajax, REST, GraphQL)
#  3. Frontend-Rolle: Vorschau, Redirection-Middleware und Revalidate funktionieren,
#     Schreiben ist gesperrt
#  4. Verbindungstest: WP → vibe-agent (HMAC) → Mock-Provider auf dem Host
#     (host.docker.internal), Key verschlüsselt, nie im Klartext in DB/Logs/Antwort
#
# Aufruf: scripts/test-vibe-coder.sh   (räumt Testdaten am Ende auf)
# ============================================
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$SCRIPT_DIR")"
cd "$ROOT"
set -a; . ./.env; . ./shared/.env.nextjs; set +a
WP_URL="http://localhost:${WP_PORT:-8888}"
NEXT_URL="http://localhost:${NEXTJS_PORT:-3000}"
MOCK_PORT=18080
TMP="$(mktemp -d)"
FAILURES=0

wp() { docker compose exec -T wordpress wp --allow-root "$@" 2>/dev/null | tr -d '\r'; }
ok() { echo "✔ $*"; }
bad() { echo "✖ $*"; FAILURES=$((FAILURES + 1)); }
expect() { # expect <name> <erwartet> <ist>
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (erwartet: $2, ist: $3)"; fi
}
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
# App-Passwörter gelten nur über den internen Host (wie bei Next.js): Aufruf aus dem Docker-Netz.
IWP="http://wp-next-wordpress"
icurl() { docker compose exec -T wordpress curl "$@"; }
istatus() { icurl -s -o /dev/null -w '%{http_code}' "$@"; }
location() { curl -s -o /dev/null -w '%{redirect_url}' "$@"; }

cleanup() {
  [ -n "${MOCK_PID:-}" ] && kill "$MOCK_PID" 2>/dev/null
  [ -n "${MOCK_CONTAINER:-}" ] && docker rm -f npvc-mock-provider >/dev/null 2>&1
  [ -n "${VIBE_ID:-}" ] && wp user delete "$VIBE_ID" --yes >/dev/null
  [ -n "${DRAFT_ID:-}" ] && wp post delete "$DRAFT_ID" --force >/dev/null
  [ -n "${PUB_ID:-}" ] && wp post delete "$PUB_ID" --force >/dev/null
  [ -n "${ADMIN_APP_UUID:-}" ] && wp user application-password delete admin "$ADMIN_APP_UUID" >/dev/null
  [ -n "${REDIRECT_ID:-}" ] && curl -s -u "admin:$ADMIN_APP" -X POST -H 'Content-Type: application/json' \
      -d "{\"action\":\"delete\",\"items\":\"$REDIRECT_ID\"}" "$IWP/wp-json/redirection/v1/bulk/redirect" >/dev/null
  # Vorherige Provider-Einstellungen wiederherstellen (Test überschreibt sie).
  wp option delete npvc_settings npvc_api_key npvc_api_key_hint >/dev/null
  [ -n "${BACKUP_SETTINGS:-}" ] && wp option add npvc_settings "$BACKUP_SETTINGS" --format=json --autoload=no >/dev/null
  [ -n "${BACKUP_KEY:-}" ] && wp option add npvc_api_key "$BACKUP_KEY" --autoload=no >/dev/null
  [ -n "${BACKUP_HINT:-}" ] && wp option add npvc_api_key_hint "$BACKUP_HINT" --autoload=no >/dev/null
  rm -rf "$TMP"
}
trap cleanup EXIT

echo "--- 1. Installation"
expect "WordPress 7.2" "7.2" "$(wp core version | cut -d. -f1,2)"
expect "Plugin nextpress_vibe_coder aktiv" "0" "$(docker compose exec -T wordpress wp --allow-root plugin is-active nextpress_vibe_coder >/dev/null 2>&1; echo $?)"
for role in vibe_coder vibe_coder_admin nextpress_frontend; do
  expect "Rolle $role" "0" "$(docker compose exec -T wordpress wp --allow-root role exists $role >/dev/null 2>&1; echo $?)"
done
expect "App-User hat Rolle nextpress_frontend" "nextpress_frontend" "$(wp user get "$WP_USER" --field=roles)"
expect "Verschlüsselung + Agent konfiguriert" "ok" "$(wp eval 'echo ( NPVC_Crypto::available() && NPVC_Agent_Client::configured() ) ? "ok" : "fehlt";')"
expect "Admin behält Dashboard (edit_dashboard)" "ja" "$(wp eval 'echo user_can( 1, "edit_dashboard" ) && user_can( 1, "nextpress_vibe_chat" ) ? "ja" : "nein";')"

echo "--- 2. Lockdown Vibe-Coder"
VIBE_LOGIN="vibe-test-$(date +%s)"
VIBE_PASS="$(openssl rand -hex 12)"
VIBE_ID=$(wp user create "$VIBE_LOGIN" "$VIBE_LOGIN@example.invalid" --role=vibe_coder --user_pass="$VIBE_PASS" --porcelain)
VIBE_APP=$(wp user application-password create "$VIBE_ID" test --porcelain)
JAR="$TMP/jar"
curl -s -o /dev/null -c "$JAR" -b "wordpress_test_cookie=WP%20Cookie%20check" \
  --data-urlencode "log=$VIBE_LOGIN" --data-urlencode "pwd=$VIBE_PASS" -d "testcookie=1&wp-submit=1" \
  -D "$TMP/login-headers" "$WP_URL/wp-login.php"
CHAT="$WP_URL/wp-admin/admin.php?page=nextpress-vibe-coder"
expect "Login leitet auf den Chat" "$CHAT" "$(grep -i '^location:' "$TMP/login-headers" | tr -d '\r' | cut -d' ' -f2)"
for path in "" "index.php" "edit.php?post_type=page" "post-new.php" "customize.php" "options-general.php" "admin.php?page=nextpress-vibe-coder-settings" "admin-post.php"; do
  expect "Admin-Seite /$path → Chat" "$CHAT" "$(location -b "$JAR" "$WP_URL/wp-admin/$path")"
done
expect "Chat-Seite erreichbar" "200" "$(status -b "$JAR" "$CHAT")"
CHAT_HTML=$(curl -s -b "$JAR" "$CHAT")
grep -q 'id="menu-pages"' <<<"$CHAT_HTML" && bad "Menü 'Seiten' sichtbar" || ok "Admin-Menü nur Vibe-Coder"
grep -q 'wp-admin-bar-new-content' <<<"$CHAT_HTML" && bad "Admin-Bar 'Neu' sichtbar" || ok "Admin-Bar reduziert"
expect "Profil erreichbar" "200" "$(status -b "$JAR" "$WP_URL/wp-admin/profile.php")"
expect "admin-ajax inline-save gesperrt" "403" "$(status -b "$JAR" -d 'action=inline-save' "$WP_URL/wp-admin/admin-ajax.php")"
NONCE=$(curl -s -b "$JAR" "$WP_URL/wp-admin/admin-ajax.php?action=rest-nonce")
[[ "$NONCE" =~ ^[0-9a-f]{10}$ ]] && ok "admin-ajax rest-nonce erlaubt" || bad "rest-nonce: $NONCE"
H=(-b "$JAR" -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json')
expect "REST users/me erlaubt" "200" "$(status "${H[@]}" "$WP_URL/wp-json/wp/v2/users/me")"
expect "REST Seite anlegen gesperrt" "403" "$(status "${H[@]}" -X POST -d '{"title":"x","status":"publish"}' "$WP_URL/wp-json/wp/v2/pages")"
expect "REST Entwürfe lesen gesperrt" "403" "$(status "${H[@]}" "$WP_URL/wp-json/wp/v2/pages?status=draft")"
expect "REST Batch gesperrt" "403" "$(status "${H[@]}" -X POST -d '{"requests":[{"method":"POST","path":"/wp/v2/pages","body":{"title":"x"}}]}' "$WP_URL/wp-json/batch/v1")"
expect "REST Einstellungen-Test nur für Admins" "403" "$(status "${H[@]}" -X POST -d '{"provider_type":"anthropic","model":"m"}' "$WP_URL/wp-json/nextpress-vibe/v1/settings/test")"
expect "REST per App-Passwort ebenso gesperrt" "403" "$(istatus -u "$VIBE_LOGIN:$VIBE_APP" -X POST -H 'Content-Type: application/json' -d '{"title":"x"}' "$IWP/wp-json/wp/v2/posts")"
GQL=$(icurl -s -u "$VIBE_LOGIN:$VIBE_APP" -H 'Content-Type: application/json' \
  -d '{"query":"mutation { createPage(input:{title:\"x\", status: PUBLISH}) { page { databaseId } } }"}' "$IWP/graphql")
grep -q '"databaseId":[0-9]' <<<"$GQL" && bad "GraphQL-Mutation als Vibe-Coder möglich: $GQL" || ok "GraphQL-Mutation als Vibe-Coder abgelehnt"
GQL=$(icurl -s -u "$VIBE_LOGIN:$VIBE_APP" -H 'Content-Type: application/json' -d '{"query":"{ viewer { databaseId } }"}' "$IWP/graphql")
grep -q '"viewer":null' <<<"$GQL" && ok "GraphQL läuft für Vibe-Coder anonym" || bad "GraphQL viewer: $GQL"

echo "--- 3. Frontend-Rolle (App-User)"
expect "App-Passwort öffentlich über HTTP weiter abgelehnt" "401" "$(status -u "$WP_USER:$WP_APP_PASS" "$WP_URL/wp-json/redirection/v1/redirect/")"
expect "Redirection-Liste lesbar" "200" "$(istatus -u "$WP_USER:$WP_APP_PASS" "$IWP/wp-json/redirection/v1/redirect/")"
expect "Redirect anlegen gesperrt" "403" "$(istatus -u "$WP_USER:$WP_APP_PASS" -X POST -H 'Content-Type: application/json' -d '{"url":"/x","action_data":{"url":"/"},"action_type":"url","match_type":"url","group_id":1}' "$IWP/wp-json/redirection/v1/redirect/")"
expect "REST Seite anlegen gesperrt" "403" "$(istatus -u "$WP_USER:$WP_APP_PASS" -X POST -H 'Content-Type: application/json' -d '{"title":"x"}' "$IWP/wp-json/wp/v2/pages")"
LOGIN=$(icurl -s -H 'Content-Type: application/json' \
  -d "{\"query\":\"mutation(\$u:String!,\$p:String!){ login(input:{clientMutationId:\\\"t\\\",username:\$u,password:\$p}){ authToken } }\",\"variables\":{\"u\":\"$WP_USER\",\"p\":\"$WP_APP_PASS\"}}" "$IWP/graphql")
TOKEN=$(sed -n 's/.*"authToken":"\([^"]*\)".*/\1/p' <<<"$LOGIN")
[ -n "$TOKEN" ] && ok "JWT-Login (Vorschau) funktioniert" || bad "JWT-Login: $LOGIN"
GQL=$(icurl -s -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"query":"mutation { createPost(input:{title:\"x\"}) { post { databaseId } } }"}' "$IWP/graphql")
grep -q 'Frontend-User darf keine Mutationen' <<<"$GQL" && ok "GraphQL-Mutation als Frontend-User abgelehnt" || bad "Mutation: $GQL"
DRAFT_ID=$(wp post create --post_type=page --post_status=draft --post_title="Vorschau-Test M2" --post_content="Entwurfsinhalt-M2" --porcelain)
GQL=$(icurl -s -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d "{\"query\":\"{ contentNode(id: $DRAFT_ID, idType: DATABASE_ID) { status } }\"}" "$IWP/graphql")
grep -q '"status":"draft"' <<<"$GQL" && ok "Frontend-User liest Entwürfe" || bad "Entwurf lesen: $GQL"
PREVIEW=$(curl -s -L -c "$TMP/next-jar" -b "$TMP/next-jar" "$NEXT_URL/api/preview/?secret=$HEADLESS_SECRET&id=$DRAFT_ID")
grep -q "Entwurfsinhalt-M2" <<<"$PREVIEW" && ok "Next.js-Vorschau zeigt den Entwurf" || bad "Vorschau ohne Entwurfsinhalt"
expect "CSP frame-ancestors gesetzt" "frame-ancestors 'self' $WP_URL" \
  "$(curl -s -o /dev/null -D - "$NEXT_URL/" | grep -i '^content-security-policy:' | cut -d' ' -f2- | tr -d '\r')"

ADMIN_APP=$(wp user application-password create admin m2-test --porcelain)
ADMIN_APP_UUID=$(wp user application-password list admin --name=m2-test --field=uuid)
REDIRECT=$(icurl -s -u "admin:$ADMIN_APP" -H 'Content-Type: application/json' \
  -d '{"url":"/m2-alt","action_data":{"url":"/"},"action_type":"url","match_type":"url","group_id":1,"action_code":301}' \
  "$IWP/wp-json/redirection/v1/redirect/")
REDIRECT_ID=$(sed -n 's/.*"id":\([0-9]*\),"url":"\\\/m2-alt".*/\1/p' <<<"$REDIRECT")
sleep 1
expect "Redirection-Middleware leitet um" "308" "$(status "$NEXT_URL/m2-alt/")"

REVAL=$(docker compose exec -T wordpress wp --allow-root post create --post_type=page --post_status=publish --post_title="Revalidate-Test M2" --porcelain 2>&1 | tr -d '\r')
PUB_ID=$(grep -o '^[0-9]*$' <<<"$REVAL" | tail -1)
grep -q 'cURL error' <<<"$REVAL" && bad "Revalidate aus WP schlägt fehl: $(grep 'cURL' <<<"$REVAL" | head -1)" || ok "Revalidate erreicht Next.js (HEADLESS_INTERNAL_URL)"

echo "--- 4. Verbindungstest über vibe-agent"
BACKUP_SETTINGS=$(wp option get npvc_settings --format=json)
BACKUP_KEY=$(wp option get npvc_api_key)
BACKUP_HINT=$(wp option get npvc_api_key_hint)
MOCK_KEY="sk-mock-$(openssl rand -hex 16)"
# Mock-Provider als Container im Docker-Netz (unabhängig von der Host-Firewall).
docker rm -f npvc-mock-provider >/dev/null 2>&1
docker run -d --rm --name npvc-mock-provider --network wp-next-app_wp-next-network \
  -v "$ROOT/services/vibe-agent/test/mock-provider.ts:/mock/mock-provider.ts:ro" \
  node:24-alpine node /mock/mock-provider.ts "$MOCK_PORT" "$MOCK_KEY" >/dev/null
MOCK_CONTAINER=1
sleep 2
MOCK_URL="http://npvc-mock-provider:$MOCK_PORT/v1"
wp eval "update_option( 'npvc_settings', array( 'provider_type' => 'openai-compatible', 'base_url' => '$MOCK_URL', 'model' => 'mock-model', 'vision_model' => '' ), false ); var_export( NPVC_Settings::store_api_key( '$MOCK_KEY' ) );" >/dev/null
STORED=$(wp option get npvc_api_key)
[[ "$STORED" == v1:* ]] && ! grep -q "$MOCK_KEY" <<<"$STORED" && ok "Key verschlüsselt in der DB" || bad "Key nicht verschlüsselt"
A=(-u "admin:$ADMIN_APP" -H 'Content-Type: application/json')
RESULT=$(icurl -s "${A[@]}" -d "{\"provider_type\":\"openai-compatible\",\"base_url\":\"$MOCK_URL\",\"model\":\"mock-model\"}" "$IWP/wp-json/nextpress-vibe/v1/settings/test")
grep -q '"ok":true' <<<"$RESULT" && grep -q '"keyUsed":"stored"' <<<"$RESULT" && ok "Verbindungstest ok (gespeicherter Key, Tool-Calling + Bild)" || bad "Verbindungstest: $RESULT"
docker logs npvc-mock-provider > "$TMP/mock.log" 2>&1
grep -q '"keyOk":true' "$TMP/mock.log" && grep -q '"image":true' "$TMP/mock.log" && ok "Provider erhielt Key und Bild" || bad "Mock-Log: $(cat "$TMP/mock.log")"
sleep 6 # Drossel des Endpunkts
RESULT=$(icurl -s "${A[@]}" -d "{\"provider_type\":\"openai-compatible\",\"base_url\":\"$MOCK_URL/\",\"model\":\"mock-model\"}" "$IWP/wp-json/nextpress-vibe/v1/settings/test")
grep -q '"keyUsed":"withheld"' <<<"$RESULT" && grep -q '"code":"provider_error"' <<<"$RESULT" && ok "Geänderte Basis-URL: gespeicherter Key wird nicht mitgeschickt" || bad "Key-Zurückhaltung: $RESULT"
sleep 6
RESULT=$(icurl -s "${A[@]}" -d '{"provider_type":"openai-compatible","base_url":"http://host.docker.internal:1/v1","model":"m"}' "$IWP/wp-json/nextpress-vibe/v1/settings/test")
grep -q 'nicht erreichbar' <<<"$RESULT" && ok "Nicht erreichbarer Provider: verständliche Meldung" || bad "Netzwerkfehler: $RESULT"
# Lokale Modelle (Ollama) laufen auf dem Host: Erreichbarkeit nur als Hinweis, denn die
# Host-Firewall ist keine Eigenschaft des Stacks.
node services/vibe-agent/test/mock-provider.ts "$MOCK_PORT" x > /dev/null 2>&1 &
MOCK_PID=$!
sleep 1
if docker compose exec -T vibe-agent wget -q -T 5 -O /dev/null --post-data '{}' "http://host.docker.internal:$MOCK_PORT/v1/chat/completions" 2>&1 | grep -q '401'; then
  ok "Host erreichbar über host.docker.internal (lokale Modelle möglich)"
else
  echo "⚠ Hinweis: host.docker.internal:$MOCK_PORT aus dem Agent nicht erreichbar. Für Ollama auf dem Host"
  echo "  OLLAMA_HOST=0.0.0.0 setzen und die Host-Firewall für das Docker-Netz öffnen (siehe docs)."
fi
kill "$MOCK_PID" 2>/dev/null; MOCK_PID=
LEAK=$( { docker compose logs vibe-agent wordpress 2>/dev/null; echo "$RESULT"; } | grep -c "$MOCK_KEY")
expect "API-Key in keinem Log und keiner Antwort" "0" "$LEAK"
expect "Agent hat keine veröffentlichten Ports" "" "$(docker port wp-next-vibe-agent 2>/dev/null)"
expect "Agent lehnt unsignierte Anfragen ab" "401" "$(docker compose exec -T wordpress curl -s -o /dev/null -w '%{http_code}' -X POST http://vibe-agent:7070/v1/provider/test)"

echo
[ "$FAILURES" -eq 0 ] && echo "Alle Prüfungen bestanden" || echo "$FAILURES Prüfung(en) fehlgeschlagen"
exit "$FAILURES"
