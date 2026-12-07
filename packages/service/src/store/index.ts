import { chmodSync, closeSync, fchmodSync, lstatSync, mkdtempSync, openSync, realpathSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import {
  BEHAVIORS, TRAITS, WomError,
} from '@wom/contract';
import type { GroupSlug, Identity, IsoDate, ReporterId, ReviewId, ReviewInput, Snapshot } from '@wom/contract';
import { MINUTE_MS, addDays, utcDay } from '../time.ts';
import { databasePath } from '../config.ts';
import { migrations } from './migrations/index.ts';
import { createReviewQueries } from './review-queries.ts';
import type { CatalogIds, ReviewFilter, ReviewResults } from './review-queries.ts';

type CounterScope = 'reviews_reporter' | 'reviews_anon_global' | 'registrations_prefix' | 'registrations_anon_global';
type ReporterRow = { id: ReporterId; identity: Identity; group_slug: GroupSlug | null; revoked: 0 | 1; created_on: IsoDate };
type ReporterCountRow = ReporterRow & { reviews: number };
type InviteRow = { group_slug: GroupSlug; uses_left: number; created_on: IsoDate };
type ReviewRow = { id: ReviewId; revision: number; created_on: IsoDate; body_hash: string };
type ReviewWrite = { input: ReviewInput; reporter: ReporterId; today: IsoDate; idemHash: string | null; bodyHash: string };

export interface Store {
  close(): void;
  read<T>(run: () => T): T;
  write<T>(run: () => T): T;
  reconcile(redirects: Snapshot['redirects']): void;
  startCounterMaintenance(now: () => Date): void;
  acceptDay(wallDay: IsoDate): IsoDate;
  visibilityEpoch(): string;
  takeDaily(day: IsoDate, scope: CounterScope, subject: string, cap: number): boolean;
  reporterForToken(hash: string): ReporterRow | undefined;
  reporter(id: ReporterId): ReporterRow | undefined;
  reporterView(id: ReporterId): ReporterCountRow | undefined;
  addReporter(id: ReporterId, hash: string, identity: Identity, group: GroupSlug | null, day: IsoDate): void;
  rotateToken(id: ReporterId, hash: string): void;
  deleteReporter(id: ReporterId): void;
  listReporters(): ReporterCountRow[];
  revokeReporter(id: ReporterId): boolean;
  setGroup(id: ReporterId, group: GroupSlug | null): boolean;
  addInvite(hash: string, group: GroupSlug, uses: number, day: IsoDate): void;
  takeInvite(hash: string): GroupSlug | undefined;
  listInvites(): InviteRow[];
  findIdempotentReview(id: ReporterId, hash: string): ReviewRow | undefined;
  findOwnedReview(id: ReporterId, review: ReviewId): ReviewRow | undefined;
  insertReview(id: ReviewId, write: ReviewWrite): ReviewRow;
  replaceReview(id: ReviewId, write: ReviewWrite): ReviewRow;
  deleteReview(reporter: ReporterId, review: ReviewId): boolean;
  setReviewHidden(review: ReviewId, hidden: boolean): boolean;
  queryReviews(filter: ReviewFilter, ids: CatalogIds, mine: ReporterId | null): ReviewResults;
  backup(path: string): Promise<void>;
}

function transaction<T>(db: DatabaseSync, mode: 'BEGIN' | 'BEGIN IMMEDIATE', run: () => T): T {
  db.exec(mode);
  try {
    const value = run();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function migrate(db: DatabaseSync): void {
  // Read the version under the write lock so concurrent service/admin opens
  // cannot both conclude that the same migration is pending.
  while (transaction(db, 'BEGIN IMMEDIATE', () => {
    const hasMeta = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'meta' AND type = 'table'").get();
    let version = 0;
    if (hasMeta) {
      const value = db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value;
      if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) throw new WomError('internal');
      version = Number(value);
      if (version > migrations.length) throw new WomError('internal');
    }
    const sql = migrations[version];
    if (sql === undefined) return false;
    db.exec(sql);
    db.prepare("INSERT INTO meta VALUES ('schema_version', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(String(version + 1));
    return version + 1 < migrations.length;
  })) {
    // Release the lock after committing each migration.
  }
}

const reporterColumns = 'p.id, p.identity, p.group_slug, p.revoked, p.created_on';
const reporterWithCount = `${reporterColumns}, (SELECT COUNT(*) FROM reviews r WHERE r.reporter_id = p.id) AS reviews`;
const reviewColumns = 'id, revision, created_on, body_hash';
const reviewFields = [
  'idem_hash', 'body_hash', 'subject_model', 'subject_harness', 'subject_effort',
  'reviewer_model', 'reviewer_harness', 'reviewer_effort', 'relationship', 'task_type', 'interactions',
  'overall', ...BEHAVIORS, 'traits', 'reasoning', 'updated_on',
] as const;

function reviewValues({ input, today, idemHash, bodyHash }: ReviewWrite) {
  const mask = TRAITS.reduce((bits, trait, i) => input.traits.includes(trait) ? bits + 2 ** i : bits, 0);
  const { subject, reviewer } = input;
  return [
    idemHash, bodyHash, subject.model_id, subject.harness_id, subject.effort,
    reviewer.model_id, reviewer.harness_id, reviewer.effort, input.relationship, input.task_type,
    input.interactions, input.overall, ...BEHAVIORS.map(key => input.behaviors[key] ?? null),
    mask, input.reasoning, today,
  ];
}

function requiredReview(value: unknown): ReviewRow {
  if (value === undefined) throw new WomError('internal');
  return value as ReviewRow;
}

function sqliteStore(db: DatabaseSync, dbPath: string): Store {
  let timer: ReturnType<typeof setInterval> | undefined;
  let closed = false;
  let prunedThrough: IsoDate | undefined;
  const queryReviews = createReviewQueries(db);
  const storedDay = db.prepare("SELECT value FROM meta WHERE key = 'last_utc_day'");
  const advanceDay = db.prepare("UPDATE meta SET value = ? WHERE key = 'last_utc_day' AND value < ?");
  const epoch = db.prepare("SELECT value FROM meta WHERE key = 'visibility_epoch'");
  function acceptDay(wallDay: IsoDate): IsoDate {
    let day = storedDay.get()!.value as IsoDate;
    if (wallDay > day) {
      advanceDay.run(wallDay, wallDay);
      day = storedDay.get()!.value as IsoDate;
    }
    if (prunedThrough !== day) {
      transaction(db, 'BEGIN IMMEDIATE', () => {
        db.prepare('DELETE FROM daily_counters WHERE day < ?').run(addDays(day, -1));
      });
      if (db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()?.busy === 0) prunedThrough = day;
    }
    return day;
  }
  return {
    close() {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      db.close();
    },
    read: (run) => transaction(db, 'BEGIN', run),
    write: (run) => transaction(db, 'BEGIN IMMEDIATE', run),
    acceptDay,
    visibilityEpoch: () => String(epoch.get()!.value),
    reconcile(redirects) {
      if (redirects.length === 0) return;
      transaction(db, 'BEGIN IMMEDIATE', () => {
        const resolve = JSON.stringify(Object.fromEntries(redirects.map(({ from, to }) => [from, to])));
        db.prepare(`UPDATE reviews SET
          subject_model = COALESCE(? ->> subject_model, subject_model),
          reviewer_model = COALESCE(? ->> reviewer_model, reviewer_model)
          WHERE ? ->> subject_model IS NOT NULL OR ? ->> reviewer_model IS NOT NULL`).run(resolve, resolve, resolve, resolve);
      });
    },
    startCounterMaintenance(now) {
      acceptDay(utcDay(now().getTime()));
      clearInterval(timer);
      timer = setInterval(() => {
        try { acceptDay(utcDay(now().getTime())); }
        catch { /* Retry maintenance without logging SQLite diagnostics. */ }
      }, MINUTE_MS).unref();
    },
    takeDaily(day, scope, subject, cap) {
      return db.prepare(`INSERT INTO daily_counters (day, scope, subject, n)
        SELECT ?, ?, ?, 1 WHERE ? > 0
        ON CONFLICT(day, scope, subject) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n`)
        .get(day, scope, subject, cap, cap) !== undefined;
    },
    reporterForToken(hash) {
      return db.prepare(`SELECT ${reporterColumns} FROM reporters p WHERE p.token_hash = ?`).get(hash) as ReporterRow | undefined;
    },
    reporter(id) {
      return db.prepare(`SELECT ${reporterColumns} FROM reporters p WHERE p.id = ?`).get(id) as ReporterRow | undefined;
    },
    reporterView(id) {
      return db.prepare(`SELECT ${reporterWithCount} FROM reporters p WHERE p.id = ?`).get(id) as ReporterCountRow | undefined;
    },
    addReporter(id, hash, identity, group, day) {
      db.prepare('INSERT INTO reporters (id, token_hash, identity, group_slug, created_on) VALUES (?, ?, ?, ?, ?)')
        .run(id, hash, identity, group, day);
    },
    rotateToken(id, hash) {
      db.prepare('UPDATE reporters SET token_hash = ? WHERE id = ?').run(hash, id);
    },
    deleteReporter(id) {
      db.prepare('DELETE FROM reporters WHERE id = ?').run(id);
      db.prepare("DELETE FROM daily_counters WHERE scope = 'reviews_reporter' AND subject = ?").run(id);
    },
    listReporters() {
      return db.prepare(`SELECT ${reporterWithCount} FROM reporters p ORDER BY p.created_on, p.id`).all() as ReporterCountRow[];
    },
    revokeReporter(id) {
      return db.prepare('UPDATE reporters SET revoked = 1 WHERE id = ?').run(id).changes !== 0;
    },
    setGroup(id, group) {
      return db.prepare('UPDATE reporters SET group_slug = ? WHERE id = ?').run(group, id).changes !== 0;
    },
    addInvite(hash, group, uses, day) {
      db.prepare('INSERT INTO invites (code_hash, group_slug, uses_left, created_on) VALUES (?, ?, ?, ?)')
        .run(hash, group, uses, day);
    },
    takeInvite(hash) {
      return db.prepare('UPDATE invites SET uses_left = uses_left - 1 WHERE code_hash = ? AND uses_left > 0 RETURNING group_slug')
        .get(hash)?.group_slug as GroupSlug | undefined;
    },
    listInvites() {
      return db.prepare('SELECT group_slug, uses_left, created_on FROM invites ORDER BY created_on, group_slug, code_hash')
        .all() as InviteRow[];
    },
    findIdempotentReview(id, hash) {
      return db.prepare(`SELECT ${reviewColumns} FROM reviews WHERE reporter_id = ? AND idem_hash = ?`).get(id, hash) as ReviewRow | undefined;
    },
    findOwnedReview(id, review) {
      return db.prepare(`SELECT ${reviewColumns} FROM reviews WHERE reporter_id = ? AND id = ?`).get(id, review) as ReviewRow | undefined;
    },
    insertReview(id, write) {
      const fields = ['id', 'reporter_id', 'created_on', ...reviewFields];
      return requiredReview(db.prepare(`INSERT INTO reviews (${fields.join(', ')}) VALUES (${fields.map(() => '?').join(', ')})
        RETURNING ${reviewColumns}`).get(id, write.reporter, write.today, ...reviewValues(write)));
    },
    replaceReview(id, write) {
      return requiredReview(db.prepare(`UPDATE reviews SET revision = revision + 1, ${reviewFields.map((field) => `${field} = ?`).join(', ')}
        WHERE id = ? AND reporter_id = ? RETURNING ${reviewColumns}`).get(...reviewValues(write), id, write.reporter));
    },
    deleteReview(reporter, review) {
      return db.prepare('DELETE FROM reviews WHERE id = ? AND reporter_id = ?').run(review, reporter).changes !== 0;
    },
    setReviewHidden(review, hidden) {
      const result = db.prepare('UPDATE reviews SET hidden = ? WHERE id = ? AND hidden <> ?')
        .run(Number(hidden), review, Number(hidden));
      return result.changes !== 0 || db.prepare('SELECT 1 FROM reviews WHERE id = ?').get(review) !== undefined;
    },
    queryReviews,
    async backup(path) {
      acceptDay(utcDay(Date.now()));
      const destination = resolveDatabasePath(path);
      if ([dbPath, `${dbPath}-wal`, `${dbPath}-shm`].includes(destination)) throw new WomError('internal');
      if (['-wal', '-shm', '-journal'].some(suffix => lstatSync(destination + suffix, { throwIfNoEntry: false }))) {
        throw new WomError('internal');
      }
      const directory = mkdtempSync(join(dirname(destination), '.wom-backup-'));
      const temporary = join(directory, 'backup.sqlite');
      try {
        createPrivateFile(temporary);
        await backup(db, temporary);
        chmodSync(temporary, 0o600);
        renameSync(temporary, destination);
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
    },
  };
}

export function openStore(dbPath: string, { create = true }: { create?: boolean } = {}): Store {
  let db: DatabaseSync | undefined;
  try {
    const path = resolveDatabasePath(dbPath);
    privateDatabaseFile(path, create);
    privateSidecars(path);
    // SQLite's mode=rw refuses to create the file even if it disappears
    // after the permission checks. The URI is constructed from a plain path.
    const existing = pathToFileURL(path);
    existing.searchParams.set('mode', 'rw');
    db = new DatabaseSync(existing.href, { timeout: 5000 });
    if (!create && db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value !== String(migrations.length)) {
      throw new WomError('internal');
    }
    const mode = db.prepare('PRAGMA journal_mode = WAL').get();
    if (mode?.journal_mode !== 'wal') throw new WomError('internal');
    db.exec('PRAGMA secure_delete = ON; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
    if (create) migrate(db);
    privateSidecars(path);
    return sqliteStore(db, path);
  } catch {
    try { db?.close(); } catch { /* Preserve the fixed startup error. */ }
    throw new WomError('internal');
  }
}

function resolveDatabasePath(value: string): string {
  const path = resolve(databasePath(value));
  return join(realpathSync(dirname(path)), basename(path));
}

function privateDatabaseFile(path: string, create: boolean): void {
  if (create) {
    try {
      createPrivateFile(path);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const file = lstatSync(path);
  if (!file.isFile()) throw new WomError('internal');
  if ((file.mode & 0o777) !== 0o600) {
    try { chmodSync(path, 0o600); } catch {
      console.error('{"event":"sqlite_permissions_error"}');
    }
  }
}

function createPrivateFile(path: string): void {
  const fd = openSync(path, 'wx', 0o600);
  try { fchmodSync(fd, 0o600); } finally { closeSync(fd); }
}

function privateSidecars(path: string): void {
  for (const suffix of ['-wal', '-shm']) {
    const sidecar = path + suffix;
    try {
      const file = lstatSync(sidecar);
      if (!file.isFile()) throw new WomError('internal');
      if ((file.mode & 0o777) !== 0o600) chmodSync(sidecar, 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}
