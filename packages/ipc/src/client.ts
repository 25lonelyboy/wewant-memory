import { connect } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import type { z } from 'zod';
import {
  CORE_PROTOCOL_VERSION,
  createProblemDetails,
  newUuidV7,
  type CoreOperationDefinition,
  type CoreOperationOutcome,
  type ProblemDetails,
} from '@wewant-memory/shared';
import { IPC_ERROR_CODES } from './errors';
import { ipcResponseSchema } from './protocol';

export interface IpcClientOptions {
  readonly pipeName: string;
  readonly token: string;
  readonly protocolVersion?: string;
}

export interface IpcInvokeOptions {
  readonly timeoutMs?: number;
  readonly requestId?: string;
}

export interface IpcClient {
  invoke<Input extends z.ZodType, Output extends z.ZodType>(
    operation: CoreOperationDefinition<Input, Output>,
    params: z.input<Input>,
    options?: IpcInvokeOptions,
  ): Promise<CoreOperationOutcome<z.output<Output>>>;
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

    socket.on('end', () => {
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
    });

    socket.on('close', () => {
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
    });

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
  };
}
