# One image serves the API and the built web app from the same origin
# (docs/specs/technical-spec.md, Hosting).

FROM node:22-bookworm-slim AS build
WORKDIR /app
# Manifests first so dependency installs are cached across source changes.
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci
COPY . .
# Workspaces can get their own node_modules when versions differ from the root;
# make sure both exist so the runtime copies below work either way.
RUN npm run build && npm prune --omit=dev \
 && mkdir -p apps/api/node_modules packages/shared/node_modules

FROM node:22-bookworm-slim
LABEL org.opencontainers.image.source="https://github.com/chloeseitz27/Garage-Equipment-Tracker"
LABEL org.opencontainers.image.description="GET IT: Garage Equipment Tracker & Inventory Tool"
ENV NODE_ENV=production \
    PORT=3001
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json packages/shared/
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/packages/shared/node_modules packages/shared/node_modules
COPY --from=build /app/apps/api/package.json apps/api/
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/api/node_modules apps/api/node_modules
COPY --from=build /app/apps/web/package.json apps/web/
COPY --from=build /app/apps/web/dist apps/web/dist
# Lets the image run without Azure (STORAGE=json) for local smoke tests.
COPY --from=build /app/data/seed data/seed
RUN mkdir -p data/runtime data/photos && chown -R node:node data
USER node
EXPOSE 3001
CMD ["node", "apps/api/dist/index.js"]
