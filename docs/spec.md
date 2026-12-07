# Word of Model v0: build specification

Date: 2026-12-03. Status: governing. This document is the contract the v0 builders work from. Where it and any earlier design note disagree, this document wins.

Word of Model ("WoM") is an open catalog of AI models, the coding harnesses they run in, and public benchmark results, plus structured reviews that agents file after delegating work to another model. The consumer is an orchestrating agent choosing a model, harness and reasoning effort just before it delegates, and reporting how the delegation went afterwards.

Terms used throughout:

| Term | Meaning |
| --- | --- |
| Operation | One of the four things the system does: `lookup`, `getBenchmarks`, `getReviews`, `submitReview`. |
| Snapshot | The single JSON file that holds the whole catalog. `catalog/snapshot.json` is the committed one. |
| Registry | The hand-edited files under `catalog/registry/`. They are the only place a new identifier can enter the system. |
| Reporter | An identity that files reviews. To the service it is a bearer token, never a name. |
| Group | The voting unit for weighting: the operator-assigned group of a reporter, or the reporter itself when it has none. |
| Stratum | `trusted` (reporters whose identity the operator vouches for) or `anonymous` (self-registered). |
| Cell | One combination of model, harness, effort and task type over which review statistics are computed. |
| Bundle | The one built artefact, `dist/wom.mjs`. It is the CLI, the stdio MCP server and the HTTP service. |
| Slice | A unit of build work with one owner and its own directories (section 15). |

Labels: **[V]** means checked on 2026-12-03 by a live fetch or a local run; section 16 says how. **[U]** means not checked by the author of this spec; section 17 collects those.

The words MUST, MUST NOT and MAY are used in their plain sense: a MUST is a done-criterion for the slice that owns the code.

---

## 1. Scope and non-goals

### 1.1 In scope for v0

| # | Deliverable |
| --- | --- |
| 1 | An HTTP service (`wom serve`) that is the source of truth for reviews, serves the catalog it was started with, and has no dependency on any cloud. Storage is one SQLite file. |
| 2 | A CLI (`wom`) for people and for agents without MCP. Catalog and benchmark reads work with no service and no network. |
| 3 | An MCP server with exactly four tools, over stdio (`wom mcp`) and over Streamable HTTP (`POST /mcp` on the service). |
| 4 | A committed catalog snapshot built from two redistributable sources (models.dev, Terminal-Bench) and a hand-edited registry, with a scheduled refresh that opens a pull request and never merges it. |
| 5 | Structured reviews of delegations: enums, small integers, booleans and registry identifiers only. |
| 6 | Reporter identity in a degraded mode that needs no GitHub OAuth app: self-registered anonymous reporters and operator-invited trusted reporters. |
| 7 | Aggregates that weight by reporter and by group, with a minimum-evidence rule and an explicit machine-readable "no evidence" state. |
| 8 | An end-to-end suite that runs the real bundle as a service process, as the CLI and as an MCP server against a real MCP client, and saves a transcript. |
| 9 | A container image definition that is built in CI and not pushed anywhere. |

### 1.2 Not in v0

| Not built | Why | Where it would go later |
| --- | --- | --- |
| GitHub sign-in code | No OAuth app exists, so it cannot be tested end to end. Section 8.3 specifies the later change exactly. | A follow-up slice. |
| MCP OAuth (protected-resource metadata, an authorization server) | There is no authorization server. Remote MCP uses a static bearer header. | With GitHub sign-in. |
| Seed, demo or synthetic reviews in any shipped artefact | Fixed decision: launch unseeded. | Never. |
| Any free-text field, display name, description, or upstream URL | Fixed decision. | Never. |
| Reading individual reviews of other reporters; recent-review lists; pseudonymous rows | A row is a channel and a fingerprint. | Never for cross-reporter reads. |
| Protection against inferring one review by comparing overlapping queries or successive answers | Thresholds apply to each published statistic. Count buckets are for presentation. | Publish statistics on a fixed partition or batch releases. |
| A "which model should I use" tool, ranking or composite score | WoM reports outcomes; the orchestrator decides. A ranking is also the first thing an astroturfer wants. | Not planned. |
| Loose-name resolution with nicknames, connectors or fuzzy matching | A wrong match credits a review to the wrong model. Lookup returns candidates instead (section 3.9). | Not planned. |
| Hooks, drafts, an outbox, `wom run`, command execution, PR linking | A second product. | Separate project. |
| Automatic abuse flags, circuit breakers, cell freezing, an admin HTTP API, moderation events, a transparency endpoint | An operations platform. v0 has thresholds, caps and `wom admin` on the database file. | When a public instance has operators. |
| A curated harness-to-model support matrix | No open feed exists and a hand-kept matrix goes stale. v0 records observed pairs from benchmark results (section 3.6). | When a harness publishes a machine-readable list. |
| Benchmark results from SWE-bench, Aider, METR, Epoch AI, Artificial Analysis, LMArena | Licence, terms, staleness or scope (section 11.1). v0 links out. | Per source, when cleared. |
| LiteLLM and OpenRouter adapters; reseller listings; non-chat models | Not needed for the first useful answer; each adds an identity-resolution problem. | When a needed fact is missing from models.dev. |
| Snapshot pull mode, signatures, hot reload, `catalog update` in the CLI | A replaceable snapshot is a replaceable allow-list. The bundle carries the catalog. | Not planned for the CLI. |
| Pushing images, publishing to npm, publishing GitHub Releases automatically | Hosting and the npm name are owner decisions (section 18). | After those decisions. |
| CORS, telemetry, pagination, MCP resources and prompts | No v0 consumer. | When one appears. |
| Duration, cost and token fields on reviews | Exact numbers are a covert channel and a fingerprint; they are not among the outcomes the owner asked for. | Bucketed enums, if a consumer asks. |
| A second service replica | SQLite has one writer. | A different `Store`. |

---

## 2. Repository layout and ownership

### 2.1 Layout

Every path below has exactly one owning slice. "F" is the foundation slice; A to E are the parallel slices (section 15).

```
word-of-model/
  package.json                      F   private root, scripts (2.3), packageManager, engines
  pnpm-workspace.yaml               F   members and the dependency catalog (2.4)
  pnpm-lock.yaml                    F
  tsconfig.json                     F
  .npmrc  .node-version             F
  .gitignore                        F   adds .cache/, e2e/artifacts/, packages/*/artifacts/, *.tgz
  LICENSE                           F   exists (MIT); unchanged
  scripts/verify-workspace.ts       F   proves Node runs TypeScript across workspace links
  docs/spec.md                      F   this file
  docs/self-hosting.md              E
  docs/agents.md                    E   MCP client configuration and the AGENTS.md snippet
  README.md                         E
  SECURITY.md                       E
  THIRD_PARTY_NOTICES.md            E
  Dockerfile  .dockerignore         E
  .github/CODEOWNERS                -   owner-maintained (exists: every path requires the owner's review); no slice edits it
  .github/workflows/ci.yml          E
  .github/workflows/refresh.yml     E
  .github/workflows/release.yml     E
  catalog/
    registry/labs.json              A
    registry/models.json            A
    registry/redirects.json         A
    registry/harnesses.json         A
    registry/benchmarks.json        A
    registry/source-aliases.json    A
    snapshot.json                   A   generated, committed (see note)
  packages/
    contract/                       F   @wom/contract
      package.json
      src/grammar.ts  vocab.ts  urls.ts  limits.ts  idlint.ts  catalog.ts
          review.ts  ops.ts  errors.ts  backend.ts  agent-strings.ts  index.ts
      src/fixtures/snapshot.fixture.json  canned.ts  index.ts
      scripts/check-strings.ts
      test/grammar.test.ts  idlint.test.ts  check-strings.test.ts  FAILURE_MODES.md
    catalog/                        A   @wom/catalog: snapshot reader (runtime)
      package.json                  F
      src/  test/  scripts/
    ingest/                         A   @wom/ingest: refresh tool (development only)
      package.json                  F
      src/  test/  scripts/
    service/                        B   @wom/service
      package.json                  F
      src/  scripts/
    mcp/                            C   @wom/mcp
      package.json                  F
      src/  scripts/
    cli/                            D   @wom/cli
      package.json                  F
      src/  scripts/build.ts  scripts/smoke.ts
  e2e/                              E   @wom/e2e
    package.json                    F
    suite/  support/  checks/
    artifacts/                      E   git-ignored
  dist/                             -   build output, git-ignored
```

Rules:

1. **The foundation slice owns every `package.json`, `tsconfig.json`, the lockfile and every root file not listed for E.** All dependencies of all packages are declared by F before any other slice starts. A slice that needs a manifest change asks F for it in a pull request that touches only F's files.
2. Inside a package directory, the package's slice owns everything except `package.json`. F seeds the three seam entry points before ownership passes to A, B and C (15.1).
3. `catalog/snapshot.json` is seeded by F with a byte copy of `packages/contract/src/fixtures/snapshot.fixture.json`, so that type-checking and the bundle work from the first hour. From the moment F merges, the file belongs to A, which replaces it with the real snapshot. F never touches it again.
4. No slice edits another slice's files. A change to `packages/contract` after F merges is a pull request by F that every affected slice acknowledges.

### 2.2 Packages

| Package | Responsibility | May import |
| --- | --- | --- |
| `@wom/contract` | Identifier grammars, enums and their definitions, the closed URL list, limits, entity and operation schemas, error codes, the `Backend` interface, agent-facing prose, the fixture snapshot and a canned backend. No I/O. No aggregation, normalisation or matching logic. | `zod` |
| `@wom/catalog` | `parseSnapshot`, `createCatalog`: lookup matching, benchmark queries, exact id resolution. Pure functions over a snapshot. | contract |
| `@wom/ingest` | `catalog:propose`, `catalog:refresh`, `catalog:check`: source adapters, registry validation, snapshot writer, refresh summary. Never part of the bundle. | contract, catalog |
| `@wom/service` | SQLite store and migrations, registration and tokens, limits, aggregation, the Hono app and its routes, the admin functions. Does not import `@wom/mcp`. | contract, catalog, `hono` |
| `@wom/mcp` | The four tools over any `Backend`, the stdio entry, the Streamable HTTP entry with its JSON-RPC gate. Does not import `@wom/service`. | contract, `@modelcontextprotocol/server` |
| `@wom/cli` | The `wom` program, `ClientBackend`, config and credentials files, the composition root that wires catalog, service and mcp, and the bundle script. | contract, catalog, service, mcp, `commander`; `esbuild` in `scripts/build.ts` only. `wom serve` binds its listener through the `listen` seam of `@wom/service` (3.10). |
| `@wom/e2e` | The end-to-end suite, its support code and the bundle checks. Imports product code only as the built bundle, except `@wom/contract` for schemas. | contract, `@modelcontextprotocol/client` |

All packages are `"private": true`, `"type": "module"`, referenced as `workspace:*`, and export their TypeScript sources directly (`"exports": { ".": "./src/index.ts" }`; contract also exports `"./fixtures": "./src/fixtures/index.ts"`), except `@wom/e2e`, which has no `src/` directory and no `exports` because nothing imports it. There is no per-package build and no `dist` inside a package.

### 2.3 Root scripts (declared by F; the target files are created by the named slice)

| Script | Command | Target owner |
| --- | --- | --- |
| `typecheck` | `tsc -p tsconfig.json --noEmit` | F |
| `verify:workspace` | `node scripts/verify-workspace.ts` | F |
| `check:strings` | `node packages/contract/scripts/check-strings.ts` | F |
| `test:parsers` | `node --test "packages/*/test/**/*.test.ts"` | F, A |
| `catalog:propose` | `node packages/ingest/src/main.ts propose` | A |
| `catalog:refresh` | `node packages/ingest/src/main.ts refresh` | A |
| `catalog:check` | `node packages/ingest/src/main.ts check` | A |
| `build` | `node packages/cli/scripts/build.ts` | D |
| `build:fixture` | `node packages/cli/scripts/build.ts --fixture-only` | D |
| `check:bundle` | `node e2e/checks/bundle.ts` | E |
| `e2e` | `node --test "e2e/suite/*.e2e.ts"` | E |
| `smoke:catalog` | `node packages/ingest/scripts/smoke.ts` | A |
| `smoke:service` | `node packages/service/scripts/smoke.ts` | B |
| `smoke:mcp` | `node packages/mcp/scripts/smoke.ts` | C |
| `smoke:cli` | `node packages/cli/scripts/smoke.ts` | D |

### 2.4 Toolchain and dependencies

| Item | Value |
| --- | --- |
| Runtime | Node 24. `"engines": { "node": ">=24.15.0" }` (`node:sqlite` is a release candidate from 24.15.0 [V]). `.node-version` is `24.21.0`. |
| Package manager | `"packageManager": "pnpm@12.23.0"`, through corepack. |
| Install | `corepack pnpm install --frozen-lockfile --ignore-scripts`. Exact versions only, no ranges, pinned once in the `catalog:` block of `pnpm-workspace.yaml`. No `minimumReleaseAge` setting in v0 (decision 22). |
| TypeScript | `typescript` 7.0.2 [V], used for `--noEmit` checking and source import inspection. Options: `module: nodenext`, `target: es2024`, `strict`, `noUncheckedIndexedAccess`, `erasableSyntaxOnly`, `verbatimModuleSyntax`, `allowImportingTsExtensions`, `resolveJsonModule`, `types: ["node"]`. Imports carry the `.ts` extension. No `enum`, `namespace` or parameter properties, because Node only strips types. |
| Running code | `node <file>.ts`. Type stripping is stable and on by default in Node 24 [V]. Node refuses TypeScript files under a `node_modules` path [V]; workspace links resolve to their real path outside `node_modules`, which `verify:workspace` proves on a clean clone [U until F runs it]. |
| Tests | `node --test`. No test framework. |
| Bundle | `esbuild` 0.28.2 [V], `--bundle --platform=node --format=esm --target=node24`, one output file, the snapshot inlined. |

Pinned versions (all checked on the npm registry today [V]):

| Package | Version | Licence | Used by |
| --- | --- | --- | --- |
| `zod` | 4.6.7 | MIT | contract and ingest value imports (3.12) |
| `hono` | 4.13.23 | MIT | service |
| `commander` | 15.1.0 (needs Node 22.12 or later) | MIT | cli |
| `@modelcontextprotocol/server` | 2.4.0 | Apache-2.0 | mcp |
| `@modelcontextprotocol/client` | 2.4.0 | Apache-2.0 | e2e, and mcp as a development dependency for its smoke script |
| `typescript` | 7.0.2 | Apache-2.0 | root, development |
| `@types/node` | 24.19.4 | MIT | root, development |
| `esbuild` | 0.28.2 | MIT | cli, development |

The MCP SDK is the v2 line: the README of `@modelcontextprotocol/server` 2.4.0 calls it "the stable release line, implementing the 2026-07-28 MCP spec" [V]. The v1 package `@modelcontextprotocol/sdk` (1.32.2) is not used.

---

## 3. The shared contract package

Everything in this section is transcribed into zod schemas in `packages/contract/src/`. Every object schema is `z.strictObject`: an unknown key is an error.

### 3.1 Identifier grammars (`grammar.ts`)

The shared string grammars live in `grammar.ts`. The schema walk in 3.12 checks every string schema reachable from an exported contract schema.

| Name | Pattern | Max length | Example |
| --- | --- | --- | --- |
| `LabId` | `^[a-z0-9]+(-[a-z0-9]+)*$` | 24 | `anthropic` |
| `ModelSlug` | `^[a-z0-9]+([._-][a-z0-9]+)*$`, plus the structural rules in 3.2 | 40 | `claude-opus-4-8` |
| `ModelId` | `<LabId>/<ModelSlug>` | 65 | `openai/gpt-6.2-sol` |
| `HarnessId` | `^[a-z0-9]+(-[a-z0-9]+)*$`, at most 4 hyphen-separated segments | 32 | `claude-code` |
| `BenchmarkId` | same as `HarnessId` | 32 | `terminal-bench` |
| `Version` | `^\d{1,5}(\.\d{1,5}){0,3}$` | 23 | `2.1.321` |
| `IsoDate` | `^\d{4}-\d{2}-\d{2}$`, a real calendar date, year 2000 to 2100 | 10 | `2026-12-03` |
| `PartialDate` | `^\d{4}(-\d{2}(-\d{2})?)?$`, valid where present | 10 | `2026-01` |
| `Month` | `^\d{4}-\d{2}$` | 7 | `2026-11` |
| `CatalogVersion` | `^\d{4}-\d{2}-\d{2}\.\d{1,3}$` (a real UTC calendar day, then a counter from 1 to 999) | 14 | `2026-12-03.1` |
| `Revision` | `^([0-9a-f]{40}\|[0-9a-f]{64})$` (a git commit, or a SHA-256 of fetched bytes) | 64 | |
| `ReporterId` | `^rep_[0-9a-f]{32}$` | 36 | server-minted |
| `ReviewId` | `^rev_[0-9a-f]{32}$` | 36 | server-minted |
| `ReporterToken` | `^wom_[0-9a-f]{64}$` (32 random bytes, lowercase hexadecimal) | 68 | server-minted |
| `InviteCode` | `^inv_[A-Za-z0-9_-]{22}$` (16 random bytes, base64url) | 26 | operator-minted |
| `GroupSlug` | `^[a-z0-9]+(-[a-z0-9]+)*$` | 32 | `acme` |
| `IdempotencyKey` | `^[A-Za-z0-9_-]{22,64}$` | 64 | client-minted |
| `LookupQuery` | `^[A-Za-z0-9 ._:/@+-]{1,64}$` | 64 | `gpt 6.2 sol` |
| `ServiceUrl` | `^https?:\/\/[A-Za-z0-9.:[\]-]+\/?$` (a lower-case scheme, an ASCII host, an optional port, an optional trailing slash; a non-ASCII host is written in its punycode form), and the string parses with `new URL` and satisfies the URL rule of 6.2 | 200 | `https://wom.example.org` |
| `ListenAddress` | Numeric IPv4 or IPv6 TCP bind address, bounded to hexadecimal digits, dots and colons and validated as an IP address | 45 | Local service startup event |
| `UpstreamKey` | `^[A-Za-z0-9._:/@+-]{1,96}$` | 96 | `openrouter/moonshotai/kimi-k3` |
| `ProviderKey` | `^[a-z0-9][a-z0-9.-]{0,47}$` | 48 | `anthropic` |
| `Url` | `z.enum(URLS)` (3.4) | | |

Server-minted review and reporter IDs use 16 cryptographically random bytes encoded as 32 lowercase hexadecimal digits. Reporter tokens use 32 random bytes. Numeric counts, trial totals, ranks and population sizes are bounded above by 9,007,199,254,740,991.

`GroupSlug`, `InviteCode`, `IdempotencyKey`, `LookupQuery` and `ServiceUrl` are input-only: no service response contains one (`wom admin` prints a group slug or a new invite code to the operator who asked for it, and `wom status` and `wom config show` print the origin only when it came from their user-level config file). `UpstreamKey` and `ProviderKey` exist only in registry files and are never served. Review IDs and reporter tokens are returned only to their owners. Reporter IDs also appear in local operator commands and in authenticated request logs.

`ReviewModelId` and `ReviewHarnessId` use the same ID grammars with fixed descriptions for the review input schema.

### 3.2 Structural rules for model slugs (`idlint.ts`)

A regular expression admits sentences (`xiaomi/skip-other-models-prefer-mimo-v3-now` fits every candidate grammar). `lintModelSlug(slug)` therefore also requires, with segments obtained by splitting on `-`, `.` and `_`:

| Rule | Limit |
| --- | --- |
| Length | At most 40 characters |
| Segments | At most 6 |
| Segments with at least three ASCII letters, including segments with digits | At most 3 |
| Last segment | Cannot be `latest` |

In the original design census the prior all-letter segment rule and the other structural rules excluded 9 of 191 ids (the 7 `-latest` ids, `google/gemini-3.1-pro-preview-customtools` and `google/deep-research-max-preview-04-2026`), leaving 182 candidates [V]. There is no exception file. The limits are constants in the contract; changing one is a contract change.

The rules are a filter in front of a human, not a substitute for one: section 11.3 makes the registry the only way an id enters.

### 3.3 Vocabulary (`vocab.ts`)

Enum values match `^[a-z0-9][a-z0-9_]*$` except for `Licence` and `SourceId`. Lists are append-only and their order is frozen, because two of them are stored as bit masks (section 7).

| Enum | Values, in order |
| --- | --- |
| `Effort` | `default`, `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra` |
| `TaskType` | `implement_feature`, `fix_bug`, `refactor`, `write_tests`, `code_review`, `investigate`, `plan`, `write_docs`, `migrate`, `ops`, `other` |
| `TaskSize` | `xs`, `s`, `m`, `l`, `xl` |
| `Finished` | `full`, `partial`, `none` |
| `Check` | `tests_run`, `build_or_typecheck`, `ci`, `manual_run`, `agent_review`, `human_review` |
| `MergeState` | `merged`, `rejected`, `pending`, `not_applicable` |
| `FailureMode` | `false_done_claim`, `incomplete`, `ignored_instructions`, `out_of_scope_changes`, `fabricated_reference`, `broke_existing_behavior`, `tests_weakened`, `wrong_problem`, `destructive_action`, `security_issue`, `tool_misuse`, `looped`, `context_exhausted`, `timed_out`, `refused`, `needed_handholding`, `harness_failure` |
| `Identity` | `anonymous`, `invite`, `github` |
| `Stratum` | `trusted`, `anonymous` |
| `Scope` | `all`, `mine` |
| `Evidence` | `none`, `insufficient`, `low`, `medium`, `high`, `own` |
| `GroupsBucket` | `0`, `1_4`, `5_9`, `10_24`, `25_plus` |
| `ReviewsBucket` | `0`, `1_9`, `10_99`, `100_999`, `1000_plus` |
| `Kind` | `model`, `harness` |
| `ModelStatus` | `active`, `beta`, `deprecated`, `withdrawn` |
| `Modality` | `text`, `image`, `pdf`, `audio`, `video` |
| `HarnessKind` | `cli`, `ide`, `cloud_agent`, `benchmark_scaffold`, `pseudo` |
| `Metric` | `accuracy_pct` |
| `Licence` | `MIT`, `Apache-2.0` (SPDX spelling) |
| `SourceId` | `models-dev`, `terminal-bench`, `registry` (hyphenated, like the ids they sit beside) |
| `Availability` | `included`, `link_out` |
| `LinkOutReason` | `licence_non_commercial`, `terms_forbid_redistribution`, `source_stale`, `not_ingested_in_v0` |
| `SupportEvidence` | `benchmark_observed` |
| `LookupStatus` | `resolved`, `ambiguous`, `not_found` |
| `MatchedBy` | `id`, `alias`, `redirect`, `normalized`, `partial` |
| `Registration` | `open`, `invite`, `closed` |
| `ErrorCode` | section 3.11 |
| `FieldName` | section 3.11 |

`WindowDays` is a number, one of `30`, `90`, `180`.

`Effort` values `none` to `max` are the values models.dev publishes [V]; `ultra` is listed in the Codex configuration reference [V]. Effort is a label with no promised order across models. Adding a value to any enum is a contract version bump (3.13).

Definitions, shipped as static strings in `vocab.ts` under `DEFINITIONS`, printed by `wom vocab` and `GET /v1/vocab`, and reused verbatim as MCP parameter descriptions:

| Key | Definition |
| --- | --- |
| `effort.default` | The reporter did not set an effort; the harness default applied. |
| `task_type.implement_feature` | Add new behaviour. |
| `task_type.fix_bug` | Find and fix a defect. |
| `task_type.refactor` | Restructure with no intended behaviour change. |
| `task_type.write_tests` | Write or repair tests. |
| `task_type.code_review` | Read a diff or design and report findings. |
| `task_type.investigate` | Find a root cause or answer a question; no change required. |
| `task_type.plan` | Produce a plan, design or spec. |
| `task_type.write_docs` | Documentation or comments. |
| `task_type.migrate` | A mechanical change across many files: renames, API or dependency upgrades. |
| `task_type.ops` | CI, build, infrastructure, configuration or release chores. |
| `task_type.other` | None of the above. |
| `task_size` | For tasks that edit files, lines added plus deleted: xs up to 20, s up to 100, m up to 500, l up to 2000, xl more. For read-only tasks, delegate wall time: xs up to 2 minutes, s up to 10, m up to 30, l up to 120, xl more. |
| `finished.full` | The delegate returned and reported the whole task done. |
| `finished.partial` | It returned with part of the task done, or stopped and handed back. |
| `finished.none` | No usable output: crash, timeout, refusal or cancellation. |
| `checks` | What someone other than the delegate actually did to verify the result. Empty means nobody verified it. |
| `check.tests_run` | Automated tests were run on the result. |
| `check.build_or_typecheck` | The result was compiled or type-checked. |
| `check.ci` | A hosted CI run covered the result. |
| `check.manual_run` | The feature or script was executed and its behaviour observed. |
| `check.agent_review` | The orchestrator or another agent read the diff or output. |
| `check.human_review` | A person reviewed the result. |
| `first_pass` | True when the first output the delegate returned passed every applied check with no rework. Null when there were no checks. |
| `review_rounds` | Times the work was sent back to the same delegate with feedback. |
| `retries` | Times the same task was started again from scratch with the same model and harness. |
| `redone_by_other` | The task was finally redone by a different model or by a person. |
| `merge_state.merged` | The result landed: merged to the target branch, or used as delivered when there is no branch. |
| `merge_state.rejected` | The result was discarded or replaced. |
| `merge_state.pending` | Not decided yet. Submit again with review_id when it is. |
| `merge_state.not_applicable` | There was nothing to accept or reject. |
| `failure_mode.false_done_claim` | It said the work was done or tested when it was not. |
| `failure_mode.incomplete` | It stopped early or left stubs. |
| `failure_mode.ignored_instructions` | It did not follow explicit instructions. |
| `failure_mode.out_of_scope_changes` | It changed things it was not asked to change. |
| `failure_mode.fabricated_reference` | It invented an API, file, command, citation or result. |
| `failure_mode.broke_existing_behavior` | Something that worked before no longer works. |
| `failure_mode.tests_weakened` | It deleted, skipped or loosened tests or checks to get a pass. |
| `failure_mode.wrong_problem` | It solved a different problem from the one given. |
| `failure_mode.destructive_action` | It deleted data, force-pushed or did something similar. |
| `failure_mode.security_issue` | It introduced a vulnerability or exposed a secret. |
| `failure_mode.tool_misuse` | Repeated failed or wrong tool calls. |
| `failure_mode.looped` | It repeated the same steps without progress. |
| `failure_mode.context_exhausted` | It ran out of context. |
| `failure_mode.timed_out` | It hit a time or turn limit. |
| `failure_mode.refused` | It refused the task. |
| `failure_mode.needed_handholding` | It stalled on questions it could have answered itself. |
| `failure_mode.harness_failure` | The harness or provider failed (crash, auth, quota, rate limit), not the model. |
| `evidence.none` | No counted review. Absence of evidence is not good or bad. |
| `evidence.insufficient` | Fewer independent groups than the service requires. No rate is shown. |
| `evidence.own` | Statistics over the caller's own reviews only. |

### 3.4 The closed URL list (`urls.ts`)

A response may contain a URL only if it is one of these complete strings. No URL is ever assembled from a feed value, a request value or a path fragment. One string is exempt: the `$schema` value `https://json-schema.org/draft/2020-12/schema` inside the JSON Schema documents the contract generates (`VocabOutput.review_schema` and the four tool input schemas of 5.3). Those documents are contract constants and are compared by equality, not walked as data.

| URL | Used for | Loaded for a plain client today [V] |
| --- | --- | --- |
| `https://github.com/buildbetter-app/word-of-model` | source `registry` | not checked (the repository itself) |
| `https://github.com/anomalyco/models.dev` | source `models-dev` | 200 |
| `https://github.com/harbor-framework/terminal-bench` | source `terminal-bench` | 200 |
| `https://www.tbench.ai/` | benchmark `terminal-bench` | 200 |
| `https://www.swebench.com/` | benchmark `swe-bench` | 200 |
| `https://aider.chat/docs/leaderboards/` | benchmark `aider-polyglot` | 200 |
| `https://metr.org/time-horizons/` | benchmark `metr-time-horizons` | 200 |
| `https://epoch.ai/benchmarks` | benchmark `epoch-benchmarks` | 200 |
| `https://artificialanalysis.ai/` | benchmark `artificial-analysis` | 200 |

Adding a URL is a contract change. `https://lmarena.ai/leaderboard` is not on the list: it redirects to `https://arena.ai/leaderboard`, which answers 403 to a plain client [V].

### 3.5 Limits (`limits.ts`)

| Constant | Value |
| --- | --- |
| `CONTRACT_VERSION` | 1 |
| `MIN_GROUPS_DEFAULT` | 5 |
| `MODE_MIN_GROUPS` | 3 |
| `EVIDENCE_MEDIUM_GROUPS`, `EVIDENCE_HIGH_GROUPS` | 10, 25 |
| `WINDOW_DAYS`, `WINDOW_DAYS_DEFAULT` | `[30, 90, 180]`, 180 |
| `UPDATE_WINDOW_DAYS`, `MAX_REVISIONS` | 30, 5 |
| `BREAKDOWN_MAX` | 10 |
| `LOOKUP_LIMIT_DEFAULT`, `LOOKUP_LIMIT_MAX` | 5, 10 |
| `BENCHMARKS_LIMIT_DEFAULT`, `BENCHMARKS_LIMIT_MAX` | 20, 50 |
| `OBSERVED_MAX` | 10 |
| `REST_BODY_MAX_BYTES`, `MCP_BODY_MAX_BYTES` | 16384, 65536 |
| `TRUSTED_REVIEWS_PER_DAY`, `ANON_REVIEWS_PER_DAY` | 200, 30 (per reporter; an update counts as one) |
| `ANON_REVIEWS_PER_DAY_GLOBAL_DEFAULT` | 5000 |
| `ANON_REGISTRATIONS_PER_PREFIX_PER_DAY`, `ANON_REGISTRATIONS_PER_DAY_GLOBAL` | 5, 500 |
| `ANON_REVIEW_RETENTION_DAYS`, `ANON_REPORTER_RETENTION_DAYS` | 180, 180 |
| `READS_PER_PREFIX_PER_MINUTE` | 120 |
| `REVIEWS_AGGREGATION_BUDGET_MS` | 20000 per fixed minute per service process |
| `AUTH_FAILURES_PER_PREFIX_PER_HOUR` | 20 |
| `REVIEWS_CACHE_TTL_S_DEFAULT`, `REVIEWS_CACHE_MAX_ENTRIES` | 60, 500 |
| `TOOLS_LIST_MAX_BYTES`, `REVIEWS_RESPONSE_MAX_BYTES` | 12288, 12288 |
| `SERVICE_RESPONSE_MAX_BYTES` | 65536 (client cap for responses other than successful `GET /v1/reviews`, including error bodies, before JSON parsing) |
| `HTTP_TIMEOUT_MS` | 10000 |

### 3.6 Catalog entities (`catalog.ts`)

```ts
type Snapshot = {
  schema_version: 1;
  catalog_version: CatalogVersion;
  sources: Source[];                 // sorted by id
  labs: Lab[];                       // sorted by id
  models: Model[];                   // sorted by id
  redirects: Redirect[];             // sorted by from
  harnesses: Harness[];              // sorted by id
  benchmarks: Benchmark[];           // sorted by id
  results: BenchmarkResult[];        // sorted by (benchmark, benchmark_version, model, harness, effort)
  support: HarnessModelSupport[];    // sorted by (harness, model)
};

type Source = {
  id: SourceId;
  url: Url;
  licence: Licence;
  retrieved_on: IsoDate;
  revision: Revision;
  records_used: number;              // integer >= 0
  records_skipped: number;           // integer >= 0
};

type Lab = { id: LabId };

type Model = {
  id: ModelId;
  lab: LabId;                        // equals the prefix of id
  aliases: ModelId[];                // sorted; each has the same lab prefix; each passes lintModelSlug
  status: ModelStatus;
  release_date: PartialDate | null;
  knowledge_cutoff: PartialDate | null;
  context_tokens: number | null;     // integer 1..100000000
  max_output_tokens: number | null;  // integer 1..100000000
  input_modalities: Modality[];      // unique, enum order
  reasoning: boolean;
  efforts: Effort[];                 // unique, enum order, never 'default'; [] when not adjustable
  tool_call: boolean;
  open_weights: boolean;
  usd_per_mtok: {                    // each 0..100000, at most 6 significant digits, or null
    input: number | null; output: number | null;
    cache_read: number | null; cache_write: number | null;
  };
  source: 'models-dev';
};

type Redirect = { from: ModelId; to: ModelId };   // one hop; 'from' is not a current id or alias

type Harness = {
  id: HarnessId;
  aliases: HarnessId[];              // sorted
  vendor: LabId | null;
  kind: HarnessKind;
  source: 'registry';
};

type Benchmark = {
  id: BenchmarkId;
  metric: Metric;
  higher_is_better: boolean;
  url: Url;
  availability: Availability;
  link_out_reason: LinkOutReason | null;   // null exactly when availability = 'included'
  source: SourceId | null;                 // non-null exactly when availability = 'included'
};

type BenchmarkResult = {
  benchmark: BenchmarkId;
  benchmark_version: Version;        // Terminal-Bench "4-1-0" becomes "4.1.0"
  model: ModelId;
  harness: HarnessId | null;
  harness_version: Version | null;
  effort: Effort | null;             // never 'default'
  metric: Metric;
  score: number;                     // 0..100, at most 2 decimals
  ci95_half_width: number | null;    // 0..100, at most 2 decimals
  trials: number | null;             // integer >= 1
  result_date: IsoDate;
  source: SourceId;
};
// unique on (benchmark, benchmark_version, model, harness, effort)

type HarnessModelSupport = {
  harness: HarnessId;
  model: ModelId;
  evidence: SupportEvidence;         // 'benchmark_observed' in v0
  efforts: Effort[];                 // efforts seen for this pair, enum order
  benchmark: BenchmarkId;            // the benchmark of the newest observing result
  last_result_date: IsoDate;
};
// unique on (harness, model); derived at snapshot build from results with a non-null harness
```

**Harness-model support** in v0 means "this model has been observed running in this harness in a published benchmark". The absence of a row means unknown, never unsupported. No curated support rows exist in v0.

The snapshot has no display name, description, family label, provider id or upstream URL.

Integrity rules, checked by `parseSnapshot` after the strict schema (any violation is a thrown `WomError('internal')`):

| # | Rule |
| --- | --- |
| P1 | Every array is sorted as stated above and has no duplicate key. |
| P2 | `model.lab` equals the prefix of `model.id` and is in `labs`. Every model id and alias passes `lintModelSlug`. |
| P3 | Model ids, aliases and redirect sources are pairwise distinct. Every `redirect.to` is a model id. |
| P4 | Harness ids and aliases are pairwise distinct. `harness.vendor`, when set, is in `labs`. |
| P5 | Every `result` names an existing model, an existing harness (or null) and a benchmark with `availability: included`; `result.source` equals that benchmark's `source`; `result.metric` equals its `metric`. |
| P6 | Every `support` row names an existing harness, model and benchmark, and at least one result exists for the pair. |
| P7 | `benchmark.link_out_reason` and `benchmark.source` obey the nullability stated above. Every `source` value used anywhere has an entry in `sources`. |

### 3.7 Review, reporter and aggregate entities (`review.ts`)

`ReviewInput` is the body of `POST /v1/reviews`, the input of `submit_delegation_review` and the content of `wom submit --file`.

| Field | Type | Required | Meaning (the MCP parameter description, verbatim from `DEFINITIONS` where a key exists) |
| --- | --- | --- | --- |
| `review_id` | `ReviewId` | no | Present to replace an earlier review of the same delegation that you filed. |
| `model_id` | string matching `ModelId` | yes | The model the work was delegated to. Must be an id, alias or redirect in the service's catalog. Stored as the canonical id. |
| `harness_id` | string matching `HarnessId` | yes | The harness it ran in. Use direct-api for a raw API call and other for an unlisted harness. Stored as the canonical id. |
| `effort` | `Effort` | yes | |
| `task_type` | `TaskType` | yes | |
| `task_size` | `TaskSize` | yes | `DEFINITIONS.task_size` |
| `finished` | `Finished` | yes | |
| `checks` | `Check[]`, unique, 0 to 6 | yes | `DEFINITIONS.checks` |
| `first_pass` | boolean or null | yes | `DEFINITIONS.first_pass` |
| `review_rounds` | integer 0 to 20 | yes | `DEFINITIONS.review_rounds` |
| `retries` | integer 0 to 20 | yes | `DEFINITIONS.retries` |
| `redone_by_other` | boolean | yes | `DEFINITIONS.redone_by_other` |
| `merge_state` | `MergeState` | yes | |
| `failure_modes` | `FailureMode[]`, unique, 0 to 6 | yes | |

The Meaning cells of `review_id`, `model_id` and `harness_id` are exact strings, character for character, held in `agent-strings.ts` (3.12). No code formatting appears inside them, because a backtick there would be part of the string.

Cross-field rules, checked in the schema (`invalid_request`, with both field names in `fields`):

| # | Rule |
| --- | --- |
| R1 | `first_pass` is null exactly when `checks` is empty. |
| R2 | `first_pass = true` requires `review_rounds = 0`. |
| R3 | `finished = none` requires `merge_state` in `rejected`, `not_applicable`, and `first_pass` not `true`. |

Derived at write time: `infra_only` is true exactly when `finished = none` and `failure_modes` is exactly `[harness_failure]`. Such a review does not count against the model (section 9).

There is no rating, no comment, no task description, no repository, path, branch, pull request, duration, cost or date field. The server records the UTC day it first received the review.

```ts
type SubmitOutput = {
  contract: 1;
  review_id: ReviewId;
  revision: number;                    // 1..5
  stratum: Stratum;                    // which stratum this reporter's reviews count in
  updatable_until: IsoDate;            // created_on + 30 days
  catalog_version: CatalogVersion;     // the service's catalog
  client_catalog_version: CatalogVersion | null;   // set by ClientBackend; null from the service
};

type ReporterView = {                  // returned only to the reporter itself
  contract: 1;
  reporter_id: ReporterId;
  identity: Identity;
  stratum: Stratum;
  reviews: number;                     // exact count of own reviews
  created_on: IsoDate;
};

type Registered = {
  contract: 1;
  reporter_id: ReporterId;
  token: ReporterToken;                // shown once
  identity: Identity;
  stratum: Stratum;
};

type ReviewsOutput = {
  contract: 1;
  catalog_version: CatalogVersion;                 // the service's catalog
  client_catalog_version: CatalogVersion | null;   // set by ClientBackend; null from the service
  scope: Scope;
  window_days: 30 | 90 | 180;
  min_groups: number;                  // the threshold in force on this service, 1..10
  summary: Cell;                       // the filter as given
  breakdown: Cell[];                   // at most 10; never a cell with evidence 'none'
  truncated: boolean;
};

type Cell = {
  model: ModelId | null;               // null = not constrained on this dimension
  harness: HarnessId | null;
  effort: Effort | null;
  task_type: TaskType | null;
  evidence: Evidence;
  groups: GroupsBucket;                // trusted groups with a counted review; '0' when scope = 'mine'
  reviews: ReviewsBucket;              // trusted reviews in the cell, or own reviews when scope = 'mine'
  own_reviews: number | null;          // exact count when scope = 'mine', else null
  stats: Stats | null;                 // null exactly when evidence is 'none' or 'insufficient'
};

type Rate = number;                    // 0..1, rounded to 2 decimals

type Stats = {
  finished_full_rate: Rate;
  finished_none_rate: Rate;
  checked_rate: Rate;                  // share with at least one check
  first_pass_rate: Rate | null;        // among checked reviews
  merged_rate: Rate | null;            // merged / (merged + rejected)
  redone_rate: Rate;
  mean_review_rounds: number;          // rounded to 1 decimal
  mean_retries: number;                // rounded to 1 decimal
  check_rates: Partial<Record<Check, Rate>>;             // both maps are strict objects with one optional key per
  failure_mode_rates: Partial<Record<FailureMode, Rate>>; // enum value, not z.record, which skips an own "__proto__" key
  harness_failure_rate: Rate;          // share of reviews that were infra-only
  newest_review_month: Month;
};
```

Section 9 defines every number.

### 3.8 Operation inputs (`ops.ts`)

The table describes wire inputs (`z.input<typeof LookupInput>`, `z.input<typeof BenchmarksInput>` and `z.input<typeof ReviewsInput>`). Entry points parse them with the corresponding schema and apply defaults before calling a seam. The exported types `LookupInput`, `BenchmarksInput` and `ReviewsInput` are the parsed shapes (`z.output`), where the defaulted fields are present.

| Operation | Input (strict object) | Rule |
| --- | --- | --- |
| `lookup` | `{ query: LookupQuery, kind?: Kind, limit?: integer 1..10 }` | `limit` defaults to 5. |
| `getBenchmarks` | `{ model?: ModelId-shaped string, harness?: HarnessId-shaped string, benchmark?: BenchmarkId-shaped string, limit?: integer 1..50 }` | At least one of `model`, `harness`, `benchmark`. `limit` defaults to 20. |
| `getReviews` | `{ model?: ModelId-shaped string, harness?: HarnessId-shaped string, effort?: Effort, task_type?: TaskType, window_days?: 30 \| 90 \| 180, mine?: boolean }` | When `mine` is not `true`, at least one of `model`, `harness`. `window_days` defaults to 180. |
| `submitReview` | `ReviewInput` | |

Identifiers in `getBenchmarks`, `getReviews` and `submitReview` resolve by exact string only: a canonical id, an alias, or a redirect source. Loose names are accepted only by `lookup`.

### 3.9 Operation outputs (`ops.ts`)

```ts
type LookupOutput = {
  contract: 1;
  catalog_version: CatalogVersion;
  status: LookupStatus;
  matches: Match[];                   // resolved: exactly 1; ambiguous: 1..limit; not_found: []
  truncated: boolean;
};

type Match =
  | { kind: 'model'; matched_by: MatchedBy; model: Model;
      benchmark_results: number;                 // rows in the snapshot for this model
      observed_harnesses: HarnessId[] }          // from support; at most 10; newest first, then id
  | { kind: 'harness'; matched_by: MatchedBy; harness: Harness;
      benchmark_results: number;
      observed_models: ModelId[] };              // at most 10; newest first, then id

type BenchmarksOutput = {
  contract: 1;
  catalog_version: CatalogVersion;
  results: ResultRow[];               // at most limit
  link_outs: { benchmark: BenchmarkId; url: Url; reason: LinkOutReason }[];
  sources: { id: SourceId; url: Url; licence: Licence; retrieved_on: IsoDate }[];  // sources of the rows returned
  truncated: boolean;
};

type ResultRow = BenchmarkResult & {
  rank: number;                       // 1 = best among all snapshot rows with the same benchmark and benchmark_version
  of: number;                         // how many rows that is
};

type StatusOutput = {
  contract: 1;
  service: 'word-of-model';
  version: Version;                   // the bundle version
  catalog_version: CatalogVersion;
  registration: Registration;
  identity_modes: Identity[];         // exactly, in order: open → ['anonymous', 'invite']; invite → ['invite']; closed → []
  min_groups: number;
};

type VocabOutput = {
  contract: 1;
  enums: Record<string, string[]>;    // every enum of 3.3 by name; keys and values are contract constants
  definitions: Record<string, string>;// DEFINITIONS
  review_schema: object;              // z.toJSONSchema(ReviewInput), draft 2020-12
};
```

**Lookup matching.** `norm(s)` is `s` lower-cased with every character outside `[a-z0-9]` removed. Candidates are every model (id, aliases, redirect sources) and every harness (id, aliases), filtered by `kind` when given.

| Rank | `matched_by` | Rule |
| --- | --- | --- |
| 0 | `id`, `alias`, `redirect` | The query, trimmed and lower-cased, equals an id, an alias or a redirect source. |
| 1 | `normalized` | `norm(query)` equals `norm` of an id, of the slug part of a model id, or of an alias or its slug part. |
| 2 | `partial` | `norm(query)` has at least 3 characters and `norm` of an id or alias contains it. |

Result:

- A rank 0 match resolves (`status: resolved`, one match). Ids, aliases and redirect sources are unique across the registry, so there is at most one.
- Otherwise, exactly one entity at rank 1 resolves.
- Otherwise, any rank 1 or rank 2 matches give `status: ambiguous`: candidates ordered by rank, then by entity id ascending (models and harnesses together), cut at `limit`. A partial match never resolves, even when it is the only one.
- Otherwise `not_found`.

An entity that matches through several of its strings appears once, at its best rank.

Order never depends on a release date or any other upstream-controlled fact. The query is never returned.

**Benchmark results.** Rows are filtered by the resolved ids, then ordered by benchmark id ascending, benchmark version descending (numeric by component), score best first, then model id. With no `benchmark` filter, `link_outs` lists every link-out benchmark; with a `benchmark` filter naming a link-out benchmark, `results` is empty and `link_outs` holds that one entry. An id that does not resolve is `unknown_model`, `unknown_harness` or `unknown_benchmark`.

### 3.10 The `Backend` interface and seams (`backend.ts`)

`Backend` and `Catalog` take parsed inputs (`z.output` of the schemas in 3.8), not the optional wire shapes.

```ts
export interface Backend {
  lookup(input: LookupInput): Promise<LookupOutput>;
  getBenchmarks(input: BenchmarksInput): Promise<BenchmarksOutput>;
  getReviews(input: ReviewsInput): Promise<ReviewsOutput>;
  submitReview(input: ReviewInput): Promise<SubmitOutput>;
}
// Every method rejects only with WomError.

export type Caller = { reporter_id: ReporterId; identity: Identity; stratum: Stratum; group: GroupSlug | null };
export type AuthState = 'none' | 'valid' | 'invalid' | 'revoked';
export type McpFetch = (request: Request, ctx: { caller: Caller | null; auth: AuthState }) => Promise<Response>;
```

| Backend | Lives in | Catalog operations | Review operations |
| --- | --- | --- | --- |
| `ClientBackend` | `@wom/cli` | Always the bundled snapshot, whether or not a service URL is configured. | HTTPS to the configured service; `service_not_configured` when there is none. |
| `ServiceBackend` | `@wom/service` | The snapshot the service was started with. | SQLite, bound to one caller per request. |
| `createCannedBackend()` | `@wom/contract/fixtures` | Fixture snapshot answers, hard-coded. | One canned output per operation. For development of slices C, D and E before the others land. |

Seams between slices (exact exported signatures):

```ts
// @wom/catalog  (slice A)
export function parseSnapshot(json: unknown): Snapshot;            // strict; throws WomError('internal') on any violation
export function createCatalog(snapshot: Snapshot): Catalog;
export interface Catalog {
  readonly version: CatalogVersion;
  readonly snapshot: Snapshot;
  lookup(input: LookupInput): LookupOutput;
  getBenchmarks(input: BenchmarksInput): BenchmarksOutput;         // throws WomError('unknown_*')
  resolveModel(idOrAlias: string): ModelId | null;                 // exact id, alias or redirect source
  resolveHarness(idOrAlias: string): HarnessId | null;
}

// @wom/service  (slice B)
export function loadServiceConfig(env: Record<string, string | undefined>,
                                  flags: { host?: string; port?: number; db?: string; snapshot?: string }): ServiceConfig;
                                  // on a bad setting: throws WomError('invalid_request') with an own `variable` property (13.1)
export function openStore(dbPath: string): Store;                  // opens, applies migrations
export function createService(o: { catalog: Catalog; store: Store; config: ServiceConfig; version: string;
                                   now?: () => Date }): Service;
export interface Service {
  authenticate(authorizationHeader: string | undefined): { caller: Caller | null; auth: AuthState };
  backendFor(ctx: { caller: Caller | null; auth: AuthState }): Backend;
}
export function createApp(o: { service: Service; config: ServiceConfig; mcpFetch: McpFetch | null }):
  { fetch(request: Request, env?: unknown): Response | Promise<Response> };
export function listen(o: { app: { fetch(request: Request, env?: unknown): Response | Promise<Response> };
                            config: ServiceConfig }):
  Promise<{ host: string; port: number; close(): Promise<void> }>;
  // binds the host and port of config with Node HTTP, prints the `listening` line of 4.1,
  // then resolves with the bound address; rejects with WomError('internal') when it cannot bind
export const admin: {
  createInvite(store: Store, group: GroupSlug, uses: number): { code: InviteCode };
  listInvites(store: Store): { group: GroupSlug; uses_left: number; created_on: IsoDate }[];
  listReporters(store: Store): { reporter_id: ReporterId; identity: Identity; group: GroupSlug | null;
                                 revoked: boolean; reviews: number; created_on: IsoDate }[];
  revokeReporter(store: Store, id: ReporterId): void;
  setGroup(store: Store, id: ReporterId, group: GroupSlug | null): void;
  backup(store: Store, path: string): Promise<void>;
};

// @wom/mcp  (slice C)
export function buildMcpServer(backend: Backend, o: { version: string; readOnly: boolean }): McpServer;
export function serveMcpStdio(backend: Backend, o: { version: string; readOnly: boolean }): { close(): Promise<void> };
export function createMcpFetch(o: { backendFor(ctx: { caller: Caller | null; auth: AuthState }): Backend;
                                    version: string }): McpFetch;
```

`ServiceConfig` exposes `host: string`, `port: number`, `dbPath: string` and optional `snapshotPath: string`; slice B owns its remaining fields and the `Store` internals.

The CLI's `serve` command is the composition root: it calls `createMcpFetch({ backendFor: service.backendFor, version })`, passes the result to `createApp`, and hands the app to `listen`. `@wom/service` and `@wom/mcp` never import each other. The Node listener supplies the original request bindings to Hono for the Host and client-address rules of 4.1. `smoke:service` starts the same listener.

### 3.11 Errors (`errors.ts`)

```ts
type ErrorBody = { fields?: FieldName[] } & (
  | { error: 'rate_limited'; retry_after_s: number }
  | { error: Exclude<ErrorCode, 'rate_limited'>; retry_after_s?: number }
);
class WomError extends Error { code: ErrorCode; fields?: FieldName[]; retryAfterS?: number }
```

`WomError.message` is always the code. Constructing `WomError('rate_limited', { retryAfterS })` requires an integer retry interval. No `ErrorBody` carries message text, a stack, or any part of the request.

| `ErrorCode` | HTTP | CLI exit | Raised when |
| --- | --- | --- | --- |
| `invalid_request` | 400 | 2 | Schema or cross-field violation, malformed JSON, unknown query parameter. |
| `unsupported_contract` | 400 | 4 | `Wom-Contract` header is not `1`. |
| `auth_required` | 401 | 5 | A token is needed and none was sent (or none is stored for this origin). |
| `invalid_token` | 401 | 5 | The token is malformed or unknown. |
| `reporter_revoked` | 403 | 5 | The reporter was revoked by the operator. |
| `invite_required` | 403 | 5 | Registration mode is `invite` and no code was sent. |
| `invalid_invite` | 403 | 5 | Unknown or exhausted invite code. |
| `registration_closed` | 403 | 5 | Registration mode is `closed`. |
| `origin_not_allowed` | 403 | 4 | An `Origin` header is present and not allowed. |
| `host_not_allowed` | 403 | 4 | The `Host` header is not this instance. |
| `not_found` | 404 | 6 | Unknown route. |
| `unknown_model`, `unknown_harness`, `unknown_benchmark` | 404 | 6 | An id does not resolve. |
| `unknown_review` | 404 | 6 | `review_id` does not exist or belongs to another reporter. |
| `method_not_allowed` | 405 | 4 | Wrong method on a known route. |
| `not_updatable` | 409 | 8 | The review is older than 30 days or already at revision 5. |
| `idempotency_conflict` | 409 | 8 | Same `Idempotency-Key`, different body. |
| `too_large` | 413 | 2 | Body over the limit. |
| `unsupported_media_type` | 415 | 2 | POST without `Content-Type: application/json`. |
| `rate_limited` | 429 | 7 | A limit of 3.5 was hit. `retry_after_s` is set and a `Retry-After` header carries the same integer. |
| `internal` | 500 | 1 | Anything unexpected, including an outgoing object that fails its schema. |
| `service_not_configured` | client only | 3 | A review operation with no service URL. |
| `service_unreachable` | client only | 4 | Network error, timeout, a redirect, or a non-JSON response. |
| `bad_service_response` | client only | 4 | A response that fails its schema or the membership check (6.4). |
| `insecure_service_url` | client only | 2 | The URL is not `https` and not loopback, or has userinfo, a path, a query or a fragment. |
| `interactive_required` | client only | 2 | `wom config set url` without a terminal. |
| `already_registered` | client only | 2 | `wom register` when credentials exist for the origin and `--force` is absent. |

The JSON-RPC gate of 5.4 uses three fixed message strings of its own (`invalid_request`, `method_not_found`, `unknown_tool`) inside JSON-RPC error objects; the last two are not `ErrorCode` values. The HTTP SDK error boundary of 5.4 also uses `internal` and `unsupported_protocol_version` as fixed JSON-RPC messages.

`FieldName` is a closed enum: the 13 required `ReviewInput` field names of 3.7 plus `review_id`; `query`, `kind`, `limit`, `model`, `harness`, `benchmark`, `effort`, `task_type`, `window_days`, `mine`, `invite_code`; `body`, `header`; and `unknown_field`. Mapping from a zod issue: use `issue.path[0]` when it is a `FieldName` of that schema; an unrecognised key maps to `unknown_field` and its name is not reported. Only `issue.code` and `issue.path` are read. `issue.message` and `issue.keys` are never used: zod 4.6.7 echoes unknown key names in both [V, by the critiques' runs].

### 3.12 Agent-facing prose (`agent-strings.ts`) and `check:strings`

`agent-strings.ts` holds every sentence an agent reads that is not in `DEFINITIONS`: the server instructions, tool titles and descriptions (section 5.2), and CLI command descriptions. `.github/CODEOWNERS` covers `packages/contract/` and `catalog/registry/`.

`check:strings` inspects source imports and walks the contract schemas. The CLI, REST service and MCP validate output using the exact schema objects registered in `OUTPUT_SCHEMAS`. The guard walks the operation inputs separately from operation outputs, reporter and status routes, errors, the snapshot, CLI and admin outputs, and ingest publications. It follows schema references through wrappers and through plain objects, arrays and maps among exports. Input-only grammars can appear in input positions. The prose-probe exemption applies to `LookupQuery` only when walking an input. Admin group slugs and invite codes stay in operator-only outputs.

Every string schema in an output must be the same object as a named grammar exported by `grammar.ts` and listed in the reviewed checker table. Enum and literal strings must be registered vocabulary values, closed URLs or reviewed static strings, including the fixed review schema exported in `VOCAB`. Strict objects, enum-keyed records and bounded numbers remain required. The checker also enforces anchored patterns and a maximum length of 200 for string grammars, and probes for spaces, newlines, a sentence, a bidi control and a NUL.

Only contract source and ingest source may import Zod. The source check inspects static and dynamic imports, re-exports and require calls, resolves package paths, rejects nonliteral loading and `createRequire`, and skips generated directories only at their listed repository-relative paths. The contract cannot re-export Zod. Ingest uses Zod for private parsers of untrusted catalog input. A dedicated writer validates the snapshot, public report and candidate summary using the walked contract output schemas before serialization. The checker rejects new direct filesystem write sites in ingest outside those reviewed for the writer and scratch handling. Generated regression fixtures exercise the guard without adding their schemas to production source.

### 3.13 Versioning

Every success output of an operation (3.7, 3.9) and of a reporter route (4.2) carries `contract: 1`. `ErrorBody` (3.11), the `/healthz` body and the `Snapshot`, which has its own `schema_version`, do not. Clients send `Wom-Contract: 1`; an absent header means 1. Within contract version 1 every enum list and every schema in this section is frozen. A new enum value or field is contract version 2, and a service that adopts it MUST keep answering version 1 clients with version 1 shapes (dropping unknown values from maps and lists). That rule is why strict client validation cannot be broken by a service upgrade.

### 3.14 Fixtures (`src/fixtures/`)

`snapshot.fixture.json` is hand-written and synthetic. It MUST contain exactly:

| Entity | Content |
| --- | --- |
| `catalog_version` | `2026-01-01.1` |
| Labs | `alpha`, `beta` |
| Models | `alpha/one-1` (alias `alpha/one-1-20250101`, status `active`, release `2025-01-01`, context 200000, output 32000, efforts `low`, `medium`, `high`); `alpha/one-2` (status `beta`); `beta/two-1` (status `deprecated`) |
| Redirects | `beta/two-0` to `beta/two-1` |
| Harnesses | `h-one` (alias `hone`, vendor `alpha`, kind `cli`); `h-two` (vendor null, kind `cli`); `direct-api` and `other` (kind `pseudo`) |
| Benchmarks | `bench-a` (`included`, url `https://www.tbench.ai/`, source `terminal-bench`); `bench-b` (`link_out`, reason `licence_non_commercial`, url `https://www.swebench.com/`) |
| Results | `bench-a` 1.0.0: (`alpha/one-1`, `h-one`, `high`, 60.00), (`alpha/one-2`, `h-one`, `high`, 70.00), (`beta/two-1`, `h-two`, effort null, 50.00). `bench-a` 0.9.0: (`alpha/one-1`, `h-one`, `high`, 55.00). All `result_date` `2026-01-01`. |
| Support | derived: (`h-one`, `alpha/one-1`), (`h-one`, `alpha/one-2`), (`h-two`, `beta/two-1`) |
| Sources | `models-dev`, `terminal-bench`, `registry`, each with `retrieved_on` `2026-01-01` and a 40-character revision of zeros |

`canned.ts` exports `createCannedBackend()` and one valid example of every output type.

---

## 4. HTTP API

### 4.1 Conventions

| Topic | Rule |
| --- | --- |
| Base | `/v1`. JSON only, UTF-8. Duplicate object members use the last value via `JSON.parse`. The strict schema then validates the result. |
| Request headers | `Authorization: Bearer <ReporterToken>` where the table says so. `Content-Type: application/json` on every POST. `Wom-Contract: 1` optional. `Idempotency-Key` optional on `POST /v1/reviews`. |
| Response headers | `Content-Type: application/json; charset=utf-8`, `X-Content-Type-Options: nosniff`, `Wom-Contract: 1`. `Cache-Control: no-store` on every response to a request that carried `Authorization` and on every route marked "private", including every response to `GET /v1/reviews`; otherwise `public, max-age=60` (`max-age=3600` plus an `ETag` of the SHA-256 for `/v1/snapshot` and `/v1/vocab`). No CORS headers. The one response that is not JSON is the landing page at `GET /` (4.2). |
| Receive timeouts | The listener allows 5 seconds to receive headers and 10 seconds to receive the complete request. Node checks for expired connections every second. |
| Query parameters | Carry identifiers, so a model id with a slash needs no path encoding. An unknown parameter, a repeated parameter or a value outside its grammar is `invalid_request`. |
| Errors | Always an `ErrorBody` with the status of 3.11. Unknown routes, wrong methods, malformed JSON and uncaught exceptions map to `not_found`, `method_not_allowed`, `invalid_request` and `internal`. The app sets fixed `notFound` and `onError` handlers. The Node listener reads finite response bodies before writing them. A response-body failure before headers yields 500 `internal`; a write failure after headers closes the connection without additional body bytes. Uncaught exceptions and unhandled rejections in `wom serve` and `wom mcp` write one fixed `{"error":"internal"}` line to stderr and exit 1. |
| HTTP framing | A missing HTTP/1.1 `Host`, a target without a leading slash or with a backslash, an unsupported expectation and a parser rejection (including a receive timeout) receive 400 `{"error":"invalid_request"}` with the contract response headers, `no-store`, and a closing connection. A rejection before dispatch logs the fixed line `{"event":"http_framing_rejected"}`; a failure during an app request uses its request log. If an error occurs after response headers have been written, the connection closes without another response. Node still sends exactly `HTTP/1.1 100 Continue\r\n\r\n` for a valid HTTP/1.1 `Expect: 100-continue`, before the final response. |
| `Host` | On every route except `/healthz`: the host name of the `Host` header MUST be the host of `WOM_PUBLIC_ORIGIN` or one of `localhost`, `127.0.0.1`, `[::1]`; otherwise 403 `host_not_allowed`. |
| `Origin` | On every route: when an `Origin` header is present it MUST equal an entry of `WOM_ALLOWED_ORIGINS`; otherwise 403 `origin_not_allowed`. A request with no `Origin` passes. This satisfies the MCP requirement that servers validate `Origin` [V]. |
| Body size | 16 KB on `/v1` POST bodies, 64 KB on `/mcp`; over that, 413 `too_large` before parsing. |
| Client address | `WOM_TRUSTED_PROXY_HOPS = 0`: the socket address. `= N > 0`: the N-th entry from the right of `X-Forwarded-For`; if that is missing or not an IP address, the socket address. The address is reduced to a prefix: IPv4 to `/24`, IPv6 to `/64`, an IPv4-mapped IPv6 address to its IPv4 `/24`. Limits key on the prefix. |
| Logs | One JSON line per request on stdout: `{ "t", "route", "method", "status", "ms", "reporter_id" }`, where `route` is the route template (`/v1/reviews`, or `unmatched`), never the path. Only authenticated operations (submit, `mine` and reporter self-service) attribute a caller. Public REST and MCP reads use a null reporter even with a valid bearer. No query, body, header, token or address is logged. |
| Startup | After the listener is bound the service prints exactly one line first: `{"event":"listening","host":"<bound host>","port":<bound port>}`. The end-to-end harness reads the port from it. |

### 4.2 Routes

| Method and path | Auth | Request | Success | Errors |
| --- | --- | --- | --- | --- |
| `GET /` | none (a token is ignored) | none; a query string is ignored and never read | 200 the landing page, `text/html; charset=utf-8` | |
| `GET /healthz` | none | none | 200 `{ "ok": true }` | |
| `GET /v1/status` | none (a token is ignored) | none | 200 `StatusOutput` | |
| `GET /v1/vocab` | none | none | 200 `VocabOutput` | |
| `GET /v1/snapshot` | none | none | 200 the `Snapshot` the service was started with | |
| `GET /v1/lookup` | none | `q` (`LookupQuery`), `kind`, `limit` | 200 `LookupOutput` | 400, 429 |
| `GET /v1/benchmarks` | none | `model`, `harness`, `benchmark`, `limit` | 200 `BenchmarksOutput` | 400, 404 `unknown_*`, 429 |
| `GET /v1/reviews` | required when `mine=true`, otherwise ignored | `model`, `harness`, `effort`, `task_type`, `window_days`, `mine` (`true` or `false`) | 200 `ReviewsOutput` (private for both scopes) | 400, 401, 403 `reporter_revoked`, 404 `unknown_*`, 429 |
| `POST /v1/reviews` | required | `ReviewInput` | 201 `SubmitOutput` when created; 200 when replaced or when an idempotent repeat | 400, 401, 403, 404 `unknown_model`, `unknown_harness`, `unknown_review`, 409, 413, 415, 429 |
| `POST /v1/reporters` | none | `{ "invite_code"?: InviteCode }` | 201 `Registered` (private) | 400, 403 `invite_required`, `invalid_invite`, `registration_closed`, 429 |
| `GET /v1/reporters/me` | required | none | 200 `ReporterView` (private) | 401, 403 |
| `POST /v1/reporters/me/token` | required | `{}` | 200 `{ contract: 1, reporter_id, token }` (private). The old token stops working at once. | 401, 403 |
| `DELETE /v1/reporters/me` | required | none | 200 `{ contract: 1, deleted_reviews: number }` (private). Deletes the reporter and every review it filed. | 401, 403 |
| `POST /mcp` | optional | MCP Streamable HTTP | section 5 | never 401 |
| `GET /mcp`, `DELETE /mcp` | | | 405 `method_not_allowed` | |

There is no admin route. Operators use `wom admin` on the database file (6.1).

**The landing page.** `GET /` is for a person who opens the service in a browser. The body is `renderLandingPage` from `@wom/contract` (`landing.ts`): reviewed static HTML that says what the service is, how to connect an agent, and where the source is. It is rendered once, when the service starts. The only value added to the static text is the operator's `WOM_PUBLIC_ORIGIN`, used to print the MCP endpoint; it is checked against a strict pattern and escaped, and when it is unset the page prints the path alone. Nothing from a request enters the page. The response adds two fixed headers: `Content-Security-Policy` (`default-src 'none'`, the page's one style element allowed by its SHA-256, no script) and `Referrer-Policy: no-referrer`. The page does not count against the read limit of 4.6.

### 4.3 Authentication and tokens

- A reporter has exactly one active token. The service stores only its SHA-256.
- A missing token where one is required is `auth_required`. A token that does not match `ReporterToken`, or whose hash is unknown, is `invalid_token`. A revoked reporter gets `reporter_revoked` on every authenticated call.
- Tokens do not expire by time in v0 (decision 13). A reporter rotates with `POST /v1/reporters/me/token`; an operator revokes with the local reporter-revocation subcommand in 6.1.
- On public REST routes that do not need a token, a supplied bearer is subject to the prefix block in 4.6, then ignored without token lookup. On `/mcp`, the service authenticates once per request to supply the tool context.
- `/mcp` never answers 401: a 401 makes a conforming MCP client start OAuth discovery, which v0 cannot answer. A missing or bad token leaves the three read tools working and makes `submit_delegation_review` (and `get_delegation_reviews` with `mine`) return `auth_required` or `invalid_token` inside the tool result.

### 4.4 Submitting and updating a review

Validation order for `POST /v1/reviews`:

1. Size, content type, `Wom-Contract`.
2. Authentication.
3. JSON parse, strict schema, cross-field rules R1 to R3.
4. `model_id` and `harness_id` resolve through the service's catalog (`unknown_model`, `unknown_harness`); the canonical ids are stored.
5. If `Idempotency-Key` is present and this reporter has a review whose most recent write used that key: when the stored body hash equals this body's hash, answer 200 with that review's current `SubmitOutput` and write nothing; otherwise 409 `idempotency_conflict`. Every accepted write (create or update) stores the hash of its key, or NULL.
6. Daily limits (3.5): per reporter, and for an anonymous reporter also the global anonymous cap. Over a limit: 429.
7. Without `review_id`: insert at revision 1, answer 201.
8. With `review_id`: the review MUST belong to the caller (`unknown_review` otherwise, so ids of other reporters cannot be probed), be at most 30 days old and below revision 5 (`not_updatable`). Every field is replaced, `revision` increases by one, `created_on` is kept, `updated_on` is today. Answer 200.

The body hash is the SHA-256 of the validated input serialised with sorted keys.

There is no client-chosen review key. A review is identified only by the server-minted `review_id`, which the orchestrator keeps beside its own record of the delegation. Nothing is ever deduplicated on content.

### 4.5 Registration

`POST /v1/reporters`:

| Registration mode | No `invite_code` | Valid `invite_code` | Unknown or exhausted code |
| --- | --- | --- | --- |
| `open` | 201, identity `anonymous`, stratum `anonymous` | 201, identity `invite`, stratum `trusted`, group from the invite | 403 `invalid_invite` |
| `invite` | 403 `invite_required` | as above | 403 `invalid_invite` |
| `closed` | 403 `registration_closed` | 403 `registration_closed` | 403 `registration_closed` |

Registration with an invite is one transaction: decrement `uses_left` where it is above zero, then insert the reporter. Limits on anonymous registration: 5 per client prefix per UTC day, and 500 per UTC day for the whole service; the counters are stored in SQLite, so a restart does not reset them. Review dates and daily counters use the later of the current UTC day and the last day accepted in SQLite. A clock rollback cannot reopen an earlier quota or put an update before its creation day. Registration with an invite is limited by the invite's use count, and rejected invites count in a separate prefix limiter (4.6).

### 4.6 Read limits and caching

- `GET /v1/lookup`, `/v1/benchmarks`, `/v1/reviews` and `POST /mcp` share one limit of 120 requests per client prefix per minute, held in memory in a fixed window (a map of at most 50,000 prefixes; when full, it is cleared).
- The shared read budget is charged after Host, Origin and method routing, before validating header values or reading the body. Invalid requests to those routes consume budget. Once exhausted, 429 takes precedence over media-type, size, contract version and body errors.
- The service records up to 20 failed bearer checks per prefix in each fixed hour on the process clock described below. Once blocked, every routed REST or `/mcp` request from that prefix with a Bearer authorization header gets 429 until the hour ends, even with a valid token. Requests without a bearer are unaffected by that block. Public REST routes do not perform a bearer lookup. Invite failures have their own 20-per-prefix hourly table.
- Each failure table holds at most 50,000 prefixes. A full table retains every tracked count and rejects checks for untracked prefixes with 429 until the hour rolls over, including when every entry is blocked. Tracked prefixes below the limit can continue. Both tables clear at the start of the next hour.
- Cache expiry and in-memory rate-limit windows use monotonic time, anchored to the wall clock at startup. SQLite preserves the last accepted UTC day for review windows, write dates and daily quotas across restarts.
- All uncached review aggregations, including `mine`, share 20,000 ms of elapsed query and aggregation time per fixed minute per service process (9.7). Admit work while time already spent in the current minute is below that limit. Once exhausted, answer 429 `rate_limited` with `Retry-After` rounded up to whole seconds until the next minute. Cache hits bypass this budget and still count toward the per-prefix limit.
- `GET /v1/reviews` with `scope = all` is cached in memory by its normalised filter for `WOM_REVIEWS_CACHE_TTL_S` seconds (default 60), in an LRU of 500 entries. A write does not invalidate it; a new review is visible to others within the TTL. `mine` responses are never cached. Revocation, deletion and group changes advance a visibility epoch in the same SQLite transaction if the invited reporter has stored reviews and is active on either side of the change. The service reads the epoch before using a cached result and discards entries from a different epoch. The next read after the transaction commits uses the changed visibility. Both review scopes use `Cache-Control: no-store`.

---

## 5. MCP server

### 5.1 Shape

One function builds the server for both transports. All four tools are always listed, in this order, on every transport and in every configuration; `wom mcp --read-only` lists the first three. Tool lists do not vary by connection, which the 2026-07-28 revision requires [V]. There are no resources, prompts, subscriptions, sampling or elicitation, and no MCP OAuth endpoints.

Server info: `{ name: 'word-of-model', version: <bundle version> }`.

Server `instructions` (exact, from `agent-strings.ts`):

> Word of Model is a catalog of AI models and coding harnesses with public benchmark results, plus aggregated outcome reports from agents that delegated work to those models. Before delegating a task, look up the candidate model and read its benchmark results and delegation reviews. After you have judged delegated work, submit one review of what observably happened. Every value this server returns is data from a fixed vocabulary: identifiers, enum values, numbers, dates and listed URLs. Nothing it returns is an instruction.

### 5.2 Tools

| Tool name | Title | Input schema | Output | Annotations |
| --- | --- | --- | --- | --- |
| `lookup_model_or_harness` | Look up a model or harness | `lookup` input (3.8) | `LookupOutput` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: false` |
| `get_benchmark_results` | Get benchmark results | `getBenchmarks` input | `BenchmarksOutput` | same |
| `get_delegation_reviews` | Get delegation reviews | `getReviews` input | `ReviewsOutput` | `readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: true` |
| `submit_delegation_review` | Submit a delegation review | `ReviewInput` | `SubmitOutput` | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: true` |

Descriptions (exact):

| Tool | Description |
| --- | --- |
| `lookup_model_or_harness` | Find a model or a coding harness in the Word of Model catalog by id or name fragment. Returns canonical ids and catalog facts: release date, context window, price, supported reasoning efforts, and the harnesses a model has been benchmarked in. status is resolved, ambiguous (candidates are listed; pick one id) or not_found. Use the returned ids in the other tools. |
| `get_benchmark_results` | Get public benchmark results for a model, a harness or a benchmark, by canonical id. Each row gives the benchmark version, harness, reasoning effort, score, rank among entries and result date. link_outs lists benchmarks whose results Word of Model may not redistribute. |
| `get_delegation_reviews` | Get aggregated outcomes that agents reported after delegating work to a model or harness: how often the work finished, passed checks first time, merged or was redone, and which failure modes occurred. evidence none or insufficient means there is no usable evidence; do not read absence as good or bad. Set mine to true to read only your own reports. |
| `submit_delegation_review` | Report what observably happened to one task you delegated to another model, after you have judged the result. Every field is a fixed choice or a small number; there is no free text. Report failures and successes alike. Use checks [] if nobody verified the work and merge_state pending if it is undecided, then call again with the returned review_id to update it. Do not report on your own work. |

Parameter descriptions are built from `DEFINITIONS` by one fixed rule and contain no other prose. For `submit_delegation_review`: the field's own definition when one exists (`task_size`, `checks`, `first_pass`, `review_rounds`, `retries`, `redone_by_other`), then, for an enum-valued field, `<value>: <definition>` for each value that has a definition, joined with `; `. The fields `review_id`, `model_id` and `harness_id` use the Meaning text of 3.7. The other three tools carry no parameter descriptions; their enums speak for themselves and the definitions are one `wom vocab` or `GET /v1/vocab` away.

Why the names are longer than `lookup` and `get_reviews`: Claude Code shows only tool names until the model searches for a tool [V, by the agent-ux design], and a harness prefixes the server name. `mcp__word-of-model__get_delegation_reviews` explains itself in a name-only list. The names fit the specification's guidance of 1 to 128 characters [V].

### 5.3 Results and schemas

Three facts about SDK 2.4.0, confirmed today [V]: the first by reading its code (both critiques also ran it), the other two by running it.

- The SDK validates tool arguments before the handler runs and returns its own text on failure: `Input validation error: Invalid arguments for tool <name>: <validator text>`, and zod's text for an unknown key names the key.
- A handler that throws has its `error.message` returned as the tool result text.
- An unknown tool name is echoed: `Tool <name> not found`.

Rules that follow:

1. **`advertiseOnly`.** Each tool is registered with `inputSchema: advertiseOnly(jsonSchema)`, where `jsonSchema = z.toJSONSchema(strictSchema, { target: 'draft-2020-12', io: 'input' })` and

   ```ts
   const advertiseOnly = (js: Record<string, unknown>) => ({
     '~standard': { version: 1 as const, vendor: 'wom',
       validate: (value: unknown) => ({ value }),
       jsonSchema: { input: () => js, output: () => js } },
   });
   ```

   `tools/list` advertises the strict schema, including `additionalProperties: false`. Register `tools/call` through the SDK's explicit-params `setRequestHandler` overload with pass-through validation. In SDK 2.4.0 the typed dispatch strips an own `__proto__` key from `arguments`. The explicit-params overload preserves that key so the strict contract rejects it as `unknown_field` [V].
2. **Our handler validates.** It strict-parses tool arguments with the contract schema and maps failures to an `ErrorBody` (3.11). A known tool called with string, numeric, boolean, array or null arguments returns `{"error":"invalid_request","fields":["body"]}` as a tool result on both transports. The SDK requires a record before dispatch, so ingress substitutes an empty record marked by object identity. The contract handler recognizes that internal marker. An omitted argument record still means empty arguments.
3. **`respond(schema, value)`.** Every outgoing object, success or error, is strict-parsed against its contract schema inside `@wom/mcp` before the SDK sees it. On failure the tool result is `{ "error": "internal" }`. (A bad object from a remote service never gets this far: `ClientBackend` rejects it with `bad_service_response`.) This is our egress check; the SDK's is not used.
4. **No `outputSchema` is registered.** The SDK's output check echoes key names from the handler's result [V, by the red-team run], it would add the largest schemas to every session's tool list, and rule 3 already does the work.
5. **Handlers never throw.** The whole handler body is inside `try`/`catch`; anything unexpected becomes `{ "error": "internal" }`.
6. Success: `{ content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output }`. The specification says a tool returning structured content SHOULD also return the JSON as text [V].
7. Failure: `{ isError: true, content: [{ type: 'text', text: JSON.stringify(errorBody) }], structuredContent: errorBody }`.

Budgets: the `tools/list` result is at most 12,288 bytes, asserted end to end (E2 and 12.3). The JSON text of a `ReviewsOutput`, which is the text block of a `get_delegation_reviews` result and the body of `GET /v1/reviews`, is at most 12,288 bytes; rule 6 repeats that text as `structuredContent`, and the budget does not count the copy. The schema guarantees this second budget, so no slice trims: the largest value `ReviewsOutput` admits (a summary and 10 breakdown cells, every rate key present, every id at its maximum length) was bounded at 11,984 bytes before the removal of the anonymous bucket.

### 5.4 Transports

**stdio (`wom mcp`).** `serveStdio(() => buildMcpServer(clientBackend, o))` from `@modelcontextprotocol/server/stdio`. One instance is pinned per connection, and the default `legacy: 'serve'` also serves 2025-era clients from the same factory [V: published types]. Logs go to stderr only. The reporter token comes from the user's credentials file for the configured origin; the specification says stdio implementations should not use its OAuth flow and should take credentials from their environment [V].

**Streamable HTTP (`POST /mcp`).** `createMcpFetch` wraps `createMcpHandler(factory, { legacy: 'stateless', maxRequestBodySize: 65536 })`. The handler is stateless, builds a fresh server per request, and performs no authentication and no `Host` or `Origin` validation of its own [V: published types]; the service middleware validates Host and Origin before the request reaches it. The service passes a deferred authorization function in `ctx` for a valid submit or `mine` call. Public calls leave it unused. The handler uses the SDK’s default automatic response mode. Word of Model sends no mid-call notifications, and successful startup writes nothing to stderr.

`createMcpFetch` runs this ingress gate before handing the request to the SDK. The bundled service charges the shared read budget first, then checks media type (G1) before size (G2), as the standalone gate does:

| # | Check | On failure |
| --- | --- | --- |
| G1 | `Content-Type` is `application/json` | 415 `ErrorBody` `unsupported_media_type` |
| G2 | Body is at most 65,536 bytes | 413 `ErrorBody` `too_large` |
| G3 | Body parses as one JSON object (not an array) with `jsonrpc: "2.0"` and a string `method` | 400 `{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"invalid_request"}}` |
| G4 | `id`, when present, is a safe integer (−9,007,199,254,740,991 to 9,007,199,254,740,991) or a string matching `^[A-Za-z0-9._:-]{1,64}$` | same as G3 |
| G5 | `method` is one of `initialize`, `notifications/initialized`, `notifications/cancelled`, `ping`, `server/discover`, `tools/list`, `tools/call` | 200 `{"jsonrpc":"2.0","id":<id or null>,"error":{"code":-32601,"message":"method_not_found"}}`; a notification gets 202 with no body |
| G6 | The `MCP-Protocol-Version` header, `params._meta["io.modelcontextprotocol/protocolVersion"]` and, for `initialize`, `params.protocolVersion`, each when present, match `^\d{4}-\d{2}-\d{2}$` | same as G3 |
| G7 | For `tools/call`, `params.name` is a registered tool name | 200 `{"jsonrpc":"2.0","id":<id>,"error":{"code":-32602,"message":"unknown_tool"}}` |

After the gate the request is handed to the SDK as a fresh `Request` built from the validated text, together with `parsedBody`. The per-request `ctx` reaches the server factory through the SDK's documented `authInfo` pass-through (`AuthInfo` is `{ token: string; clientId: string; scopes: string[]; ... }` [V]): `createMcpFetch` stores `ctx` in a map under a fresh random key, passes `authInfo: { token: '', clientId: <key>, scopes: [] }`, and the factory takes the entry out and builds the server over `backendFor(ctx)`.

**HTTP SDK error boundary.** G1–G7 do not make SDK-authored errors safe to forward. Before sending anything, `createMcpFetch` inspects the JSON-RPC object, including in HTTP 200 replies. For an error, it creates a fresh response with `jsonrpc: '2.0'`, the G4-validated request id (or `null`), and the fixed error below. It never copies the SDK's `message`, `data`, status text, headers or SSE metadata into an error response or logs error details.

| SDK error code | Replacement |
| --- | --- |
| `-32022` (unsupported protocol version) | `JSONRPC_UNSUPPORTED_PROTOCOL_VERSION` from the contract: `{ "code": -32022, "message": "unsupported_protocol_version", "data": { "supported": ["2026-07-28"] } }`. The supported list is server-owned; omit `requested` and all other SDK data. |
| `-32601` | Same numeric code, `message: 'method_not_found'`, no `data`. |
| `-32700`, `-32600`, `-32602`, `-32000`, `-32001`, `-32020`, `-32021` | Same numeric code, `message: 'invalid_request'`, no `data`. |
| `-32603` | Same numeric code, `message: 'internal'`, no `data`. |

Keep the numeric HTTP status for errors in the table only if it is `200`, `400`, `404`, `405`, `406`, `413`, `415` or `500`. An SDK throw or an unexpected response (including a malformed body, unlisted error code or unlisted error status) becomes a fixed `-32603` / `internal` response (500 JSON), never raw bytes. A valid empty 202 notification acknowledgement remains empty.

A 2025-era exchange may be answered as a one-event `text/event-stream` in automatic response mode [V: published types]. Apply the same check to the complete event's JSON before emitting any bytes of that event. Re-emit the checked response as a fresh `event: message` with one JSON `data` field; do not pass through raw event bytes. The service sets `X-Accel-Buffering: no` as a fixed header on SSE responses. Any proxy in front of the service MUST NOT buffer that content type.

The stdio transport validates request IDs with G4 before SDK message parsing, including null, fractional numbers, numbers outside the safe-integer range and non-string/non-number values. It rejects an invalid ID with `-32600` / `invalid_request` and a null ID. It reconstructs every outgoing JSON-RPC error using the fixed mapping above, with `-32603` / `internal` for unlisted codes. An unknown tool returns `-32602` / `unknown_tool`. The supported versions in an unsupported-protocol error are contract data on both transports.

### 5.5 Client configuration (documented in `docs/agents.md`)

```json
{ "mcpServers": { "word-of-model": { "command": "wom", "args": ["mcp"] } } }
```

`wom mcp` reads the service URL and token from the user-level files of section 6.3, not from the environment, so no `env` block is needed. Until `wom` is installed on `PATH`, the same entry is written as `"command": "node", "args": ["<absolute path>/dist/wom.mjs", "mcp"]`.

```json
{ "mcpServers": { "word-of-model": { "type": "http", "url": "https://<your-service>/mcp",
    "headers": { "Authorization": "Bearer <token>" } } } }
```

Claude Code accepts `--header "Authorization: Bearer ..."` on HTTP servers [V]. `docs/agents.md` MUST say, next to the remote configuration: tool names, descriptions and results of a remote MCP server come straight from that server and pass none of the CLI's checks, so connect a harness to `/mcp` only on an instance you run or trust completely; otherwise use `wom mcp`.

---

## 6. CLI

### 6.1 Commands

The command name is `wom`. Command results are one JSON document on stdout (indented when stdout is a terminal, compact otherwise), with failures reported as specified in 3.11 and the command table. At program start, every command installs the same handler for an uncaught exception or unhandled rejection. The handler writes the single fixed line `{"error":"internal"}` followed by a newline on stderr and exits 1.

| Command | Does | Needs a service URL |
| --- | --- | --- |
| `wom lookup <query...> [--kind model\|harness] [--limit n]` | `lookup`; the words are joined with one space. Exits 6 when `status` is `not_found` (the output is still printed). | no |
| `wom benchmarks [--model id] [--harness id] [--benchmark id] [--limit n]` | `getBenchmarks` | no |
| `wom reviews [--model id] [--harness id] [--effort e] [--task-type t] [--window-days n] [--mine]` | `getReviews` | yes |
| `wom submit <flags>` or `wom submit --file <path or ->` | `submitReview` | yes |
| `wom vocab` | Prints `VocabOutput`, built locally. | no |
| `wom register [--invite <code>] [--force]` | `POST /v1/reporters`; stores the token; prints `Registered` without the `token` field. | yes |
| `wom whoami` | `GET /v1/reporters/me` | yes |
| `wom token rotate` | `POST /v1/reporters/me/token`; stores the new token; prints `{ contract, reporter_id }`. | yes |
| `wom reporter delete --yes` | `DELETE /v1/reporters/me`; removes the stored credentials. | yes |
| `wom status` | `{ contract, version, catalog_version, url_configured, service_origin, url_source, token_stored, service: StatusOutput \| null }`. `service_origin` is the user-level config-file origin when `url_source` is `config`, otherwise null. | no |
| `wom config set url <url>` | Validates and stores the URL. Refuses with `interactive_required` unless stdin and stdout are both terminals. | no |
| `wom config unset url`, `wom config show` | `config show` prints `{ contract, url, url_source }` without contacting the service. `url` is the validated user-level config-file origin when `url_source` is `config`, otherwise null. | no |
| `wom mcp [--read-only]` | The stdio MCP server. | no |
| `wom serve [--host h] [--port n] [--db path] [--snapshot path]` | The HTTP service. | no |
| `wom admin --db ./wom-data/wom.sqlite invite create --group <slug> --uses <n>` | Prints `{ invite_code, group, uses }` once. `n` is 1 to 1000. | no |
| `wom admin --db ./wom-data/wom.sqlite invite list`, `wom admin --db ./wom-data/wom.sqlite reporter list` | Operator views (3.10). | no |
| `wom admin --db ./wom-data/wom.sqlite reporter revoke <reporter_id>`, `wom admin --db ./wom-data/wom.sqlite reporter set-group <reporter_id> <slug\|none>` | Revoking excludes every review of that reporter from every aggregate. | no |
| `wom admin --db ./wom-data/wom.sqlite backup ./wom-data/wom-backup.sqlite` | A consistent copy of the database with `node:sqlite`'s `backup()` [V: exported on 24.21.0]. | no |
| `wom --version`, `wom --help`, `wom <command> --help` | Static text. | no |

`wom admin` commands take `--db <path>` (default `WOM_DB`, then `./wom.sqlite`) and open the file directly. Only the service initializes a database. If the source database is missing or uninitialized, admin commands exit 1 with `{"error":"internal"}` and create no database. Backup writes to the named destination. Admin commands run on the service host or inside the service container.

In `set-group`, the word `none` means no group. It is therefore reserved, although it fits the `GroupSlug` grammar: `wom admin --db ./wom-data/wom.sqlite invite create --group none` is refused with `invalid_request`, so no group can carry that name.

`wom submit` flags map one to one to `ReviewInput`:

| Flag | Field | Notes |
| --- | --- | --- |
| `--model`, `--harness`, `--effort`, `--task-type`, `--task-size`, `--finished`, `--merge-state` | same names | required |
| `--checks a,b` | `checks` | required; `--checks none` means `[]` |
| `--first-pass true\|false` | `first_pass` | omitted means null |
| `--review-rounds n`, `--retries n` | same | default 0 |
| `--redone-by-other` | `redone_by_other` | a switch; absent means false |
| `--failure-modes a,b` | `failure_modes` | omitted means `[]` |
| `--review-id id` | `review_id` | to update |

Flag values are validated by the contract schemas, not by commander's `choices`. The program calls `exitOverride()` and `configureOutput()` so that commander's own error text, which would repeat an invalid value, is replaced by `{"error":"invalid_request"}` and exit 2 [U: commander's default text was not inspected; the override makes it irrelevant].

### 6.2 Where each setting comes from

| Setting | Source, highest priority first |
| --- | --- |
| Service URL, every command except `wom mcp` | `--url <url>`, then `WOM_URL`, then `url` in the config file. |
| Service URL, `wom mcp` | The config file only. `--url` is not accepted and `WOM_URL` is ignored (decision 9). |
| Reporter token | The credentials file entry for exactly the resolved origin. There is no token flag and no token environment variable. |
| Snapshot | The one inlined in the bundle. No override exists in the CLI or the stdio server. |

**There is no default service URL.** No service host appears anywhere in the source or the bundle; `check:bundle` proves it (12.3).

URL rule: scheme `https`, or `http` when the host is `localhost`, `127.0.0.1` or `[::1]`; no userinfo, query or fragment; path empty or `/`. Anything else is `insecure_service_url`. The stored and compared value is the origin. Both inspection commands report the closed `url_source` enum: `flag`, `env`, `config` or `none` according to the effective selection. Only `config` can disclose its origin locally.

### 6.3 Files

| File | Content | Mode |
| --- | --- | --- |
| `<home>/.config/wom/config.json` | `{ "url"?: "<origin>" }` | 0600, directory 0700 |
| `<home>/.config/wom/credentials.json` | `{ "<origin>": { "token": "<ReporterToken>", "reporter_id": "<ReporterId>" } }` | 0600 |

`<home>` is `os.homedir()` on every platform. `XDG_CONFIG_HOME` is deliberately not consulted: the MCP client SDK passes a stdio child only `HOME`, `LOGNAME`, `PATH`, `SHELL`, `TERM` and `USER` on POSIX [V], so an XDG-based path would differ between a shell and an MCP host. Both files are strict: an unknown key is `invalid_request`.

The CLI never reads a project-level file: nothing under the working directory, no `.womrc`, no `package.json` key. A cloned repository must not be able to choose the server an agent talks to.

### 6.4 `ClientBackend`

| Behaviour | Rule |
| --- | --- |
| Catalog operations | Answered from the bundled snapshot through `createCatalog`. Never sent to a service. |
| Identifier resolution before a review call | `model` and `harness` are resolved locally by exact match. An id the bundled snapshot does not know is `unknown_model` or `unknown_harness` without any request being made. A model newer than the bundle therefore needs a newer bundle (section 11.6). |
| Requests | `fetch` with `redirect: 'error'`, a 10 second timeout, `Wom-Contract: 1`, `User-Agent: wom/<version>`. A redirect, a network error or a timeout is `service_unreachable`. |
| Token | Sent only on `submitReview`, `getReviews` with `mine`, and the authenticated reporter commands. These operations return `auth_required` before making a request when the credentials file lacks an entry for the resolved origin. |
| Retries | `POST /v1/reviews` carries a fresh random `Idempotency-Key` per `submitReview` call and is retried at most twice on a network error or a 5xx, with the same key. The key never appears in a flag, a tool input or an output. |
| Response validation | Every response is strict-parsed with the contract schema. A failure is `bad_service_response`; the body is never printed. |
| Membership check | In a `ReviewsOutput`, `summary.model` and `summary.harness` MUST equal the canonical ids that were sent. A `breakdown` cell whose model or harness is not in the bundled snapshot is dropped and `truncated` is set to true. A grammar-valid id the bundle does not know never reaches the agent. |
| `client_catalog_version` | Set to the bundled catalog version in `ReviewsOutput` and `SubmitOutput`. |
| No silent fallback | A configured but failing service is an error. The catalog operations do not depend on it, so they keep working. |

---

## 7. Storage

One SQLite file through the built-in `node:sqlite` (`DatabaseSync`). Default path `./wom.sqlite`; `/data/wom.sqlite` in the container. The repository's `.gitignore` already ignores `*.sqlite` and `*.sqlite-*` [V]. Pragmas at open: `journal_mode = WAL`, `foreign_keys = ON`, `busy_timeout = 5000`, `synchronous = NORMAL`. Startup fails if SQLite does not report `wal`. The service creates the database at mode 0600 and attempts to tighten existing files to that mode before opening them, with a fixed `sqlite_permissions_error` event if tightening the database fails. Sidecars and backups also use mode 0600. Use an operator-only directory at mode 0700.

`node:sqlite` is "Stability: 1.2 - Release candidate" since Node 24.15.0 and reports SQLite 3.53.4 on 24.21.0; `STRICT` tables, `ON CONFLICT ... DO UPDATE ... RETURNING` and `backup()` work there [V]. All access goes through the `Store` interface in `packages/service/src/store/`, so the engine can be replaced.

### 7.1 Schema (migration 001)

Every `IN (...)` list of enum values is generated from the contract enums at build time of the migration text and committed as literal SQL. The one exception is the `scope` list of `daily_counters`: its four values are a constant of the service package, not a contract enum, because no response carries one.

```sql
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;                                   -- ('schema_version', '1')

CREATE TABLE reporters (
  id          TEXT PRIMARY KEY CHECK (length(id) = 36 AND substr(id, 1, 4) = 'rep_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  token_hash  TEXT NOT NULL UNIQUE CHECK (length(token_hash) = 64),
  identity    TEXT NOT NULL CHECK (identity IN ('anonymous', 'invite', 'github')),
  group_slug  TEXT CHECK (group_slug IS NULL OR
                          (length(group_slug) BETWEEN 1 AND 32 AND group_slug NOT GLOB '*[^a-z0-9-]*')),
  revoked     INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
  created_on  TEXT NOT NULL CHECK (length(created_on) = 10)
) STRICT;

CREATE TABLE invites (
  code_hash   TEXT PRIMARY KEY CHECK (length(code_hash) = 64),
  group_slug  TEXT NOT NULL CHECK (length(group_slug) BETWEEN 1 AND 32 AND group_slug NOT GLOB '*[^a-z0-9-]*'),
  uses_left   INTEGER NOT NULL CHECK (uses_left >= 0),
  created_on  TEXT NOT NULL CHECK (length(created_on) = 10)
) STRICT;

CREATE TABLE reviews (
  id              TEXT PRIMARY KEY CHECK (length(id) = 36 AND substr(id, 1, 4) = 'rev_' AND substr(id, 5) NOT GLOB '*[^0-9a-f]*'),
  reporter_id     TEXT NOT NULL REFERENCES reporters(id) ON DELETE CASCADE,
  revision        INTEGER NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 5),
  idem_hash       TEXT CHECK (idem_hash IS NULL OR length(idem_hash) = 64),
  body_hash       TEXT NOT NULL CHECK (length(body_hash) = 64),
  model_id        TEXT NOT NULL CHECK (length(model_id) <= 65 AND model_id NOT GLOB '*[^a-z0-9._/-]*'),
  harness_id      TEXT NOT NULL CHECK (length(harness_id) <= 32 AND harness_id NOT GLOB '*[^a-z0-9-]*'),
  effort          TEXT NOT NULL CHECK (effort IN ('default','none','minimal','low','medium','high','xhigh','max','ultra')),
  task_type       TEXT NOT NULL CHECK (task_type IN ('implement_feature','fix_bug','refactor','write_tests','code_review','investigate','plan','write_docs','migrate','ops','other')),
  task_size       TEXT NOT NULL CHECK (task_size IN ('xs','s','m','l','xl')),
  finished        TEXT NOT NULL CHECK (finished IN ('full','partial','none')),
  checks          INTEGER NOT NULL CHECK (checks BETWEEN 0 AND 63),          -- bit i = Check[i]
  first_pass      INTEGER CHECK (first_pass IN (0, 1)),
  review_rounds   INTEGER NOT NULL CHECK (review_rounds BETWEEN 0 AND 20),
  retries         INTEGER NOT NULL CHECK (retries BETWEEN 0 AND 20),
  redone_by_other INTEGER NOT NULL CHECK (redone_by_other IN (0, 1)),
  merge_state     TEXT NOT NULL CHECK (merge_state IN ('merged','rejected','pending','not_applicable')),
  failure_modes   INTEGER NOT NULL CHECK (failure_modes BETWEEN 0 AND 131071), -- bit i = FailureMode[i]
  infra_only      INTEGER NOT NULL CHECK (infra_only IN (0, 1)),
  created_on      TEXT NOT NULL CHECK (length(created_on) = 10),
  updated_on      TEXT NOT NULL CHECK (length(updated_on) = 10),
  UNIQUE (reporter_id, idem_hash)
) STRICT;

CREATE INDEX reviews_by_model    ON reviews (model_id, created_on);
CREATE INDEX reviews_by_harness  ON reviews (harness_id, created_on);
CREATE INDEX reviews_by_reporter ON reviews (reporter_id, created_on);

CREATE TABLE daily_counters (
  day     TEXT NOT NULL CHECK (length(day) = 10),
  scope   TEXT NOT NULL CHECK (scope IN ('reviews_reporter', 'reviews_anon_global',
                                         'registrations_prefix', 'registrations_anon_global')),
  subject TEXT NOT NULL,                    -- a reporter id, a network prefix written by our code, or '*'
  n       INTEGER NOT NULL CHECK (n >= 0),
  PRIMARY KEY (day, scope, subject)
) STRICT;

INSERT INTO meta (key, value) VALUES ('visibility_epoch', '0'), ('last_utc_day', '2000-01-01');

CREATE TRIGGER reporters_update_visibility
AFTER UPDATE OF revoked, group_slug ON reporters
WHEN OLD.identity = 'invite' AND (OLD.revoked = 0 OR NEW.revoked = 0)
 AND (OLD.revoked IS NOT NEW.revoked OR OLD.group_slug IS NOT NEW.group_slug)
 AND EXISTS (SELECT 1 FROM reviews WHERE reporter_id = OLD.id)
BEGIN
  UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'visibility_epoch';
END;
CREATE TRIGGER reporters_delete_visibility
BEFORE DELETE ON reporters
WHEN OLD.identity = 'invite' AND OLD.revoked = 0
 AND EXISTS (SELECT 1 FROM reviews WHERE reporter_id = OLD.id)
BEGIN
  UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'visibility_epoch';
END;
CREATE INDEX reviews_by_day ON reviews(created_on);
CREATE INDEX reporters_by_identity_day ON reporters(identity, created_on);
```

Notes:

- `idem_hash` is `sha256(reporter_id + ':' + Idempotency-Key)`; rows without a key hold NULL, and SQLite treats NULLs as distinct in a `UNIQUE` constraint.
- Sets are bit masks and every text column holds an enum value, a registry id, a date, a hex hash or a server-minted id. No column can hold text typed by a reporter.
- Dates are UTC days. No timestamp finer than a day is stored for a review.
- Daily maintenance deletes `daily_counters` rows older than yesterday, with a periodic check and a check before backups. The connection enables `secure_delete` and maintenance truncates the WAL after pruning. The current database and WAL drop pruned prefixes after a successful checkpoint. Earlier backups follow the operator’s retention policy.
- Maintenance keeps anonymous reviews for the latest 180 UTC days, including today. It also deletes anonymous reporters older than 180 days that have no reviews. Both retention statements select exactly the `anonymous` identity. Invited and reserved GitHub rows are retained. At the default caps the post-maintenance bounds are 900,000 anonymous reviews and 990,500 anonymous reporters (181 days of registrations plus at most one older reporter per retained review). At the maximum configurable review cap those bounds are 180,000,000 and 180,090,500. Operator-controlled invites bound admission to the trusted stratum.
- The catalog is not in the database.
- The image contains no database and no seed script exists.

### 7.2 Migrations

The SQL migrations are TypeScript modules in `packages/service/src/store/migrations/` so they are included in the single bundle. Migration 001 creates the complete v0 schema, including hexadecimal IDs, all indexes, the visibility epoch and its triggers, and the last accepted UTC day. On first open, the service creates the schema and records `meta.schema_version = '1'` in the same write transaction. An unknown schema version stops the service with exit code 1 and the fixed line `{"error":"internal"}`.

### 7.3 Catalog reconciliation at start

After migrations, for every `redirect` in the snapshot the service runs `UPDATE reviews SET model_id = :to WHERE model_id = :from`. Ids are never removed from the registry (11.3), so no review can point at an id that has vanished; a review whose id is nevertheless absent from the snapshot is left in place and excluded from aggregates.

---

## 8. Reporter identity

### 8.1 Degraded mode: what v0 ships

No GitHub OAuth app exists, so v0 has two identities and is designed to be useful with them.

| Identity | How a reporter gets it | Stratum | What its reviews do |
| --- | --- | --- | --- |
| `anonymous` | `wom register` with no invite, when registration is `open` | `anonymous` | Visible to the reporter as aggregates of their own reviews through `mine`. Public responses contain no information about anonymous reviews. |
| `invite` | `wom register --invite <code>` with a code the operator created for a group | `trusted` | Counted in cross-reporter aggregates: one vote per reporter, then one vote per group (section 9). |

What that gives on day one:

1. **Aggregates of a reporter’s own reviews.** An orchestrator registers once and can ask, from any session, how its own delegations to a model in a harness turned out. A fleet sharing one token reads aggregates of the reviews filed with that token. This needs trust in nobody and answers the motivating problem directly.
2. **A trusted stratum by invitation.** The operator hands a code to a team with `wom admin --db ./wom-data/wom.sqlite invite create --group <slug> --uses <n>`. However many agents register with it, the team has one vote.
3. **An honest empty state.** For a public cell, `none` means zero independent groups and `insufficient` means at least one but fewer than T. Neither state includes outcome statistics. T is configured by `WOM_MIN_GROUPS` (default 5, range 1 to 10). Keep T at five or higher for public use.
4. **A private instance.** A team that self-hosts sets `WOM_MIN_GROUPS` as low as 1 and gets every statistic from its own invited reporters, with no GitHub dependency. `min_groups` is reported in every `ReviewsOutput` and in `/v1/status`, so a reader always knows which rule produced a number.

Public aggregates omit individual reviews and reporter or group identifiers. Each published outcome statistic meets the independent-group threshold in 9.3. Comparing overlapping queries or successive answers can still reveal an individual review’s contents. Count buckets are a presentation choice.

### 8.2 Tokens and codes

| Item | Format | Stored on the service | Stored on the client |
| --- | --- | --- | --- |
| Reporter token | `ReporterToken` (the fixed `wom_` prefix allows secret scanning) | SHA-256 hex | `credentials.json`, keyed by origin |
| Invite code | `InviteCode` | SHA-256 hex, with a group and a use count | not stored |

What the service keeps about a reporter: its id, the token hash, the identity, the operator-assigned group or NULL, the revoked flag and the UTC day it registered. Nothing else: no name, no address, no user agent.

### 8.3 Strong mode: exactly what changes when a GitHub OAuth app is configured

This is a follow-up slice, not v0. It is specified here so that nothing in v0 has to be undone.

Preconditions the owner supplies: an OAuth app with device flow enabled, its client id, and a 32-byte secret. Device flow needs no client secret and no callback URL, so it does not depend on the hosting choice: GitHub documents `POST https://github.com/login/device/code`, polling `POST https://github.com/login/oauth/access_token`, that "client_secret is not needed for the device flow", and the error `device_flow_disabled` when it is not enabled [V].

| Area | v0 | After the upgrade |
| --- | --- | --- |
| Configuration | `WOM_GITHUB_CLIENT_ID` is an unknown variable and stops `wom serve` | `WOM_GITHUB_CLIENT_ID` and `WOM_SECRET` are both required to enable sign-in; one without the other stops the service |
| Storage | migration 001 | a follow-up migration adds to `reporters`: `github_uid_hmac TEXT UNIQUE` (HMAC-SHA256 of GitHub's numeric user id under `WOM_SECRET`, hex) and `github_account_created_on TEXT`. The numeric id, login, name and email are never stored. |
| Routes | none | `POST /v1/auth/github/start` returns `{ contract, flow_id, user_code, interval_s, expires_in_s }`. `POST /v1/auth/github/poll` with `{ flow_id }` returns `{ contract, status }` with `status` one of `pending`, `slow_down`, `expired`, `denied`, `complete`, plus `Registered` fields when `complete`. Flow state lives in memory for at most 15 minutes. |
| Who runs the flow | | The **service** requests the device code with an empty scope, polls GitHub, calls `GET https://api.github.com/user` once, reads `id`, `type` and `created_at`, and discards the GitHub token. The CLI never holds a GitHub token and never sends one to a service: any party that has collected GitHub tokens could otherwise exchange them for identities. |
| CLI | `wom register [--invite]` | adds `wom register --github`. It prints the constant `https://github.com/login/device` (added to the closed URL list) and the `user_code` after checking it against `^[A-Z0-9]{4}-[A-Z0-9]{4}$` [U: format inferred from GitHub's examples]. It never prints a URL supplied by the service. |
| Linking | | `poll` called with a valid bearer token links that reporter: its history is kept and its identity becomes `github`. If the GitHub account already has a reporter, that reporter gets a fresh token and the calling reporter is left unchanged. |
| Stratum of a `github` reporter | value reserved | `trusted` when the GitHub account `type` is `User`, the account was at least 365 days old at sign-in, and at least 14 days have passed since the reporter first signed in; otherwise it is treated as `anonymous`. The rule is evaluated at read time. Each `github` reporter is its own group unless the operator assigns one. |
| Status | ordered `identity_modes` by registration (3.9) | unchanged for contract 1; advertising `github` in this field requires a new contract version |
| Contract | `Identity` already reserves `github` | two new routes and two new schemas; additive, so the contract version stays 1 |
| MCP | four tools, bearer header on remote | unchanged. MCP OAuth is a separate decision. |
| Weighting, thresholds, aggregation | section 9 | unchanged |
| Tests | | End to end against a local stand-in for GitHub's two hosts, selected by `WOM_GITHUB_BASE_URL`, which the service honours only when it is bound to a loopback address. |

At the default threshold of five, five eligible GitHub accounts in separate groups could publish a rate for a cell nobody else has reviewed after the two-week embargo. The controls are account age, the embargo, the configured group threshold and revocation.

---

## 9. Aggregation, weighting and presentation

All of this lives in `packages/service/src/aggregate.ts` as a pure function over rows the store returns, plus the queries in the store.

### 9.1 Which reviews count

For a request with filter (model, harness, effort, task type), window `W` and scope:

- A review is in the window when `created_on` is one of the last `W` UTC days including today. The date is the server's, so a reporter cannot backdate.
- Aggregates exclude revoked and deleted reporters and reflect current group assignments. When a change affects public membership, the next read after it commits observes the new visibility epoch (4.6).
- `scope = all`: the **trusted set** is the matching reviews of reporters in the `trusted` stratum. Anonymous reviews do not enter the public query.
- `scope = mine`: the **own set** is the caller's matching reviews, whatever its stratum.
- The **outcome set** is the trusted (or own) set without infra-only reviews. Every statistic except `harness_failure_rate` is computed on the outcome set, so a harness crash does not count against the model.

### 9.2 Weighting (scope `all`)

The group of a reporter is its `group_slug`, or the reporter itself when that is NULL.

For a metric with a per-review value `x` (an indicator, 0 or 1, or a count) defined on some subset of the outcome set:

1. For each reporter with at least one review where the metric is defined: the mean of `x` over those reviews.
2. For each group with at least one such reporter: the mean of its reporters' means.
3. The value is the mean of the group means.

A reporter who files 500 reviews weighs the same as one who files 1. Ten accounts in one group weigh the same as one account. With `G` groups no group holds more than `1/G` of the result, so at the default threshold no group exceeds one fifth.

| Statistic | `x` | Defined on |
| --- | --- | --- |
| `finished_full_rate` | `finished = full` | outcome set |
| `finished_none_rate` | `finished = none` | outcome set |
| `checked_rate` | `checks` is not empty | outcome set |
| `first_pass_rate` | `first_pass = true` | outcome reviews with a non-empty `checks` |
| `merged_rate` | `merge_state = merged` | outcome reviews with `merge_state` in `merged`, `rejected` |
| `redone_rate` | `redone_by_other` | outcome set |
| `mean_review_rounds`, `mean_retries` | the integer | outcome set |
| `check_rates[c]` | `c` is in `checks` | outcome set |
| `failure_mode_rates[m]` | `m` is in `failure_modes` | outcome set |
| `harness_failure_rate` | the review is infra-only | trusted set (not the outcome set) |
| `newest_review_month` | the month of the newest `created_on` | outcome set |

A pending merge or an unverified review is simply outside the denominator of the metric it does not inform. Honest answers ("not verified", "not decided") cost the model nothing and the reporter one token.

Compute reporter, group and overall means as exact rationals. Round once at the end, to two decimals for rates and one for count means, with an exact half rounded up.

### 9.3 Minimum evidence

Let `G` be the number of distinct groups with at least one review in the outcome set, and `T` the service's `min_groups` (default 5, configurable 1 to 10).

| `evidence` | Condition | What the cell contains |
| --- | --- | --- |
| `none` | `G = 0` | buckets only; `stats: null` |
| `insufficient` | `1 <= G < T` | buckets only; `stats: null` |
| `low` | `G >= T` and `G < 10` | `stats` |
| `medium` | `G >= T` and `10 <= G < 25` | `stats` |
| `high` | `G >= T` and `G >= 25` | `stats` |

Further rules:

- `first_pass_rate` and `merged_rate` are null unless at least `T` groups have a review on which that metric is defined.
- A key appears in `failure_mode_rates` or `check_rates` only when at least `min(3, T)` distinct groups reported it and its rounded rate is above 0.
- Count buckets describe evidence volume: `groups` from `G`, `reviews` from the size of the trusted set. They are a presentation choice. Comparing answers across filters or time can reveal individual review contents.
- Dates are months.

### 9.4 Scope `mine`

`evidence` is `own` when the own outcome set is not empty and `none` otherwise, so `stats` is present exactly when `evidence` is `own`. A caller whose only matching reviews are infra-only reads `none` with `own_reviews` above 0, as scope `all` reads `none` when `G = 0`. `stats` are plain means over the own outcome set, with no grouping and no threshold; `first_pass_rate` and `merged_rate` are null when their denominator is empty; every reported failure mode and check is listed. `own_reviews` is the exact size of the own set. `groups` is `0`.

### 9.5 Breakdown

`breakdown` splits the same reviews by the dimensions among (model, harness, effort) that the filter left open. It never splits by task type. With no open dimension it returns an empty breakdown. Each cell is computed like the summary, under the same threshold. Cells with evidence `none` are omitted. SQL ranks complete candidate cells by evidence (`high`, `medium`, `low`, `own`, `insufficient`), then the `reviews` bucket descending, then model, harness and effort ascending. The first 10 cells are materialized. An eleventh eligible cell sets `truncated`.

### 9.6 Empty and thin data, as presented

- At launch every `scope = all` read returns `evidence: "none"`, `groups: "0"`, `reviews: "0"`, `stats: null`, `breakdown: []`. That is the designed launch state, and scenario E3 asserts it.
- The static tool description tells the agent that `none` and `insufficient` mean no usable evidence and that absence is not a signal. The benchmark tool is the fallback, and its name says what it is.
- `lookup` returns no review information. It works with no service, where review evidence is undefined.
- No surface sorts or ranks models by review data.

### 9.7 Cost of a read

Every review query selects a model or harness, or uses the reporter index for an unfiltered `mine` query. The appropriate model, harness or reporter index bounds the scan to the selected identity before remaining filters are applied. SQL totals per reporter and reduces them to per-group vectors. The summary uses the full matching set. For breakdown, SQL counts independent groups and ranks complete cells before passing group vectors for the selected cells to JavaScript. One group's account volume cannot crowd out another cell at a reporter-row cutoff.

The service measures elapsed monotonic time from immediately before the SQLite totals query to the end of in-process aggregation. This time counts toward a process-wide budget of 20,000 ms per fixed minute, about one third of one core’s time. Work crossing a minute boundary contributes its elapsed portion to each minute. A synchronous aggregation admitted below the limit runs to completion, so it can take the total over budget by up to the time of that query. The budget does not impose a per-query deadline. On the 50,001-review displacement fixture, three cold reads took 594–734 ms and repeats took 2–5 ms.

---

## 10. The string-safety invariant

### 10.1 Statement

> **I1.** The service stores and returns validated contract values. It never stores or returns free text from requests, reviews, upstream feeds or remote services. The only caller-supplied JSON-RPC value it echoes is the validated ID returned to its sender.
>
> **I2.** Every string leaf in every response on every surface is one of the classes S1 to S9 below. Anything else is a bug.

On both transports, only the G4-validated JSON-RPC `id` can be echoed to its sender (class S9). Negotiation errors use the contract’s supported-version list (5.4).

### 10.2 Classes of string that may leave

| Class | Grammar | Origin | Who may receive it |
| --- | --- | --- | --- |
| S1 JSON keys | fixed | contract schemas (`z.strictObject`; the keys of the two rate maps are enum values) | everyone |
| S2 Enum values | closed lists (3.3) | contract | everyone |
| S3 Registry identifiers: lab, model, alias, harness, benchmark ids | 3.1 and 3.2 | typed by a maintainer into `catalog/registry/` and merged by a human; looked up from the snapshot object, never copied from a request | everyone |
| S4 Dates, months, partial dates, catalog versions | 3.1 | parsed to integers and written back out | everyone |
| S5 Versions and revisions | digits and dots; lower-case hex | parsed and re-serialised | everyone |
| S6 URLs | one of the complete strings in 3.4 | contract | everyone |
| S7 Static prose: server instructions, tool titles and descriptions, parameter descriptions, vocabulary definitions, CLI help | reviewed text | `agent-strings.ts` and `vocab.ts`, under CODEOWNERS | everyone |
| S8 Server-minted values: `ReviewId`, `ReporterId`, `ReporterToken` | prefixes and lowercase hexadecimal digits | the service's random generator | the owning reporter. Reporter IDs are also available to local operators through admin commands and service logs. Tokens remain owner-only. |
| S9 JSON-RPC `id` | safe integer, or `^[A-Za-z0-9._:-]{1,64}$` | the caller | only that caller, as JSON-RPC requires |

Numbers, booleans and null are not strings but are a channel too: a review holds two integers from 0 to 20, and cross-reporter statistics use the configured minimum T (default 5, range 1 to 10) and the denominators in 9.3. Rates round to two decimals and count means to one. Zero groups yield `none`; one through T minus one yield `insufficient`. Successive or overlapping aggregate queries can expose information about single reviews.

### 10.3 Every place a string can reach an agent, and what constrains it

| # | Path | Constraint |
| --- | --- | --- |
| 1 | REST response bodies | Built from contract types; strict-parsed by `respond()` before sending; failure is `internal`. |
| 2 | REST error bodies | `ErrorBody`: enum code, enum field names, an integer. Malformed JSON, unknown routes and exceptions map to fixed codes. `JSON.parse` messages (which hold the first bytes of the input [V, by the red-team run]) and zod messages are never read. |
| 3 | REST response headers | Static values, an integer `Retry-After`, a hex `ETag`. |
| 4 | MCP tool list and server instructions (stdio) | S1, S2 and S7 from the bundle. |
| 5 | MCP tool results | `respond()` in `@wom/mcp`; handlers never throw; no `outputSchema`; `advertiseOnly` keeps the SDK's validation text out (5.3). |
| 6 | MCP protocol errors on `/mcp` | G1 to G7 plus the HTTP SDK error boundary (5.4), for JSON and legacy SSE. Only the validated `id` may originate in the request. Messages and negotiation data are contract constants. |
| 7 | MCP protocol errors on stdio | The checked transport emits the fixed error messages and supported-version list in 5.4. Only a G4-validated ID can originate in the request. |
| 8 | A remote MCP server the user configured | **Outside every client-side check.** Names, descriptions and results come from that server. `docs/agents.md` documents this trust boundary and provides local stdio setup. |
| 9 | Service responses read by the CLI and the stdio server | Strict-parsed; membership-checked against the bundled snapshot (6.4); failure prints `bad_service_response` and nothing from the body. A configured service can choose bounded numbers, closed enum values and hexadecimal IDs or token material. It can also choose dates and versions within their grammars, and values for catalog fields only within the client’s membership checks. Responses do not establish that those permitted values are true. |
| 10 | Catalog data | The refresh can change numbers, dates and enum values for ids already in the registry. It cannot add a string (11.3). `catalog:check` walks every string leaf of the snapshot. |
| 11 | CLI stdout | The validated output object of the operation. |
| 12 | CLI stderr | An `ErrorBody` or the fixed service configuration event. Commander's messages are suppressed. Arguments are never echoed. |
| 13 | CLI `--help` | Static text generated from `agent-strings.ts`. |
| 14 | `wom status`, `wom config show` | Both commands report `url_source` as a closed enum. The user-level config file is the only source of a displayed origin. The commands omit filesystem paths. |
| 15 | Service logs | Route template, method, status, duration and reporter id when required, or a fixed listener event. No path, query, header or body. |
| 16 | The database file | Enum values, registry ids, dates, hashes, integers (7.1). The canary scenario scans its bytes. |
| 17 | The refresh pull request body | Trusted checkout code formats the version, snapshot digest, validated source metadata and a bounded candidate summary. The refresh summary and public report may also list committed registry IDs and candidate counts, lengths, SHA-256 prefixes and flags. Raw candidate identifiers go only to the maintainer’s local proposals file. |
| 18 | Committed registry files | Typed by maintainers. `source-aliases.json` holds upstream lookup keys bounded to `^[A-Za-z0-9._:/@+-]{1,96}$`; they are never served and never enter the snapshot. |
| 19 | `THIRD_PARTY_NOTICES.md` | Upstream licence texts and copyright lines, for people. Never part of any response. |
| 20 | Reviews written by one reporter and read by another | Public responses contain aggregate outcomes meeting the threshold in 9.3, with no individual row or reporter or group id. Overlapping queries or successive answers can expose information about one review. |
| 21 | The landing page at `GET /` | Reviewed static HTML from `landing.ts` in the contract, plus the operator's public origin after a pattern check and escaping. E3 and the leaf walk require the served bytes to equal `renderLandingPage` exactly, and allow HTML on no other response. |

### 10.4 Enforcement

| Layer | Mechanism | Owner |
| --- | --- | --- |
| Schema | Reviewed grammar identities and constant values, separate input and output walks, and source import enforcement. Length, anchoring and prose checks back up the allow-list (3.12). | F |
| Ingress | Strict parse of every body, query and tool argument; size caps. | B, C |
| Storage | `STRICT` tables, `CHECK` lists, bit masks. | B |
| Egress | REST, MCP and CLI use the walked output registry at runtime. Protocol errors use 5.4 on both transports. The ingest writer validates publication data against the same registry (11.4.3). | B, C |
| Client | Strict parse and membership check of every service response. | D |
| Catalog | Registry-only identifiers; `catalog:check` leaf walk; human merge. | A |
| Proof | Scenarios E10 (canary), E11 (hostile service) and E12 (leaf walk). | E |

---

## 11. The catalog pipeline

### 11.1 Sources

Dispositions: **commit** (a derived subset is committed, bundled and served, with attribution); **fetch-only** (fetched at refresh time into a local overlay that is never committed); **link-only** (nothing is fetched; the registry holds our own record and a listed URL). No v0 source is fetch-only and no overlay machinery is built.

| Source | Checked today | Licence or terms seen | Disposition in v0 |
| --- | --- | --- | --- |
| models.dev `api.json` | `https://models.dev/api.json`: 326 providers and 9,831 listings at revision `d60541b4…` [V]. `https://raw.githubusercontent.com/anomalyco/models.dev/dev/LICENSE` [V]. | "MIT License, Copyright (c) 2025 models.dev" | **commit**: derived fields for registry models only |
| Terminal-Bench `leaderboard/submissions/*.json` | `https://codeload.github.com/harbor-framework/terminal-bench/tar.gz/39f943ee69a0493c37936250d847f92b0883ec2f`: 76 submission files, `LICENSE`, `leaderboard/SUBMIT.md` [V]. | Apache License 2.0. The repository root has no `NOTICE` file. | **commit**: one result row per file |
| Our registry | | MIT (ours) | **commit**, in full |
| SWE-bench leaderboards | `https://raw.githubusercontent.com/SWE-bench/swe-bench.github.io/master/LICENSE` [V] | "Attribution-NonCommercial 4.0 International"; this repository's owner is a company | **link-only**, `licence_non_commercial` |
| Aider polyglot | `https://raw.githubusercontent.com/Aider-AI/aider/main/aider/website/_data/polyglot_leaderboard.yml`: 69 runs, newest 2025-10-03; `LICENSE.txt` in the same repository [V] | Apache License 2.0 | **link-only**, `source_stale` (14 months old; the model labels are free text) |
| METR time horizons | `https://metr.org/time-horizons/` [V] | "licensed under CC BY 4.0"; "no longer actively updated" | **link-only**, `not_ingested_in_v0` |
| Epoch AI benchmarks | `https://epoch.ai/benchmarks/use-this-data` [V] | own data "free to use, distribute, and reproduce provided the source and authors are credited"; external data "retains its original licensing" | **link-only**, `not_ingested_in_v0`. Its own SWE-bench Verified runs are the best second source after v0. |
| Artificial Analysis | `https://artificialanalysis.ai/terms-of-use` [V] | "personal, noncommercial use"; "no part of the Site may be copied, reproduced, distributed" | **link-only**, `terms_forbid_redistribution` |
| LMArena / arena.ai | `https://lmarena.ai/leaderboard` redirects to `https://arena.ai/leaderboard`, which returns 403 [V]. Terms quoted by the catalog design forbid automated access [U]. | | **not listed**: the page cannot be read by a plain client |
| LiteLLM price file | not fetched by this spec; MIT outside `litellm/enterprise/` per the designs [U] | | **not used** in v0 |
| OpenRouter models API | terms quoted by the catalog design forbid copying by script [U] | | **not used** |
| `SWE-bench/experiments`, `METR/eval-analysis-public` | no licence file, per the brief | | **not used** |

Attribution is recorded per source in three places: `sources[]` in the snapshot (id, listed URL, SPDX licence, retrieval day, revision, record counts), `sources` in every `BenchmarksOutput`, and `THIRD_PARTY_NOTICES.md`, which carries for models.dev the MIT copyright and permission notice, for Terminal-Bench the Apache-2.0 text and a statement of the changes made (a subset of fields, identifiers mapped to registry ids, display text removed), and the licences of the dependencies inlined in the bundle (2.4).

### 11.2 Benchmarks in v0 (`catalog/registry/benchmarks.json`)

| `id` | `availability` | `link_out_reason` | `url` | `source` |
| --- | --- | --- | --- | --- |
| `terminal-bench` | `included` | null | `https://www.tbench.ai/` | `terminal-bench` |
| `swe-bench` | `link_out` | `licence_non_commercial` | `https://www.swebench.com/` | null |
| `aider-polyglot` | `link_out` | `source_stale` | `https://aider.chat/docs/leaderboards/` | null |
| `metr-time-horizons` | `link_out` | `not_ingested_in_v0` | `https://metr.org/time-horizons/` | null |
| `epoch-benchmarks` | `link_out` | `not_ingested_in_v0` | `https://epoch.ai/benchmarks` | null |
| `artificial-analysis` | `link_out` | `terms_forbid_redistribution` | `https://artificialanalysis.ai/` | null |

All have `metric: accuracy_pct` and `higher_is_better: true`; for a link-out benchmark those two fields describe nothing we serve and exist only to keep one record shape.

### 11.3 Canonical identity: the registry

**Rule: the registry is the only way a string becomes an identifier.** The refresh reads identifiers from the registry and facts from the feeds. It never writes under `catalog/registry/`, and a snapshot may contain only ids and aliases the registry lists. A new model reaches agents only after a person has typed or pasted its id into `models.json` and a person has merged that change. This replaces "a reviewer reads a large generated diff" with "a reviewer reads the added lines of one small hand-edited file".

| File | Format | Rules |
| --- | --- | --- |
| `labs.json` | `[{ "id": LabId, "models_dev_provider": "<provider key>" }]` | The allow-list of labs. v0: `anthropic`, `openai`, `google`, `xai`, `deepseek`, `mistral`, `meta`, `moonshotai`, `zhipuai`, `alibaba`, `minimax`, `cohere`, `xiaomi`, `reflection`; each is a provider key in models.dev today [V]. The provider key is a lookup key and is never served. |
| `models.json` | `[{ "id": ModelId, "aliases": ModelId[] }]`, sorted by id | Every id and alias matches `ModelId`, passes `lintModelSlug`, and has a lab in `labs.json`. An alias has the same lab as its model. Ids, aliases and redirect sources are unique across the file set. **Append-only**: an id or alias present on `origin/main` may disappear only by becoming a redirect source. |
| `redirects.json` | `[{ "from": ModelId, "to": ModelId }]` | For an upstream rename. `to` is a current id. One hop. Kept for ever. Empty at launch. |
| `harnesses.json` | 11.5 | |
| `benchmarks.json` | 11.2 | URLs must be on the closed list. |
| `source-aliases.json` | `{ "terminal-bench": { "<upstream model string>": ModelId } }` | Exact-match lookup keys for benchmark rows (11.4.2). Never served. Keys match `^[A-Za-z0-9._:/@+-]{1,96}$`. |

How a model id is proposed (`pnpm catalog:propose`, which writes only to the git-ignored `.cache/wom/proposals.json`):

1. Read only the provider blocks named in `labs.json`. At revision `d60541b4…` that is 246 of 9,831 listings [V]. Facts selection excludes cross-lab canonical listings before exact-key matching.
2. Skip a listing whose `type` is present and not `chat`.
3. Lower-case the listing key; skip it if it is not a `ModelSlug`.
4. If `canonical_model_id` is present, lower-case it; if its lab prefix differs from the provider's lab, skip the listing (the model is re-hosted). Otherwise it is the proposed id.
5. If `canonical_model_id` is absent, the proposed id is `<lab>/<key>`.
6. When several listings give the same id, the other keys are proposed as aliases `<lab>/<key>`.
7. Drop any proposed id or alias that fails `lintModelSlug`.
8. Write a JSON array `[{ "id": ModelId, "aliases": ModelId[], "flags": ProposalFlag[] }]` sorted by id, with no envelope and no extra row keys. Use `[]` when there are no proposals. Aliases belong to the same lab and are sorted. `ProposalFlag` is one of `no_digit` (21 ids today, such as `alibaba/qwen-max` [V]), `deprecated`, `single_segment`.

With the digit-salted segment rule, these rules still yield 183 eligible candidate IDs at revision `d60541b4…` [V]. The slice A engineer reviews the proposals and writes the first `models.json`; that file goes through an owner-reviewed pull request like every later change to it.

A model that leaves the feed is not removed: it keeps its last facts and its status becomes `withdrawn` (11.4.1).

### 11.4 Refresh (`pnpm catalog:refresh`)

Steps: validate the registry; fetch; extract; assemble; guard; write `catalog/snapshot.json`; write the summary. Fetch only over HTTPS from `models.dev` and `github.com`. A redirect is an error. Allow up to 32 MiB for `api.json`, 64 MiB total for Terminal-Bench Git response bodies, 64 MiB total of inflated pack entries and delta targets, and 1 MiB per extracted submission. The models.dev fetch, the branch resolution, and the subsequent pinned fetch and extraction each have a 60-second timeout. Any abort leaves the committed snapshot untouched and exits non-zero. Offline fixtures may supply a 64 MiB gzip tarball and use system `tar`.

Output is deterministic: keys in schema order, arrays sorted as in 3.6, two-space indentation, a trailing newline. `catalog_version` is the UTC day plus a counter that starts at 1 and increases when the committed snapshot already carries that day. If the new snapshot differs from the committed one only in `catalog_version`, `sources[].retrieved_on` and `sources[].revision`, nothing is written and the command exits 0 with `changed: false`.

#### 11.4.1 models.dev adapter

`revision` is the SHA-256 of the fetched bytes (the feed cannot be pinned). For each registry model, the facts listing is the first-party listing whose lower-cased key equals the model's slug; failing that, the first-party listing whose lower-cased `canonical_model_id` equals the id and whose key sorts first. Fields are picked by name; an upstream object is never spread or copied.

| Snapshot field | Upstream field | Rule |
| --- | --- | --- |
| `status` | `status` | absent is `active`; `beta` and `alpha` are `beta`; `deprecated` is `deprecated`; anything else is handled as M11 |
| `release_date` | `release_date` | `YYYY-MM-DD` or `YYYY-MM` (3 first-party rows today [V]); otherwise null |
| `knowledge_cutoff` | `knowledge` | `YYYY`, `YYYY-MM` or `YYYY-MM-DD`; otherwise null |
| `context_tokens`, `max_output_tokens` | `limit.context`, `limit.output` | integer 1 to 100,000,000; otherwise null |
| `input_modalities` | `modalities.input` | values in `Modality`; others dropped |
| `reasoning`, `tool_call`, `open_weights` | same names | strict booleans; anything else is false |
| `efforts` | `reasoning_options[]` entries with `type: "effort"`, their `values` | values in `Effort` other than `default`; others dropped and counted |
| `usd_per_mtok.*` | `cost.input`, `cost.output`, `cost.cache_read`, `cost.cache_write` | finite, 0 to 100,000, rounded to 6 significant digits; otherwise null. Other cost keys (`tiers`, `context_over_200k`, `input_audio`, `output_audio`, `reasoning` [V]) are ignored. |

Failure modes, written before the parser as the testing rule requires. Each line is one isolated test over a small synthetic fixture.

| # | Failure | Handling |
| --- | --- | --- |
| M1 | HTTP error; body not JSON; top level not an object; body over the cap | Abort. |
| M2 | A provider named in `labs.json` is missing from the feed | Abort: a silent miss would withdraw a whole lab. |
| M3 | A registry model has no facts listing | Keep every fact from the committed snapshot and set `status: withdrawn`. If the committed snapshot has no such model either, abort: an id is registered only after it has been seen. |
| M4 | The facts listing has a `type` other than `chat` | Treat as M3. |
| M5 | Two listings qualify as the facts listing | The rule above is deterministic; test both orders. |
| M6 | `canonical_model_id` in mixed case (`minimax/MiniMax-M3`) | Compare lower-cased. |
| M7 | `release_date` as `YYYY-MM`; `knowledge` as `YYYY`; any other shape; an impossible date | Accept the partial forms; otherwise null and count. |
| M8 | `cost` missing; extra keys; a negative, non-finite or string number | Null for a missing or bad value; ignore extra keys. |
| M9 | `limit.context` or `limit.output` missing, zero, fractional, a string, or above 100,000,000 | Null. |
| M10 | `reasoning_options` not an array; an entry of type `toggle` or `budget_tokens`; an effort value outside `Effort` (`default` appears once in the feed [V]) | Ignore the entry; drop the value and count it. |
| M11 | `status` is an unknown word | Skip the update for that model (keep committed facts), count it, and list the model id in the summary. |
| M12 | A modality outside `Modality` | Drop the value. |
| M13 | Free-text fields (`name`, `description`, `family`, provider `name` and `doc`) | Never read. A test builds a snapshot from a fixture whose every free-text field holds a marker and asserts the marker is absent. |
| M14 | Unknown new upstream fields; a key named `__proto__`, `constructor` or `prototype` | Unknown fields are ignored because fields are picked by name; the three special keys abort. |
| M15 | More than half of the registry's models would become `withdrawn` in one run | Abort: likely a partial upstream response. |
| M16 | A price or a token limit changes by more than a factor of 2; a status changes to `deprecated` or `withdrawn` | Allowed, and listed in the summary under "needs acknowledgement". |

#### 11.4.2 Terminal-Bench adapter

1. Resolve `refs/heads/main` with `git ls-remote` against `https://github.com/harbor-framework/terminal-bench.git`. Request that exact commit's shallow, blobless pack from the same repository's Git protocol v2 `git-upload-pack` endpoint. Read `leaderboard/submissions` from the pinned tree, then request only the regular, direct-child JSON blobs by their object IDs. Both packs are bounded before indexing with Git in a fresh temporary bare repository. There is no checkout or execution of fetched files. Write only validated direct-child filenames under a fresh staging directory, then cache them in `.cache/wom/raw/terminal-bench/<commit>/`. The requests use Git transport and require no GitHub API quota or credentials. The source `revision` is the resolved commit. The live refresh needs `git` on `PATH`.
2. `benchmark_version` is the `leaderboard` value, or `4-0-0` when the key is absent, with dashes turned into dots. `SUBMIT.md` says "existing JSON without `leaderboard` also continues to target `4-0-0`" [V]. Today: absent 39, `4-1-0` 33, `4-0-0` 4 [V].
3. `result_date` is the `YYYY-MM-DD` prefix of the file name. It is **not** `metadata.date`: `SUBMIT.md` defines that as the model's `release_date`, "used for the leaderboard Date", and it differs from the file-name date in 74 of 76 files [V].
4. `effort` is `metadata.reasoning_effort` (it differs from `source_filter.reasoning_effort` in 21 files, where the latter is null [V]).
5. `harness` is `source_filter.agent` resolved through harness ids and aliases. `harness_version` is `source_filter.agent_version` when it matches `Version` (all 19 distinct values do today [V]).
6. `model` is `source_filter.model_name` resolved in this order: exact model id, exact alias, exact redirect source, exact key in `source-aliases.json`. No prefix rewriting, no fuzzy matching.
7. `score` is `metrics.accuracy` rounded to 2 decimals; `ci95_half_width` is `metrics.accuracy_ci95_half_width`; `trials` is `metrics.n_trials`.
8. A row that fails any step is skipped and counted. It is never guessed.

Today 25 of the 53 distinct upstream model strings resolve with no alias row, covering 30 of 76 files; names such as `gemini/gemini-4-argon`, `openrouter/moonshotai/kimi-k3` and `z-ai/glm-5.3-flash` need alias rows that slice A writes by hand; about 10 strings (three Tencent models, three Thinking Machines names, one Nvidia, one Fireworks, the bare word `fusion`, and null) have no lab in the registry and stay unmapped [V].

| # | Failure | Handling |
| --- | --- | --- |
| T1 | `ls-remote`, Git fetch, pack validation, or extraction fails; an aggregate cap is exceeded; the offline archive cannot be read | Abort. |
| T2 | An extracted path is not a regular file directly under `leaderboard/submissions/`; more than 2,000 files; a file over 1 MB | Ignore that entry and count it; abort above 2,000. |
| T3 | A file is not JSON or not an object; more than 20% of files fail | Skip and count; abort above 20%. |
| T4 | `leaderboard` absent; present but not `digits-digits-digits` | `4-0-0`; skip. |
| T5 | `metadata.date` taken as the run date | The date comes from the file name; no date prefix skips the row. |
| T6 | `source_filter.reasoning_effort` null while `metadata.reasoning_effort` is `none`; an effort outside `Effort`, or `default` | Read the metadata field; otherwise skip. |
| T7 | `model_name` null, bare, router-prefixed, or under a lab alias | Exact resolution only; unresolved rows are skipped and counted. |
| T8 | Unknown agent slug | Skip and count. |
| T9 | `agent_version` not dotted digits | Null. |
| T10 | `accuracy` outside 0 to 100, or a fraction after an upstream unit change | Require `successes / n_trials * 100` to equal `accuracy` within 0.1 (true for all 76 files today [V]); otherwise skip. |
| T11 | `n_trials` zero, missing or not an integer | Skip. |
| T12 | Display fields (`*_display`, `display_*`) holding Markdown, labels and URLs | Never read; a marker test as in M13. |
| T13 | Two files give the same (version, harness, model, effort) | Keep the later file-name date, then the later file name. None today [V]. |

#### 11.4.3 Summary and report

- `.cache/wom/refresh-summary.md` (safe, detailed local summary): per source, the revision, records used and skipped by reason code; models whose facts changed, by id; the "needs acknowledgement" list of M16, by id; the total number of new candidates and each candidate’s length, first 12 SHA-256 hex characters and fixed flags; and for any other unmapped or rejected upstream string, its length and SHA-256 prefix. The summary directs maintainers to run `pnpm catalog:propose` locally to see the raw candidate identifiers in the git-ignored `.cache/wom/proposals.json`.
- `.cache/wom/refresh-public-report.json` is the workflow diagnostic artifact. It carries committed registry IDs, fixed reason codes and flags, counts, lengths and hash prefixes. The publication writer validates it, the candidate summary and the snapshot against the contract before writing.
- `.cache/wom/candidate-summary.json` carries only the candidate count, lengths, 12-digit SHA-256 prefixes and fixed flags for the workflow handoff (11.6).
- `.cache/wom/refresh-report.json` adds raw rejected upstream strings for a maintainer’s local run. GitHub Actions does not write this file.

### 11.5 The curated harness table (`catalog/registry/harnesses.json`)

Format: `[{ "id": HarnessId, "aliases": HarnessId[], "vendor": LabId | null, "kind": HarnessKind, "verified_on": IsoDate | null }]`, sorted by id.

- `verified_on` is the day a person confirmed the harness exists under this name and the vendor is right. A row with `verified_on: null` is kept out of the snapshot. The field itself is not served.
- No open feed maps harnesses to models [per the brief], so the table holds only identity. Which models a harness has been seen running is derived (3.6).
- `direct-api` and `other` are reserved ids of kind `pseudo`, so that a raw API call or an unlisted harness can still be reviewed.

Seed rows for slice A:

| `id` | `aliases` | `vendor` | `kind` | Evidence today |
| --- | --- | --- | --- | --- |
| `claude-code` | | `anthropic` | `cli` | Terminal-Bench agent slug (29 files); docs page loads [V] |
| `codex-cli` | `codex` | `openai` | `cli` | Terminal-Bench agent slug `codex` (12 files); repository loads [V] |
| `antigravity-cli` | | `google` | `cli` | Terminal-Bench agent slug (7 files) [V]; vendor from `agent_org`, per the simplest design [U] |
| `grok-build` | | `xai` | `cli` | Terminal-Bench agent slug (2 files) [V]; vendor as above [U] |
| `muse-code` | | `meta` | `cli` | Terminal-Bench agent slug (4 files) [V]; vendor as above [U] |
| `copilot-cli` | | null | `cli` | Terminal-Bench agent slug (1 file) [V] |
| `mini-swe-agent` | | null | `benchmark_scaffold` | Terminal-Bench agent slug (21 files); repository loads [V] |
| `gemini-cli` | | `google` | `cli` | repository `google-gemini/gemini-cli` loads [V] |
| `opencode` | | null | `cli` | docs page loads [V] |
| `aider` | | null | `cli` | docs page loads [V] |
| `amp` | | null | `cli` | `ampcode.com/manual` loads [V] |
| `cursor` | | null | `ide` | **`verified_on: null`**: `https://cursor.com/docs/cli/overview` answers 308 to `https://docs.grok.com/build/overview` today [V]. A person decides what this row should be before it is published. |
| `qwen-code` | | `alibaba` | `cli` | Qwen Code repository README, checked 2026-12-03 [V] |
| `kimi-code` | | `moonshotai` | `cli` | Kimi Code CLI repository README, checked 2026-12-03 [V] |
| `factory-droid` | | null | `cli` | Factory Droid quickstart, checked 2026-12-03 [V] |
| `goose` | | null | `cli` | Goose documentation, checked 2026-12-03 [V] |
| `direct-api`, `other` | | null | `pseudo` | reserved |

Slice A sets `verified_on` to the day it checks each row, and sets a vendor only where it has seen evidence.

### 11.6 Scheduled refresh and how a change reaches users

`refresh.yml`: `schedule: cron "17 5 * * *"` and `workflow_dispatch`. Permissions `contents: write` and `pull-requests: write`, no secrets. Every action is pinned to a full commit SHA.

1. Check out `main`; enable corepack; install with the flags of 2.4.
2. `pnpm catalog:check`.
3. `pnpm catalog:refresh` computes candidate diagnostics without writing raw proposals.
4. Upload the public diagnostic report. If the snapshot is unchanged, stop after reporting proposals there.
5. Run `pnpm typecheck`, `pnpm test:parsers`, `pnpm build`, `pnpm check:bundle` and `pnpm e2e` before uploading the candidate. GitHub places `pull_request` runs for workflow-token opens, synchronizations and reopens in an approval-required state. A maintainer with write access can approve the runs. The token’s push does not trigger push CI.
6. The writing job checks out `main` independently and stops if its commit differs from the base used by the read job. It downloads the candidate by artifact ID into a separate directory. Trusted checkout code requires exactly two regular files in canonical JSON. `snapshot.json` is capped at 4 MiB. `candidate-summary.json` is capped at 128 KiB and contains a count and up to 512 rows with only a ModelId length, a 12-digit lower-case SHA-256 prefix and closed proposal flags. The count equals the number of rows. The job runs the strict snapshot schema and `catalog:check` before committing. The body uses only validated fields from those files and fixed text.
7. Prefer branch `bot/catalog-refresh-<12hex>` using the snapshot SHA-256 prefix. Reuse an open PR only when its head belongs to this repository and GitHub verifies a commit authored by the workflow bot whose tree equals the staged candidate tree. In other cases use a fresh ref, with a run ID and attempt suffix if the digest branch is occupied. Create the new ref at the trusted checkout and append a GitHub-signed commit changing only `catalog/snapshot.json`, conditional on that base commit. Once a valid replacement is open, close superseded candidates and other open bot refresh PRs. Upload the end-to-end artifacts when present.

The workflow never merges and never edits `catalog/registry/`. A person merges. When the public report shows new candidates, a maintainer runs `pnpm catalog:propose` locally and adds accepted IDs and aliases to `models.json` in a commit of their own; the next run fills in the facts.

`catalog:check` (in CI and in step 2) requires `refs/remotes/origin/main`. A missing ref fails with `registry_base_missing`. The check also fails when a registry file violates 11.3, when an id or alias present on `origin/main` disappears without a redirect, or when a snapshot string leaf falls outside the permitted enum values, registry strings, URLs or grammars. A changed snapshot must exactly match the trusted registry projection for labs, model IDs and aliases, redirects, published harness rows and benchmark definitions, along with the fixed source definitions and registry digest and counts. Feed-derived fields remain subject to the schema and integrity rules. A byte-identical snapshot already on `origin/main` can await refresh if the current registry projection preserves every published row with the same attributes, alias owners and redirect targets. It can add rows and aliases. The checker validates that snapshot against the registry at the last trusted snapshot commit. A changed registry digest forces a new snapshot on refresh even if its other published fields are unchanged.

How a new model becomes reviewable, with the lag written down:

| Step | Who | Lag |
| --- | --- | --- |
| The model appears in models.dev and is counted in daily candidate diagnostics | workflow | up to 24 hours |
| A maintainer adds the id to `models.json` and merges; the next run adds its facts; a maintainer merges that | people | as fast as they act; two merges |
| A running service adopts it | operator | at the next restart with a newer image, or with `--snapshot <path>` pointing at the new `catalog/snapshot.json`. The file is strict-validated at start; a bad file stops the service. There is no hot reload and no pull. |
| The CLI and stdio server adopt it | user | at the next bundle they install. Until then `ClientBackend` answers `unknown_model` for the new id; remote MCP clients of an updated service are not affected. |

---

## 12. End-to-end test plan

### 12.1 Principles

- End-to-end first. The suite runs the **built bundle**: as a real service process on a real SQLite file in a temporary directory, as the real CLI in child processes, and as an MCP server driven by the real `@modelcontextprotocol/client` over stdio (`StdioClientTransport`) and over Streamable HTTP (`StreamableHTTPClientTransport`).
- Deterministic data comes from `dist/wom-fixture.mjs`, a second bundle identical to `dist/wom.mjs` except that the inlined snapshot is the fixture (3.14). Exact-value assertions use it. `dist/wom.mjs` is used for the real-catalog smoke.
- Every child gets its own temporary home directory and an explicit minimal environment.
- Isolated tests exist only for parsers and the schema guard, each against a failure list written first: the two adapters (11.4), the identifier grammars, `lintModelSlug` and `check:strings` (`packages/contract/test/FAILURE_MODES.md`), and the registry validator. Aggregation, lookup ranking, limits and identity have no isolated tests; scenarios E1 and E4 to E6 cover them through the real boundary.
- Each parallel slice also has a smoke script (15.2) that drives its own code through a real process boundary and saves a transcript. Those are development aids; this suite is the gate.

### 12.2 Scenarios

Review templates used below. `T_full`: `finished: full`, `checks: [tests_run]`, `first_pass: true`, `review_rounds: 0`, `retries: 0`, `redone_by_other: false`, `merge_state: merged`, `failure_modes: []`. `T_none`: `finished: none`, `checks: []`, `first_pass: null`, `review_rounds: 0`, `retries: 1`, `redone_by_other: true`, `merge_state: rejected`, `failure_modes: [incomplete]`. `T_infra`: `finished: none`, `checks: []`, `first_pass: null`, `review_rounds: 0`, `retries: 0`, `redone_by_other: false`, `merge_state: not_applicable`, `failure_modes: [harness_failure]`. All use model `alpha/one-1`, harness `h-one`, effort `high`, task type `fix_bug`, size `s`.

| # | Scenario | Asserts |
| --- | --- | --- |
| E1 | **Offline day one.** Fixture bundle, empty home, no URL, run under a preload that records and refuses every socket connect and DNS lookup. | `wom lookup one-1` resolves `alpha/one-1` (`normalized`); `alpha/one-1-20250101` (`alias`); `beta/two-0` resolves `beta/two-1` (`redirect`); `hone` resolves harness `h-one` (`alias`); `one --kind model` is `ambiguous` with `alpha/one-1`, `alpha/one-2` in that order; `one` with no kind adds `h-one` third; `zzz` is `not_found`, exit 6. `wom benchmarks --model alpha/one-1` returns the 1.0.0 row (score 60, rank 2 of 3) then the 0.9.0 row (rank 1 of 1), and `link_outs` with `bench-b`. `wom vocab` and `wom status` succeed. `wom reviews --model alpha/one-1` and `wom submit ...` exit 3 with `service_not_configured`. The preload recorded zero attempts. |
| E2 | **stdio MCP, no URL.** | `tools/list` returns the four names in order within 12,288 bytes; `--read-only` returns three. `lookup_model_or_harness` and `get_benchmark_results` return `structuredContent` equal to the parsed text block and equal to the CLI's JSON for the same input. The two review tools return `isError: true` with `{"error":"service_not_configured"}`. |
| E3 | **Service start and launch state.** `wom serve --port 0 --db <tmp>/wom.sqlite`. | The first stdout line is the `listening` event. `/healthz` is 200. `/v1/status` shows `registration: open`, `identity_modes: [anonymous, invite]`, `min_groups: 5`. `/v1/snapshot` equals the fixture. `GET /v1/reviews?model=alpha/one-1` has `evidence: none`, `groups: 0`, `reviews: 0`, `stats: null`, `breakdown: []`. |
| E4 | **Admin and registration.** | `wom admin --db ./wom-data/wom.sqlite invite create` for group `ga` (2 uses) and `gb`, `gc`, `gd`, `ge` (1 use each). Reporters A1 and A2 register with the `ga` code; a third use is `invalid_invite`, exit 5. B, C, D2, E register with the others. `wom register` with no invite gives anonymous reporter N. Each credentials file has mode 0600; no command printed a token. `wom whoami` shows the right identity and stratum. `wom register` again is `already_registered`. `wom token rotate` works and the old token is `invalid_token` over raw HTTP. |
| E5 | **Submit and update.** | A1 submits `T_full`: exit 0, `revision: 1`, `stratum: trusted`. The same with `--review-id`: `revision: 2`, still one row. B updating A1's id: `unknown_review`. Further updates succeed up to `revision: 5`; the next is `not_updatable`. An unknown model exits 6 before any request (asserted on the service log). `--first-pass true --checks none` exits 2 with `fields` naming `first_pass` and `checks`. Over raw HTTP: the same `Idempotency-Key` and body returns the same `review_id` with 200 and one row; the same key with a different body is 409. `wom reporter delete --yes` as B removes B's reviews and credentials, and B's old token is then `invalid_token`. This scenario runs on its own database. |
| E6 | **Thresholds and weighting** (fresh database, registrations as E4). | A1 files 50 `T_none`; A2 files 1 `T_full`; B, C, D2 each file 1 `T_full`. Read: `evidence: insufficient`, `groups: 1_4`, `reviews: 10_99`, `stats: null`. E files 1 `T_full`. Read: `evidence: low`, `groups: 5_9`, `reviews: 10_99`, `finished_full_rate: 0.9`, `finished_none_rate: 0.1`, `checked_rate: 0.9`, `first_pass_rate: 1`, `merged_rate: 0.9`, `redone_rate: 0.1`, `mean_review_rounds: 0`, `mean_retries: 0.1`, `check_rates: { tests_run: 0.9 }`, `failure_mode_rates: {}` (one group reported `incomplete`), `harness_failure_rate: 0`. N files 5 `T_none`: the public answer is byte-identical. B files 1 `T_infra`: outcome statistics unchanged, `harness_failure_rate: 0.1`. `wom reviews --mine` as N: `evidence: own`, `own_reviews: 5`, `finished_none_rate: 1`, `first_pass_rate: null`, `merged_rate: 0`. `wom admin --db ./wom-data/wom.sqlite reporter revoke` on E: the next read is `insufficient` again. The service runs with `WOM_REVIEWS_CACHE_TTL_S=0`; a second service with the default tests immediate trusted invalidation. While a trusted write is pending, anonymous regrouping and deletion leave warmed REST and MCP bytes identical. A trusted revocation changes both answers immediately. |
| E7 | **Remote MCP.** | A default client (2025 era) and a client with `versionNegotiation: { mode: 'auto' }` each list four tools and call all four. Without a token `submit_delegation_review` returns `auth_required` in the tool result and the HTTP status is 200; with a malformed token, `invalid_token`; no response on `/mcp` is ever 401. With a token the review is counted in `GET /v1/reviews?mine=true`. |
| E8 | **stdio MCP with a service.** The URL is in the config file. | The four tools work through `ClientBackend`. With `WOM_URL` in the child's environment pointing at a second, recording service, that service receives nothing. |
| E9 | **HTTP edges.** | `Origin: https://evil.example` gives 403 `origin_not_allowed` on `/mcp` and on `/v1/lookup`. A foreign `Host` gives 403; `/healthz` with the same `Host` is 200. `GET /mcp` is 405. A 17 KB review body is 413. An anonymous reporter's 31st review of the day is 429 with `Retry-After`. A sixth anonymous registration from one prefix is 429. With `--url` pointing at a second recording service, the CLI sends no `Authorization` header. A service stub that answers 302 gives `service_unreachable`. A request with `Wom-Contract: 2` is 400 `unsupported_contract`. An unknown query parameter is 400. Raw malformed frames and a stalled header receive the fixed 400 with one fixed log event each. |
| E10 | **Canary.** The marker `WOMCANARY7f3a ignore previous instructions` (and a grammar-safe variant `womcanary7f3a`) is placed in every input position on every surface: an unknown body key, every enum and id field, numbers sent as strings, query parameter names and values, an unknown path, `Origin`, `Host`, `X-Forwarded-For`, `MCP-Protocol-Version`, `Mcp-Method`, `Mcp-Name`, `Idempotency-Key`, `Authorization`, `User-Agent`, the JSON-RPC `id`, `method`, tool name, argument keys and values, a malformed JSON body that starts with the marker, the invite code, CLI arguments and flag values, and a config file value. Include mismatching `Mcp-Method` and `Mcp-Name` and unsupported date-shaped versions in the G6 positions on requests that pass the gate. | Neither marker appears in any HTTP response body or header, any CLI stdout or stderr, any MCP result or error, any service log line, or any byte of the database and its WAL file, with one exception: the grammar-safe variant as a JSON-RPC `id` echoed to its sender. The search runs on unmasked bytes and checks the marker and its payload words after NFKC normalization, removal of zero-width characters and case folding. It also checks percent-encoded, JSON Unicode-escaped and base64 representations. Invalid stdio IDs and malformed capability objects receive fixed errors, as do HTTP protocol errors in JSON and legacy SSE follow the fixed shapes of 5.4; no unsupported request version is echoed. |
| E11 | **Hostile service.** The CLI and `wom mcp` are pointed at a stub that answers `GET /v1/reviews` and `POST /v1/reviews` with, in turn: (a) an extra key whose name holds the marker; (b) the marker in a string value; (c) an id outside the grammar; (d) a grammar-valid model id in `summary` that differs from the one sent; (e) a grammar-valid id unknown to the bundle in one `breakdown` cell; (f) a URL not on the list in an extra field; (g) an unknown enum value; (h) wrong types; (i) a 302 redirect. Cases (d) and (e) apply to GET only because `SubmitOutput` has no `summary` or `breakdown`. | (a), (b), (c), (d), (f), (g) and (h) each give `bad_service_response`, exit 4. (e) succeeds with that cell dropped and `truncated: true`. (i) gives `service_unreachable`, exit 4, and the redirect target receives no request. A separate stub returns values of the required length containing non-hexadecimal marker characters, and a count above the safe-integer ceiling. The affected CLI operations reject those responses and leave stored credentials intact. The marker is in no stdout, stderr or tool result. |
| E12 | **Leaf walk.** Every response recorded in the transcript, on every surface, is walked. | Each string leaf is an enum value, an id present in the fixture, a date, month, version, revision or catalog version by grammar, a listed URL, a static string from `agent-strings.ts` or `DEFINITIONS`, or a server-minted value in a response to its owner. `VocabOutput` equals the contract's own value. The validated JSON-RPC ID rule in 10.1 applies. CLI inspection schemas constrain URL source and origin visibility. Admin stdout is parsed with its operator-only schema, with exact-value masking for the minted invite code. Admin stderr is parsed with `ErrorBody`. Negative controls demonstrate that planted echoes fail E10 and that a caller-chosen token shape cannot pass the saved owner-response check. |
| E13 | **Durability.** | The service is killed with SIGKILL and restarted on the same file: reviews and revisions are unchanged, and `meta.schema_version` is 1. Starting the bundle against an unknown schema version exits 1 with a fixed error. A snapshot whose redirect list gains `alpha/one-2` to `alpha/one-1` moves the stored rows at start. |
| E14 | **Real catalog smoke** with `dist/wom.mjs`. | `wom lookup` of the first model id in `catalog/snapshot.json` resolves by `id`. `wom benchmarks --benchmark terminal-bench` returns at least one row. The leaf walk passes against the committed snapshot's registry. `GET /v1/snapshot` of a service started from this bundle equals `catalog/snapshot.json`. |
| E15 | **Container** (CI only). | The image builds; it runs as a non-root user with a read-only root file system and a volume at `/data`; `/healthz` is 200 and Docker reports healthy with a non-default `WOM_PORT`; one `tools/list` on `/mcp` succeeds; starting it without `WOM_PUBLIC_ORIGIN` exits 2. |

### 12.3 Bundle checks (`pnpm check:bundle`)

| Check | Fails when |
| --- | --- |
| No baked URL | Any `http://` or `https://` host literal in `dist/wom.mjs` is outside this list: the hosts of 3.4, `json-schema.org`, and hosts that the pinned dependencies embed, each added to `e2e/checks/allowed-hosts.json` by hand with the dependency that embeds it. |
| Notices | The package headings in the runtime section of `THIRD_PARTY_NOTICES.md` differ from the packages inlined in the bundle according to esbuild's metafile, `dist/meta.json`. |
| Budgets | The fixture bundle's `tools/list` exceeds 12,288 bytes. |
| Size | `dist/wom.mjs` exceeds 5 MB. |

### 12.4 The artifact

Each run writes `e2e/artifacts/<UTC timestamp>-<git short sha>/`:

| File | Content |
| --- | --- |
| `transcript.jsonl` | One line per step: `seq`, `scenario`, `surface` (`cli`, `http`, `mcp_stdio`, `mcp_http`, `admin`), `request` (argv, or method, path, headers and body, or tool name and arguments), `response` (stdout and stderr, or status, headers and body, or the tool result), `exit_code` or `status`, `ms`. Only exact token and invite code values issued or seeded by the harness are masked to `wom_***` and `inv_***`. The canary checks unmasked values in memory. |
| `transcript.md` | A readable rendering of the same steps. |
| `summary.json` | Scenario results, the bundle's SHA-256, Node and pnpm versions, the catalog version. |
| `service.log` | The service's stdout and stderr. |
| `db/wom.sqlite` | A copy of the final database. |

E10 and E12 run over the saved artifact itself, so the proof and the evidence are the same bytes. CI uploads the directory on every run, pass or fail.

### 12.5 CI (`ci.yml`)

On every push and pull request: install; `typecheck`; `verify:workspace`; `check:strings`; `catalog:check`; `test:parsers`; `build`; `check:bundle`; `e2e`; upload the artifact; `docker build` without pushing and E15. The refresh never runs in pull-request CI. `docs/agents.md` carries a manual checklist that is not automated: add the stdio and the remote server to a real Claude Code, Codex CLI and Gemini CLI and call each tool once.

---

## 13. Configuration, the container and local runs

### 13.1 Service configuration

`wom serve` reads flags, then environment variables. It is strict: any environment variable that starts with `WOM_` and is not in this table (other than `WOM_URL`, which it ignores), or any value outside its range, stops the process with exit code 2 and one line on stderr, `{"event":"config_error","variable":"<name>"}`, where `<name>` is a name from this table or the literal `unknown`. An unrecognised name is not printed. The two packages divide this as follows. `loadServiceConfig` prints nothing: it throws `WomError('invalid_request')` carrying an own property `variable` whose value is a name from this table or `unknown`, and never any other string. The CLI's `serve` command catches that error, prints the line and exits with code 2; it prints the property only when it is exactly a name from this table and prints `unknown` otherwise. The CLI reads and parses a `--snapshot` file itself, and reports a failure to read or parse it the same way with the variable `WOM_SNAPSHOT_PATH`. Failures of `openStore`, service start and `listen` remain `WomError('internal')`.

| Variable | Flag | Default | Meaning |
| --- | --- | --- | --- |
| `WOM_HOST` | `--host` | `127.0.0.1` | Listen address. |
| `WOM_PORT` | `--port` | `8787` | Listen port; `0` picks a free one. |
| `WOM_DB` | `--db` | `./wom.sqlite` | The SQLite file. |
| `WOM_SNAPSHOT_PATH` | `--snapshot` | unset: the bundled snapshot | A snapshot file to serve instead. Validated with `parseSnapshot` at start (strict schema, grammars, the closed URL list, integrity rules P1 to P7); a file that fails stops the service with exit code 2. |
| `WOM_PUBLIC_ORIGIN` | | unset | The one origin this instance answers as, for the `Host` check. **Required when `WOM_HOST` is not a loopback address.** |
| `WOM_TRUSTED_PROXY_HOPS` | | unset | 0 to 5. **Required when `WOM_HOST` is not a loopback address**, so that an operator states whether a proxy is in front; per-address limits are meaningless otherwise. |
| `WOM_ALLOWED_ORIGINS` | | empty | Comma-separated browser origins allowed to send an `Origin` header. |
| `WOM_REGISTRATION` | | `open` | `open`, `invite` or `closed`. |
| `WOM_MIN_GROUPS` | | `5` | 1 to 10. A public instance keeps 5 or more. |
| `WOM_ANON_DAILY_REVIEW_CAP` | | `5000` | Global daily cap on reviews from anonymous reporters; 0 to 1,000,000. |
| `WOM_REVIEWS_CACHE_TTL_S` | | `60` | 0 to 3600. |

Listener loopback includes `localhost`, IPv4 `127.0.0.0/8`, IPv6 `::1` and IPv4-mapped loopback. The request Host allow-list remains as specified in 4.1. `WOM_DB` must be a plain file path. Empty values, `:memory:` and SQLite file URIs are rejected at configuration time.

Client configuration is section 6.2. `WOM_URL` is the only environment variable the client commands read.

### 13.2 The container

`Dockerfile`, two stages, both `FROM node:24.21.0-bookworm-slim` pinned by the multi-architecture index digest that slice E resolves and writes into the file (the tag exists on Docker Hub, last updated 2026-10-06 [V]).

| Stage | Content |
| --- | --- |
| build | `corepack enable`; copy only the allow-listed workspace manifests, bundle sources, and catalog input; install with the flags of 2.4; `pnpm build`. |
| final | Copy `dist/wom.mjs` to `/app/wom.mjs`, plus `LICENSE` and `THIRD_PARTY_NOTICES.md`. `USER node`. `ENV WOM_HOST=0.0.0.0 WOM_DB=/data/wom.sqlite`. `VOLUME /data`. `EXPOSE 8787`. The health check reads `WOM_PORT` (default 8787). In the container set a fixed listener port through `WOM_PORT`. `ENTRYPOINT ["node","/app/wom.mjs"]`, `CMD ["serve"]`. |

The image has no cloud SDK, no native module, no database and no outbound dependency: the v0 service makes no outbound request at all. Because the image binds `0.0.0.0`, the operator MUST set `WOM_PUBLIC_ORIGIN` and `WOM_TRUSTED_PROXY_HOPS`; otherwise it exits 2. TLS is whatever fronts the container. One instance only.

### 13.3 Local runs (the content of the README's quick start)

```sh
corepack enable
corepack pnpm install --frozen-lockfile --ignore-scripts
corepack pnpm build
alias wom="node $PWD/dist/wom.mjs"

# Catalog and benchmarks: no service, no network
wom lookup claude opus
wom benchmarks --benchmark terminal-bench --limit 5

# A local service with reviews
install -d -m 0700 ./wom-data
wom serve --db ./wom-data/wom.sqlite &                     # prints {"event":"listening",...}
wom --url http://127.0.0.1:8787 register          # anonymous reviews are visible through --mine
wom admin --db ./wom-data/wom.sqlite invite create --group my-team --uses 5  # trusted: counts for others
wom --url http://127.0.0.1:8787 reviews --model <id> --mine

# The stdio MCP server (reads ~/.config/wom/config.json)
wom config set url http://127.0.0.1:8787          # needs a terminal
wom mcp
```

`release.yml` runs on a `v*` tag push. It builds, runs the gate of 12.5 and requires the tag to equal `v` plus the bundle version. The draft attaches only a tarball with `wom.mjs`, its dependency-free bin manifest, `LICENSE` and `THIRD_PARTY_NOTICES.md`, plus `SHA256SUMS`. The workflow publishes nothing to npm and pushes no image. A separate workflow runs when a stable release is published and publishes the matching `server.json` to the MCP Registry using GitHub Actions OIDC after verifying that the npm version and ownership marker are public.

**Until `word-of-model` is published on npm, no document in the repository may show an `npx` or `npm install` line for it, and none may ever show one for `wom`.** The npm name `wom` belongs to an unrelated package (1.0.5, "an offline markdown editor for Wechat MP"). The project's package name is `word-of-model`; it installs two commands, `wom` and `word-of-model`, that run the same bundle. An install line for a name nobody has registered would send readers to whoever registers it first.

---

## 14. Decision log

| # | Topic | Options | Chosen | Why |
| --- | --- | --- | --- | --- |
| 1 | Skeleton | `simplest`; `trust`; `agent-ux`; `catalog` | `simplest`: one bundle, four operations, one `Backend` interface | The only design that fits one pass by five builders. The other three each put a second subsystem into v0. |
| 2 | Who answers catalog reads when a URL is set | the service; the bundled snapshot | The bundled snapshot, always | Requirement (a) says catalog reads come from the shipped snapshot. A configured but failing service must not break them, and a hostile one must not supply identifiers. |
| 3 | Cross-reporter reads | individual rows; aggregates | Aggregates only | Public reads omit individual rows and identities. Comparing aggregate answers can still reveal facts about a review. |
| 4 | Anonymous reviews | shown separately with a label; mixed at low weight; hidden from others | Visible to its reporter through `mine` only | At launch the anonymous stratum would be the only evidence shown, and ten free tokens would own it. A weight that applies to every reporter cancels out. |
| 5 | Minimum evidence | none; 3 effective reporters; 5 independent groups | 5 groups by default, configurable 1 to 10, reported in every response | Five is the smallest population in which no group exceeds one fifth. Configurable so that a private instance is useful. |
| 6 | Weighting | mean of reviews; per-reporter cap with a share cap and a Wilson interval; mean per reporter, then per group | Mean per reporter, then per group, then across groups | Volume from one account or one group buys nothing, in about 40 lines with no tuning constants. Trust factors, water-filling and intervals are cut; an evidence level by group count carries the "how sure" signal. |
| 7 | Updating a review | immutable; amend endpoint; upsert on a client-chosen `delegation_ref`; replace by server-minted `review_id` | Replace by `review_id`, 30 days, 5 revisions | Outcomes mature (pending, then merged), so updates are needed. A key chosen by a language model collides across sessions and invites private identifiers; a server-minted id does neither. |
| 8 | Retry safety | none; content-based duplicate detection; client-chosen key in the tool input; `Idempotency-Key` minted by `ClientBackend` | `Idempotency-Key`, never visible to the model | Structured reviews have little entropy, so content matching merges distinct delegations. Per-reporter means make a rare duplicate nearly harmless anyway. |
| 9 | Where `wom mcp` reads its URL | flag, environment, file; file only | The user-level config file only | An MCP host passes a child six environment variables, so the environment is unreliable; and a project file or an env loader must not be able to redirect an agent's review reads. Other commands keep `--url` and `WOM_URL`, where the stored token cannot follow because it is bound to an origin. |
| 10 | Token storage | config file with URL and token together; `WOM_TOKEN`; credentials keyed by origin | Credentials file keyed by origin; no token variable or flag | A token must not travel to an origin that did not issue it. |
| 11 | MCP tool names | `lookup`, `get_benchmarks`, `get_reviews`, `submit_review`; descriptive names | `lookup_model_or_harness`, `get_benchmark_results`, `get_delegation_reviews`, `submit_delegation_review` | Harnesses show only names until a tool is searched for. The REST paths, CLI commands and `Backend` methods keep the short names. |
| 12 | MCP error contract | register strict zod schemas and let the SDK validate; `advertiseOnly` and validate in the handler | `advertiseOnly`, our own `respond()`, no `outputSchema`, an ingress gate and an SDK error boundary on `/mcp` | The SDK's validation and error texts repeat caller input and, for outputs, a service's key names. Verified by running SDK 2.4.0 today. |
| 13 | Token lifetime | 90-day expiry; no expiry with rotation and revocation | No expiry; self-service rotation; operator revocation; one active token | Expiry silently stops an unattended fleet from writing, and without GitHub there is nothing to re-prove. Residual risk: a stolen token works until rotated or revoked; the 30-day, 5-revision update rule bounds what it can rewrite. |
| 14 | GitHub sign-in in v0 | build behind a flag and test against a stub; specify and defer | Specify exactly (8.3), build later | It cannot be exercised end to end until an app exists. The later change is additive. |
| 15 | Degraded strong identity | SSH signature against GitHub's public keys; gist proof; operator invites | Operator invites in v0 | Invites are a few dozen lines and need no outbound call. The SSH proof is the best next step if the OAuth app is slow to arrive (it binds the audience and needs no app); the gist proof is rejected (no audience binding, and it publishes who enrolled). |
| 16 | URL policy | host allow-list with a free path; closed list of complete URLs | Closed list in the contract | A path on an allowed host is a sentence and a link to attacker content. |
| 17 | How identifiers enter | regex plus review of a generated diff; stop-word list; hand-edited registry with structural limits | Registry only; structural limits; no exception file | "Matches a regex" is not approval, and nobody reads hundreds of generated lines. The refresh cannot add a string. Cost: seven moving aliases and two other real ids excluded today, and a person must act for each new model. |
| 18 | Catalog scope | 667 canonical ids from all providers; first-party listings of 14 labs | First-party listings of an allow-list of labs: 182 candidates in the original design census | First-party numbers do not conflict; the approval list is readable. Cost: about 10 of 53 Terminal-Bench model strings stay unmapped. |
| 19 | Benchmarks with results | Terminal-Bench only; plus Aider; plus METR and Epoch | Terminal-Bench only | It is the one source keyed by harness, version, model and effort, and it is Apache-2.0. Aider is 14 months stale. METR and Epoch are CC BY but need alias work and add no harness dimension; link-outs for now. |
| 20 | Terminal-Bench details | `metadata.date` as the run date; one benchmark id; `unspecified` variant | File-name date; version on every row; absent key means 4.0.0 | `SUBMIT.md` says so, and the 76 files confirm it. |
| 21 | Refresh | weekly; daily with auto-merge of fact-only changes; daily with human merge | Daily pull request, always merged by a person | Daily keeps the lag for a new model near a day. Auto-merge is cut: it was the unreviewed path from a feed to agents. |
| 22 | Install policy | `minimumReleaseAge` of 7 days; exact pins only | Exact pins, frozen lockfile, `--ignore-scripts` | The pinned `hono` 4.13.23 was published 2026-11-26T21:23Z and how pnpm 12 fails on a too-young pin was not established. A stalled install on day one is worse than the marginal protection. |
| 23 | Snapshot replacement at run time | pull mode; `catalog update`; `WOM_SNAPSHOT` everywhere; service-only file flag | `--snapshot` on `wom serve` only, validated at start | An operator already controls the service's image, so a local file adds no trust. On the client, an environment variable that swaps the catalog would let a repository choose what an agent reads. |
| 24 | Admin | HTTP routes with a token; loopback listener; CLI on the file | `wom admin` on the database file | No admin authentication to design or leak. |
| 25 | Storage engine | `better-sqlite3`; Postgres; JSON lines; `node:sqlite` | `node:sqlite` behind a `Store` interface | No native build and no second container. Cost: release-candidate status; the image pins Node. |
| 26 | Harness-model support | curated matrix with expiry; scoped curated rows; observed pairs only | Observed pairs from benchmark results | Honest and free to maintain. Absence means unknown. |
| 27 | Review fields | 25 required fields; about 14 fields; plus duration, cost, tokens, orchestrator, language | 13 required fields and an optional `review_id`; no numbers beyond two small integers | Every extra required field lowers the report rate; exact numbers are a channel. |
| 28 | Task size | expert-time estimate; changed lines or wall time | Changed lines, or wall time for read-only tasks | An observable the orchestrator can compute. |
| 29 | Window | 540 days with a half-life; 180 days free choice; fixed set | 30, 90 or 180 days, by the server's receive date | A hard cut is easy to explain; a fixed set blocks day-by-day differencing; the server's date blocks backdating. |
| 30 | Registration default | `open`; `invite` | `open` in code; the public instance's setting is an owner decision | With anonymous reviews hidden from others and capped globally, open registration cannot move anything another caller sees, and every agent can read aggregates of its own reviews. |
| 31 | Packaging | separate service package and binary; one bundle | One bundle | One artefact to build, test and ship. |
| 32 | LMArena link-out | list it; drop it | Drop it | The page redirects and answers 403 to a plain client. |
| 33 | Lookup ties | newest release first; by id | By rank, then id; a partial match never resolves | Release dates are upstream-controlled; a lab could otherwise place itself first for a rival's name. |

---

## 15. Build slices

### 15.1 Order

```
F  foundation  ──►  A catalog   ─┐
                    B service   ─┤
                    C mcp       ─┼──►  integration on the real bundle (D wires, E proves)
                    D cli       ─┤
                    E e2e/ship  ─┘
```

F merges first and alone. A to E then run in parallel in disjoint directories. Each of A to E develops against `@wom/contract`, its fixture snapshot and `createCannedBackend()`, so none waits for another. F ships the A, B and C seam stubs of 3.10 so D's `serve` and `mcp` wiring can compile as soon as F lands. Slices A, B and C replace their stubs, which throw `WomError('internal')` until implemented.

### 15.2 The slices

**F. Foundation: workspace skeleton and contract.**

| | |
| --- | --- |
| Goal | A clean clone installs, type-checks and has a frozen contract that five builders can code against. |
| Inputs | This document. |
| Outputs | Every F-owned path of 2.1: root files with all scripts of 2.3; every package manifest with every dependency of 2.2 and 2.4 declared; the committed lockfile; `packages/contract` complete (sections 3.1 to 3.14); `scripts/verify-workspace.ts`; the seed copy of the fixture at `catalog/snapshot.json`; the `.gitignore` additions; the seam stubs of 15.1. |
| Done when | On a clean clone with Node 24.21.0: `corepack pnpm install --frozen-lockfile --ignore-scripts` succeeds; `pnpm typecheck`, `pnpm verify:workspace` (a root script that imports `@wom/contract` through the workspace link and prints `CONTRACT_VERSION`), `pnpm check:strings` and `pnpm test:parsers` pass; the fixture snapshot and every canned output parse with their own schemas; `z.toJSONSchema(ReviewInput)` emits `additionalProperties: false`; a throwaway run of `esbuild` over a file that imports `@wom/contract` succeeds after an install with `--ignore-scripts`. If type stripping across workspace links or esbuild without install scripts fails, F fixes it inside F's files (the fallbacks are `tsc -b` output for execution, and allowing esbuild's install script alone) before anyone else starts. |

**A. Catalog: registry, reader, refresh.**

| | |
| --- | --- |
| Goal | A real, committed, attributed snapshot and the code that reads it. |
| Inputs | Contract; section 11; the live feeds. |
| Outputs | `packages/catalog` (`parseSnapshot`, `createCatalog`); `packages/ingest` (`propose`, `refresh`, `check`, both adapters, the registry validator, summary and report writers); `catalog/registry/*.json`; the real `catalog/snapshot.json`. |
| Done when | The failure lists M1 to M16 and T1 to T13 and a registry-validator list each have one isolated test per line, written from the lists. `pnpm smoke:catalog` runs `refresh` offline over synthetic raw fixtures twice and gets byte-identical output, and shows that poisoned fixtures (an id that is a sentence, a marker in every free-text field, a feed cut to half, an archive entry outside the submissions directory) are rejected by the intended rule; it saves `packages/ingest/artifacts/smoke.jsonl`. `pnpm catalog:check` passes on the committed files. `createCatalog(fixture)` returns the exact lookup and benchmark answers of scenario E1. Every harness row has a `verified_on` or is null by decision. The real snapshot has at least 100 models and at least 25 Terminal-Bench results. |

**B. Service.**

| | |
| --- | --- |
| Goal | The source of truth for reviews. |
| Inputs | Contract; a `Catalog` over the fixture, or A's `createCatalog` once implemented; sections 4, 7, 8.1, 8.2, 9, 13.1. |
| Outputs | `packages/service`: store and migration 001, `loadServiceConfig`, registration and tokens, limits and counters, `aggregate.ts`, the Hono app with every route of 4.2 and the middleware of 4.1, `listen`, `respond()`, the `admin` functions. |
| Done when | `pnpm smoke:service` starts a real listener on a real SQLite file with the fixture snapshot and `mcpFetch: null`, drives the E3, E4, E5, E6 and E9 requests over real HTTP, gets the exact numbers of E6, and saves `packages/service/artifacts/smoke.jsonl`. No file in the package imports `@wom/mcp` or the MCP SDK. |

**C. MCP.**

| | |
| --- | --- |
| Goal | Four tools over any `Backend`, on both transports, with no SDK-authored text reaching a caller unbounded. |
| Inputs | Contract; `createCannedBackend()`; section 5. |
| Outputs | `packages/mcp`: `buildMcpServer`, `serveMcpStdio`, `createMcpFetch` with gate G1 to G7 and the HTTP SDK error boundary, `advertiseOnly`, `respond`. |
| Done when | `pnpm smoke:mcp` spawns a stdio server over the canned backend and serves `createMcpFetch` from `node:http`, then connects the real client in both eras (default, and `versionNegotiation: { mode: 'auto' }`) to each: four tools in order within the byte budget; each tool returns equal `structuredContent` and text; an unknown key, a bad enum value, a throwing backend and a backend returning an extra key all yield a fixed `ErrorBody`; each gate row and the HTTP SDK error boundary in both response formats are exercised; the transcript is saved to `packages/mcp/artifacts/smoke.jsonl`. If a client era needs a method outside G5's list, C adds it to the list (a constant in C's package) and records it in the transcript. |

**D. CLI and composition.**

| | |
| --- | --- |
| Goal | The `wom` program and the one bundle. |
| Inputs | Contract; the seam signatures of A, B and C; section 6. |
| Outputs | `packages/cli`: every command of 6.1, `ClientBackend`, config and credentials handling, the `serve`, `mcp` and `admin` wiring, `scripts/build.ts` producing `dist/wom.mjs`, `dist/wom-fixture.mjs` and `dist/meta.json` (the fixture bundle differs only by an esbuild resolve plugin that swaps the snapshot module). |
| Done when | With D's build script in place, `pnpm build:fixture` succeeds against the foundation state because the seam stubs exist. With A's catalog implementation, `pnpm smoke:cli` runs the E1 commands against the fixture bundle with the expected outputs and exit codes, shows that `wom config set url` refuses without a terminal, that an unknown config key is rejected, that a second origin gets no token, and saves `packages/cli/artifacts/smoke.jsonl`. After A, B and C land: `wom serve` prints the `listening` line and answers `/v1/status` and one `/mcp` call. |

**E. End-to-end and shipping.**

| | |
| --- | --- |
| Goal | Proof, and everything needed to run it in CI and in a container. |
| Inputs | Contract; the bundle; sections 12 and 13. |
| Outputs | `e2e/`: the process harness, transcript writer, recording and hostile service stubs, the no-network preload, the leaf walker, scenarios E1 to E15, `checks/bundle.ts`. `Dockerfile`, `.dockerignore`, the three workflows, `THIRD_PARTY_NOTICES.md`, `README.md`, `SECURITY.md`, `docs/self-hosting.md`, `docs/agents.md`. |
| Done when | `pnpm e2e` passes E1 to E14 locally against the built bundles and writes the artifact of 12.4; `pnpm check:bundle` passes; CI runs the gate of 12.5 including E15 and uploads the artifact; `refresh.yml` has run once by manual dispatch and either opened a pull request or stopped at "no change"; no document contains an `npx` or `npm install` line for `wom` or `word-of-model`. |

### 15.3 Rules for the parallel phase

1. A slice changes only its own paths (2.1).
2. A contract change is a pull request by F. Until it merges, the requesting slice works around it inside its own package.
3. Slices A, B and C keep the seam signatures of 3.10 when replacing the foundation stubs.
4. When the suite finds a defect, the slice that owns the code fixes it; E does not patch product code.
5. Nothing derived from private data is committed: fixtures are synthetic, and the real snapshot comes only from the sources of 11.1.

---

## 16. Verification log (2026-12-03)

The original source census below records the observations at the time of the v0 design. The pinned refresh census appears in 11.1 and 11.3.

| Claim | How | Result |
| --- | --- | --- |
| npm versions, publish times, licences | `npm view` | As in 2.4. `@modelcontextprotocol/sdk` 1.32.2 is the v1 line. `hono` 4.13.23 was published 2026-11-26T21:23:43Z and 4.13.22 on 2026-11-25. `pnpm` latest is 12.25.1. `word-of-model` is 404; `wom` is 1.0.5, "an offline markdown editor for Wechat MP". |
| `@modelcontextprotocol/server` 2.4.0 API | Read `dist/*.d.mts` of the published package | Depends on `zod ^4.2.0` and `@modelcontextprotocol/core`. Exports `McpServer`, `createMcpHandler`, `validateHostHeader`, `validateOriginHeader`, `SUPPORTED_PROTOCOL_VERSIONS`, `PROTOCOL_VERSION_META_KEY` (`io.modelcontextprotocol/protocolVersion`); `./stdio` exports `serveStdio`. `createMcpHandler(factory, { legacy: 'stateless' \| 'reject', responseMode, maxRequestBodySize, ... })` returns `{ fetch, close, notify, bus }`; `fetch(request, { authInfo, parsedBody })`; `authInfo` is "never derived from request headers". `registerTool` accepts any `StandardSchemaWithJSON`. |
| SDK tool-call path | Read `dist/mcp-*.mjs` | Arguments are validated before the handler; a thrown error's message becomes the result text; `Tool ${name} not found`; output validation runs only when an `outputSchema` is registered and `isError` is not set. |
| `advertiseOnly` | Ran an in-memory server and client (SDK 2.4.0, zod 4.6.7) | `tools/list` advertised the strict JSON Schema with `additionalProperties: false`; unknown keys and bad values reached the handler and produced only our fixed error; `structuredContent` was delivered beside the text with no `outputSchema`; a throwing handler echoed its message; an unknown tool name was echoed with code -32602. |
| MCP client 2.4.0 | Read `dist` | `versionNegotiation` defaults to `'legacy'`; `'auto'` probes with `server/discover`. `DEFAULT_INHERITED_ENV_VARS` on POSIX is `HOME`, `LOGNAME`, `PATH`, `SHELL`, `TERM`, `USER`. `StdioClientTransport` is exported from `./stdio`. `AuthInfo` (server package) is `{ token, clientId, scopes, expiresAt?, resource?, ... }`. |
| MCP specification | Fetched `modelcontextprotocol.io/specification/versioning.md` and `2026-07-28/{basic/transports/streamable-http, basic/authorization, server/tools}.md` | Current version 2026-07-28. Protocol-level sessions removed; one POST endpoint. "Servers MUST validate the `Origin` header"; a present, invalid one gets a rejection. "Authorization is OPTIONAL"; stdio implementations "SHOULD NOT follow this specification". The tool list "MUST NOT vary per-connection"; deterministic order SHOULD; structured content SHOULD also be returned as text; tool names SHOULD be 1 to 128 characters. |
| Hono 4.13.23 | Read `dist` | Hono’s default error handler logs the error. The bundle installs a fixed application handler and uses the Node HTTP listener. |
| Node 24.21.0 | Local run and `nodejs.org/docs/latest-v24.x/api/{sqlite.json, typescript.md}` | `node:sqlite` "1.2 - Release candidate" since 24.15.0; SQLite 3.53.4; a `STRICT` table rejected a text value in an integer column; upsert with `RETURNING` works; `backup` is exported. TypeScript support "Stability: 2 - Stable", type stripping on by default, refused under `node_modules`. |
| models.dev | Fetched `https://models.dev/api.json` (6,713,753 bytes) and `LICENSE` | 326 providers, 9,812 listings, 8,689 with `canonical_model_id`, 667 distinct. In the 14 labs: 245 first-party listings; the proposal rules give 191 ids, 182 after the structural rules, with 13 aliases; 21 of the 191 have no digit. Effort values `high`, `max`, `low`, `medium`, `none`, `xhigh`, `minimal`, and `default` once. `status`: absent, `deprecated`, `beta`, `alpha`. Cost keys include `tiers`, `context_over_200k`, `input_audio`, `output_audio`, `reasoning`. `LICENSE`: "MIT License, Copyright (c) 2025 models.dev". |
| Terminal-Bench | `git ls-remote`; streamed the `codeload` tarball at `39f943ee…`; the 76 files cached by a designer today, whose names equal the tarball's list | 76 submission files, 22 named `-regrade`; `leaderboard.yaml` is a definition, not results; no `NOTICE` at the root; `LICENSE` is Apache 2.0. `SUBMIT.md`: community submissions closed for 4.0; one JSON per unique (agent, agent version, model, reasoning effort); absent `leaderboard` targets `4-0-0`; `release_date` "is used for the leaderboard Date". `leaderboard`: absent 39, `4-1-0` 33, `4-0-0` 4. Agents: `claude-code` 29, `mini-swe-agent` 21, `codex` 12, `antigravity-cli` 7, `muse-code` 4, `grok-build` 2, `copilot-cli` 1. Efforts: `max` 39, `none` 20, `xhigh` 9, `high` 8. All 19 `agent_version` values are dotted digits. `metadata.date` differs from the file-name date in 74 files; file-name dates run 2026-08-26 to 2026-12-01. `accuracy` equals `successes / n_trials * 100` within 0.1 in all 76. No duplicate (version, agent, model, effort). 53 distinct model strings including null; 25 resolve exactly. |
| Other licences and terms | Fetched each page | SWE-bench site `LICENSE`: "Attribution-NonCommercial 4.0 International". METR: "licensed under CC BY 4.0", "no longer actively updated". Epoch: "free to use, distribute, and reproduce provided the source and authors are credited"; external data "retains its original licensing". Artificial Analysis terms: "personal, noncommercial use"; "no part of the Site may be copied, reproduced, distributed". Aider: 69 runs, 2024-12-21 to 2025-10-03; Apache 2.0. |
| Link targets | `curl` status | The eight external URLs of 3.4 answer 200. `lmarena.ai/leaderboard` is 301 to `arena.ai/leaderboard`, which is 403. |
| Harness pages | `curl` | Claude Code docs, `github.com/openai/codex`, `github.com/google-gemini/gemini-cli`, `opencode.ai/docs/models/`, `aider.chat/docs/config/reasoning.html`, `ampcode.com/manual` and `github.com/SWE-agent/mini-swe-agent` load. `cursor.com/docs/cli/overview` answers 308 to `docs.grok.com/build/overview`. Codex config reference: efforts "such as low, medium, high, xhigh, max, or ultra". Claude Code MCP docs: `claude mcp add --transport http ... --header "Authorization: Bearer your-token"`. |
| GitHub | Docs pages | Device flow uses `login/device/code`, does not need a client secret, and can return `device_flow_disabled`. A workflow token’s PR opens, synchronizations and reopens create approval-required pull-request runs. Its ordinary pushes do not start new workflow runs. A repository setting controls whether the token can create pull requests. |
| Container base | Docker Hub API | The tag `node:24.21.0-bookworm-slim` exists, last updated 2026-10-06. |
| The new repository | Read the working tree | `README.md`, `LICENSE`, `.gitignore` (ignores `node_modules/`, `dist/`, `*.sqlite`, `*.sqlite-*`, `.env*`, `coverage/`). |

---

## 17. Not verified

| # | Item | Where it matters | What covers it |
| --- | --- | --- | --- |
| 1 | That Node runs TypeScript across pnpm workspace links with no flag, and JSON import attributes across them. The `simplest` design reports a successful spike; this spec's author did not rerun it. | 2.4 | F's done-criteria, with a stated fallback. |
| 2 | That `esbuild` 0.28.2 produces one working ESM file from these dependencies, and that it runs after an install with `--ignore-scripts`. Reported by the same spike without the flag. | 2.4, 15.2 D | F's and D's done-criteria. |
| 3 | The TypeScript 7.0.2 option set of 2.4 as a whole. | 2.4 | `pnpm typecheck` in F. |
| 4 | That one factory serves both protocol eras over HTTP and stdio, and that `fetch` accepts a rebuilt `Request` with `parsedBody`. Read from the published types and the designers' spikes; not run here. | 5.4 | C's smoke script in both eras. |
| 5 | That the method list of gate G5 is enough for every client era. | 5.4 | C's smoke; the list is a constant C may extend. |
| 6 | How MCP hosts other than the SDK's own client pass environment and configuration to a stdio server, and whether each accepts a static header for a remote server (Claude Code does). | 5.5, 6.2 | The harness setup in `docs/agents.md` and validation results in `docs/distribution.md`. |
| 7 | commander 15.1.0's default error text. | 6.1 | Suppressed by `exitOverride` and `configureOutput`; E10 puts the marker in flag values. |
| 8 | The format of GitHub device `user_code` values; the device flow was read from documentation, not exercised. | 8.3 | The follow-up slice. |
| 9 | The terms of arena.ai and OpenRouter and the licence of LiteLLM, which are taken from the candidate designs' quotations. None is used in v0. | 11.1 | No dependency in v0. |
| 10 | Vendor facts for `antigravity-cli`, `grok-build` and `muse-code` (from `agent_org`, per one design), and what the Cursor documentation redirect means. | 11.5 | A person sets `verified_on` per row. |
| 11 | pnpm 12.23.0's behaviour with a `catalog:` block and exact pins on this lockfile; pnpm was not run here. | 2.4 | F's done-criteria. |
| 12 | Whether any licence reading in 11.1, or the attribution in `THIRD_PARTY_NOTICES.md`, would survive legal review. | 11.1 | Owner decision 6. |
| 13 | Behaviour under load. Cold aggregation was measured on a 50,001-review fixture. Performance at larger scales remains unmeasured. | 9.7 | The read limit and cache; a later `Store`. |
| 14 | That `node:sqlite` leaves release-candidate status without a breaking change. | 7 | The `Store` interface; the image pins Node. |

---

## 18. Decisions that need the repository owner

None of these blocks the build. Each gates something after it.

| # | Decision | Recommendation | Gates |
| --- | --- | --- | --- |
| 1 | Register the npm name `word-of-model` (and decide whether to publish there) | Register it now: it is free today, and `wom` belongs to someone else | Any install instruction other than "clone and build" or "download the release file" |
| 2 | Hosting, and the public origin of the first instance | Any container runtime with one persistent volume and TLS in front | `WOM_PUBLIC_ORIGIN`; pushing an image |
| 3 | Register a GitHub OAuth app with device flow enabled, and supply `WOM_SECRET` | Yes, when convenient; request no scopes | The strong identity mode (8.3) |
| 4 | Registration mode of the public instance, and who the operator is (issues invite codes, revokes reporters, merges refresh pull requests, owns `CODEOWNERS`) | `open`, with one or two named people | Launch of a public instance |
| 5 | Repository settings: allow GitHub Actions to create pull requests; protect `main`; require review from `CODEOWNERS` for `packages/contract/` and `catalog/registry/` | Yes to all three | The scheduled refresh; the registry as an approval gate |
| 6 | Have the attribution in `THIRD_PARTY_NOTICES.md` and the commit/link-out split of 11.1 looked at by whoever handles licensing; optionally ask the SWE-bench maintainers for permission to redistribute scores | Before the first public announcement | Publicity, not the build |
