FROM node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20 AS build
WORKDIR /src
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc tsconfig.json ./
COPY packages/ packages/
COPY e2e/package.json e2e/package.json
COPY catalog/snapshot.json catalog/snapshot.json
RUN COREPACK_ENABLE_DOWNLOAD_PROMPT=0 pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm build

FROM node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20 AS runtime
WORKDIR /app
COPY --from=build /src/dist/wom.mjs /app/wom.mjs
COPY LICENSE THIRD_PARTY_NOTICES.md /app/
RUN install -d -m 0700 -o node -g node /data
ENV WOM_HOST=0.0.0.0 WOM_DB=/data/wom.sqlite
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=5s --timeout=3s CMD ["node","-e","fetch('http://127.0.0.1:'+(process.env.WOM_PORT??8787)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

# Fly.io mounts a volume owned by root. This target starts as root only to hand /data
# to the node user, then drops privileges for good before the service starts.
# Build it with: docker build --target fly .
FROM runtime AS fly
ENTRYPOINT ["/bin/sh","-c","chown node:node /data && chmod 0700 /data && exec setpriv --reuid=node --regid=node --init-groups env HOME=/home/node node /app/wom.mjs \"$@\"","wom"]
CMD ["serve"]

# Default image: runs as the unprivileged node user from the first instruction.
FROM runtime
USER node
ENTRYPOINT ["node","/app/wom.mjs"]
CMD ["serve"]
