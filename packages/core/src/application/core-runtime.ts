import { createLogger } from '@wewant-memory/shared/logging';
import type {
  ClockPort,
  EmbeddingPort,
  GitPort,
  MigrationResult,
  ModelPort,
  StoragePort,
} from '../ports';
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
  stop(): Promise<void>;
}

export async function startCore(options: CoreRuntimeOptions): Promise<CoreRuntime> {
  const { storage, clock, git, model, embedding } = options;
  const logger = options.logger ?? createLogger();
  logger.info({ event: 'core.starting' }, 'starting core');

  let migration: MigrationResult;
  try {
    migration = await storage.migrate();
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    logger.error({ event: 'core.start_failed', error: errorMessage }, 'core failed to start');
    try {
      await storage.close();
    } catch {
      // 保留迁移失败作为主错误
    }
    throw error;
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

  let state: CoreState = 'ready';
  let stopPromise: Promise<void> | null = null;
  logger.info({ event: 'core.ready' }, 'core ready');

  return {
    get state() {
      return state;
    },
    ports,
    settings,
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
