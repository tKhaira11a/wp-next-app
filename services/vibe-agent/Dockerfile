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

# vibe-agent: interner Dienst, keine veröffentlichten Ports, läuft als nicht-root.
# Node führt die TypeScript-Quellen direkt aus (Type Stripping), kein Build-Schritt nötig.

FROM node:24-alpine AS test
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci --ignore-scripts
COPY src ./src
COPY test ./test
RUN npm run build

FROM node:24-alpine
ENV NODE_ENV=production PORT=7070
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY src ./src
# Test-Stage muss gelaufen sein, bevor das Image entsteht.
COPY --from=test /app/package.json /tmp/tested
USER node
EXPOSE 7070
HEALTHCHECK --interval=15s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1:7070/health >/dev/null || exit 1
CMD ["node", "src/server.ts"]
