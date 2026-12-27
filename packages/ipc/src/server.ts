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
  type CoreEventEnvelope,
  type CoreOperationDefinition,
  type CoreOperationOutcome,
  type JsonValue,
} from '@wewant-memory/shared';
import type { BoundarySecurityPort } from './boundary/security';
import { IPC_ERROR_CODES } from './errors';
import {
  CORE_IPC_EVENTS_SUBSCRIBE_METHOD,
  ipcEventFrameSchema,
  ipcEventSubscribeParamsSchema,
  ipcEventSubscribeResultSchema,
  ipcSuccessResponseSchema,
  type IpcErrorResponse,
  type IpcResponse,
  type IpcSuccessResponse,
} from './protocol';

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

export interface IpcEventSource {
  subscribe(onEvent: (event: CoreEventEnvelope) => void): () => void;
}

export interface IpcServerOptions {
  readonly pipeName: string;
  readonly token: string;
  readonly protocolVersion?: string;
  readonly operations: readonly IpcOperationRegistration[];
  readonly security: BoundarySecurityPort;
  readonly eventSource?: IpcEventSource;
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
  readonly eventSource: IpcEventSource;
}

const EMPTY_EVENT_SOURCE: IpcEventSource = {
  subscribe: () => () => undefined,
};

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

interface ValidatedRequest {
  readonly requestId: string;
  readonly method: string;
  readonly params: unknown;
}

type RequestValidation =
  | { readonly ok: true; readonly request: ValidatedRequest }
  | { readonly ok: false; readonly response: IpcErrorResponse };

type DispatchOutcome =
  | { readonly kind: 'response'; readonly response: IpcResponse }
  | {
      readonly kind: 'subscribe';
      readonly confirm: IpcSuccessResponse;
      readonly topics: readonly string[] | undefined;
    };

function validateRequestLine(server: PreparedServer, line: string): RequestValidation {
  let payload: unknown;
  try {
    payload = JSON.parse(line);
  } catch {
    return { ok: false, response: invalidRequestResponse('Request body must be valid JSON') };
  }
  if (!isRecord(payload)) {
    return {
      ok: false,
      response: invalidRequestResponse('Request body must be a JSON object'),
    };
  }
  if (Object.keys(payload).some((key) => !REQUEST_FRAME_KEYS.has(key))) {
    return {
      ok: false,
      response: invalidRequestResponse('Request did not match the core IPC frame schema'),
    };
  }
  const requestId = payload['requestId'];
  if (typeof requestId !== 'string' || requestId.length === 0) {
    return {
      ok: false,
      response: invalidRequestResponse('Request requestId must be a non-empty string'),
    };
  }
  if (!Object.hasOwn(payload, 'params')) {
    return { ok: false, response: invalidRequestResponse('Request params are required') };
  }

  const token = payload['token'];
  if (typeof token !== 'string' || token.length === 0) {
    return {
      ok: false,
      response: problemResponse(
        401,
        IPC_ERROR_CODES.tokenMissing,
        'Missing core IPC token',
        'Client must present the installation token',
      ),
    };
  }
  if (!tokensMatch(server.token, token)) {
    return {
      ok: false,
      response: problemResponse(
        401,
        IPC_ERROR_CODES.tokenInvalid,
        'Invalid core IPC token',
        'Client presented an unknown installation token',
      ),
    };
  }

  const protocolVersion = payload['protocolVersion'];
  if (typeof protocolVersion !== 'string' || protocolVersion !== server.protocolVersion) {
    return {
      ok: false,
      response: problemResponse(
        400,
        IPC_ERROR_CODES.protocolVersionMismatch,
        'Core protocol version mismatch',
        `Core expects protocol version ${server.protocolVersion}`,
        {
          expected: server.protocolVersion,
          received: typeof protocolVersion === 'string' ? protocolVersion : null,
        },
      ),
    };
  }

  const method = payload['method'];
  if (typeof method !== 'string' || method.length === 0) {
    return {
      ok: false,
      response: invalidRequestResponse('Request method must be a non-empty string'),
    };
  }

  return { ok: true, request: { requestId, method, params: payload['params'] } };
}

async function dispatchRequestLine(server: PreparedServer, line: string): Promise<DispatchOutcome> {
  const validation = validateRequestLine(server, line);
  if (!validation.ok) {
    return { kind: 'response', response: validation.response };
  }
  const { requestId, method, params } = validation.request;

  if (method === CORE_IPC_EVENTS_SUBSCRIBE_METHOD) {
    const parsedParams = ipcEventSubscribeParamsSchema.safeParse(params);
    if (!parsedParams.success) {
      return {
        kind: 'response',
        response: invalidRequestResponse(
          'Request params did not match the operation input schema',
          { method },
        ),
      };
    }
    return {
      kind: 'subscribe',
      confirm: { ok: true, result: ipcEventSubscribeResultSchema.parse({ subscribed: true }) },
      topics: parsedParams.data.topics,
    };
  }

  const entry = server.operations.get(method);
  if (entry === undefined) {
    return {
      kind: 'response',
      response: problemResponse(
        404,
        IPC_ERROR_CODES.methodNotFound,
        'Unknown core IPC method',
        `Unsupported core IPC method: ${method}`,
        { method },
      ),
    };
  }

  const parsedInput = entry.operation.input.safeParse(params);
  if (!parsedInput.success) {
    return {
      kind: 'response',
      response: invalidRequestResponse('Request params did not match the operation input schema', {
        method,
      }),
    };
  }

  let rawOutcome: unknown;
  try {
    rawOutcome = await entry.handler(parsedInput.data, { requestId, method });
  } catch {
    return { kind: 'response', response: internalErrorResponse() };
  }
  return { kind: 'response', response: buildOperationResponse(entry.operation, rawOutcome) };
}

interface ForwardedSubscription {
  activate(): void;
  close(): void;
}

function forwardEventsFromSource(
  source: IpcEventSource,
  socket: Socket,
  topics: readonly string[] | undefined,
): ForwardedSubscription {
  const topicFilter = topics === undefined ? null : new Set(topics);
  let enabled = false;
  let closed = false;

  const listener = (event: CoreEventEnvelope): void => {
    if (!enabled || closed || socket.destroyed) {
      return;
    }
    if (topicFilter !== null && !topicFilter.has(event.topic)) {
      return;
    }
    const parsedFrame = ipcEventFrameSchema.safeParse({ ...event, type: 'event' });
    if (!parsedFrame.success) {
      throw new Error(
        'IPC event source emitted an event that does not match the core event schema',
      );
    }
    socket.write(`${JSON.stringify(parsedFrame.data)}\n`);
  };

  const unsubscribe = source.subscribe(listener);
  if (typeof unsubscribe !== 'function') {
    throw new Error('IPC event source must return an unsubscribe function');
  }

  return {
    activate() {
      enabled = true;
    },
    close() {
      if (closed) {
        return;
      }
      closed = true;
      enabled = false;
      try {
        unsubscribe();
      } catch {
        // 退订失败不应阻塞断连清理
      }
    },
  };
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
    if (operation.name === CORE_IPC_EVENTS_SUBSCRIBE_METHOD) {
      throw new Error(`Reserved core IPC method cannot be registered: ${operation.name}`);
    }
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
    eventSource: options.eventSource ?? EMPTY_EVENT_SOURCE,
  };

  const sockets = new Set<Socket>();
  const subscriptionStops = new Set<() => void>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);

    let activeSubscriptionStop: (() => void) | null = null;
    const endSubscription = (): void => {
      if (activeSubscriptionStop === null) {
        return;
      }
      const stop = activeSubscriptionStop;
      activeSubscriptionStop = null;
      subscriptionStops.delete(stop);
      stop();
    };

    socket.on('close', () => {
      sockets.delete(socket);
      endSubscription();
    });
    socket.on('end', endSubscription);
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
      endSubscription();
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
            if (activeSubscriptionStop !== null) {
              socket.write(
                `${JSON.stringify(
                  invalidRequestResponse(
                    'Subscription connection does not accept further requests',
                  ),
                )}\n`,
              );
              return;
            }
            let outcome: DispatchOutcome;
            try {
              outcome = await dispatchRequestLine(prepared, line);
            } catch {
              outcome = { kind: 'response', response: internalErrorResponse() };
            }
            if (outcome.kind === 'response') {
              if (canWrite()) {
                socket.write(`${JSON.stringify(outcome.response)}\n`);
              }
              return;
            }

            let forwarded: ForwardedSubscription;
            try {
              forwarded = forwardEventsFromSource(prepared.eventSource, socket, outcome.topics);
            } catch {
              if (canWrite()) {
                socket.write(`${JSON.stringify(internalErrorResponse())}\n`);
              }
              return;
            }
            const stop = (): void => {
              subscriptionStops.delete(stop);
              forwarded.close();
            };
            activeSubscriptionStop = stop;
            subscriptionStops.add(stop);
            if (!canWrite()) {
              endSubscription();
              return;
            }
            socket.write(`${JSON.stringify(outcome.confirm)}\n`);
            forwarded.activate();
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
      for (const stop of [...subscriptionStops]) {
        stop();
      }
      for (const socket of sockets) {
        socket.destroy();
      }
    });

  try {
    await options.security.restrictNamedPipeToCurrentUser(options.pipeName);
  } catch (error) {
    await closeServer();
    throw error;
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
