import { toUtcIso } from '@wewant-memory/shared';
import type { ClockPort, SettingRecord, StoragePort } from '../ports';
import type { WriteQueue } from './write-queue';

export interface SettingsServiceOptions {
  storage: StoragePort;
  clock: ClockPort;
  writeQueue: WriteQueue;
}

export class SettingsService {
  private readonly storage: StoragePort;
  private readonly clock: ClockPort;
  private readonly writeQueue: WriteQueue;

  constructor(options: SettingsServiceOptions) {
    this.storage = options.storage;
    this.clock = options.clock;
    this.writeQueue = options.writeQueue;
  }

  async get(key: string): Promise<SettingRecord | undefined> {
    return this.storage.getSetting(key);
  }

  async list(): Promise<readonly SettingRecord[]> {
    return this.storage.listSettings();
  }

  async set(key: string, value: string): Promise<SettingRecord> {
    return this.writeQueue.enqueue(async () => {
      const record: SettingRecord = {
        key,
        value,
        updatedAt: toUtcIso(this.clock.now()),
      };
      await this.storage.withWriteTransaction((transaction) => {
        transaction.setSetting(record);
      });
      return record;
    });
  }

  async delete(key: string): Promise<boolean> {
    return this.writeQueue.enqueue(() =>
      this.storage.withWriteTransaction((transaction) => transaction.deleteSetting(key)),
    );
  }
}
