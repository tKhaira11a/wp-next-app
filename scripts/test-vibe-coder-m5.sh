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
# Live-Test M5 (Härtung, Komponenten entfernen, npm-Pakete freigeben) gegen den laufenden Stack
# (./build.sh inkl. vibe-builder). Ein gescripteter Mock-Provider spielt die Tool-Aufrufe ab;
# Paketprüfung (npm-Registry), Installation, Builds, Entfernen und Rückgängig sind echt.
#
#  1. Rechte: Seite „Komponenten“ und ihre Aktionen nur mit Komponenten-Recht, Werkzeug
#     component-remove nur für Vibe-Coder-Admins
#  2. npm-Pakete: Prüfung (Format, Next.js, Basisliste, mitgebrachte Version, Registry), Freigabe,
#     Build mit installiertem Paket, Next rendert die Komponente, Entzug gesperrt solange verwendet
#  3. Entfernen: mitgelieferte und verwendete Komponenten abgelehnt (Chat und Seite), Entfernen per
#     Chat mit Build, Rückgängig über die Seite, Entfernen über die Seite, Entzug der Freigabe
#  4. Fehlerfälle: Provider nicht erreichbar, ungültige Modell-Ausgabe, Build-Dienst holt Auftrag
#     nicht ab, AI-Dienst nicht erreichbar
#
# Aufruf: scripts/test-vibe-coder-m5.sh   (drei Builds, ca. 10–15 Minuten)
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
COMPONENTS_PAGE="$WP_URL/wp-admin/admin.php?page=nextpress-vibe-coder-components"

wp() { docker compose exec -T -u www-data wordpress wp "$@" 2>/dev/null | tr -d '\r'; }
ok() { echo "✔ $*"; }
bad() { echo "✖ $*"; FAILURES=$((FAILURES + 1)); }
expect() { if [ "$2" = "$3" ]; then ok "$1"; else bad "$1 (erwartet: $2, ist: $3)"; fi; }
contains() { if echo "$3" | grep -q -- "$2"; then ok "$1"; else bad "$1 (erwartet: …$2…, ist: $(echo "$3" | head -c 400))"; fi; }
jq_() { python3 -c "import json,sys; d=json.load(sys.stdin); print(eval(sys.argv[1]))" "$1"; }

api() { # api <METHOD> <route> [json]
  curl -s -b "$TMP/cookies" -X "$1" -H "X-WP-Nonce: $NONCE" -H 'Content-Type: application/json' ${3:+-d "$3"} "$WP_URL/wp-json$2"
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
  curl -s -N --max-time 150 -b "$TMP/cookies" "$WP_URL/wp-json/nextpress-vibe/v1/runs/$run/events?after=0&_wpnonce=$NONCE"
}
new_conv() { api POST /nextpress-vibe/v1/conversations '{}' | jq_ 'd["id"]'; }
changesets_of() { # changesets_of <conversation> <kind> → IDs
  api GET "/nextpress-vibe/v1/conversations/$1" | jq_ '" ".join(str(c["id"]) for c in d["changesets"].values() if c.get("kind")=="'"$2"'")'
}
cs_status() { wp eval "\$c = NPVC_Changesets::get( $1 ); NPVC_Changesets::summary( $1 ); \$c = NPVC_Changesets::get( $1 ); echo \$c ? \$c['status'] : 'fehlt';"; }
wait_changeset() { # wait_changeset <id> → Endstatus (wartet, solange building/reverting)
  local start status
  start=$(date +%s)
  while :; do
    status=$(cs_status "$1")
    if [ "$status" != "building" ] && [ "$status" != "reverting" ]; then echo "$status"; return; fi
    if [ $(( $(date +%s) - start )) -gt "$BUILD_TIMEOUT" ]; then echo "timeout:$status"; return; fi
    sleep 10
  done
}
build_log() { wp eval "\$j = \$GLOBALS['wpdb']->get_row( 'SELECT * FROM ' . NPVC_Db::table( 'build_jobs' ) . ' WHERE changeset_id = $1 ORDER BY id DESC LIMIT 1', ARRAY_A ); echo \$j ? \$j['status'] . ': ' . substr( (string) \$j['log'], -1500 ) : 'kein Job';"; }
last_tool() { wp eval "global \$wpdb; echo substr( (string) \$wpdb->get_var( \$wpdb->prepare( 'SELECT content FROM ' . NPVC_Db::table( 'messages' ) . \" WHERE conversation_id = %d AND role = 'tool' ORDER BY id DESC LIMIT 1\", $1 ) ), 0, 800 );"; }
registered() { wp eval "echo WP_Block_Type_Registry::get_instance()->is_registered( '$1' ) ? 'ja' : 'nein';"; }
builder_components() { wp eval "\$r = NPVC_Builder_Client::request( 'GET', '/status', null, 10 ); echo is_wp_error( \$r ) ? 'fehler' : implode( ',', (array) \$r['body']['components'] );"; }
installed() { docker exec wp-next-vibe-builder sh -c "test -f /workspace/wp-next-app/node_modules/$1/package.json && echo ja || echo nein"; }
draft_manifest() { # draft_manifest <source-id> <displayName> → Manifest-JSON aus der echten Analyse
  wp eval "echo wp_json_encode( NPVC_Components::source( $1 )['analysis']['draftManifest'] );" \
    | python3 -c "import json,sys; m=json.load(sys.stdin); m['displayName']=sys.argv[1]; m['description']='Testkomponente'; m['whenToUse']='Für Termine'; print(json.dumps(m))" "$2"
}
form_nonce() { # form_nonce <cookies> <action> [Wert eines weiteren Feldes] → _wpnonce des Formulars
  curl -s -b "$1" "$COMPONENTS_PAGE" | python3 -c '
import re, sys
page, action, extra = sys.stdin.read(), sys.argv[1], sys.argv[2]
for form in re.findall(r"<form.*?</form>", page, re.S):
    if f"value=\"{action}\"" in form and (not extra or f"value=\"{extra}\"" in form):
        m = re.search(r"name=\"_wpnonce\" value=\"([^\"]+)\"", form)
        print(m.group(1) if m else "")
        break
' "$2" "${3:-}"
}
admin_post() { # admin_post <cookies> <action> <nonce> [--data-urlencode k=v …] → "typ|meldung" aus der Weiterleitung
  local cookies=$1 action=$2 nonce=$3; shift 3
  curl -s -o /dev/null -D - -b "$cookies" --data-urlencode "action=$action" --data-urlencode "_wpnonce=$nonce" "$@" "$WP_URL/wp-admin/admin-post.php" | tr -d '\r' | python3 -c '
import sys, urllib.parse
for line in sys.stdin:
    if line.lower().startswith("location:"):
        url = line.split(":", 1)[1].strip()
        q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
        print(q.get("npvc_type", ["?"])[0] + "|" + urllib.parse.unquote(q.get("npvc_msg", [url])[0]))
        break
else:
    print("keine-weiterleitung|")
'
}
package_add() { admin_post "$TMP/cookies" npvc_package_add "$(form_nonce "$TMP/cookies" npvc_package_add)" --data-urlencode "package=$1" --data-urlencode "version=$2"; }

cleanup() {
  docker rm -f npvc-mock-provider >/dev/null 2>&1
  docker start wp-next-vibe-agent >/dev/null 2>&1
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
  wp option delete npvc_settings npvc_api_key npvc_api_key_hint npvc_packages >/dev/null
  [ -n "${BACKUP_SETTINGS:-}" ] && wp option add npvc_settings "$BACKUP_SETTINGS" --format=json --autoload=no >/dev/null
  [ -n "${BACKUP_KEY:-}" ] && wp option add npvc_api_key "$BACKUP_KEY" --autoload=no >/dev/null
  [ -n "${BACKUP_HINT:-}" ] && wp option add npvc_api_key_hint "$BACKUP_HINT" --autoload=no >/dev/null
  [ -n "${BACKUP_PACKAGES:-}" ] && wp option add npvc_packages "$BACKUP_PACKAGES" --format=json --autoload=no >/dev/null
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
BACKUP_PACKAGES=$(wp option get npvc_packages --format=json)
wp option delete npvc_packages >/dev/null
docker inspect -f '{{.State.Health.Status}}' wp-next-vibe-builder 2>/dev/null | grep -q healthy && ok "vibe-builder läuft (healthy)" || bad "vibe-builder läuft nicht"
# Vorhandene Uploads (z. B. eigene Komponenten der Instanz) bleiben unberührt; geprüft wird relativ dazu.
BASE_COMPONENTS=$(builder_components)
with_base() { echo "${2-$BASE_COMPONENTS},$1" | tr ',' '\n' | grep -v '^$' | sort -u | paste -sd,; }
[ -n "$BASE_COMPONENTS" ] && echo "  (bereits hochgeladen: $BASE_COMPONENTS)"
expect "Test-Komponente noch nicht hochgeladen" "" "$(builder_components | tr ',' '\n' | grep -x datums-karte)"
echo "  (dayjs vorher installiert: $(installed dayjs); entzogene Pakete entfernt erst der nächste Build)"

MOCK_KEY="sk-mock-$(openssl rand -hex 16)"
docker rm -f npvc-mock-provider >/dev/null 2>&1
docker run -d --rm --name npvc-mock-provider --network wp-next-app_wp-next-network \
  -v "$ROOT/services/vibe-agent/test/mock-provider.ts:/mock/mock-provider.ts:ro" \
  -v "$SCRIPT:/mock/script.json:ro" \
  node:24-alpine node /mock/mock-provider.ts "$MOCK_PORT" "$MOCK_KEY" /mock/script.json >/dev/null
set_provider() { wp eval "update_option( 'npvc_settings', array( 'provider_type' => 'openai-compatible', 'base_url' => '$1', 'model' => 'mock-model', 'vision_model' => '' ), false ); NPVC_Settings::store_api_key( '$MOCK_KEY' );" >/dev/null; }
set_provider "http://npvc-mock-provider:$MOCK_PORT/v1"

STAMP=$(date +%s)
VIBE_LOGIN="vibe-m5-$STAMP"; VIBE_PASS="$(openssl rand -hex 16)"
VIBE_ID=$(docker compose exec -T wordpress wp --allow-root user create "$VIBE_LOGIN" "$VIBE_LOGIN@example.invalid" --role=vibe_coder_admin --user_pass="$VIBE_PASS" --porcelain 2>/dev/null | tr -d '\r')
CODER_LOGIN="coder-m5-$STAMP"; CODER_PASS="$(openssl rand -hex 16)"
CODER_ID=$(docker compose exec -T wordpress wp --allow-root user create "$CODER_LOGIN" "$CODER_LOGIN@example.invalid" --role=vibe_coder --user_pass="$CODER_PASS" --porcelain 2>/dev/null | tr -d '\r')
NONCE=$(login "$VIBE_LOGIN" "$VIBE_PASS" "$TMP/cookies")
[ -n "$NONCE" ] && ok "Login als Vibe-Coder-Admin" || bad "keine Nonce"
CODER_NONCE=$(login "$CODER_LOGIN" "$CODER_PASS" "$TMP/coder-cookies")

mkdir -p "$TMP/src"
cat > "$TMP/src/DatumsKarte.tsx" <<'TSX'
import dayjs from "dayjs";

export interface DatumsKarteProps {
  /** Titel */
  titel: string;
  /** Datum (JJJJ-MM-TT) */
  datum?: string;
}

export default function DatumsKarte({ titel, datum = "2026-01-15" }: DatumsKarteProps) {
  return (
    <div className="np-datums-karte">
      <h3 className="np-datums-karte__titel">{titel}</h3>
      <p className="np-datums-karte__datum">{dayjs(datum).format("DD.MM.YYYY")}</p>
    </div>
  );
}
TSX

echo "--- 1. Rechte"
PAGE_HTML=$(curl -s -b "$TMP/cookies" "$COMPONENTS_PAGE")
contains "Seite „Komponenten“ für Vibe-Coder-Admin (trotz Lockdown)" "npm-Pakete" "$PAGE_HTML"
contains "Seite listet mitgelieferte Komponenten" "nextpress-block/hero" "$PAGE_HTML"
CODER_PAGE=$(curl -s -L -b "$TMP/coder-cookies" "$COMPONENTS_PAGE")
echo "$CODER_PAGE" | grep -q "npm-Pakete" && bad "Vibe-Coder sieht die Komponenten-Seite" || ok "Vibe-Coder ohne Komponenten-Seite"
R=$(admin_post "$TMP/coder-cookies" npvc_package_add "x" --data-urlencode "package=dayjs" --data-urlencode "version=1.11.13")
expect "Vibe-Coder kann kein Paket freigeben" "" "$(wp option get npvc_packages --format=json | grep -o dayjs)"
# Die Abilities-REST-Liste ist für Vibe-Coder gesperrt (der Agent bekommt seine Werkzeuge über den Run-Token),
# und schreibende Abilities erlauben WordPress nur innerhalb eines Runs. Geprüft wird deshalb: Ability registriert,
# und ihre Berechtigungsprüfung (Komponenten-Recht) für den jeweiligen User.
can_remove() { docker compose exec -T -u www-data wordpress wp --user="$1" eval 'echo wp_get_ability( NPVC_Abilities::NS . "component-remove" ) && NPVC_Components::can_use() ? "ja" : "nein";' 2>/dev/null | tr -d '\r'; }
expect "Werkzeug component-remove für Vibe-Coder-Admin" "ja" "$(can_remove "$VIBE_ID")"
expect "Werkzeug component-remove nicht für Vibe-Coder" "nein" "$(can_remove "$CODER_ID")"

echo "--- 2. npm-Pakete freigeben"
CONV=$(new_conv)
UP=$(upload "$CONV" "$TMP/src/DatumsKarte.tsx")
contains "Analyse: nicht freigegebenes Paket mit Hinweis auf die Freigabe" "Komponenten freigeben" "$(echo "$UP" | jq_ '" ".join(d["analysis"]["problems"])')"
contains "Bereich statt Version abgelehnt" "^error|.*Bitte eine exakte Version" "$(package_add dayjs '^1.11.13')"
contains "Next.js nicht freigebbar" "^error|.*Next.js selbst" "$(package_add next 15.0.0)"
contains "Paket der Basisliste nicht doppelt freigegeben" "^error|.*react ist bereits erlaubt" "$(package_add react 18.3.1)"
HE_VERSION=$(docker exec wp-next-vibe-builder sh -c 'node -p "require(\"/workspace/wp-next-app/node_modules/he/package.json\").version"')
contains "Mitgebrachtes Paket nur in installierter Version" "he ist in Next.js bereits in Version $HE_VERSION installiert" "$(package_add he 0.0.1)"
contains "Mitgebrachtes Paket in installierter Version freigebbar (ohne Installation)" "^success|.*he@$HE_VERSION ist freigegeben" "$(package_add he "$HE_VERSION")"
contains "Unbekannte Version in der Registry abgelehnt" "dayjs@99.0.0 gibt es in der npm-Registry nicht" "$(package_add dayjs 99.0.0)"
contains "dayjs@1.11.13 freigegeben" "^success|.*dayjs@1.11.13 ist freigegeben" "$(package_add dayjs 1.11.13)"
contains "Freigabe gespeichert (mit Lizenz)" '"license":"MIT"' "$(wp option get npvc_packages --format=json)"
contains "Seite zeigt die Freigabe" "dayjs@1.11.13" "$(curl -s -b "$TMP/cookies" "$COMPONENTS_PAGE")"

UP=$(upload "$CONV" "$TMP/src/DatumsKarte.tsx")
SRC=$(echo "$UP" | jq_ 'd.get("sourceId","")')
expect "Analyse nach der Freigabe ohne Probleme" "True" "$(echo "$UP" | jq_ 'd["analysis"]["ok"]')"
MANIFEST=$(draft_manifest "$SRC" "Datumskarte")
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__component_propose","arguments":{"source_id":$SRC,"manifest":$MANIFEST}}]},
 {"text":"Vorgeschlagen."}
]
JSON
run_chat "$CONV" "Bitte als Block bereitstellen" "[$SRC]" | grep -q '"status":"done"' && ok "Vorschlag per Chat" || bad "Run Vorschlag"
CS=$(changesets_of "$CONV" code | xargs)
[ -n "$CS" ] && ok "Code-Changeset ($CS)" || bad "kein Code-Changeset: $(last_tool "$CONV")"
expect "Übernehmen startet den Build" "building" "$(api POST "/nextpress-vibe/v1/changesets/$CS/apply" | jq_ 'd.get("status")')"
T0=$(date +%s)
ST=$(wait_changeset "$CS")
expect "Build mit freigegebenem Paket erfolgreich" "applied" "$ST"
echo "  (Build-Dauer: $(( $(date +%s) - T0 )) s)"
[ "$ST" = "applied" ] || echo "  Build-Log: $(build_log "$CS")"
expect "dayjs im Build-Dienst installiert" "ja" "$(installed dayjs)"
expect "Block registriert" "ja" "$(registered nextpress-block/datums-karte)"

PAGE_TITLE="Termine M5-$STAMP"
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__content_create","arguments":{"title":"$PAGE_TITLE","status":"publish","blocks":[
   {"block":"nextpress-block/datums-karte","fields":{"titel":"Kick-off M5","datum":"2026-03-07"}}]}}]},
 {"text":"Seite vorbereitet."}
]
JSON
CONV2=$(new_conv)
run_chat "$CONV2" "Leg eine Terminseite an" | grep -q '"status":"done"' && ok "AI platziert den Block" || bad "Run Seite"
CS2=$(changesets_of "$CONV2" content | xargs)
expect "Seite übernommen" "applied" "$(api POST "/nextpress-vibe/v1/changesets/$CS2/apply" | jq_ 'd.get("status")')"
PAGE=$(wp eval "foreach ( NPVC_Changesets::ops( $CS2 ) as \$o ) { if ( 'post.create' === \$o['op'] ) { echo \$o['target_id']; } }")
TEST_PAGES="$PAGE"
SLUG=$(wp post get "$PAGE" --field=post_name)
sleep 2
HTML=$(curl -s "$NEXT_URL/$SLUG/")
contains "Next rendert die Komponente mit dem Paket (dayjs formatiert)" "07.03.2026" "$HTML"
contains "Feldwert im HTML" "Kick-off M5" "$HTML"
contains "Entzug der Freigabe gesperrt, solange verwendet" "^error|.*dayjs wird noch von diesen Komponenten verwendet: datums-karte" "$(admin_post "$TMP/cookies" npvc_package_remove "$(form_nonce "$TMP/cookies" npvc_package_remove dayjs)" --data-urlencode package=dayjs)"

echo "--- 3. Komponenten entfernen"
CONV3=$(new_conv)
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__component_remove","arguments":{"slug":"hero"}}]},
 {"text":"Das geht nicht."}
]
JSON
run_chat "$CONV3" "Entferne die Hero-Komponente" >/dev/null
contains "Mitgelieferte Komponente nicht entfernbar" "mitgelieferte Komponente" "$(last_tool "$CONV3")"
CONV4=$(new_conv)
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__component_remove","arguments":{"slug":"datums-karte"}}]},
 {"text":"Wird noch verwendet."}
]
JSON
run_chat "$CONV4" "Entferne die Datumskarte" >/dev/null
contains "Verwendete Komponente nicht entfernbar (Chat), Seite genannt" "$PAGE_TITLE" "$(last_tool "$CONV4")"
expect "Kein Changeset für die abgelehnte Entfernung" "" "$(changesets_of "$CONV4" code | xargs)"
contains "Verwendete Komponente nicht entfernbar (Seite)" "^error|.*wird noch verwendet" "$(admin_post "$TMP/cookies" npvc_component_remove "$(form_nonce "$TMP/cookies" npvc_component_remove datums-karte)" --data-urlencode slug=datums-karte)"

wp post delete "$PAGE" --force >/dev/null; TEST_PAGES=""
CONV5=$(new_conv)
cat > "$SCRIPT" <<JSON
[
 {"toolCalls":[{"name":"nextpress_vibe__component_remove","arguments":{"slug":"datums-karte"}}]},
 {"text":"Entfernen vorbereitet."}
]
JSON
run_chat "$CONV5" "Entferne die Datumskarte" | grep -q '"status":"done"' && ok "Entfernen per Chat vorgeschlagen" || bad "Run Entfernen"
CS5=$(changesets_of "$CONV5" code | xargs)
contains "Zusammenfassung: Komponente entfernen" "Komponente „Datumskarte“ entfernen" "$(api GET "/nextpress-vibe/v1/changesets/$CS5" | jq_ 'd["items"][0]["title"]')"
expect "Übernehmen startet den Build ohne die Komponente" "building" "$(api POST "/nextpress-vibe/v1/changesets/$CS5/apply" | jq_ 'd.get("status")')"
ST=$(wait_changeset "$CS5")
expect "Entfernen erfolgreich" "applied" "$ST"
[ "$ST" = "applied" ] || echo "  Build-Log: $(build_log "$CS5")"
expect "Block nicht mehr registriert" "nein" "$(registered nextpress-block/datums-karte)"
expect "Komponenten-Repo ohne die Komponente" "$(with_base "")" "$(with_base "" "$(builder_components)")"
wp eval 'echo wp_json_encode( NPVC_Abilities::components_list(), JSON_UNESCAPED_SLASHES );' | grep -q 'datums-karte' && bad "components-list enthält die entfernte Komponente" || ok "components-list ohne die entfernte Komponente"

contains "Rückgängig auf der Seite angeboten" 'value="npvc_component_revert"' "$(curl -s -b "$TMP/cookies" "$COMPONENTS_PAGE")"
contains "Rückgängig über die Seite gestartet" "^success|.*wird zurückgenommen" "$(admin_post "$TMP/cookies" npvc_component_revert "$(form_nonce "$TMP/cookies" npvc_component_revert "$CS5")" --data-urlencode "changeset=$CS5")"
expect "Rücknahme erfolgreich" "reverted" "$(wait_changeset "$CS5")"
expect "Block wieder registriert" "ja" "$(registered nextpress-block/datums-karte)"
expect "Komponente wieder im Repo" "$(with_base datums-karte)" "$(with_base "" "$(builder_components)")"

contains "Entfernen über die Seite gestartet" "^success|.*gestartet" "$(admin_post "$TMP/cookies" npvc_component_remove "$(form_nonce "$TMP/cookies" npvc_component_remove datums-karte)" --data-urlencode slug=datums-karte)"
CS6=$(wp eval "global \$wpdb; echo \$wpdb->get_var( 'SELECT id FROM ' . NPVC_Db::table( 'changesets' ) . \" WHERE conversation_id = 0 AND user_id = $VIBE_ID ORDER BY id DESC LIMIT 1\" );")
ST=$(wait_changeset "$CS6")
expect "Entfernen über die Seite erfolgreich" "applied" "$ST"
[ "$ST" = "applied" ] || echo "  Build-Log: $(build_log "$CS6")"
expect "Block nicht mehr registriert" "nein" "$(registered nextpress-block/datums-karte)"
contains "Freigabe jetzt entziehbar" "^success|.*Freigabe für dayjs ist entzogen" "$(admin_post "$TMP/cookies" npvc_package_remove "$(form_nonce "$TMP/cookies" npvc_package_remove dayjs)" --data-urlencode package=dayjs)"

echo "--- 4. Fehlerfälle"
# a) Provider nicht erreichbar (geschlossener Port)
set_provider "http://npvc-mock-provider:9/v1"
T0=$(date +%s)
STREAM=$(run_chat "$(new_conv)" "Hallo")
contains "Provider down: verständliche Meldung im Chat" "nicht erreichbar" "$STREAM"
contains "Provider down: Run endet als Fehler" '"type":"end","status":"failed"' "$STREAM"
[ $(( $(date +%s) - T0 )) -lt 120 ] && ok "Provider down: Run endet zügig ($(( $(date +%s) - T0 )) s)" || bad "Provider down: Run hing $(( $(date +%s) - T0 )) s"
set_provider "http://npvc-mock-provider:$MOCK_PORT/v1"

# b) Ungültige Modell-Ausgabe: kaputtes JSON, unbekanntes Werkzeug
cat > "$SCRIPT" <<'JSON'
[
 {"toolCalls":[{"name":"nextpress_vibe__content_create","rawArguments":"{\"title\": kaputt"}]},
 {"toolCalls":[{"name":"nextpress_vibe__gibt_es_nicht","arguments":{}}]},
 {"text":"Das hat nicht geklappt."}
]
JSON
CONV6=$(new_conv)
STREAM=$(run_chat "$CONV6" "Leg eine Seite an")
contains "Ungültige Ausgabe: Run endet regulär" '"type":"end","status":"done"' "$STREAM"
expect "Ungültige Ausgabe: beide Werkzeug-Aufrufe als Fehler markiert" "2" "$(echo "$STREAM" | grep -o '"phase":"end"[^}]*"ok":false' | wc -l | xargs)"
expect "Ungültige Ausgabe: nichts geändert (kein Changeset)" "" "$(changesets_of "$CONV6" content | xargs)"

# c) Build-Dienst holt einen Auftrag nicht ab (Auftrag älter als 15 Minuten)
EXPIRED=$(wp eval '
  global $wpdb;
  $cs = NPVC_Changesets::open_or_create( '"$CONV6"', '"$VIBE_ID"', "code" );
  NPVC_Changesets::set_status( (int) $cs["id"], "building" );
  $wpdb->insert( NPVC_Db::table( "build_jobs" ), array( "changeset_id" => $cs["id"], "kind" => "deploy", "status" => "queued", "step" => "queued", "message" => "x", "payload" => "{}", "created_by" => '"$VIBE_ID"', "created_at" => gmdate( "Y-m-d H:i:s", time() - 1200 ) ) );
  $s = NPVC_Changesets::summary( (int) $cs["id"] );
  echo $s["status"], "|", $s["build"]["message"];
')
contains "Nicht abgeholter Build endet als Fehler" "failed|" "$EXPIRED"
contains "Meldung nennt den Build-Dienst" "nicht abgeholt" "$EXPIRED"

# d) AI-Dienst nicht erreichbar
docker stop wp-next-vibe-agent >/dev/null 2>&1
RES=$(api POST "/nextpress-vibe/v1/conversations/$(new_conv)/runs" '{"text":"Hallo"}')
contains "AI-Dienst down: verständliche Meldung" "AI-Dienst" "$RES"
docker start wp-next-vibe-agent >/dev/null 2>&1
for i in $(seq 1 30); do [ "$(docker inspect -f '{{.State.Health.Status}}' wp-next-vibe-agent)" = healthy ] && break; sleep 2; done
cat > "$SCRIPT" <<'JSON'
[ {"text":"Wieder da."} ]
JSON
run_chat "$(new_conv)" "Hallo" | grep -q '"status":"done"' && ok "AI-Dienst nach Neustart wieder nutzbar" || bad "Run nach Agent-Neustart"

echo
if [ "$FAILURES" -eq 0 ]; then echo "Alle Prüfungen bestanden"; else echo "$FAILURES Prüfung(en) fehlgeschlagen"; fi
exit "$FAILURES"
