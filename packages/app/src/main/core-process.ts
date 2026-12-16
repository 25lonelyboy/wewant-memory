import {
  createGitCliAdapter,
  createRuntimeSecurity,
  createSqliteStorage,
} from '@wewant-memory/adapters';
import {
  startCore,
  systemClock,
  type CoreLogger,
  type CoreRuntime,
  type EmbeddingPort,
  type ModelPort,
} from '@wewant-memory/core';
import {
  CORE_PROTOCOL_VERSION,
  createProblemDetails,
  mainToCoreProcessMessageSchema,
  resolveRuntimeDir,
  type CoreProcessToMainMessage,
} from '@wewant-memory/shared';
import { createLogger } from '@wewant-memory/shared/logging';

const parentPort = process.parentPort;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function post(message: CoreProcessToMainMessage): void {
  parentPort.postMessage(message);
}

function createCoreLogger(): CoreLogger {
  const logger = createLogger();
  return {
    info: (bindings, message) => {
      logger.info(bindings, message);
    },
    error: (bindings, message) => {
      logger.error(bindings, message);
    },
  };
}

function unconfiguredModel(): ModelPort {
  return {
    generateText: () =>
      Promise.reject(new Error('Model provider is not configured during skeleton phase')),
  };
}

function unconfiguredEmbedding(): EmbeddingPort {
  return {
    embed: () =>
      Promise.reject(new Error('Embedding provider is not configured during skeleton phase')),
  };
}

async function start(): Promise<CoreRuntime> {
  const runtimeDir = resolveRuntimeDir(process.env);
  const storage = createSqliteStorage({ dataDir: runtimeDir, clock: systemClock });
  const runtime = await startCore({
    storage,
    clock: systemClock,
    git: createGitCliAdapter(),
    model: unconfiguredModel(),
    embedding: unconfiguredEmbedding(),
    runtimeDir,
    runtimeSecurity: createRuntimeSecurity(),
    logger: createCoreLogger(),
  });
  const schemaVersion = await storage.getSchemaVersion();
  post({
    type: 'ready',
    status: {
      pid: process.pid,
      protocolVersion: CORE_PROTOCOL_VERSION,
      schemaVersion,
    },
  });
  return runtime;
}

async function main(): Promise<void> {
  let runtime: CoreRuntime;
  try {
    runtime = await start();
  } catch (error) {
    post({
      type: 'failed',
      error: createProblemDetails({
        status: 500,
        code: 'core.start_failed',
        title: 'Core failed to start',
        detail: messageOf(error),
      }),
    });
    process.exitCode = 1;
    return;
  }

  parentPort.on('message', (event) => {
    if (!mainToCoreProcessMessageSchema.safeParse(event.data).success) {
      return;
    }
    runtime
      .stop()
      .then(() => {
        post({ type: 'stopped' });
        process.exit(0);
      })
      .catch((error: unknown) => {
        post({
          type: 'failed',
          error: createProblemDetails({
            status: 500,
            code: 'core.stop_failed',
            title: 'Core failed to stop',
            detail: messageOf(error),
          }),
        });
        process.exit(1);
      });
  });
}

void main();
