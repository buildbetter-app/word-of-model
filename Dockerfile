FROM node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20 AS build
WORKDIR /src
RUN corepack enable
COPY . .
RUN COREPACK_ENABLE_DOWNLOAD_PROMPT=0 pnpm install --frozen-lockfile --ignore-scripts
RUN pnpm build

FROM node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20
WORKDIR /app
COPY --from=build /src/dist/wom.mjs /app/wom.mjs
COPY LICENSE THIRD_PARTY_NOTICES.md /app/
RUN install -d -o node -g node /data
USER node
ENV WOM_HOST=0.0.0.0 WOM_DB=/data/wom.sqlite
VOLUME /data
EXPOSE 8787
HEALTHCHECK CMD ["node","-e","fetch('http://127.0.0.1:8787/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["node","/app/wom.mjs"]
CMD ["serve"]
