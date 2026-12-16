import Database from 'better-sqlite3';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SettingRecord } from '@wewant-memory/core';
import { createSqliteStorage } from '../src/index';
import { defaultSqliteMigrations, type SqliteMigration } from '../src/sqlite/migrations';

const fixedTimestamp = '2026-12-16T08:00:00.000Z' as const;

function makeSetting(key: string, value: string): SettingRecord {
  return { key, value, updatedAt: fixedTimestamp };
}

function listTables(databasePath: string): string[] {
  const db = new Database(databasePath, { readonly: true });
  try {
    const rows = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all() as { name: string }[];
    return rows.map((row) => row.name);
  } finally {
    db.close();
  }
}

const dataDirs: string[] = [];

function makeDataDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wewant-memory-sqlite-'));
  dataDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dataDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('SQLite 存储 adapter', () => {
  it('首次迁移只创建迁移记录表与最小键值设置表，并支持设置读写', async () => {
    const dataDir = makeDataDir();
    const storage = createSqliteStorage({ dataDir });

    const result = await storage.migrate();
    expect(result).toEqual({ applied: ['001_initial'], backupPath: null });
    await expect(storage.getSchemaVersion()).resolves.toBe('001_initial');
    expect(listTables(storage.databasePath)).toEqual([
      'kysely_migration',
      'kysely_migration_lock',
      'setting',
    ]);

    await expect(storage.getSetting('theme')).resolves.toBeUndefined();
    await expect(storage.listSettings()).resolves.toEqual([]);

    await storage.withWriteTransaction((tx) => {
      tx.setSetting(makeSetting('theme', 'dark'));
      tx.setSetting(makeSetting('language', 'zh-CN'));
    });

    await expect(storage.getSetting('theme')).resolves.toEqual(makeSetting('theme', 'dark'));
    await expect(storage.listSettings()).resolves.toEqual([
      makeSetting('language', 'zh-CN'),
      makeSetting('theme', 'dark'),
    ]);

    const deleted = await storage.withWriteTransaction((tx) => tx.deleteSetting('theme'));
    expect(deleted).toBe(true);
    await expect(storage.getSetting('theme')).resolves.toBeUndefined();

    const deletedAgain = await storage.withWriteTransaction((tx) => tx.deleteSetting('theme'));
    expect(deletedAgain).toBe(false);

    await storage.close();
    await expect(storage.listSettings()).rejects.toThrow(/closed/);
    await expect(storage.getSchemaVersion()).rejects.toThrow(/closed/);
    await storage.close();
  });

  it('重复迁移幂等且已有数据库无待迁移时不产生备份', async () => {
    const dataDir = makeDataDir();
    const first = createSqliteStorage({ dataDir });
    await first.migrate();
    await first.withWriteTransaction((tx) => {
      tx.setSetting(makeSetting('theme', 'dark'));
    });
    await first.close();

    const second = createSqliteStorage({ dataDir });
    const result = await second.migrate();
    expect(result).toEqual({ applied: [], backupPath: null });
    await expect(second.getSetting('theme')).resolves.toEqual(makeSetting('theme', 'dark'));
    await second.close();
  });

  it('已有数据库执行新迁移前自动生成可恢复备份并保留原数据', async () => {
    const dataDir = makeDataDir();
    const first = createSqliteStorage({ dataDir });
    await first.migrate();
    await first.withWriteTransaction((tx) => {
      tx.setSetting(makeSetting('theme', 'solarized'));
    });
    await first.close();

    const extraMigration: SqliteMigration = {
      name: '002_probe',
      up: async (db) => {
        await db.schema
          .createTable('migration_probe')
          .addColumn('id', 'text', (col) => col.primaryKey())
          .execute();
      },
    };

    const upgraded = createSqliteStorage({
      dataDir,
      clock: { now: () => new Date('2026-12-16T09:30:00.000Z') },
      migrations: [...defaultSqliteMigrations, extraMigration],
    });
    const result = await upgraded.migrate();

    expect(result.applied).toEqual(['002_probe']);
    expect(result.backupPath).not.toBeNull();
    expect(result.backupPath).toContain('backups');
    expect(existsSync(result.backupPath ?? '')).toBe(true);

    const backup = new Database(result.backupPath ?? '', { readonly: true });
    try {
      const row = backup.prepare('SELECT value FROM setting WHERE key = ?').get('theme') as
        { value: string } | undefined;
      expect(row?.value).toBe('solarized');
      const backupTables = backup
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as { name: string }[];
      expect(backupTables.map((entry) => entry.name)).not.toContain('migration_probe');
    } finally {
      backup.close();
    }

    await expect(upgraded.getSetting('theme')).resolves.toEqual(makeSetting('theme', 'solarized'));
    expect(listTables(upgraded.databasePath)).toContain('migration_probe');

    const repeated = await upgraded.migrate();
    expect(repeated).toEqual({ applied: [], backupPath: null });
    await upgraded.close();
  });

  it('启用 WAL 与 busy_timeout=10000', async () => {
    const dataDir = makeDataDir();
    const storage = createSqliteStorage({ dataDir });
    await storage.migrate();

    expect(storage.getConnectionInfo()).toEqual({ journalMode: 'wal', busyTimeoutMs: 10000 });

    const observer = new Database(storage.databasePath, { readonly: true });
    try {
      const journalMode = observer.pragma('journal_mode', { simple: true }) as string;
      expect(journalMode.toLowerCase()).toBe('wal');
    } finally {
      observer.close();
    }
    await storage.close();
  });

  it('写事务在回调开始前已通过 BEGIN IMMEDIATE 取得写锁', async () => {
    const dataDir = makeDataDir();
    const storage = createSqliteStorage({ dataDir });
    await storage.migrate();

    const spectator = new Database(storage.databasePath);
    spectator.pragma('busy_timeout = 0');
    try {
      const spectatorWrite = await storage.withWriteTransaction((tx) => {
        expect(() => spectator.exec('BEGIN IMMEDIATE')).toThrow(/database is locked/i);
        tx.setSetting(makeSetting('theme', 'dark'));
        return true;
      });
      expect(spectatorWrite).toBe(true);
    } finally {
      spectator.close();
    }

    await storage.close();
  });

  it('拒绝编号早于已应用迁移的待迁移项且不生成备份', async () => {
    const dataDir = makeDataDir();
    const second: SqliteMigration = {
      name: '002_probe',
      up: async (db) => {
        await db.schema
          .createTable('probe')
          .addColumn('id', 'text', (col) => col.primaryKey())
          .execute();
      },
    };
    const first = createSqliteStorage({ dataDir, migrations: [second] });
    await first.migrate();
    await first.close();

    const backwards = createSqliteStorage({ dataDir });
    await expect(backwards.migrate()).rejects.toThrow(/001_initial/);
    expect(existsSync(join(dataDir, 'backups'))).toBe(false);
    await backwards.close();
  });

  it('拒绝非前向编号或重复的迁移名', () => {
    const dataDir = makeDataDir();
    const noDown: SqliteMigration = {
      name: '1_bad_prefix',
      up: () => Promise.resolve(),
    };
    expect(() =>
      createSqliteStorage({ dataDir, migrations: [...defaultSqliteMigrations, noDown] }),
    ).toThrow(/001_initial/);

    const duplicate: SqliteMigration = {
      name: '001_initial',
      up: () => Promise.resolve(),
    };
    expect(() =>
      createSqliteStorage({ dataDir, migrations: [...defaultSqliteMigrations, duplicate] }),
    ).toThrow(/001_initial/);
  });
});
