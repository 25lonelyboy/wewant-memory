import {
  createGitCliAdapter,
  createRuntimeSecurity,
  createSqliteStorage,
} from '@wewant-memory/adapters';
import { startCore, type CoreLogger, type CoreRuntime } from '@wewant-memory/core';
import { startIpcBoundary, type IpcBoundary } from '@wewant-memory/ipc';
import { createFakeEmbedding, createFakeModel, createManualClock } from './fixtures';

export interface CoreHostOptions {
  runtimeDir: string;
  logger?: CoreLogger;
}

export interface CoreHost {
  readonly runtime: CoreRuntime;
  readonly boundary: IpcBoundary;
  readonly runtimeDir: string;
  stop(): Promise<void>;
}

export async function startCoreHost(options: CoreHostOptions): Promise<CoreHost> {
  const clock = createManualClock('2026-12-16T08:00:00.000Z');
  const storage = createSqliteStorage({ dataDir: options.runtimeDir, clock });
  const runtime = await startCore({
    storage,
    clock,
    git: createGitCliAdapter(),
    model: createFakeModel(),
    embedding: createFakeEmbedding(),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  });
  let boundary: IpcBoundary;
  try {
    boundary = await startIpcBoundary({
      runtimeDir: options.runtimeDir,
      security: createRuntimeSecurity(),
      operations: runtime.operations,
      eventSource: runtime.events,
    });
  } catch (error) {
    await runtime.stop();
    throw error;
  }
  let stopping: Promise<void> | null = null;
  return {
    runtime,
    boundary,
    runtimeDir: options.runtimeDir,
    stop() {
      stopping ??= (async () => {
        try {
          await boundary.close();
        } finally {
          await runtime.stop();
        }
      })();
      return stopping;
    },
  };
}
