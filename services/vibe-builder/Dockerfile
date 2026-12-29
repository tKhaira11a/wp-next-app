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

# vibe-builder (ADR-4): baut hochgeladene/generierte Komponenten. Build-Kontext: Repo-Wurzel.
#  /opt/pristine  unveränderte Quellen (ohne node_modules), Vorlage für jeden Job
#  /workspace     Arbeitsverzeichnis mit installierten node_modules (root-eigen, nur lesbar für Builds)
#  /app           Builder-Dienst
# Der Hauptprozess läuft als root mit wenigen Capabilities (Compose: cap_drop ALL + SETUID/SETGID/
# CHOWN/DAC_OVERRIDE/FOWNER/KILL). Builds laufen als unprivilegierter User "vbuild" (BUILD_UID) und
# können weder das HMAC-Secret (/proc/1/environ) noch das Komponenten-Repo lesen. Keine Secrets im Image.

FROM node:24-alpine AS test
WORKDIR /app
COPY services/vibe-builder/package.json services/vibe-builder/package-lock.json services/vibe-builder/tsconfig.json ./
RUN npm ci --ignore-scripts
COPY services/vibe-builder/src ./src
COPY services/vibe-builder/test ./test
# Tests brauchen Generator, Schema und Bestandskomponenten aus dem Repo
COPY tools/nextpress-gen /tools/nextpress-gen
COPY docs/vibe-coder /docs/vibe-coder
COPY schemas /schemas
COPY components /components
COPY nextpress_gb_element_plugin/CPTs /nextpress_gb_element_plugin/CPTs
COPY nextpress_gb_element_plugin/src /nextpress_gb_element_plugin/src
COPY wp-next-app/src/utils /wp-next-app/src/utils
COPY scripts/fixtures /scripts/fixtures
COPY examples /examples
RUN cd /tools/nextpress-gen && npm ci --ignore-scripts
RUN mkdir -p /services && ln -s /app /services/vibe-builder && cd /services/vibe-builder && npm run build

FROM node:24-alpine
RUN apk add --no-cache git \
 && addgroup -g 1002 -S vbuild && adduser -S -u 1002 -G vbuild -h /home/vbuild vbuild \
 && mkdir -p /generated /releases /data \
 && chown 1001:1001 /generated /releases && chmod 700 /data
ENV PORT=7080 WORKSPACE=/workspace PRISTINE=/opt/pristine \
    REPO_DIR=/data/repo GENERATED_DIR=/generated RELEASES_DIR=/releases \
    BUILD_UID=1002 BUILD_GID=1002 RELEASE_UID=1001 RELEASE_GID=1001 NEXT_TELEMETRY_DISABLED=1

# Unveränderte Quellen
COPY wp-next-app /opt/pristine/wp-next-app
COPY nextpress_gb_element_plugin /opt/pristine/nextpress_gb_element_plugin
COPY tools/nextpress-gen /opt/pristine/tools/nextpress-gen
COPY components /opt/pristine/components
COPY docs/vibe-coder /opt/pristine/docs/vibe-coder
COPY schemas /opt/pristine/schemas
RUN rm -rf /opt/pristine/wp-next-app/runner /opt/pristine/wp-next-app/tests \
           /opt/pristine/nextpress_gb_element_plugin/build /opt/pristine/nextpress_gb_element_plugin/tests

# Arbeitsverzeichnis mit Abhängigkeiten (Lockfiles, ohne Install-Skripte der Pakete wo möglich)
RUN mkdir -p /workspace/wp-next-app /workspace/nextpress_gb_element_plugin /workspace/tools/nextpress-gen \
 && cp /opt/pristine/wp-next-app/package*.json /workspace/wp-next-app/ \
 && cp /opt/pristine/nextpress_gb_element_plugin/package*.json /workspace/nextpress_gb_element_plugin/ \
 && cp /opt/pristine/tools/nextpress-gen/package*.json /workspace/tools/nextpress-gen/
RUN cd /workspace/wp-next-app && npm ci --include=dev && npm cache clean --force
RUN cd /workspace/nextpress_gb_element_plugin && npm ci --include=dev && npm cache clean --force
RUN cd /workspace/tools/nextpress-gen && npm ci --include=dev --ignore-scripts && npm cache clean --force
RUN chmod -R go-w /workspace \
 && ln -s /workspace/tools/nextpress-gen/node_modules /opt/pristine/tools/nextpress-gen/node_modules

WORKDIR /app
COPY services/vibe-builder/package.json services/vibe-builder/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY services/vibe-builder/src ./src
COPY --from=test /app/package.json /tmp/tested
EXPOSE 7080
HEALTHCHECK --interval=15s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1:7080/health >/dev/null || exit 1
CMD ["node", "src/server.ts"]
