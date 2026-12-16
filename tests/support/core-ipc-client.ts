import { connect } from 'node:net';
import {
  CORE_IPC_DEFAULT_TIMEOUT_MS,
  CORE_IPC_ERROR_CODES,
  CORE_IPC_MAX_MESSAGE_BYTES,
  coreIpcPingResultSchema,
  coreIpcResponseSchema,
  createProblemDetails,
  type CoreIpcConnectionOptions,
  type CoreIpcOutcome,
  type CoreIpcPingResult,
  type CoreIpcRequest,
  type CoreIpcResponse,
  type ProblemDetails,
} from '@wewant-memory/shared';

function invalidResponseProblem(detail: string): ProblemDetails {
  return createProblemDetails({
    status: 502,
    code: CORE_IPC_ERROR_CODES.invalidResponse,
    title: 'Invalid core IPC response',
    detail,
  });
}

function errorCodeOf(error: unknown): string {
  if (error instanceof Error && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) {
      return code;
    }
  }
  return 'connect_failed';
}

function sendCoreIpcRequest(
  options: CoreIpcConnectionOptions,
  request: CoreIpcRequest,
): Promise<CoreIpcResponse> {
  const timeoutMs = options.timeoutMs ?? CORE_IPC_DEFAULT_TIMEOUT_MS;
  return new Promise((resolve) => {
    let settled = false;
    let buffer = '';
    const socket = connect(options.pipeName);

    const finish = (response: CoreIpcResponse): void => {
      if (settled) {
        return;
      }
      settled = true;
      socket.removeAllListeners();
      socket.on('error', () => {
        // 连接销毁后的错误无需再处理
      });
      socket.destroy();
      resolve(response);
    };

    socket.setTimeout(timeoutMs, () => {
      finish({
        ok: false,
        error: createProblemDetails({
          status: 504,
          code: CORE_IPC_ERROR_CODES.coreTimeout,
          title: 'Core IPC request timed out',
          detail: `Core did not respond within ${String(timeoutMs)} ms`,
          context: { timeoutMs },
        }),
      });
    });

    socket.on('connect', () => {
      socket.write(`${JSON.stringify(request)}\n`);
    });

    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const newlineIndex = buffer.indexOf('\n');
      if (newlineIndex === -1) {
        if (buffer.length > CORE_IPC_MAX_MESSAGE_BYTES) {
          finish({
            ok: false,
            error: invalidResponseProblem('Core IPC response exceeded the size limit'),
          });
        }
        return;
      }
      const line = buffer.slice(0, newlineIndex).trim();
      if (line.length === 0) {
        finish({ ok: false, error: invalidResponseProblem('Core IPC response was empty') });
        return;
      }
      if (line.length > CORE_IPC_MAX_MESSAGE_BYTES) {
        finish({
          ok: false,
          error: invalidResponseProblem('Core IPC response exceeded the size limit'),
        });
        return;
      }
      let payload: unknown;
      try {
        payload = JSON.parse(line);
      } catch {
        finish({
          ok: false,
          error: invalidResponseProblem('Core IPC response was not valid JSON'),
        });
        return;
      }
      const parsed = coreIpcResponseSchema.safeParse(payload);
      if (!parsed.success) {
        finish({
          ok: false,
          error: invalidResponseProblem('Core IPC response did not match the protocol schema'),
        });
        return;
      }
      finish(parsed.data);
    });

    socket.on('end', () => {
      finish({
        ok: false,
        error: createProblemDetails({
          status: 503,
          code: CORE_IPC_ERROR_CODES.coreNotRunning,
          title: 'Core is not running',
          detail: 'Core closed the connection before responding',
          context: { reason: 'connection_closed' },
        }),
      });
    });

    socket.on('error', (error: Error) => {
      const reason = errorCodeOf(error);
      finish({
        ok: false,
        error: createProblemDetails({
          status: 503,
          code: CORE_IPC_ERROR_CODES.coreNotRunning,
          title: 'Core is not running',
          detail: `Unable to reach core over its named pipe (${reason})`,
          context: { reason },
        }),
      });
    });
  });
}

export async function pingCore(
  options: CoreIpcConnectionOptions,
): Promise<CoreIpcOutcome<CoreIpcPingResult>> {
  const response = await sendCoreIpcRequest(options, {
    protocolVersion: options.protocolVersion,
    method: 'ping',
    token: options.token,
  });
  if (!response.ok) {
    return response;
  }
  const parsed = coreIpcPingResultSchema.safeParse(response.result);
  if (!parsed.success) {
    return {
      ok: false,
      error: invalidResponseProblem('Core ping result did not match the protocol schema'),
    };
  }
  return { ok: true, result: parsed.data };
}
