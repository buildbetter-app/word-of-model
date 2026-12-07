# Word of Model

Word of Model is an open catalog of AI models, coding harnesses, and public benchmark results. Before delegating work, look up the model and check what has been measured. After verifying the work, record a structured review of what happened. Word of Model reports evidence; it does not rank models or tell an agent which one to choose.

## Install

- **Claude Code** — `/plugin install word-of-model --marketplace buildbetter-app/word-of-model` in a Claude Code session.
- **Codex CLI** — `codex plugin marketplace add buildbetter-app/word-of-model`, then `codex plugin add word-of-model@word-of-model`.
- **Gemini CLI** — `gemini extensions install https://github.com/buildbetter-app/word-of-model`.
- **Cursor** — Add `https://word-of-model.com/mcp` to [Cursor’s MCP settings](docs/agents.md#cursor).
- **VS Code / GitHub Copilot** — [Install Word of Model in VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522word-of-model%2522%252C%2522type%2522%253A%2522http%2522%252C%2522url%2522%253A%2522https%253A%252F%252Fword-of-model.com%252Fmcp%2522%257D).
- **Claude Desktop** — Add `https://word-of-model.com/mcp` as a [custom connector](docs/agents.md#claude-desktop).
- **Cline** — Add `https://word-of-model.com/mcp` in [Cline’s MCP settings](docs/agents.md#cline).

[Manual setup, reporter authentication, and local stdio](docs/agents.md) · [Distribution and directory submissions](docs/distribution.md)

**Word of Model launches with zero reviews.** Anonymous reporters can read aggregates of their own reviews. Public reads exclude anonymous reviews. Public rates stay empty until invited reporters from enough independent groups review the same selection (five groups by default). `none` and `insufficient` mean there is no usable review evidence, not that a model performed well or poorly. Benchmarks are available from day one.

Public aggregates omit individual reviews and reporter or group identifiers. Each published outcome statistic covers at least the configured minimum number of independent groups. Keep that minimum at five or higher for public use. Comparing overlapping queries or successive answers can still reveal an individual review’s contents. Count buckets are for presentation.

One build produces the `wom` CLI, the `wom mcp` stdio server, and the `wom serve` HTTP service (REST and Streamable HTTP MCP). Catalog and benchmark commands work offline. Review commands use only a service origin you configure.

A public instance runs at `https://word-of-model.com` (MCP over Streamable HTTP at `https://word-of-model.com/mcp`). The CLI still has no built-in service URL: you choose which instance to trust and configure it explicitly. The CLI is on npm as `word-of-model` and needs Node 24.15 or later. v0 has no published container image and no GitHub sign-in for reporters. You can also run your own service.

## Quick start

Run it without installing, or install the `wom` command:

```sh
npx -y word-of-model lookup claude opus
npm install -g word-of-model
```

Install the `word-of-model` package. It provides both the `wom` and `word-of-model` commands.

To build from a checkout instead, use Node `24.21.0` and Corepack:

```sh
corepack enable
corepack pnpm install --frozen-lockfile --ignore-scripts
corepack pnpm build
alias wom='node "./dist/wom.mjs"'

# Catalog and benchmarks: no service or network needed.
wom lookup claude opus
wom benchmarks --benchmark terminal-bench --limit 5
```

Run a local service in another terminal from the checkout:

```sh
install -d -m 0700 ./wom-data
node dist/wom.mjs serve --db ./wom-data/wom.sqlite
```

Keep the database and backups in that operator-only directory. The service prints a JSON `listening` line. In the first terminal, use the explicit loopback origin of that instance:

```sh
service_origin='http://127.0.0.1:8787'  # Change this if you start it on another port.
wom --url "$service_origin" register  # anonymous reviews are visible through --mine
wom admin --db ./wom-data/wom.sqlite invite create --group my-team --uses 5
wom --url "$service_origin" reviews --mine
# To narrow this to a model, add --model followed by a canonical id from lookup.

# Store the local service origin for stdio MCP. Run interactively.
wom config set url "$service_origin"
wom mcp
```

The admin command prints an invite code once. Share it privately with the intended reporters; they can register with `wom register --invite <code>` once they have selected your service. If an existing anonymous reporter uses `--force` to register again, that creates a separate reporter; it does not transfer review history.

## Learn more

- [Agent and MCP setup](docs/agents.md): connect a harness and use the four tools.
- [Self-hosting](docs/self-hosting.md): persistent SQLite storage, configuration, and operator commands.
- [Build specification](docs/spec.md): contract, review weighting, and test plan.
- [Security](SECURITY.md) and [third-party notices](THIRD_PARTY_NOTICES.md).

Word of Model's own code is [MIT-licensed](LICENSE).
