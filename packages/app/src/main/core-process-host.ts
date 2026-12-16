import { utilityProcess, type UtilityProcess } from 'electron';
import {
  coreProcessToMainMessageSchema,
  createProblemDetails,
  type CoreStatus,
  type MainToCoreProcessMessage,
} from '@wewant-memory/shared';

const STOP_TIMEOUT_MS = 5000;

export interface CoreProcessHostOptions {
  entryPath: string;
  runtimeDir: string;
}

export interface CoreProcessHost {
  readonly status: CoreStatus;
  readonly started: Promise<void>;
  stop(): Promise<void>;
}

function childEnv(runtimeDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  env['WEWANT_MEMORY_RUNTIME_DIR'] = runtimeDir;
  return env;
}

function startFailure(code: string, title: string, detail: string) {
  return createProblemDetails({
    status: 500,
    code,
    title,
    detail,
  });
}

export function startCoreProcess(options: CoreProcessHostOptions): CoreProcessHost {
  const child: UtilityProcess = utilityProcess.fork(options.entryPath, [], {
    env: childEnv(options.runtimeDir),
    serviceName: 'wewant-memory-core',
  });

  let status: CoreStatus = { state: 'starting' };
  let spawned = false;
  let exited = false;
  let stopRequested = false;
  let resolveStarted: (() => void) | null = null;
  const started = new Promise<void>((resolve) => {
    resolveStarted = resolve;
  });

  const finishStart = (): void => {
    resolveStarted?.();
    resolveStarted = null;
  };

  child.once('spawn', () => {
    spawned = true;
  });

  child.on('message', (raw: unknown) => {
    const parsed = coreProcessToMainMessageSchema.safeParse(raw);
    if (!parsed.success) {
      return;
    }
    const message = parsed.data;
    switch (message.type) {
      case 'ready':
        status = { state: 'ready', ...message.status };
        finishStart();
        break;
      case 'failed':
        status = { state: 'failed', error: message.error };
        finishStart();
        break;
      case 'stopped':
        break;
    }
  });

  child.on('exit', (code: number) => {
    exited = true;
    if (status.state === 'starting') {
      status = {
        state: 'failed',
        error: startFailure(
          'core.start_failed',
          'Core failed to start',
          `Core process exited before reporting ready (exit code ${String(code)})`,
        ),
      };
      finishStart();
    } else if (status.state === 'ready' && !stopRequested) {
      status = {
        state: 'failed',
        error: startFailure(
          'core.unexpected_exit',
          'Core stopped unexpectedly',
          `Core process exited with code ${String(code)}`,
        ),
      };
    }
  });

  return {
    get status() {
      return status;
    },
    started,
    async stop() {
      if (exited) {
        return;
      }
      stopRequested = true;
      const stopMessage: MainToCoreProcessMessage = { type: 'stop' };
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = (): void => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          child.kill();
          finish();
        }, STOP_TIMEOUT_MS);
        child.once('exit', finish);
        const sendStop = (): void => {
          if (exited) {
            finish();
            return;
          }
          child.postMessage(stopMessage);
        };
        if (spawned) {
          sendStop();
        } else {
          child.once('spawn', sendStop);
        }
      });
    },
  };
}
