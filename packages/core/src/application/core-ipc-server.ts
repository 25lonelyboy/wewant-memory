import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import {
  CORE_IPC_ERROR_CODES,
  CORE_IPC_MAX_MESSAGE_BYTES,
  coreIpcMethodSchema,
  coreIpcPingResultSchema,
  coreIpcRequestSchema,
  createProblemDetails,
  type CoreIpcErrorResponse,
  type CoreIpcResponse,
  type JsonValue,
  type ProblemDetails,
} from '@wewant-memory/shared';
import type { RuntimeSecurityPort } from '../ports';

export interface CoreIpcServerOptions {
  pipeName: string;
  token: string;
  protocolVersion: string;
  pid: number;
  schemaVersion: string;
  security: RuntimeSecurityPort;
}

export interface CoreIpcServer {
  close(): Promise<void>;
}

function tokensMatch(expected: string, received: string): boolean {
  const expectedDigest = createHash('sha256').update(expected).digest();
  const receivedDigest = createHash('sha256').update(received).digest();
  return timingSafeEqual(expectedDigest, receivedDigest);
}

function errorResponse(
  status: number,
  code: string,
  title: string,
  detail?: string,
  context: Record<string, JsonValue> = {},
): CoreIpcErrorResponse {
  const problem: ProblemDetails = createProblemDetails({
    status,
    code,
    title,
    ...(detail === undefined ? {} : { detail }),
    context,
  });
  return { ok: false, error: problem };
}

function requestTooLargeResponse(): CoreIpcErrorResponse {
  return errorResponse(
    413,
    CORE_IPC_ERROR_CODES.invalidRequest,
    'Invalid core IPC request',
    'Request exceeded the size limit',
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function handleRequestLine(options: CoreIpcServerOptions, line: string): CoreIpcResponse {
  let payload: unknown;
  try {
    payload = JSON.parse(line);
  } catch {
    return errorResponse(
      400,
      CORE_IPC_ERROR_CODES.invalidRequest,
      'Invalid core IPC request',
      'Request body must be valid JSON',
    );
  }
  if (!isRecord(payload)) {
    return errorResponse(
      400,
      CORE_IPC_ERROR_CODES.invalidRequest,
      'Invalid core IPC request',
      'Request body must be a JSON object',
    );
  }

  const token = payload['token'];
  if (typeof token !== 'string' || token.length === 0) {
    return errorResponse(
      401,
      CORE_IPC_ERROR_CODES.tokenMissing,
      'Missing core IPC token',
      'Client must present the installation token',
    );
  }
  if (!tokensMatch(options.token, token)) {
    return errorResponse(
      401,
      CORE_IPC_ERROR_CODES.tokenInvalid,
      'Invalid core IPC token',
      'Client presented an unknown installation token',
    );
  }

  const protocolVersion = payload['protocolVersion'];
  if (typeof protocolVersion !== 'string' || protocolVersion !== options.protocolVersion) {
    return errorResponse(
      400,
      CORE_IPC_ERROR_CODES.protocolVersionMismatch,
      'Core protocol version mismatch',
      `Core expects protocol version ${options.protocolVersion}`,
      {
        expected: options.protocolVersion,
        received: typeof protocolVersion === 'string' ? protocolVersion : null,
      },
    );
  }

  const method = payload['method'];
  if (typeof method !== 'string' || method.length === 0) {
    return errorResponse(
      400,
      CORE_IPC_ERROR_CODES.invalidRequest,
      'Invalid core IPC request',
      'Request method must be a non-empty string',
    );
  }
  if (!coreIpcMethodSchema.safeParse(method).success) {
    return errorResponse(
      404,
      CORE_IPC_ERROR_CODES.methodNotFound,
      'Unknown core IPC method',
      `Unsupported core IPC method: ${method}`,
      { method },
    );
  }
  const request = coreIpcRequestSchema.safeParse(payload);
  if (!request.success) {
    return errorResponse(
      400,
      CORE_IPC_ERROR_CODES.invalidRequest,
      'Invalid core IPC request',
      'Request did not match the core IPC protocol schema',
    );
  }

  const result = coreIpcPingResultSchema.parse({
    pid: options.pid,
    protocolVersion: options.protocolVersion,
    schemaVersion: options.schemaVersion,
  });
  return { ok: true, result };
}

export async function startCoreIpcServer(options: CoreIpcServerOptions): Promise<CoreIpcServer> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
    });
    socket.on('error', () => {
      // 客户端提前断开不应影响 core 进程
    });

    let buffer = '';
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let newlineIndex = buffer.indexOf('\n');
      while (newlineIndex !== -1) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (line.length > CORE_IPC_MAX_MESSAGE_BYTES) {
          socket.end(`${JSON.stringify(requestTooLargeResponse())}\n`);
          buffer = '';
          break;
        }
        if (line.length > 0) {
          const response = handleRequestLine(options, line);
          socket.write(`${JSON.stringify(response)}\n`);
        }
        newlineIndex = buffer.indexOf('\n');
      }
      if (buffer.length > CORE_IPC_MAX_MESSAGE_BYTES) {
        socket.end(`${JSON.stringify(requestTooLargeResponse())}\n`);
        buffer = '';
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

  try {
    await options.security.restrictNamedPipeToCurrentUser(options.pipeName);
  } catch (error) {
    await closeServer();
    throw error;
  }

  let closePromise: Promise<void> | null = null;
  return {
    close() {
      closePromise ??= closeServer();
      return closePromise;
    },
  };
}
