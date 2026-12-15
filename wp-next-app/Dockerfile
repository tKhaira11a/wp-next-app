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

# Next.js-Image (ADR-4): Der Build enthält keine Secrets. HEADLESS_SECRET, WP_APP_PASS und
# RESEND_API_KEY kommen erst zur Laufzeit (docker run -e). Der Standalone-Build wird als
# Basis-Release ausgeliefert; der Release-Runner kopiert ihn beim ersten Start ins Volume
# /releases und schaltet später auf Releases des vibe-builders um.
#
# Der Build braucht WordPress (GraphQL-Codegen, statische Seiten): build.sh baut mit
# --network auf das Docker-Netz des Stacks.
FROM node:24-alpine AS builder
WORKDIR /app

# Nur nicht geheime Build-Werte (landen ohnehin in den Client-Bundles bzw. sind IDs)
ARG NEXT_PUBLIC_BASE_URL
ARG NEXT_PUBLIC_WORDPRESS_API_URL
ARG NEXT_PUBLIC_WORDPRESS_API_HOSTNAME
ARG NEXT_IMAGE_REMOTE_HOSTS
ARG CSP_FRAME_ANCESTORS
ARG NOT_FOUND_ID
ENV NEXT_PUBLIC_BASE_URL=$NEXT_PUBLIC_BASE_URL \
    NEXT_PUBLIC_WORDPRESS_API_URL=$NEXT_PUBLIC_WORDPRESS_API_URL \
    NEXT_PUBLIC_WORDPRESS_API_HOSTNAME=$NEXT_PUBLIC_WORDPRESS_API_HOSTNAME \
    NEXT_IMAGE_REMOTE_HOSTS=$NEXT_IMAGE_REMOTE_HOSTS \
    CSP_FRAME_ANCESTORS=$CSP_FRAME_ANCESTORS \
    NOT_FOUND_ID=$NOT_FOUND_ID \
    NEXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN chmod +x node_modules/.bin/*
RUN npm run build

# Standalone-Release zusammenstellen: server.js + .next/static + public
RUN mkdir -p /release \
 && cp -r .next/standalone/. /release/ \
 && mkdir -p /release/.next \
 && cp -r .next/static /release/.next/static \
 && cp -r public /release/public \
 && cp .next/BUILD_ID /release/.next/BUILD_ID

FROM node:24-alpine AS runner
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 \
    RELEASES_DIR=/releases BASE_RELEASE_DIR=/app/base-release
RUN addgroup -g 1001 -S nodegroup && adduser -S nodeuser -u 1001 -G nodegroup \
 && mkdir -p /releases && chown nodeuser:nodegroup /releases
WORKDIR /app
COPY --from=builder /release ./base-release
COPY runner/runner.mjs ./runner.mjs
EXPOSE 3000
USER nodeuser
VOLUME ["/releases"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health/ >/dev/null || exit 1
CMD ["node", "runner.mjs"]
