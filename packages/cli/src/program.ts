import { createReadStream, writeSync } from 'node:fs';

import type { Catalog } from '@wom/catalog';
import {
  BenchmarksInput,
  BenchmarksOutput,
  CatalogVersion,
  CliConfigView,
  CliDone,
  CliRegistered,
  CliTokenRotated,
  CliStatus,
  CLI_COMMANDS,
  CLI_DESCRIPTION,
  CLI_GLOBAL_OPTIONS,
  CLI_NAME,
  CONTRACT_VERSION,
  ErrorBody,
  EXIT_CODE,
  GroupSlug,
  InviteCreated,
  InviteList,
  InviteUses,
  LookupInput,
  LookupOutput,
  parseInput,
  parseOutput,
  RegisterInput,
  ReporterDeleted,
  ReporterId,
  ReporterList,
  ReporterView,
  REST_BODY_MAX_BYTES,
  ReviewInput,
  ReviewsInput,
  ReviewsOutput,
  SERVE_EVENTS,
  ServeConfigFailure,
  SubmitOutput,
  toWomError,
  Version,
  VOCAB,
  VocabOutput,
  WomError,
} from '@wom/contract';
import type { CliCommandPath, CliCommandStrings } from '@wom/contract';
import { serveMcpStdio } from '@wom/mcp';
import { admin, openStore } from '@wom/service';
import { Command, CommanderError } from 'commander';

import { ClientBackend } from './client-backend.ts';
import { ClientFiles } from './config.ts';
import { serve, ServeConfigError } from './serve.ts';
import { ServiceClient } from './service-client.ts';

type ProgramOptions = { version: Version; catalogVersion: CatalogVersion; catalog: () => Catalog };
type BenchmarksFlags = { model?: string; harness?: string; benchmark?: string; limit?: string };
type ReviewsFlags = { model?: string; harness?: string; effort?: string; taskType?: string; windowDays?: string; mine?: boolean };
type SubmitFlags = {
  file?: string; model?: string; harness?: string; effort?: string; taskType?: string; taskSize?: string; finished?: string;
  checks?: string; firstPass?: string; reviewRounds?: string; retries?: string; redoneByOther?: boolean;
  mergeState?: string; failureModes?: string; reviewId?: string;
};

function command(parent: Command, path: CliCommandPath, values: Readonly<Record<string, string>> = {}): Command {
  const strings: CliCommandStrings = CLI_COMMANDS[path];
  const child = parent.command(path.slice(path.lastIndexOf(' ') + 1)).description(strings.description).helpCommand(false);
  for (const [name, description] of Object.entries(strings.arguments ?? {})) {
    child.argument(name === 'query' ? '<query...>' : `<${name}>`, description);
  }
  for (const [name, description] of Object.entries(strings.options ?? {})) {
    const value = values[name];
    child.option(value === undefined ? `--${name}` : `--${name} <${value}>`, description);
  }
  return child;
}

function integerFlag(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  return /^\d+$/.test(value) ? Number(value) : Number.NaN;
}

function print(value: object): void {
  process.stdout.write(`${JSON.stringify(value, null, process.stdout.isTTY ? 2 : undefined)}\n`);
}

function printError(body: ErrorBody): void {
  process.stderr.write(`${JSON.stringify(body)}\n`);
}

function protectProcess(): void {
  const exit = () => {
    try { writeSync(2, '{"error":"internal"}\n'); } finally { process.exit(1); }
  };
  process.on('uncaughtException', exit);
  process.on('unhandledRejection', exit);
}

function acknowledge(): void {
  print(parseOutput(CliDone, { contract: CONTRACT_VERSION }));
}

async function readReviewFile(file: string): Promise<unknown> {
  try {
    const stream = file === '-' ? process.stdin : createReadStream(file);
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of stream) {
      const bytes: Buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > REST_BODY_MAX_BYTES) throw new WomError('too_large');
      chunks.push(bytes);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))) as unknown;
  } catch (error) {
    if (error instanceof WomError) throw error;
    throw new WomError('invalid_request', { fields: ['body'] });
  }
}

async function submitInput(options: SubmitFlags): Promise<ReviewInput> {
  const { file, ...flags } = options;
  if (file !== undefined) {
    if (Object.keys(flags).length !== 0) throw new WomError('invalid_request');
    return parseInput(ReviewInput, await readReviewFile(file));
  }
  const firstPass = flags.firstPass;
  return parseInput(ReviewInput, {
    review_id: flags.reviewId,
    model_id: flags.model,
    harness_id: flags.harness,
    effort: flags.effort,
    task_type: flags.taskType,
    task_size: flags.taskSize,
    finished: flags.finished,
    checks: flags.checks === 'none' ? [] : flags.checks?.split(','),
    first_pass: firstPass === undefined ? null : firstPass === 'true' ? true : firstPass === 'false' ? false : firstPass,
    review_rounds: integerFlag(flags.reviewRounds) ?? 0,
    retries: integerFlag(flags.retries) ?? 0,
    redone_by_other: flags.redoneByOther ?? false,
    merge_state: flags.mergeState,
    failure_modes: flags.failureModes?.split(',') ?? [],
  });
}

export async function runCli(argv: readonly string[], options: ProgramOptions): Promise<number> {
  protectProcess();
  try {
    let exit = 0;
    const files = new ClientFiles();
    const program = new Command(CLI_NAME)
      .description(CLI_DESCRIPTION)
      .version(options.version, '--version', CLI_GLOBAL_OPTIONS.version)
      .option('--url <url>', CLI_GLOBAL_OPTIONS.url)
      .helpOption('-h, --help', CLI_GLOBAL_OPTIONS.help)
      .helpCommand(false)
      .configureHelp({ showGlobalOptions: true })
      .allowExcessArguments(false)
      .showSuggestionAfterError(false)
      .configureOutput({ writeErr: () => {}, outputError: () => {} })
      .exitOverride();

    const urlFlag = () => program.opts<{ url?: string }>().url;
    const resolveOrigin = () => files.resolveOrigin(urlFlag(), process.env.WOM_URL);
    const serviceClient = () => new ServiceClient(resolveOrigin().origin, options.version, files);
    const offline = new ClientBackend(options.catalog, new ServiceClient(null, options.version, files));
    const online = () => new ClientBackend(options.catalog, serviceClient());

    command(program, 'lookup', { kind: 'kind', limit: 'n' }).action(async (words: string[], opts: { kind?: string; limit?: string }) => {
      const input = parseInput(LookupInput, { query: words.join(' '), kind: opts.kind, limit: integerFlag(opts.limit) });
      const output = await offline.lookup(input);
      print(parseOutput(LookupOutput, output));
      if (output.status === 'not_found') exit = EXIT_CODE.not_found;
    });
    command(program, 'benchmarks', { model: 'id', harness: 'id', benchmark: 'id', limit: 'n' }).action(async (opts: BenchmarksFlags) => {
      const input = parseInput(BenchmarksInput, { ...opts, limit: integerFlag(opts.limit) });
      print(parseOutput(BenchmarksOutput, await offline.getBenchmarks(input)));
    });
    command(program, 'reviews', { model: 'id', harness: 'id', effort: 'e', 'task-type': 't', 'window-days': 'n' })
      .action(async (opts: ReviewsFlags) => {
        const input = parseInput(ReviewsInput, {
          model: opts.model, harness: opts.harness, effort: opts.effort, task_type: opts.taskType,
          window_days: integerFlag(opts.windowDays), mine: opts.mine,
        });
        print(parseOutput(ReviewsOutput, await online().getReviews(input)));
      });
    command(program, 'submit', {
      file: 'path', model: 'id', harness: 'id', effort: 'e', 'task-type': 't', 'task-size': 's',
      finished: 'f', checks: 'a,b', 'first-pass': 'true|false', 'review-rounds': 'n', retries: 'n',
      'merge-state': 'state', 'failure-modes': 'a,b', 'review-id': 'id',
    }).action(async (opts: SubmitFlags) => {
      const input = await submitInput(opts);
      print(parseOutput(SubmitOutput, await online().submitReview(input)));
    });
    command(program, 'vocab').action(() => print(parseOutput(VocabOutput, VOCAB)));

    command(program, 'register', { invite: 'code' }).action(async (opts: { invite?: string; force?: boolean }) => {
      const input = parseInput(RegisterInput, { invite_code: opts.invite });
      print(parseOutput(CliRegistered, await serviceClient().register(input, opts.force === true)));
    });
    command(program, 'whoami').action(async () => print(parseOutput(ReporterView, await serviceClient().whoami())));
    command(command(program, 'token'), 'token rotate').action(async () => print(parseOutput(CliTokenRotated, await serviceClient().rotateToken())));
    command(command(program, 'reporter'), 'reporter delete').action(async (opts: { yes?: boolean }) => {
      if (opts.yes !== true) throw new WomError('invalid_request');
      print(parseOutput(ReporterDeleted, await serviceClient().deleteReporter()));
    });
    command(program, 'status').action(async () => {
      const { origin, source } = resolveOrigin();
      const client = new ServiceClient(origin, options.version, files);
      const tokenStored = origin !== null && files.credential(origin) !== undefined;
      const service = origin === null ? null : await client.status();
      print(parseOutput(CliStatus, {
        contract: CONTRACT_VERSION, version: options.version, catalog_version: options.catalogVersion,
        url_configured: origin !== null, service_origin: source === 'config' ? origin : null,
        url_source: source, token_stored: tokenStored, service,
      }));
    });

    const config = command(program, 'config');
    command(command(config, 'config set'), 'config set url').action((url: string) => {
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw new WomError('interactive_required');
      files.setOrigin(url);
      acknowledge();
    });
    command(command(config, 'config unset'), 'config unset url').action(() => {
      files.unsetOrigin();
      acknowledge();
    });
    command(config, 'config show').action(() => {
      const { origin, source } = resolveOrigin();
      print(parseOutput(CliConfigView, { contract: CONTRACT_VERSION, url: source === 'config' ? origin : null, url_source: source }));
    });

    command(program, 'mcp').configureHelp({ showGlobalOptions: false }).action((opts: { readOnly?: boolean }) => {
      if (urlFlag() !== undefined) throw new WomError('invalid_request');
      const client = new ServiceClient(files.configuredOrigin(), options.version, files);
      serveMcpStdio(new ClientBackend(options.catalog, client), { version: options.version, readOnly: opts.readOnly === true });
    });
    command(program, 'serve', { host: 'h', port: 'n', db: 'path', snapshot: 'path' })
      .action(async (opts: { host?: string; port?: string; db?: string; snapshot?: string }) => {
        await serve({ ...opts, port: integerFlag(opts.port) }, options.version, options.catalog);
      });
    installAdmin(program);
    await program.parseAsync([...argv], { from: 'user' });
    return exit;
  } catch (error) {
    if (error instanceof CommanderError && error.exitCode === 0) return 0;
    if (error instanceof ServeConfigError) {
      const body = parseOutput(ServeConfigFailure, { event: SERVE_EVENTS.configError, variable: error.variable });
      process.stderr.write(`${JSON.stringify(body)}\n`);
      return EXIT_CODE.invalid_request;
    }
    const womError = error instanceof CommanderError ? new WomError('invalid_request') : toWomError(error);
    let body: ErrorBody;
    try {
      body = womError.toBody();
    } catch {
      body = parseOutput(ErrorBody, { error: 'internal' });
    }
    printError(body);
    return EXIT_CODE[body.error];
  }
}

function installAdmin(program: Command): void {
  const ops = command(program, 'admin', { db: 'path' });
  const store = () => {
    const db = ops.opts<{ db?: string }>().db ?? process.env.WOM_DB ?? './wom.sqlite';
    if (db === '') throw new WomError('invalid_request');
    return openStore(db, { create: false });
  };
  const invite = command(ops, 'admin invite');
  command(invite, 'admin invite create', { group: 'slug', uses: 'n' }).action((opts: { group?: string; uses?: string }) => {
    const group = parseInput(GroupSlug, opts.group);
    if (group === 'none') throw new WomError('invalid_request');
    const uses = parseInput(InviteUses, integerFlag(opts.uses));
    const { code } = admin.createInvite(store(), group, uses);
    print(parseOutput(InviteCreated, { invite_code: code, group, uses }));
  });
  command(invite, 'admin invite list').action(() => print(parseOutput(InviteList, admin.listInvites(store()))));

  const reporter = command(ops, 'admin reporter');
  command(reporter, 'admin reporter list').action(() => print(parseOutput(ReporterList, admin.listReporters(store()))));
  command(reporter, 'admin reporter revoke').action((reporterId: string) => {
    const id = parseInput(ReporterId, reporterId);
    admin.revokeReporter(store(), id);
    acknowledge();
  });
  command(reporter, 'admin reporter set-group').action((reporterId: string, group: string) => {
    const id = parseInput(ReporterId, reporterId);
    const slug = group === 'none' ? null : parseInput(GroupSlug, group);
    admin.setGroup(store(), id, slug);
    acknowledge();
  });
  command(ops, 'admin backup').action(async (path: string) => {
    if (path === '') throw new WomError('invalid_request');
    await admin.backup(store(), path);
    acknowledge();
  });
}
