import { createLogger } from '@wewant-memory/shared/logging';
import type {
  ClockPort,
  EmbeddingPort,
  GitPort,
  MigrationResult,
  ModelPort,
  StoragePort,
} from '../ports';
import { createCoreEventHub, type CoreEventHub } from './core-event-hub';
import { createCoreOperationTable, type CoreOperationTable } from './core-operations';
import { SettingsService } from './settings-service';
import { WriteQueue } from './write-queue';

export type CoreState = 'ready' | 'stopped';

export interface CoreLogger {
  info(bindings: Record<string, unknown>, message: string): void;
  error(bindings: Record<string, unknown>, message: string): void;
}

export interface CorePorts {
  storage: StoragePort;
  clock: ClockPort;
  git: GitPort;
  model: ModelPort;
  embedding: EmbeddingPort;
}

export type CoreRuntimePorts = Omit<CorePorts, 'storage'>;

export interface CoreRuntimeOptions extends CorePorts {
  logger?: CoreLogger;
}

export interface CoreRuntime {
  readonly state: CoreState;
  readonly ports: CoreRuntimePorts;
  readonly settings: SettingsService;
  readonly events: CoreEventHub;
  readonly operations: CoreOperationTable;
  stop(): Promise<void>;
}

async function failStart(error: unknown, storage: StoragePort, logger: CoreLogger): Promise<never> {
  const errorMessage = error instanceof Error ? error.message : String(error);
  logger.error({ event: 'core.start_failed', error: errorMessage }, 'core failed to start');
  try {
    await storage.close();
  } catch {
    // 保留启动失败作为主错误
  }
  throw error;
}

export async function startCore(options: CoreRuntimeOptions): Promise<CoreRuntime> {
  const { storage, clock, git, model, embedding } = options;
  const logger = options.logger ?? createLogger();
  logger.info({ event: 'core.starting' }, 'starting core');

  let migration: MigrationResult;
  let schemaVersion: string;
  try {
    migration = await storage.migrate();
    schemaVersion = await storage.getSchemaVersion();
  } catch (error) {
    return failStart(error, storage, logger);
  }

  logger.info(
    {
      event: 'core.migrated',
      appliedMigrations: migration.applied.length,
      backupCreated: migration.backupPath !== null,
    },
    'storage migrated',
  );

  const writeQueue = new WriteQueue();
  const settings = new SettingsService({ storage, clock, writeQueue });
  const ports: CoreRuntimePorts = { clock, git, model, embedding };
  const events = createCoreEventHub();
  const operations = createCoreOperationTable({ pid: process.pid, schemaVersion });

  let state: CoreState = 'ready';
  let stopPromise: Promise<void> | null = null;
  logger.info({ event: 'core.ready' }, 'core ready');

  return {
    get state() {
      return state;
    },
    ports,
    settings,
    events,
    operations,
    stop() {
      stopPromise ??= (async () => {
        logger.info({ event: 'core.stopping' }, 'stopping core');
        await writeQueue.drain();
        await storage.close();
        state = 'stopped';
        logger.info({ event: 'core.stopped' }, 'core stopped');
      })();
      return stopPromise;
    },
  };
}
