import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { StringDecoder } from 'node:string_decoder';
import type { z } from 'zod';
import {
  CORE_IPC_REQUEST_MAX_BYTES,
  CORE_PROTOCOL_VERSION,
  createProblemDetails,
  defineCoreOperation,
  problemDetailsSchema,
  type CoreOperationDefinition,
  type CoreOperationOutcome,
  type JsonValue,
} from '@wewant-memory/shared';
import type { BoundarySecurityPort } from './boundary/security';
import { IPC_ERROR_CODES } from './errors';
import { ipcSuccessResponseSchema, type IpcErrorResponse, type IpcResponse } from './protocol';

export interface IpcOperationContext {
  readonly requestId: string;
  readonly method: string;
}

export type IpcOperationHandler<TInput, TOutput> = (
  params: TInput,
  context: IpcOperationContext,
) => CoreOperationOutcome<TOutput> | Promise<CoreOperationOutcome<TOutput>>;

export interface IpcOperationRegistration {
  readonly operation: CoreOperationDefinition;
  readonly handler: (params: unknown, context: IpcOperationContext) => unknown;
}

export function createOperationRegistration<I extends z.ZodType, O extends z.ZodType>(
  operation: CoreOperationDefinition<I, O>,
  handler: IpcOperationHandler<z.output<I>, z.output<O>>,
): IpcOperationRegistration {
  return {
    operation: defineCoreOperation(operation),
    handler: (params, context) => handler(params as z.output<I>, context),
  };
}

export interface IpcServerOptions {
  readonly pipeName: string;
  readonly token: string;
  readonly protocolVersion?: string;
  readonly operations: readonly IpcOperationRegistration[];
  readonly security?: BoundarySecurityPort;
}

export interface IpcServer {
  readonly pipeName: string;
  close(): Promise<void>;
}

interface OperationEntry {
  readonly operation: CoreOperationDefinition;
  readonly handler: (params: unknown, context: IpcOperationContext) => unknown;
}

interface PreparedServer {
  readonly token: string;
  readonly protocolVersion: string;
  readonly operations: ReadonlyMap<string, OperationEntry>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function tokensMatch(expected: string, received: string): boolean {
  const expectedDigest = createHash('sha256').update(expected).digest();
  const receivedDigest = createHash('sha256').update(received).digest();
  return timingSafeEqual(expectedDigest, receivedDigest);
}

function problemResponse(
  status: number,
  code: string,
  title: string,
  detail?: string,
  context: Record<string, JsonValue> = {},
): IpcErrorResponse {
  return {
    ok: false,
    error: createProblemDetails({
      status,
      code,
      title,
      ...(detail === undefined ? {} : { detail }),
      context,
    }),
  };
}

function invalidRequestResponse(
  detail: string,
  context: Record<string, JsonValue> = {},
): IpcErrorResponse {
  return problemResponse(
    400,
    IPC_ERROR_CODES.invalidRequest,
    'Invalid core IPC request',
    detail,
    context,
  );
}

function requestTooLargeResponse(): IpcErrorResponse {
  return problemResponse(
    413,
    IPC_ERROR_CODES.invalidRequest,
    'Invalid core IPC request',
    'Request exceeded the size limit',
  );
}

function internalErrorResponse(): IpcErrorResponse {
  return problemResponse(
    500,
    IPC_ERROR_CODES.internalError,
    'Core internal error',
    'Operation failed unexpectedly',
  );
}

function responseTooLargeResponse(limitBytes: number): IpcErrorResponse {
  return problemResponse(
    500,
    IPC_ERROR_CODES.responseTooLarge,
    'Core IPC response too large',
    'Operation response exceeded the size limit',
    { limitBytes },
  );
}

function limitResponse(operation: CoreOperationDefinition, response: IpcResponse): IpcResponse {
  if (Buffer.byteLength(JSON.stringify(response), 'utf8') > operation.maxResponseBytes) {
    return responseTooLargeResponse(operation.maxResponseBytes);
  }
  return response;
}

function buildOperationResponse(
  operation: CoreOperationDefinition,
  rawOutcome: unknown,
): IpcResponse {
  if (!isRecord(rawOutcome)) {
    return internalErrorResponse();
  }
  if (rawOutcome['ok'] === true && Object.hasOwn(rawOutcome, 'result')) {
    const parsedOutput = operation.output.safeParse(rawOutcome['result']);
    if (!parsedOutput.success) {
      return internalErrorResponse();
    }
    const parsedResponse = ipcSuccessResponseSchema.safeParse({
      ok: true,
      result: parsedOutput.data,
    });
    if (!parsedResponse.success) {
      return internalErrorResponse();
    }
    return limitResponse(operation, parsedResponse.data);
  }
  if (rawOutcome['ok'] === false && Object.hasOwn(rawOutcome, 'error')) {
    const parsedError = problemDetailsSchema.safeParse(rawOutcome['error']);
    if (!parsedError.success) {
      return internalErrorResponse();
    }
    const response: IpcErrorResponse = { ok: false, error: parsedError.data };
    return limitResponse(operation, response);
  }
  return internalErrorResponse();
}

const REQUEST_FRAME_KEYS = new Set(['protocolVersion', 'token', 'method', 'requestId', 'params']);

async function handleRequestLine(server: PreparedServer, line: string): Promise<IpcResponse> {
  let payload: unknown;
  try {
    payload = JSON.parse(line);
  } catch {
    return invalidRequestResponse('Request body must be valid JSON');
  }
  if (!isRecord(payload)) {
    return invalidRequestResponse('Request body must be a JSON object');
  }
  if (Object.keys(payload).some((key) => !REQUEST_FRAME_KEYS.has(key))) {
    return invalidRequestResponse('Request did not match the core IPC frame schema');
  }
  const requestId = payload['requestId'];
  if (typeof requestId !== 'string' || requestId.length === 0) {
    return invalidRequestResponse('Request requestId must be a non-empty string');
  }
  if (!Object.hasOwn(payload, 'params')) {
    return invalidRequestResponse('Request params are required');
  }

  const token = payload['token'];
  if (typeof token !== 'string' || token.length === 0) {
    return problemResponse(
      401,
      IPC_ERROR_CODES.tokenMissing,
      'Missing core IPC token',
      'Client must present the installation token',
    );
  }
  if (!tokensMatch(server.token, token)) {
    return problemResponse(
      401,
      IPC_ERROR_CODES.tokenInvalid,
      'Invalid core IPC token',
      'Client presented an unknown installation token',
    );
  }

  const protocolVersion = payload['protocolVersion'];
  if (typeof protocolVersion !== 'string' || protocolVersion !== server.protocolVersion) {
    return problemResponse(
      400,
      IPC_ERROR_CODES.protocolVersionMismatch,
      'Core protocol version mismatch',
      `Core expects protocol version ${server.protocolVersion}`,
      {
        expected: server.protocolVersion,
        received: typeof protocolVersion === 'string' ? protocolVersion : null,
      },
    );
  }

  const method = payload['method'];
  if (typeof method !== 'string' || method.length === 0) {
    return invalidRequestResponse('Request method must be a non-empty string');
  }
  const entry = server.operations.get(method);
  if (entry === undefined) {
    return problemResponse(
      404,
      IPC_ERROR_CODES.methodNotFound,
      'Unknown core IPC method',
      `Unsupported core IPC method: ${method}`,
      { method },
    );
  }

  const parsedInput = entry.operation.input.safeParse(payload['params']);
  if (!parsedInput.success) {
    return invalidRequestResponse('Request params did not match the operation input schema', {
      method,
    });
  }

  let rawOutcome: unknown;
  try {
    rawOutcome = await entry.handler(parsedInput.data, { requestId, method });
  } catch {
    return internalErrorResponse();
  }
  return buildOperationResponse(entry.operation, rawOutcome);
}

function prepareOperations(
  registrations: readonly IpcOperationRegistration[],
): Map<string, OperationEntry> {
  const operations = new Map<string, OperationEntry>();
  for (const registration of registrations) {
    if (typeof registration.handler !== 'function') {
      throw new Error('IPC operation registration requires a handler function');
    }
    const operation: CoreOperationDefinition = defineCoreOperation(registration.operation);
    if (operations.has(operation.name)) {
      throw new Error(`Duplicate core operation name: ${operation.name}`);
    }
    operations.set(operation.name, { operation, handler: registration.handler });
  }
  return operations;
}

export async function startIpcServer(options: IpcServerOptions): Promise<IpcServer> {
  if (typeof options.token !== 'string' || options.token.length === 0) {
    throw new Error('IPC server token must be a non-empty string');
  }
  const protocolVersion = options.protocolVersion ?? CORE_PROTOCOL_VERSION;
  if (typeof protocolVersion !== 'string' || protocolVersion.length === 0) {
    throw new Error('IPC server protocolVersion must be a non-empty string');
  }
  const prepared: PreparedServer = {
    token: options.token,
    protocolVersion,
    operations: prepareOperations(options.operations),
  };

  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
    });
    socket.on('error', () => {
      // 客户端提前断开不应影响服务端
    });

    const decoder = new StringDecoder('utf8');
    let buffer = '';
    let queue: Promise<void> = Promise.resolve();
    let finished = false;
    let overloaded = false;

    const canWrite = (): boolean => !finished && !socket.destroyed;

    const sendAndEnd = (response: IpcResponse): void => {
      if (finished) {
        return;
      }
      finished = true;
      if (!socket.destroyed) {
        socket.end(`${JSON.stringify(response)}\n`);
      }
    };

    const failRequestTooLarge = (): void => {
      buffer = '';
      overloaded = true;
      queue = queue.then(() => {
        sendAndEnd(requestTooLargeResponse());
      });
    };

    socket.on('data', (chunk: Buffer) => {
      if (finished || overloaded) {
        return;
      }
      buffer += decoder.write(chunk);
      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const rawLine = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        if (Buffer.byteLength(rawLine, 'utf8') > CORE_IPC_REQUEST_MAX_BYTES) {
          failRequestTooLarge();
          return;
        }
        const line = rawLine.trim();
        if (line.length > 0) {
          queue = queue.then(async () => {
            if (!canWrite()) {
              return;
            }
            let response: IpcResponse;
            try {
              response = await handleRequestLine(prepared, line);
            } catch {
              response = internalErrorResponse();
            }
            if (canWrite()) {
              socket.write(`${JSON.stringify(response)}\n`);
            }
          });
        }
        newlineIndex = buffer.indexOf('\n');
      }
      if (Buffer.byteLength(buffer, 'utf8') > CORE_IPC_REQUEST_MAX_BYTES) {
        failRequestTooLarge();
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(options.pipeName);
  });

  const closeServer = (): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error !== undefined) {
          reject(error);
          return;
        }
        resolve();
      });
      for (const socket of sockets) {
        socket.destroy();
      }
    });

  if (options.security !== undefined) {
    try {
      await options.security.restrictNamedPipeToCurrentUser(options.pipeName);
    } catch (error) {
      await closeServer();
      throw error;
    }
  }

  let closePromise: Promise<void> | null = null;
  return {
    pipeName: options.pipeName,
    close() {
      closePromise ??= closeServer();
      return closePromise;
    },
  };
}
