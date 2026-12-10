FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY . .
RUN test -f pnpm-lock.yaml && CI=true pnpm install

ARG VITE_EXECUTOR=https://executor.mutinynet.arkade.sh
ARG VITE_LNURL=https://lnurl.mutinynet.arkade.sh
ARG VITE_EXPLORER=https://explorer.mutinynet.arkade.sh
ARG VITE_SOLVER
ARG VITE_SOLVER_CARD
# The page pins the world to the SHA-256 of the manifest this image serves.
RUN if [ -f deploy/mutinynet/manifest.json ]; then export VITE_WORLD="$(sha256sum deploy/mutinynet/manifest.json | cut -d' ' -f1)"; fi \
    && pnpm --filter @heroes/app build

FROM node:24-bookworm-slim AS runtime
COPY --from=build /app /app
WORKDIR /app/apps/heroes
ENV PORT=5310 \
    HEROES_WEB=dist \
    HEROES_ADMIN_PORT=5311 \
    HEROES_ADMIN_WEB=dist-operator \
    HEROES_MANIFEST=../../deploy/mutinynet/manifest.json \
    HEROES_DB=/data/heroes.sqlite
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 5310
VOLUME ["/data"]
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s CMD ["node", "-e", "const bind = process.env.HEROES_ADMIN_HOST ?? '0.0.0.0'; const host = bind === '0.0.0.0' ? '127.0.0.1' : bind.includes(':') ? '[' + (bind === '::' ? '::1' : bind) + ']' : bind; Promise.all([fetch('http://127.0.0.1:' + process.env.PORT + '/api/ready'), fetch('http://' + host + ':' + process.env.HEROES_ADMIN_PORT + '/')]).then(results => process.exit(results.every(res => res.ok) ? 0 : 1), () => process.exit(1))"]
CMD ["node", "--import", "tsx", "src/server/main.ts"]
