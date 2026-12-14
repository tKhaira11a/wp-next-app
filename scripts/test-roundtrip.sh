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
# Roundtrip-Test gegen den laufenden Stack (./build.sh muss gelaufen sein).
#
#  1. Zählt die Block-CPTs.
#  2. Legt per Block-Composer (wp nextpress compose) eine Seite aus einer Fixture an.
#  3. Prüft, dass genau die erwartete Zahl Block-CPTs dazukam.
#  4. Ruft die Seite über Next.js ab und prüft die gerenderten Inhalte.
#  5. Löscht die Testseite samt ihrer Block-CPTs wieder (--keep behält sie).
#
# Aufruf: scripts/test-roundtrip.sh [--keep]
# Die Editor-Prüfung (Seite im Gutenberg öffnen, keine Validierungsfehler, keine neuen
# CPTs) deckt tests/composer/wp-parity.test.mjs gegen die WP-7.1-Bundles ab; manuell:
# die ausgegebene Editor-URL öffnen und danach erneut count-cpts vergleichen.
# ============================================
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(dirname "$SCRIPT_DIR")"
FIXTURE="nextpress_gb_element_plugin/tests/composer/fixtures/ueber-uns.json"
KEEP="${1:-}"

cd "$ROOT"
set -a; [ -f .env ] && . ./.env; set +a
NEXT_URL="http://localhost:${NEXTJS_PORT:-3000}"
WP_URL="http://localhost:${WP_PORT:-8888}"

wp() { docker compose exec -T wordpress wp --allow-root "$@"; }

fail() { echo "✖ $*" >&2; exit 1; }
ok() { echo "✔ $*"; }

before=$(wp nextpress count-cpts | tr -d '\r')
ok "Block-CPTs vorher: $before"

# Fixture in den Container kopieren (Plugin-Tests sind nicht Teil des Images).
docker compose cp "$FIXTURE" wordpress:/tmp/np-roundtrip.json >/dev/null
title="Roundtrip $(date +%s)"
page_id=$(wp nextpress compose /tmp/np-roundtrip.json --title="$title" --status=publish --porcelain | tr -d '\r')
[[ "$page_id" =~ ^[0-9]+$ ]] || fail "compose lieferte keine Seiten-ID: $page_id"
ok "Seite $page_id angelegt"

expected=$(grep -o '"block": *"nextpress-block/' "$FIXTURE" | wc -l)
after=$(wp nextpress count-cpts | tr -d '\r')
[ $((after - before)) -eq "$expected" ] || fail "Erwartet $expected neue Block-CPTs, erhalten $((after - before))"
ok "$expected Block-CPTs angelegt (keine Duplikate)"

uri=$(wp post list --post_type=page --p="$page_id" --field=url | tr -d '\r' | sed "s#^https\?://[^/]*##")
# Revalidate abwarten (headless_revalidate bei transition_post_status).
sleep 2
html=$(curl -fsS "$NEXT_URL$uri") || fail "Next.js lieferte keinen Erfolg für $uri"
for needle in "np-hero" "Über uns" "Gründung" "Projekt A" "carousel-heading"; do
  grep -q "$needle" <<<"$html" || fail "Gerenderte Seite enthält \"$needle\" nicht ($NEXT_URL$uri)"
done
grep -q "\[\$" <<<"$html" && fail "Unaufgelöstes Block-Token in der Ausgabe"
ok "Next.js rendert $uri mit allen Komponenten"

echo "Editor: $WP_URL/wp-admin/post.php?post=$page_id&action=edit"

if [ "$KEEP" != "--keep" ]; then
  ids=$(wp post get "$page_id" --field=post_content | grep -o '\[\$[A-Za-z]*:[0-9]*' | grep -o '[0-9]*$' | sort -u | tr '\n' ' ')
  wp post delete "$page_id" $ids --force >/dev/null
  ok "Testseite und Block-CPTs entfernt"
fi
