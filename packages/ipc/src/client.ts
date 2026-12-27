import { connect } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import type { z } from 'zod';
import {
  CORE_IPC_DEFAULT_TIMEOUT_MS,
  CORE_PROTOCOL_VERSION,
  createProblemDetails,
  newUuidV7,
  type CoreEventEnvelope,
  type CoreOperationDefinition,
  type CoreOperationOutcome,
  type ProblemDetails,
} from '@wewant-memory/shared';
import { IPC_ERROR_CODES } from './errors';
import {
  CORE_IPC_EVENTS_SUBSCRIBE_METHOD,
  ipcEventFrameSchema,
  ipcEventSubscribeResultSchema,
  ipcResponseSchema,
  type IpcEventSubscribeResult,
} from './protocol';

export interface IpcClientOptions {
  readonly pipeName: string;
  readonly token: string;
  readonly protocolVersion?: string;
}

export interface IpcInvokeOptions {
  readonly timeoutMs?: number;
  readonly requestId?: string;
}

export interface IpcSubscribeOptions {
  readonly topics?: readonly string[];
  readonly requestId?: string;
  readonly timeoutMs?: number;
}

export interface IpcEventSubscription {
  readonly ready: Promise<CoreOperationOutcome<IpcEventSubscribeResult>>;
  readonly closed: Promise<void>;
  close(): void;
}

export interface IpcClient {
  invoke<Input extends z.ZodType, Output extends z.ZodType>(
    operation: CoreOperationDefinition<Input, Output>,
    params: z.input<Input>,
    options?: IpcInvokeOptions,
  ): Promise<CoreOperationOutcome<z.output<Output>>>;
  subscribe(
    options: IpcSubscribeOptions,
    onEvent: (event: CoreEventEnvelope) => void,
  ): IpcEventSubscription;
}

function invalidResponseProblem(detail: string): ProblemDetails {
  return createProblemDetails({
    status: 502,
    code: IPC_ERROR_CODES.invalidResponse,
    title: 'Invalid core IPC response',
    detail,
  });
}

function errorCodeOf(error: unknown, fallback: string): string {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return fallback;
  }
  const code = error.code;
  return typeof code === 'string' && code.length > 0 ? code : fallback;
}

function invokeOperation<Input extends z.ZodType, Output extends z.ZodType>(
  pipeName: string,
  token: string,
  protocolVersion: string,
  operation: CoreOperationDefinition<Input, Output>,
  params: z.input<Input>,
  invokeOptions: IpcInvokeOptions,
): Promise<CoreOperationOutcome<z.output<Output>>> {
  const timeoutMs = invokeOptions.timeoutMs ?? operation.timeoutMs;
  const requestId = invokeOptions.requestId ?? newUuidV7();
  const maxResponseBytes = operation.maxResponseBytes;

  return new Promise((resolve) => {
    let settled = false;
    let buffer = '';
    const decoder = new StringDecoder('utf8');
    const socket = connect(pipeName);

    const finish = (outcome: CoreOperationOutcome<z.output<Output>>): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timeoutHandle);
      socket.removeAllListeners();
      socket.on('error', () => {
        // 连接销毁后的错误无需再处理
      });
      socket.destroy();
      resolve(outcome);
    };

    const failInvalidResponse = (detail: string): void => {
      finish({ ok: false, error: invalidResponseProblem(detail) });
    };

    const timeoutHandle = setTimeout(() => {
      finish({
        ok: false,
        error: createProblemDetails({
          status: 504,
          code: IPC_ERROR_CODES.coreTimeout,
          title: 'Core IPC request timed out',
          detail: `Core did not respond within ${String(timeoutMs)} ms`,
          context: { timeoutMs },
        }),
      });
    }, timeoutMs);

    socket.on('connect', () => {
      socket.write(
        `${JSON.stringify({
          protocolVersion,
          token,
          method: operation.name,
          requestId,
          params,
        })}\n`,
      );
    });

    socket.on('data', (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      const newlineIndex = buffer.indexOf('\n');
      if (newlineIndex === -1) {
        if (Buffer.byteLength(buffer, 'utf8') > maxResponseBytes) {
          failInvalidResponse('Core IPC response exceeded the size limit');
        }
        return;
      }
      const line = buffer.slice(0, newlineIndex).trim();
      if (line.length === 0) {
        failInvalidResponse('Core IPC response was empty');
        return;
      }
      if (Buffer.byteLength(line, 'utf8') > maxResponseBytes) {
        failInvalidResponse('Core IPC response exceeded the size limit');
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(line);
      } catch {
        failInvalidResponse('Core IPC response was not valid JSON');
        return;
      }
      const parsedResponse = ipcResponseSchema.safeParse(payload);
      if (!parsedResponse.success) {
        failInvalidResponse('Core IPC response did not match the protocol schema');
        return;
      }
      const response = parsedResponse.data;
      if (!response.ok) {
        finish({ ok: false, error: response.error });
        return;
      }
      const parsedResult = operation.output.safeParse(response.result);
      if (!parsedResult.success) {
        failInvalidResponse('Core IPC response did not match the operation output schema');
        return;
      }
      finish({ ok: true, result: parsedResult.data });
    });

    const finishConnectionClosed = (): void => {
      if (buffer.length > 0) {
        failInvalidResponse('Core IPC response ended before a complete line');
        return;
      }
      finish({
        ok: false,
        error: createProblemDetails({
          status: 503,
          code: IPC_ERROR_CODES.coreNotRunning,
          title: 'Core is not running',
          detail: 'Core closed the connection before responding',
          context: { reason: 'connection_closed' },
        }),
      });
    };

    socket.on('end', finishConnectionClosed);
    socket.on('close', finishConnectionClosed);

    socket.on('error', (error: Error) => {
      const reason = errorCodeOf(error, 'connect_failed');
      finish({
        ok: false,
        error: createProblemDetails({
          status: 503,
          code: IPC_ERROR_CODES.coreNotRunning,
          title: 'Core is not running',
          detail: `Unable to reach core over its named pipe (${reason})`,
          context: { reason },
        }),
      });
    });
  });
}

function subscribeToEvents(
  pipeName: string,
  token: string,
  protocolVersion: string,
  subscribeOptions: IpcSubscribeOptions,
  onEvent: (event: CoreEventEnvelope) => void,
): IpcEventSubscription {
  const timeoutMs = subscribeOptions.timeoutMs ?? CORE_IPC_DEFAULT_TIMEOUT_MS;
  const requestId = subscribeOptions.requestId ?? newUuidV7();
  const params =
    subscribeOptions.topics === undefined ? {} : { topics: [...subscribeOptions.topics] };

  let resolveReady!: (outcome: CoreOperationOutcome<IpcEventSubscribeResult>) => void;
  const ready = new Promise<CoreOperationOutcome<IpcEventSubscribeResult>>((resolve) => {
    resolveReady = resolve;
  });
  let resolveClosed!: () => void;
  const closedPromise = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  let readySettled = false;
  let tornDown = false;
  let confirmed = false;
  let buffer = '';
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  const decoder = new StringDecoder('utf8');
  const socket = connect(pipeName);

  const settleReady = (outcome: CoreOperationOutcome<IpcEventSubscribeResult>): void => {
    if (readySettled) {
      return;
    }
    readySettled = true;
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
      timeoutHandle = undefined;
    }
    resolveReady(outcome);
  };

  const teardown = (): void => {
    if (tornDown) {
      return;
    }
    tornDown = true;
    if (timeoutHandle !== undefined) {
      clearTimeout(timeoutHandle);
      timeoutHandle = undefined;
    }
    socket.removeAllListeners();
    socket.on('error', () => {
      // 连接销毁后的错误无需再处理
    });
    socket.destroy();
    resolveClosed();
  };

  const failBeforeConfirm = (problem: ProblemDetails): void => {
    settleReady({ ok: false, error: problem });
    teardown();
  };

  const failInvalidResponse = (detail: string): void => {
    failBeforeConfirm(invalidResponseProblem(detail));
  };

  const handleAckLine = (line: string): void => {
    let payload: unknown;
    try {
      payload = JSON.parse(line);
    } catch {
      failInvalidResponse('Core IPC response was not valid JSON');
      return;
    }
    const parsedResponse = ipcResponseSchema.safeParse(payload);
    if (!parsedResponse.success) {
      failInvalidResponse('Core IPC response did not match the protocol schema');
      return;
    }
    const response = parsedResponse.data;
    if (!response.ok) {
      failBeforeConfirm(response.error);
      return;
    }
    const parsedResult = ipcEventSubscribeResultSchema.safeParse(response.result);
    if (!parsedResult.success) {
      failInvalidResponse('Core IPC subscription confirmation did not match the schema');
      return;
    }
    confirmed = true;
    settleReady({ ok: true, result: parsedResult.data });
  };

  const handleEventLine = (line: string): void => {
    let payload: unknown;
    try {
      payload = JSON.parse(line);
    } catch {
      teardown();
      return;
    }
    const parsedFrame = ipcEventFrameSchema.safeParse(payload);
    if (!parsedFrame.success) {
      teardown();
      return;
    }
    const frame = parsedFrame.data;
    const envelope: CoreEventEnvelope = {
      seq: frame.seq,
      topic: frame.topic,
      data: frame.data,
      ...(frame.projectId === undefined ? {} : { projectId: frame.projectId }),
      ...(frame.runId === undefined ? {} : { runId: frame.runId }),
    };
    onEvent(envelope);
  };

  const processLine = (line: string): boolean => {
    if (line.length === 0) {
      if (confirmed) {
        teardown();
      } else {
        failInvalidResponse('Core IPC response was empty');
      }
      return false;
    }
    if (confirmed) {
      handleEventLine(line);
    } else {
      handleAckLine(line);
    }
    return !tornDown;
  };

  socket.on('connect', () => {
    socket.write(
      `${JSON.stringify({
        protocolVersion,
        token,
        method: CORE_IPC_EVENTS_SUBSCRIBE_METHOD,
        requestId,
        params,
      })}\n`,
    );
  });

  socket.on('data', (chunk: Buffer) => {
    if (tornDown) {
      return;
    }
    buffer += decoder.write(chunk);
    let newlineIndex = buffer.indexOf('\n');
    while (newlineIndex !== -1) {
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (!processLine(line)) {
        return;
      }
      newlineIndex = buffer.indexOf('\n');
    }
  });

  const handleConnectionClosed = (): void => {
    if (tornDown) {
      return;
    }
    if (!confirmed) {
      if (buffer.length > 0) {
        failInvalidResponse('Core IPC response ended before a complete line');
        return;
      }
      failBeforeConfirm(
        createProblemDetails({
          status: 503,
          code: IPC_ERROR_CODES.coreNotRunning,
          title: 'Core is not running',
          detail: 'Core closed the connection before confirming the subscription',
          context: { reason: 'connection_closed' },
        }),
      );
      return;
    }
    teardown();
  };

  socket.on('end', handleConnectionClosed);
  socket.on('close', handleConnectionClosed);
  socket.on('error', (error: Error) => {
    if (tornDown) {
      return;
    }
    const reason = errorCodeOf(error, 'connect_failed');
    if (confirmed) {
      teardown();
      return;
    }
    failBeforeConfirm(
      createProblemDetails({
        status: 503,
        code: IPC_ERROR_CODES.coreNotRunning,
        title: 'Core is not running',
        detail: `Unable to reach core over its named pipe (${reason})`,
        context: { reason },
      }),
    );
  });

  timeoutHandle = setTimeout(() => {
    failBeforeConfirm(
      createProblemDetails({
        status: 504,
        code: IPC_ERROR_CODES.coreTimeout,
        title: 'Core IPC subscribe request timed out',
        detail: `Core did not confirm the subscription within ${String(timeoutMs)} ms`,
        context: { timeoutMs },
      }),
    );
  }, timeoutMs);

  return {
    ready,
    closed: closedPromise,
    close() {
      if (tornDown) {
        return;
      }
      if (!confirmed) {
        failBeforeConfirm(
          createProblemDetails({
            status: 503,
            code: IPC_ERROR_CODES.coreNotRunning,
            title: 'Core is not running',
            detail: 'Subscription closed before confirmation',
            context: { reason: 'connection_closed' },
          }),
        );
        return;
      }
      teardown();
    },
  };
}

export function createIpcClient(options: IpcClientOptions): IpcClient {
  const protocolVersion = options.protocolVersion ?? CORE_PROTOCOL_VERSION;
  return {
    invoke<Input extends z.ZodType, Output extends z.ZodType>(
      operation: CoreOperationDefinition<Input, Output>,
      params: z.input<Input>,
      invokeOptions: IpcInvokeOptions = {},
    ): Promise<CoreOperationOutcome<z.output<Output>>> {
      return invokeOperation(
        options.pipeName,
        options.token,
        protocolVersion,
        operation,
        params,
        invokeOptions,
      );
    },
    subscribe(
      subscribeOptions: IpcSubscribeOptions,
      onEvent: (event: CoreEventEnvelope) => void,
    ): IpcEventSubscription {
      return subscribeToEvents(
        options.pipeName,
        options.token,
        protocolVersion,
        subscribeOptions,
        onEvent,
      );
    },
  };
}
