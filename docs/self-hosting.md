# Self-host Word of Model

Run one `wom serve` process against one persistent SQLite file. The service makes no outbound requests. It does not need a cloud account or a GitHub OAuth app. The shipped bundle contains the catalog, not a database or seed reviews.

## Build and run

Build the bundle from source as in the [quick start](../README.md#quick-start). For local use you can run:

```sh
install -d -m 0700 ./wom-data
node dist/wom.mjs serve --host 127.0.0.1 --port 8787 --db ./wom-data/wom.sqlite
```

Keep SQLite and its backups in an operator-only directory (mode 0700). The service creates database and backup files at mode 0600. Check those modes on existing deployments, including the live WAL and SHM files.

The first stdout line is a JSON `listening` event with the bound host and port. Check `GET /healthz` on that origin. Clients must configure the origin explicitly; the CLI has none built in.

To use a container, build it locally from the checkout. This example publishes the container only on loopback, with an ephemeral host port:

```sh
docker build --tag wom-local .
docker volume create wom-data
docker run --rm --name wom-local --read-only \
  --mount type=volume,source=wom-data,target=/data \
  --publish 127.0.0.1::8787 \
  --env WOM_PUBLIC_ORIGIN=http://127.0.0.1 \
  --env WOM_TRUSTED_PROXY_HOPS=0 wom-local
docker port wom-local 8787/tcp  # Run in another terminal.
```

Use the host port printed by `docker port` in your explicitly configured client origin. The container runs as `node`. A bind mount in place of the named volume needs mode 0700 and must be owned by the container service user. Do not run multiple replicas against the same file. Back up the volume, including before upgrades. For an externally reachable instance, put TLS in front, set `WOM_PUBLIC_ORIGIN` to your HTTPS origin, and set `WOM_TRUSTED_PROXY_HOPS` to the number of trusted proxy hops. The proxy must not buffer `text/event-stream`, which legacy MCP clients may receive. Configure the proxy to sanitize forwarded client-address headers; do not rely on a proxy count if clients can bypass that proxy.

## Deploy on Fly.io

The repository's `fly.toml` is the configuration of the public instance: one machine and one 1 GB volume. It builds the `fly` target of the `Dockerfile`. Fly mounts a volume owned by root, so that target starts as root only to give `/data` to the `node` user, then drops privileges before the service starts.

```sh
fly apps create <your-app>
fly deploy --ha=false          # first deploy creates the volume named in fly.toml
fly certs add <your-domain>    # then create the A and AAAA records it prints
```

Before deploying your own copy, change `app` and set `WOM_PUBLIC_ORIGIN` to your origin in `fly.toml`. Keep `WOM_TRUSTED_PROXY_HOPS = "2"`: Fly Proxy appends the client address and then the app's own address to `X-Forwarded-For`. Keep exactly one machine: SQLite has one writer, and rate limits and the aggregate cache live in the process.

Run operator commands as the `node` user, so new files keep the right owner:

```sh
fly ssh console -C "setpriv --reuid=node --regid=node --init-groups node /app/wom.mjs admin --db /data/wom.sqlite invite create --group my-team --uses 5"
```

Fly takes a daily snapshot of the volume. For a consistent copy you control, use `admin backup` as described below and copy the file off the machine.

## Service settings

Flags override the corresponding environment variables. Invalid settings stop startup with exit code 2 and identify the rejected setting without printing its value.

| Setting | Default | Use |
| --- | --- | --- |
| `--host` / `WOM_HOST` | `127.0.0.1` (`0.0.0.0` in the container) | Address to bind. |
| `--port` / `WOM_PORT` | `8787` | Port to bind. For source runs, `0` picks a free port. Inside the container, set a fixed port with `WOM_PORT`, not `--port`, so Docker health checks and port publishing use the same port. |
| `--db` / `WOM_DB` | `./wom.sqlite` (`/data/wom.sqlite` in the container) | Writable path to a regular database file. |
| `--snapshot` / `WOM_SNAPSHOT_PATH` | bundled catalog | Optional snapshot file checked at startup. Restart to adopt a new catalog; there is no hot reload. |
| `WOM_PUBLIC_ORIGIN` | unset | Required when binding off loopback. Only the public hostname and loopback hostnames are accepted as `Host` (except on `/healthz`). |
| `WOM_TRUSTED_PROXY_HOPS` | unset | Required when binding off loopback. Set `0` for no proxy or `1` to `5` for trusted hops. |
| `WOM_ALLOWED_ORIGINS` | empty | Comma-separated allow-list for requests that send an `Origin` header. There is no CORS support. |
| `WOM_REGISTRATION` | `open` | `open` permits anonymous and invited reporters; `invite` requires a code; `closed` disables new registration. |
| `WOM_ANON_DAILY_REVIEW_CAP` | `5000` | Global cap on new self-registered reviews per UTC day (0–1,000,000). |
| `WOM_REVIEWS_CACHE_TTL_S` | `60` | Seconds to cache public review responses (0–3600). `mine` is never cached. |

Both public origin and proxy hops must be set in the container. An unset `WOM_PUBLIC_ORIGIN` exits 2. See the [HTTP contract](spec.md#4-http-api) for routes, limits, and cache rules.

## Operate the service

Run the admin commands against the same SQLite file that the service opened. For a container, run the subcommands inside the service container with database path `/data/wom.sqlite`. The file must already exist.

```sh
node dist/wom.mjs admin --db ./wom-data/wom.sqlite invite create --group my-team --uses 5
node dist/wom.mjs admin --db ./wom-data/wom.sqlite invite list
node dist/wom.mjs admin --db ./wom-data/wom.sqlite reporter list
# Set reporter_id to the intended ID from the list before running these two commands.
node dist/wom.mjs admin --db ./wom-data/wom.sqlite reporter set-group "$reporter_id" review-team
node dist/wom.mjs admin --db ./wom-data/wom.sqlite hide-review "$review_id"
node dist/wom.mjs admin --db ./wom-data/wom.sqlite unhide-review "$review_id"
node dist/wom.mjs admin --db ./wom-data/wom.sqlite reporter revoke "$reporter_id"
node dist/wom.mjs admin --db ./wom-data/wom.sqlite backup ./wom-data/wom-backup.sqlite
```

Set `review_id` to the id on the individual review before running the moderation commands. A hidden review leaves public reads and summaries immediately. Its owner can still see it through `mine`.

An invite code is printed once. Give it only to the intended reporter. A group's reporters share one vote in public aggregates. Use `none` as the group to remove a group assignment. Revocation excludes the reporter's reviews from the next public answer. Take backups with the command above so the copy includes SQLite's committed WAL state. To restore, stop the service, keep the old files separately, restore the backup, then restart.

## Upgrade from schema 001

Back up the database with the running version before upgrading. On startup the new service applies migration 002, discards legacy delegation reviews and preserves reporter tokens and invitations. Remove `WOM_MIN_GROUPS` from the service environment if it was set. Upgrade local clients with the service to use contract 2. Admin commands require the database to have the current schema.

## Draft releases

The draft release attaches a tarball containing the bundle and licence texts, plus `SHA256SUMS`. The tag must match the version reported by the built bundle. Repository owners should restrict creation, updates and deletion of `v*` tags to the designated release principal with a tag ruleset.
