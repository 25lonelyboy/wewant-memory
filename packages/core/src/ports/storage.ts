import type { UtcIsoTimestamp } from '@wewant-memory/shared';

export interface SettingRecord {
  key: string;
  value: string;
  updatedAt: UtcIsoTimestamp;
}

export interface StorageTransaction {
  getSetting(key: string): SettingRecord | undefined;
  listSettings(): SettingRecord[];
  setSetting(record: SettingRecord): void;
  deleteSetting(key: string): boolean;
}

export interface MigrationResult {
  applied: readonly string[];
  backupPath: string | null;
}

export interface StoragePort {
  migrate(): Promise<MigrationResult>;
  getSchemaVersion(): Promise<string>;
  getSetting(key: string): Promise<SettingRecord | undefined>;
  listSettings(): Promise<readonly SettingRecord[]>;
  withWriteTransaction<T>(operation: (transaction: StorageTransaction) => T): Promise<T>;
  close(): Promise<void>;
}
