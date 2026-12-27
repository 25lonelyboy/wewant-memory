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
  createIpcClient,
  resolveRuntimeDir,
  startIpcBoundary,
  type IpcBoundary,
} from '@wewant-memory/ipc';
import {
  createProblemDetails,
  mainToCoreProcessMessageSchema,
  pingOperation,
  type CorePingResult,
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

interface CoreHost {
  readonly runtime: CoreRuntime;
  readonly boundary: IpcBoundary;
  readonly status: CorePingResult;
}

async function readReadyStatus(boundary: IpcBoundary): Promise<CorePingResult> {
  const client = createIpcClient({ pipeName: boundary.pipeName, token: boundary.token });
  const outcome = await client.invoke(pingOperation, {});
  if (!outcome.ok) {
    throw new Error(outcome.error.detail ?? outcome.error.title);
  }
  return outcome.result;
}

async function startHost(): Promise<CoreHost> {
  const runtimeDir = resolveRuntimeDir(process.env);
  const storage = createSqliteStorage({ dataDir: runtimeDir, clock: systemClock });
  const runtime = await startCore({
    storage,
    clock: systemClock,
    git: createGitCliAdapter(),
    model: unconfiguredModel(),
    embedding: unconfiguredEmbedding(),
    logger: createCoreLogger(),
  });
  let boundary: IpcBoundary | null = null;
  try {
    boundary = await startIpcBoundary({
      runtimeDir,
      security: createRuntimeSecurity(),
      operations: runtime.operations,
      eventSource: runtime.events,
    });
    return { runtime, boundary, status: await readReadyStatus(boundary) };
  } catch (error) {
    if (boundary !== null) {
      try {
        await boundary.close();
      } catch {
        // 保留启动失败作为主错误
      }
    }
    try {
      await runtime.stop();
    } catch {
      // 保留启动失败作为主错误
    }
    throw error;
  }
}

async function stopHost(host: CoreHost): Promise<void> {
  try {
    await host.boundary.close();
  } finally {
    await host.runtime.stop();
  }
}

async function main(): Promise<void> {
  let host: CoreHost;
  try {
    host = await startHost();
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

  post({ type: 'ready', status: host.status });

  parentPort.on('message', (event) => {
    if (!mainToCoreProcessMessageSchema.safeParse(event.data).success) {
      return;
    }
    stopHost(host)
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
