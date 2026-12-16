import { createServer, type Server, type Socket } from 'node:net';
import {
  CORE_IPC_ERROR_CODES,
  createProblemDetails,
  type CoreIpcErrorResponse,
  type CoreIpcPingResult,
} from '@wewant-memory/shared';

export interface FakeCoreIpcServerOptions {
  pipeName: string;
  token: string;
  protocolVersion: string;
  pingResult?: CoreIpcPingResult;
}

export interface FakeCoreIpcServer {
  close(): Promise<void>;
}

function errorResponse(
  status: number,
  code: string,
  title: string,
  detail: string,
  context: Record<string, string> = {},
): CoreIpcErrorResponse {
  return {
    ok: false,
    error: createProblemDetails({ status, code, title, detail, context }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function handleLine(options: FakeCoreIpcServerOptions, line: string): unknown {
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
  if (payload['token'] !== options.token) {
    return errorResponse(
      401,
      CORE_IPC_ERROR_CODES.tokenInvalid,
      'Invalid core IPC token',
      'Client presented an unknown installation token',
    );
  }
  if (payload['protocolVersion'] !== options.protocolVersion) {
    const received = payload['protocolVersion'];
    return errorResponse(
      400,
      CORE_IPC_ERROR_CODES.protocolVersionMismatch,
      'Core protocol version mismatch',
      `Core expects protocol version ${options.protocolVersion}`,
      {
        expected: options.protocolVersion,
        received: typeof received === 'string' ? received : '',
      },
    );
  }
  if (payload['method'] !== 'ping') {
    return errorResponse(
      404,
      CORE_IPC_ERROR_CODES.methodNotFound,
      'Unknown core IPC method',
      'Unsupported core IPC method',
    );
  }
  return {
    ok: true,
    result: options.pingResult ?? {
      pid: 999_999,
      protocolVersion: options.protocolVersion,
      schemaVersion: '001_initial',
    },
  };
}

export async function startFakeCoreIpcServer(
  options: FakeCoreIpcServerOptions,
): Promise<FakeCoreIpcServer> {
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
    });
    let buffer = '';
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const newlineIndex = buffer.indexOf('\n');
      if (newlineIndex === -1) {
        return;
      }
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line.length > 0) {
        socket.write(`${JSON.stringify(handleLine(options, line))}\n`);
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

  return {
    close: () =>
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
      }),
  };
}
