import { CORE_PROTOCOL_VERSION } from '@wewant-memory/shared';
import { createLogger } from '@wewant-memory/shared/logging';
import type {
  ClockPort,
  EmbeddingPort,
  GitPort,
  MigrationResult,
  ModelPort,
  RuntimeSecurityPort,
  StoragePort,
} from '../ports';
import { startCoreIpcServer } from './core-ipc-server';
import {
  createPipeName,
  ensureInstallToken,
  removeRuntimeDescriptor,
  writeRuntimeDescriptor,
} from './core-runtime-files';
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
  runtimeDir: string;
  runtimeSecurity: RuntimeSecurityPort;
  logger?: CoreLogger;
}

export interface CoreRuntime {
  readonly state: CoreState;
  readonly ports: CoreRuntimePorts;
  readonly settings: SettingsService;
  stop(): Promise<void>;
}

interface RuntimeBoundary {
  close(): Promise<void>;
}

async function startRuntimeBoundary(
  runtimeDir: string,
  schemaVersion: string,
  security: RuntimeSecurityPort,
): Promise<RuntimeBoundary> {
  const token = await ensureInstallToken(runtimeDir, security);
  const pipeName = createPipeName();
  const ipcServer = await startCoreIpcServer({
    pipeName,
    token,
    protocolVersion: CORE_PROTOCOL_VERSION,
    pid: process.pid,
    schemaVersion,
    security,
  });
  try {
    await writeRuntimeDescriptor(
      runtimeDir,
      {
        pipeName,
        pid: process.pid,
        token,
        protocolVersion: CORE_PROTOCOL_VERSION,
      },
      security,
    );
  } catch (error) {
    await ipcServer.close();
    throw error;
  }
  const expected = { pid: process.pid, token };
  return {
    async close() {
      try {
        await ipcServer.close();
      } finally {
        await removeRuntimeDescriptor(runtimeDir, expected);
      }
    },
  };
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
  const { storage, clock, git, model, embedding, runtimeDir, runtimeSecurity } = options;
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

  let boundary: RuntimeBoundary;
  try {
    boundary = await startRuntimeBoundary(runtimeDir, schemaVersion, runtimeSecurity);
  } catch (error) {
    return failStart(error, storage, logger);
  }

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
        await boundary.close();
        await writeQueue.drain();
        await storage.close();
        state = 'stopped';
        logger.info({ event: 'core.stopped' }, 'core stopped');
      })();
      return stopPromise;
    },
  };
}
