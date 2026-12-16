import Database from 'better-sqlite3';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Kysely, SqliteDialect } from 'kysely';
import { Migrator, type Migration, type MigrationProvider } from 'kysely/migration';
import { utcIsoTimestampSchema } from '@wewant-memory/shared';
import {
  systemClock,
  type ClockPort,
  type MigrationResult,
  type SettingRecord,
  type StoragePort,
  type StorageTransaction,
} from '@wewant-memory/core';
import {
  defaultSqliteMigrations,
  validateMigrations,
  type DatabaseSchema,
  type SqliteMigration,
} from './migrations';

const DEFAULT_DATABASE_FILE_NAME = 'wewant-memory.sqlite';
const BUSY_TIMEOUT_MS = 10_000;

interface SettingRow {
  key: string;
  value: string;
  updated_at: string;
}

interface SettingStatements {
  selectOne: Database.Statement<[string], SettingRow>;
  selectAll: Database.Statement<[], SettingRow>;
  upsert: Database.Statement<[string, string, string]>;
  remove: Database.Statement<[string]>;
}

export interface SqliteStorageOptions {
  dataDir: string;
  clock?: ClockPort;
  migrations?: readonly SqliteMigration[];
}

export interface ConnectionInfo {
  journalMode: string;
  busyTimeoutMs: number;
}

export interface SqliteStorage extends StoragePort {
  readonly databasePath: string;
  getConnectionInfo(): ConnectionInfo;
}

function asPromise<T>(operation: () => T): Promise<T> {
  try {
    return Promise.resolve(operation());
  } catch (error) {
    return Promise.reject(
      error instanceof Error
        ? error
        : new Error('Unexpected SQLite storage error', { cause: error }),
    );
  }
}

function mapSettingRow(row: SettingRow): SettingRecord {
  return {
    key: row.key,
    value: row.value,
    updatedAt: utcIsoTimestampSchema.parse(row.updated_at),
  };
}

function toMigrationMap(migrations: readonly SqliteMigration[]): Record<string, Migration> {
  const entries: [string, Migration][] = migrations.map((migration) => [
    migration.name,
    {
      up: async (db) => {
        await migration.up(db as Kysely<DatabaseSchema>);
      },
    },
  ]);
  return Object.fromEntries(entries);
}

function migrationProvider(migrations: readonly SqliteMigration[]): MigrationProvider {
  const map = toMigrationMap(migrations);
  return { getMigrations: () => Promise.resolve(map) };
}

function readAppliedMigrationNames(database: Database.Database): string[] {
  const migrationTable = database
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'kysely_migration'")
    .get();
  if (migrationTable === undefined) {
    return [];
  }
  const rows = database.prepare('SELECT name FROM kysely_migration').all() as { name: string }[];
  return rows.map((row) => row.name);
}

function migrationNumber(name: string): number {
  return Number.parseInt(name.slice(0, 3), 10);
}

function assertForwardMigrations(
  migrations: readonly SqliteMigration[],
  appliedNames: ReadonlySet<string>,
  pendingNames: ReadonlySet<string>,
): void {
  const appliedNumbers = [...appliedNames]
    .filter((name) => /^\d{3}_/.test(name))
    .map(migrationNumber);
  if (appliedNumbers.length === 0) {
    return;
  }
  const maxApplied = Math.max(...appliedNumbers);
  for (const migration of migrations) {
    if (!pendingNames.has(migration.name)) {
      continue;
    }
    if (migrationNumber(migration.name) <= maxApplied) {
      throw new Error(
        `SQLite migration "${migration.name}" must be numbered after applied migrations`,
      );
    }
  }
}

function resolveBackupPath(dataDir: string, databaseFileName: string, clock: ClockPort): string {
  const backupDir = join(dataDir, 'backups');
  mkdirSync(backupDir, { recursive: true });
  const timestamp = clock.now().toISOString().replace(/[:.]/g, '-');
  const baseName = databaseFileName.replace(/\.sqlite$/i, '');
  let candidate = join(backupDir, `${baseName}-${timestamp}.sqlite`);
  let sequence = 1;
  while (existsSync(candidate)) {
    candidate = join(backupDir, `${baseName}-${timestamp}-${String(sequence)}.sqlite`);
    sequence += 1;
  }
  return candidate;
}

class SqliteStorageImpl implements SqliteStorage {
  readonly databasePath: string;
  private readonly raw: Database.Database;
  private readonly kysely: Kysely<DatabaseSchema>;
  private readonly migrations: readonly SqliteMigration[];
  private readonly clock: ClockPort;
  private readonly dataDir: string;
  private readonly existedBeforeOpen: boolean;
  private statements: SettingStatements | null = null;
  private closed = false;

  constructor(options: SqliteStorageOptions) {
    this.dataDir = options.dataDir;
    mkdirSync(this.dataDir, { recursive: true });
    this.databasePath = join(this.dataDir, DEFAULT_DATABASE_FILE_NAME);
    this.existedBeforeOpen = existsSync(this.databasePath) && statSync(this.databasePath).size > 0;
    this.migrations = validateMigrations(options.migrations ?? defaultSqliteMigrations);
    this.clock = options.clock ?? systemClock;

    this.raw = new Database(this.databasePath);
    this.raw.pragma('journal_mode = WAL');
    this.raw.pragma(`busy_timeout = ${String(BUSY_TIMEOUT_MS)}`);
    this.kysely = new Kysely<DatabaseSchema>({
      dialect: new SqliteDialect({ database: this.raw }),
    });
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new Error('SQLite storage is closed');
    }
  }

  private getStatements(): SettingStatements {
    return (this.statements ??= {
      selectOne: this.raw.prepare<[string], SettingRow>(
        'SELECT key, value, updated_at FROM setting WHERE key = ?',
      ),
      selectAll: this.raw.prepare<[], SettingRow>(
        'SELECT key, value, updated_at FROM setting ORDER BY key ASC',
      ),
      upsert: this.raw.prepare<[string, string, string]>(
        `INSERT INTO setting (key, value, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      ),
      remove: this.raw.prepare<[string]>('DELETE FROM setting WHERE key = ?'),
    });
  }

  private transactionAdapter(): StorageTransaction {
    const statements = this.getStatements();
    return {
      getSetting: (key) => {
        const row = statements.selectOne.get(key);
        return row === undefined ? undefined : mapSettingRow(row);
      },
      listSettings: () => statements.selectAll.all().map(mapSettingRow),
      setSetting: (record) => {
        const updatedAt = utcIsoTimestampSchema.parse(record.updatedAt);
        statements.upsert.run(record.key, record.value, updatedAt);
      },
      deleteSetting: (key) => statements.remove.run(key).changes > 0,
    };
  }

  getConnectionInfo(): ConnectionInfo {
    this.assertOpen();
    const journalMode = String(this.raw.pragma('journal_mode', { simple: true }));
    const busyTimeoutMs = Number(this.raw.pragma('busy_timeout', { simple: true }));
    return { journalMode: journalMode.toLowerCase(), busyTimeoutMs };
  }

  async migrate(): Promise<MigrationResult> {
    this.assertOpen();
    const appliedNames = new Set(readAppliedMigrationNames(this.raw));
    const pendingNames = new Set(
      this.migrations.map((migration) => migration.name).filter((name) => !appliedNames.has(name)),
    );
    assertForwardMigrations(this.migrations, appliedNames, pendingNames);

    let backupPath: string | null = null;
    if (pendingNames.size > 0 && this.existedBeforeOpen) {
      backupPath = resolveBackupPath(this.dataDir, DEFAULT_DATABASE_FILE_NAME, this.clock);
      await this.raw.backup(backupPath);
    }

    const migrator = new Migrator({
      db: this.kysely,
      provider: migrationProvider(this.migrations),
    });
    const { error, results } = await migrator.migrateToLatest();
    if (error !== undefined) {
      throw error instanceof Error ? error : new Error('SQLite migration failed', { cause: error });
    }

    const applied = (results ?? [])
      .filter((result) => result.direction === 'Up' && result.status === 'Success')
      .map((result) => result.migrationName);
    return { applied, backupPath };
  }

  getSchemaVersion(): Promise<string> {
    return asPromise(() => {
      this.assertOpen();
      const row = this.raw
        .prepare('SELECT name FROM kysely_migration ORDER BY name DESC LIMIT 1')
        .get() as { name: string } | undefined;
      if (row === undefined) {
        throw new Error('No SQLite migrations have been applied');
      }
      return row.name;
    });
  }

  getSetting(key: string): Promise<SettingRecord | undefined> {
    return asPromise(() => {
      this.assertOpen();
      return this.transactionAdapter().getSetting(key);
    });
  }

  listSettings(): Promise<readonly SettingRecord[]> {
    return asPromise(() => {
      this.assertOpen();
      return this.transactionAdapter().listSettings();
    });
  }

  withWriteTransaction<T>(operation: (transaction: StorageTransaction) => T): Promise<T> {
    return asPromise(() => {
      this.assertOpen();
      const run = this.raw.transaction((transaction: StorageTransaction) => {
        const result = operation(transaction);
        if (result instanceof Promise) {
          throw new Error('SQLite write transaction callback must be synchronous');
        }
        return result;
      });
      return run.immediate(this.transactionAdapter());
    });
  }

  close(): Promise<void> {
    return asPromise(() => {
      if (this.closed) {
        return;
      }
      this.closed = true;
      if (this.raw.open) {
        this.raw.close();
      }
    });
  }
}

export function createSqliteStorage(options: SqliteStorageOptions): SqliteStorage {
  return new SqliteStorageImpl(options);
}
