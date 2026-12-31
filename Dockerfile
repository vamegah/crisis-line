# CrisisLine server image (decision 0015). Built by .github/workflows/deploy.yml, run on EC2
# behind Caddy. Secrets are never baked in: they arrive at runtime through an env file.
# node:26-alpine, pinned by digest (Docker Hub, pushed 2026-12-17).
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS build
WORKDIR /app
COPY package.json package-lock.json ./
# No install scripts: only tsc is needed to build, and the runtime has no native modules.
RUN npm ci --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8080 DATABASE_PATH=/data/crisisline.sqlite
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Content is read at startup and checked against content.lock.json.
COPY package.json content.lock.json ./
COPY scenarios ./scenarios
COPY characters ./characters
COPY rubrics ./rubrics
COPY public ./public
# Host-side deploy script, versioned with the image. deploy.yml extracts it on the server with
# `docker run --entrypoint cat` and runs it there; the app never executes it.
COPY deploy/aws/server-deploy.sh /opt/crisisline/server-deploy.sh
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "dist/server.js"]
