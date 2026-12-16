import { describe, expect, it } from 'vitest';
import {
  SettingsService,
  WriteQueue,
  type ClockPort,
  type MigrationResult,
  type SettingRecord,
  type StoragePort,
  type StorageTransaction,
} from '../src/index';

class MemoryStorage implements StoragePort {
  readonly records = new Map<string, SettingRecord>();
  activeWrites = 0;
  maxActiveWrites = 0;

  migrate(): Promise<MigrationResult> {
    return Promise.resolve({ applied: [], backupPath: null });
  }

  getSchemaVersion(): Promise<string> {
    return Promise.resolve('001_initial');
  }

  getSetting(key: string): Promise<SettingRecord | undefined> {
    return Promise.resolve(this.records.get(key));
  }

  listSettings(): Promise<readonly SettingRecord[]> {
    return Promise.resolve(
      [...this.records.values()].sort((left, right) => left.key.localeCompare(right.key)),
    );
  }

  async withWriteTransaction<T>(operation: (transaction: StorageTransaction) => T): Promise<T> {
    this.activeWrites += 1;
    this.maxActiveWrites = Math.max(this.maxActiveWrites, this.activeWrites);
    await new Promise((resolve) => setTimeout(resolve, 5));
    try {
      const records = this.records;
      const transaction: StorageTransaction = {
        getSetting: (key) => records.get(key),
        listSettings: () =>
          [...records.values()].sort((left, right) => left.key.localeCompare(right.key)),
        setSetting: (record) => {
          records.set(record.key, record);
        },
        deleteSetting: (key) => records.delete(key),
      };
      return operation(transaction);
    } finally {
      this.activeWrites -= 1;
    }
  }

  close(): Promise<void> {
    return Promise.resolve();
  }
}

function fixedClock(iso: string): ClockPort {
  return { now: () => new Date(iso) };
}

describe('SettingsService', () => {
  it('使用注入时钟生成 updatedAt 并支持读写与删除', async () => {
    const storage = new MemoryStorage();
    let current = new Date('2026-12-16T08:00:00.000Z');
    const clock: ClockPort = { now: () => current };
    const settings = new SettingsService({ storage, clock, writeQueue: new WriteQueue() });

    const first = await settings.set('theme', 'dark');
    expect(first).toEqual({
      key: 'theme',
      value: 'dark',
      updatedAt: '2026-12-16T08:00:00.000Z',
    });
    await expect(settings.get('theme')).resolves.toEqual(first);

    current = new Date('2026-12-16T09:15:30.500Z');
    const updated = await settings.set('theme', 'light');
    expect(updated.updatedAt).toBe('2026-12-16T09:15:30.500Z');
    await expect(settings.get('theme')).resolves.toEqual(updated);

    await settings.set('language', 'zh-CN');
    await expect(settings.list()).resolves.toEqual([
      { key: 'language', value: 'zh-CN', updatedAt: '2026-12-16T09:15:30.500Z' },
      updated,
    ]);

    await expect(settings.delete('theme')).resolves.toBe(true);
    await expect(settings.get('theme')).resolves.toBeUndefined();
    await expect(settings.delete('theme')).resolves.toBe(false);
  });

  it('并发写入经单一写队列串行且不丢失', async () => {
    const storage = new MemoryStorage();
    const settings = new SettingsService({
      storage,
      clock: fixedClock('2026-12-16T08:00:00.000Z'),
      writeQueue: new WriteQueue(),
    });

    const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
    await Promise.all(keys.map((key) => settings.set(key, `value-${key}`)));

    expect(storage.maxActiveWrites).toBe(1);
    await expect(settings.list()).resolves.toEqual(
      keys.map((key) => ({
        key,
        value: `value-${key}`,
        updatedAt: '2026-12-16T08:00:00.000Z',
      })),
    );
  });
});
